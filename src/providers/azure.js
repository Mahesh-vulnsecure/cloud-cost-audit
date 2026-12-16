import { summarizeCpu } from '../metrics.js';
import { GIB, DAY_MS, toArray, mapLimit, daysBetween, lower, makeRecorder } from './common.js';

/**
 * Azure collector. READ-ONLY: it only calls list/get operations. See
 * docs/PERMISSIONS.md for the exact roles (Reader + Monitoring Reader, plus
 * optional Log Analytics Reader and a registry data-plane reader).
 *
 * `clients` is injectable so tests can pass mocks; by default the official
 * @azure/arm-* SDK clients are created lazily.
 */

export async function createAzureClients({ subscriptionId, credential }) {
  const load = async (pkg) => {
    try {
      return await import(pkg);
    } catch {
      throw new Error(`Missing optional dependency ${pkg}. Run "npm install" in the project folder.`);
    }
  };
  const [compute, network, monitor, acr, storage, aks, law, cogs, res] = await Promise.all([
    load('@azure/arm-compute'), load('@azure/arm-network'), load('@azure/arm-monitor'), load('@azure/arm-containerregistry'),
    load('@azure/arm-storage'), load('@azure/arm-containerservice'), load('@azure/arm-operationalinsights'),
    load('@azure/arm-cognitiveservices'), load('@azure/arm-reservations'),
  ]);
  const clients = {
    compute: new compute.ComputeManagementClient(credential, subscriptionId),
    network: new network.NetworkManagementClient(credential, subscriptionId),
    monitor: new monitor.MonitorClient(credential, subscriptionId),
    acr: new acr.ContainerRegistryManagementClient(credential, subscriptionId),
    storage: new storage.StorageManagementClient(credential, subscriptionId),
    aks: new aks.ContainerServiceClient(credential, subscriptionId),
    law: new law.OperationalInsightsManagementClient(credential, subscriptionId),
    cogs: new cogs.CognitiveServicesManagementClient(credential, subscriptionId),
    reservations: new res.AzureReservationAPI(credential),
    // Optional data-plane readers: absent packages just reduce detail.
    registryData: async (endpoint) => {
      const m = await load('@azure/container-registry');
      return new m.ContainerRegistryClient(endpoint, credential);
    },
    logsQuery: null,
  };
  try {
    const mq = await import('@azure/monitor-query');
    clients.logsQuery = new mq.LogsQueryClient(credential);
  } catch { /* optional */ }
  return clients;
}

const rgOf = (id) => /\/resourceGroups\/([^/]+)/i.exec(id)?.[1];
const powerState = (vm) => (vm.instanceView?.statuses ?? []).find((s) => s.code?.startsWith('PowerState/'));

/** Average of an ARM metric series, hourly. Returns [{t, v}]. */
async function metricSeries(monitor, uri, { name, aggregation = 'Average', start, end, filter }) {
  const res = await monitor.metrics.list(uri, {
    timespan: `${start.toISOString()}/${end.toISOString()}`,
    interval: 'PT1H',
    metricnames: name,
    aggregation,
    ...(filter ? { filter } : {}),
  });
  const data = res?.value?.[0]?.timeseries?.[0]?.data ?? [];
  const key = aggregation.toLowerCase();
  return data.filter((d) => d[key] != null).map((d) => ({ t: d.timeStamp, v: d[key] }));
}

export async function collectAzure({ subscriptionId, credential, clients, now = new Date(), windowDays = 30, log = () => {}, businessHours = {} }) {
  const c = clients ?? (await createAzureClients({ subscriptionId, credential }));
  const { step, skipped } = makeRecorder(log);
  const start = new Date(now.getTime() - windowDays * DAY_MS);
  const resources = [];
  const add = (r) => resources.push({ provider: 'azure', ...r, tags: r.tags ?? {} });

  // ---- disks, snapshots ----
  const disks = await step('compute.disks', () => toArray(c.compute.disks.list()), []);
  const diskIds = new Set(disks.map((d) => lower(d.id)));
  for (const d of disks) {
    const attached = Boolean(d.managedBy) || (d.managedByExtended?.length ?? 0) > 0;
    add({
      id: d.id, name: d.name, type: 'disk', region: d.location, tags: d.tags,
      props: {
        sizeGb: d.diskSizeGB, sku: d.sku?.name, attached,
        unattachedDays: !attached && d.lastOwnershipUpdateTime ? daysBetween(d.lastOwnershipUpdateTime, now) : null,
        ageDays: d.timeCreated ? daysBetween(d.timeCreated, now) : null,
      },
    });
  }
  const snaps = await step('compute.snapshots', () => toArray(c.compute.snapshots.list()), []);
  for (const s of snaps) {
    const src = s.creationData?.sourceResourceId;
    add({
      id: s.id, name: s.name, type: 'snapshot', region: s.location, tags: s.tags,
      props: { sizeGb: s.diskSizeGB, storedGb: null, ageDays: daysBetween(s.timeCreated, now), sourceExists: src ? diskIds.has(lower(src)) : null },
    });
  }

  // ---- virtual machines ----
  const vms = await step('compute.virtualMachines', () => toArray(c.compute.virtualMachines.listAll({ expand: 'instanceView' })), []);
  const vmRows = vms.filter((v) => !v.virtualMachineScaleSet);
  await mapLimit(vmRows, 6, async (vm) => {
    const ps = powerState(vm);
    const code = ps?.code?.replace('PowerState/', '') ?? 'unknown';
    const state = code === 'running' ? 'running' : code === 'deallocated' ? 'deallocated' : code === 'stopped' ? 'stopped' : code;
    const since = ps?.time ?? null;
    const os = vm.storageProfile?.osDisk;
    const data = vm.storageProfile?.dataDisks ?? [];
    let metrics = null;
    if (state === 'running') {
      const points = await step(`monitor.cpu ${vm.name}`, () => metricSeries(c.monitor, vm.id, { name: 'Percentage CPU', start, end: now }), []);
      metrics = summarizeCpu(points, businessHours);
    }
    add({
      id: vm.id, name: vm.name, type: 'vm', region: vm.location, tags: vm.tags, metrics,
      props: {
        size: vm.hardwareProfile?.vmSize, state,
        stoppedDays: state !== 'running' && since ? daysBetween(since, now) : null,
        runningDays: state === 'running' && (vm.timeCreated || since) ? daysBetween(vm.timeCreated ?? since, now) : null,
        pricing: lower(vm.priority) === 'spot' ? 'spot' : 'on-demand',
        os: lower(os?.osType) === 'windows' ? 'windows' : 'linux',
        osDiskGb: os?.diskSizeGB ?? null, osDiskSku: os?.managedDisk?.storageAccountType ?? null,
        dataDiskGb: data.reduce((n, d) => n + (d.diskSizeGB ?? 0), 0), dataDiskSku: data[0]?.managedDisk?.storageAccountType ?? null,
        schedule: vm.tags?.schedule ?? vm.tags?.Schedule ?? null,
      },
    });
  });

  // ---- network ----
  for (const p of await step('network.publicIPAddresses', () => toArray(c.network.publicIPAddresses.listAll()), [])) {
    add({ id: p.id, name: p.name, type: 'public_ip', region: p.location, tags: p.tags, props: { sku: p.sku?.name, address: p.ipAddress, associated: Boolean(p.ipConfiguration || p.natGateway) } });
  }
  for (const lb of await step('network.loadBalancers', () => toArray(c.network.loadBalancers.listAll()), [])) {
    const backends = (lb.backendAddressPools ?? []).reduce((n, b) => n + (b.backendIPConfigurations?.length ?? 0) + (b.loadBalancerBackendAddresses?.length ?? 0), 0);
    add({ id: lb.id, name: lb.name, type: 'load_balancer', region: lb.location, tags: lb.tags, props: { kind: lower(lb.sku?.name) === 'basic' ? 'basic' : 'standard', backendCount: backends, requestsPerDay: null } });
  }
  for (const gw of await step('network.applicationGateways', () => toArray(c.network.applicationGateways.listAll()), [])) {
    const backends = (gw.backendAddressPools ?? []).reduce((n, b) => n + (b.backendAddresses?.length ?? 0) + (b.backendIPConfigurations?.length ?? 0), 0);
    const total = await step(`monitor.requests ${gw.name}`, () => metricSeries(c.monitor, gw.id, { name: 'TotalRequests', aggregation: 'Total', start, end: now }), []);
    const requestsPerDay = total.length ? Math.round(total.reduce((n, p) => n + p.v, 0) / windowDays) : null;
    add({ id: gw.id, name: gw.name, type: 'load_balancer', region: gw.location, tags: gw.tags, props: { kind: 'applicationGateway', backendCount: backends, requestsPerDay } });
  }

  // ---- container registries ----
  for (const reg of await step('containerregistry.registries', () => toArray(c.acr.registries.list()), [])) {
    const rg = rgOf(reg.id);
    const usage = await step(`acr.usages ${reg.name}`, () => c.acr.registries.listUsages(rg, reg.name), null);
    const sizeBytes = (usage?.value ?? []).find((u) => u.name === 'Size')?.currentValue ?? null;
    let untaggedGb = null;
    let staleGb = null;
    let imageCount = null;
    if (c.registryData && reg.loginServer) {
      const detail = await step(`acr.manifests ${reg.name}`, async () => {
        const client = await c.registryData(`https://${reg.loginServer}`);
        let untagged = 0; let stale = 0; let count = 0;
        for await (const repoName of client.listRepositoryNames()) {
          const mans = await toArray(client.getRepository(repoName).listManifestProperties({ orderBy: 'LastUpdatedOnDescending' }));
          mans.forEach((m, i) => {
            count += 1;
            const gb = (m.sizeInBytes ?? 0) / GIB;
            if (!m.tags?.length) untagged += gb;
            else if (i >= 10 && daysBetween(m.lastUpdatedOn, now) > 90) stale += gb;
          });
        }
        return { untagged, stale, count };
      }, null);
      if (detail) { untaggedGb = Math.round(detail.untagged); staleGb = Math.round(detail.stale); imageCount = detail.count; }
    }
    add({
      id: reg.id, name: reg.name, type: 'container_registry', region: reg.location, tags: reg.tags,
      props: {
        sku: reg.sku?.name, totalGb: sizeBytes != null ? Math.round(sizeBytes / GIB) : null, imageCount, untaggedGb, staleGb,
        retentionPolicy: reg.policies?.retentionPolicy?.status === 'enabled',
      },
    });
  }

  // ---- storage accounts ----
  for (const sa of await step('storage.storageAccounts', () => toArray(c.storage.storageAccounts.list()), [])) {
    if (!['StorageV2', 'BlobStorage', 'BlockBlobStorage', 'Storage'].includes(sa.kind)) continue;
    const rg = rgOf(sa.id);
    const series = await step(`monitor.capacity ${sa.name}`, () => metricSeries(c.monitor, `${sa.id}/blobServices/default`, { name: 'BlobCapacity', start: new Date(now.getTime() - 3 * DAY_MS), end: now }), []);
    const bytes = series.length ? series[series.length - 1].v : null;
    let hasLifecycle = null;
    try {
      await c.storage.managementPolicies.get(rg, sa.name, 'default');
      hasLifecycle = true;
    } catch (err) {
      if (err?.statusCode === 404 || err?.code === 'ManagementPolicyNotFound') hasLifecycle = false;
      else skipped.push({ step: `storage.managementPolicy ${sa.name}`, reason: String(err?.message ?? err).split('\n')[0].slice(0, 200) });
    }
    add({
      id: sa.id, name: sa.name, type: 'object_store', region: sa.location, tags: sa.tags,
      props: { sizeGb: bytes != null ? Math.round(bytes / GIB) : null, tier: lower(sa.accessTier) || 'hot', hasLifecycle, coldFraction: null },
    });
  }

  // ---- AKS node pools ----
  for (const cl of await step('containerservice.managedClusters', () => toArray(c.aks.managedClusters.list()), [])) {
    const rg = rgOf(cl.id);
    for (const pool of await step(`aks.agentPools ${cl.name}`, () => toArray(c.aks.agentPools.list(rg, cl.name)), [])) {
      if (pool.powerState?.code === 'Stopped') continue;
      const points = await step(`monitor.nodepool-cpu ${pool.name}`, () => metricSeries(c.monitor, cl.id, { name: 'node_cpu_usage_percentage', start, end: now, filter: `nodepool eq '${pool.name}'` }), []);
      add({
        id: `${cl.id}/agentPools/${pool.name}`, name: pool.name, type: 'k8s_node_pool', region: cl.location, tags: cl.tags, metrics: summarizeCpu(points, businessHours),
        props: { clusterName: cl.name, poolName: pool.name, vmSize: pool.vmSize, nodeCount: pool.count ?? 0, mode: pool.mode, podCount: null, autoscale: Boolean(pool.enableAutoScaling), minCount: pool.minCount ?? null },
      });
    }
  }

  // ---- Log Analytics ----
  for (const w of await step('operationalinsights.workspaces', () => toArray(c.law.workspaces.list()), [])) {
    let ingest = null;
    if (c.logsQuery && w.customerId) {
      ingest = await step(`logs.usage ${w.name}`, async () => {
        const r = await c.logsQuery.queryWorkspace(w.customerId, 'Usage | where IsBillable == true | summarize GB = sum(Quantity) / 1024 by bin(TimeGenerated, 1d)', { duration: `P${windowDays}D` });
        const rows = r.tables?.[0]?.rows ?? [];
        return rows.length ? Math.round((rows.reduce((n, row) => n + Number(row[1] ?? 0), 0) / windowDays) * 10) / 10 : null;
      }, null);
    }
    add({
      id: w.id, name: w.name, type: 'log_store', region: w.location, tags: w.tags,
      props: { retentionDays: w.retentionInDays ?? 30, ingestGbPerDay: ingest, storedGb: ingest != null ? Math.round(ingest * (w.retentionInDays ?? 30)) : null },
    });
  }

  // ---- Azure OpenAI ----
  for (const acct of await step('cognitiveservices.accounts', () => toArray(c.cogs.accounts.list()), [])) {
    if (!['OpenAI', 'AIServices'].includes(acct.kind)) continue;
    const rg = rgOf(acct.id);
    for (const d of await step(`cognitiveservices.deployments ${acct.name}`, () => toArray(c.cogs.deployments.list(rg, acct.name)), [])) {
      const provisioned = /provisioned/i.test(d.sku?.name ?? '');
      let util = { avg: null, p95: null };
      if (provisioned) {
        const pts = await step(`monitor.ptu-util ${d.name}`, () => metricSeries(c.monitor, acct.id, { name: 'AzureOpenAIProvisionedManagedUtilizationV2', start, end: now, filter: `ModelDeploymentName eq '${d.name}'` }), []);
        const s = summarizeCpu(pts, businessHours); // same reduction: avg / p95 of an hourly percentage
        util = { avg: s?.cpuAvg ?? null, p95: s?.cpuP95 ?? null };
      }
      add({
        id: d.id ?? `${acct.id}/deployments/${d.name}`, name: d.name, type: 'ai_deployment', region: acct.location, tags: acct.tags, metrics: { windowDays },
        props: {
          billing: provisioned ? 'provisioned' : 'standard', model: `${d.properties?.model?.name ?? '?'} (${d.properties?.model?.version ?? '?'})`,
          modelName: d.properties?.model?.name, modelVersion: d.properties?.model?.version, accountName: acct.name,
          units: provisioned ? (d.sku?.capacity ?? 0) : 0, minUnits: 15, utilisationAvgPct: util.avg, utilisationP95Pct: util.p95, windowDays,
        },
      });
    }
  }

  // ---- commitments (often needs elevated rights; failure is reported, not fatal) ----
  const orders = await step('reservations.reservationOrder', async () => (await toArray(c.reservations.reservationOrder.list())).length, null);

  return {
    meta: {
      provider: 'azure', account: subscriptionId, label: `Azure subscription ${subscriptionId}`, synthetic: false, collectedAt: now.toISOString(), windowDays, source: 'azure-sdk',
      commitments: orders == null ? null : { reservationCount: orders, savingsPlanCount: null, coveragePct: null },
      skipped,
    },
    resources,
  };
}
