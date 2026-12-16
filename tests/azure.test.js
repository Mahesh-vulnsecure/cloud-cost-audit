import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectAzure } from '../src/providers/azure.js';
import { validateInventory } from '../src/model.js';
import { runAudit } from '../src/engine.js';
import { rules } from '../src/rules/index.js';
import { prices } from './helpers.js';

const GIB = 1024 ** 3;
const NOW = new Date('2026-12-01T00:00:00Z');
const SUB = '00000000-0000-0000-0000-000000000000';
const rid = (rg, p, t, n) => `/subscriptions/${SUB}/resourceGroups/${rg}/providers/${p}/${t}/${n}`;
const agen = (items) => (async function* () { yield* items; })();
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000);

/** Wrap a mock (deeply) so every call is recorded; reads are the only thing it ever sees. */
function recorded(root, calls, path = '') {
  return new Proxy(root, {
    get(target, key) {
      const value = target[key];
      const name = path ? `${path}.${String(key)}` : String(key);
      if (typeof value === 'function') return (...args) => { calls.push(name); return value.apply(target, args); };
      if (value !== null && typeof value === 'object') return recorded(value, calls, name);
      return value;
    },
  });
}

const hourly = (value, hours = 72) => Array.from({ length: hours }, (_, i) => ({ timeStamp: new Date(NOW.getTime() - (hours - i) * 3600000), average: value, total: value }));

function mockClients() {
  const vmIdle = rid('rg-a', 'Microsoft.Compute', 'virtualMachines', 'idle-vm');
  const vmStopped = rid('rg-a', 'Microsoft.Compute', 'virtualMachines', 'stopped-vm');
  const vmDealloc = rid('rg-a', 'Microsoft.Compute', 'virtualMachines', 'dealloc-vm');
  const vmss = rid('rg-a', 'Microsoft.Compute', 'virtualMachines', 'vmss-member');
  const diskId = rid('rg-a', 'Microsoft.Compute', 'disks', 'orphan-disk');
  const acrId = rid('rg-a', 'Microsoft.ContainerRegistry', 'registries', 'myacr');
  const saId = rid('rg-a', 'Microsoft.Storage', 'storageAccounts', 'mystore');
  const aksId = rid('rg-a', 'Microsoft.ContainerService', 'managedClusters', 'aks1');
  const lawId = rid('rg-a', 'Microsoft.OperationalInsights', 'workspaces', 'law1');
  const aoaiId = rid('rg-ai', 'Microsoft.CognitiveServices', 'accounts', 'aoai1');
  const vmBase = (id, name, extra = {}) => ({
    id, name, location: 'westeurope', tags: { env: 'dev' }, timeCreated: daysAgo(200), hardwareProfile: { vmSize: 'Standard_D8s_v5' },
    storageProfile: { osDisk: { osType: 'Linux', diskSizeGB: 128, managedDisk: { storageAccountType: 'Premium_LRS' } }, dataDisks: [{ diskSizeGB: 512, managedDisk: { storageAccountType: 'Premium_LRS' } }] }, ...extra,
  });
  return {
    compute: {
      disks: { list: () => agen([
        { id: diskId, name: 'orphan-disk', location: 'westeurope', diskSizeGB: 1024, sku: { name: 'Premium_LRS' }, diskState: 'Unattached', lastOwnershipUpdateTime: daysAgo(100), timeCreated: daysAgo(300) },
        { id: rid('rg-a', 'Microsoft.Compute', 'disks', 'in-use'), name: 'in-use', location: 'westeurope', diskSizeGB: 128, sku: { name: 'Premium_LRS' }, managedBy: vmIdle },
      ]) },
      snapshots: { list: () => agen([
        { id: rid('rg-a', 'Microsoft.Compute', 'snapshots', 's1'), name: 's1', location: 'westeurope', diskSizeGB: 256, timeCreated: daysAgo(400), creationData: { sourceResourceId: diskId } },
        { id: rid('rg-a', 'Microsoft.Compute', 'snapshots', 's2'), name: 's2', location: 'westeurope', diskSizeGB: 256, timeCreated: daysAgo(400), creationData: { sourceResourceId: rid('rg-a', 'Microsoft.Compute', 'disks', 'deleted') } },
      ]) },
      virtualMachines: { listAll: () => agen([
        vmBase(vmIdle, 'idle-vm', { instanceView: { statuses: [{ code: 'PowerState/running', time: daysAgo(200) }] } }),
        vmBase(vmStopped, 'stopped-vm', { instanceView: { statuses: [{ code: 'PowerState/stopped', time: daysAgo(21) }] } }),
        vmBase(vmDealloc, 'dealloc-vm', { priority: 'Spot', instanceView: { statuses: [{ code: 'PowerState/deallocated', time: daysAgo(134) }] } }),
        vmBase(vmss, 'vmss-member', { virtualMachineScaleSet: { id: 'x' }, instanceView: { statuses: [{ code: 'PowerState/running' }] } }),
      ]) },
    },
    network: {
      publicIPAddresses: { listAll: () => agen([
        { id: rid('rg-a', 'Microsoft.Network', 'publicIPAddresses', 'free'), name: 'free', location: 'westeurope', sku: { name: 'Standard' }, ipAddress: '203.0.113.9' },
        { id: rid('rg-a', 'Microsoft.Network', 'publicIPAddresses', 'used'), name: 'used', location: 'westeurope', sku: { name: 'Standard' }, ipConfiguration: { id: 'x' } },
      ]) },
      loadBalancers: { listAll: () => agen([{ id: rid('rg-a', 'Microsoft.Network', 'loadBalancers', 'lb1'), name: 'lb1', location: 'westeurope', sku: { name: 'Standard' }, backendAddressPools: [{ backendIPConfigurations: [] }] }]) },
      applicationGateways: { listAll: () => agen([{ id: rid('rg-a', 'Microsoft.Network', 'applicationGateways', 'agw1'), name: 'agw1', location: 'westeurope', backendAddressPools: [{ backendAddresses: [] }] }]) },
    },
    monitor: {
      metrics: { list: async (uri, o) => {
        if (o.metricnames === 'Percentage CPU') return { value: [{ timeseries: [{ data: hourly(2.5) }] }] };
        if (o.metricnames === 'TotalRequests') return { value: [{ timeseries: [{ data: hourly(10) }] }] };
        if (o.metricnames === 'BlobCapacity') return { value: [{ timeseries: [{ data: [{ timeStamp: NOW, average: 5000 * GIB }] }] }] };
        if (o.metricnames === 'node_cpu_usage_percentage') return { value: [{ timeseries: [{ data: hourly(1.2) }] }] };
        if (o.metricnames.startsWith('AzureOpenAIProvisioned')) return { value: [{ timeseries: [{ data: hourly(17) }] }] };
        return { value: [] };
      } },
    },
    acr: {
      registries: {
        list: () => agen([{ id: acrId, name: 'myacr', location: 'westeurope', loginServer: 'myacr.azurecr.io', sku: { name: 'Standard' }, policies: { retentionPolicy: { status: 'disabled' } } }]),
        listUsages: async () => ({ value: [{ name: 'Size', currentValue: 900 * GIB }, { name: 'Webhooks', currentValue: 1 }] }),
      },
    },
    registryData: async () => ({
      listRepositoryNames: () => agen(['app']),
      getRepository: () => ({ listManifestProperties: () => agen(Array.from({ length: 14 }, (_, i) => ({ sizeInBytes: 10 * GIB, tags: i < 2 ? [] : ['t'], lastUpdatedOn: daysAgo(i < 4 ? 5 : 200) }))) }),
    }),
    storage: {
      storageAccounts: { list: () => agen([{ id: saId, name: 'mystore', kind: 'StorageV2', location: 'westeurope', accessTier: 'Hot' }, { id: rid('rg-a', 'Microsoft.Storage', 'storageAccounts', 'files'), name: 'files', kind: 'FileStorage', location: 'westeurope' }]) },
      managementPolicies: { get: async () => { throw Object.assign(new Error('no policy'), { statusCode: 404 }); } },
    },
    aks: {
      managedClusters: { list: () => agen([{ id: aksId, name: 'aks1', location: 'westeurope' }]) },
      agentPools: { list: () => agen([{ name: 'old', vmSize: 'Standard_D16s_v5', count: 3, mode: 'User' }, { name: 'parked', vmSize: 'Standard_D4s_v5', count: 2, mode: 'User', powerState: { code: 'Stopped' } }]) },
    },
    law: { workspaces: { list: () => agen([{ id: lawId, name: 'law1', location: 'westeurope', customerId: 'cust-1', retentionInDays: 365, tags: { env: 'prod' } }]) } },
    logsQuery: { queryWorkspace: async () => ({ tables: [{ rows: Array.from({ length: 30 }, (_, i) => [`2026-11-${i + 1}`, 25]) }] }) },
    cogs: {
      accounts: { list: () => agen([{ id: aoaiId, name: 'aoai1', kind: 'OpenAI', location: 'swedencentral' }, { id: rid('rg-ai', 'Microsoft.CognitiveServices', 'accounts', 'vision'), name: 'vision', kind: 'ComputerVision' }]) },
      deployments: { list: () => agen([
        { id: `${aoaiId}/deployments/chat`, name: 'chat', sku: { name: 'ProvisionedManaged', capacity: 25 }, properties: { model: { name: 'gpt-4o', version: '2024-11-20' } } },
        { id: `${aoaiId}/deployments/embed`, name: 'embed', sku: { name: 'Standard', capacity: 100 }, properties: { model: { name: 'text-embedding-3-large', version: '1' } } },
      ]) },
    },
    reservations: { reservationOrder: { list: () => agen([{ id: 'ro1' }]) } },
  };
}

test('azure collector maps SDK responses to the normalised inventory', async () => {
  const calls = [];
  const inv = await collectAzure({ subscriptionId: SUB, clients: recorded(mockClients(), calls), now: NOW });
  assert.deepEqual(validateInventory(inv), []);
  assert.equal(inv.meta.provider, 'azure');
  assert.equal(inv.meta.synthetic, false);
  assert.deepEqual(inv.meta.skipped, []);
  const by = (name) => inv.resources.find((r) => r.name === name);

  const orphan = by('orphan-disk');
  assert.equal(orphan.props.attached, false);
  assert.equal(orphan.props.unattachedDays, 100);
  assert.equal(by('in-use').props.attached, true);

  assert.equal(by('s1').props.sourceExists, true);
  assert.equal(by('s2').props.sourceExists, false);
  assert.equal(by('s1').props.ageDays, 400);

  const idle = by('idle-vm');
  assert.equal(idle.props.state, 'running');
  assert.equal(idle.props.size, 'Standard_D8s_v5');
  assert.equal(idle.props.dataDiskGb, 512);
  assert.equal(idle.props.pricing, 'on-demand');
  assert.equal(idle.metrics.cpuAvg, 2.5);
  assert.equal(by('stopped-vm').props.state, 'stopped');
  assert.equal(by('stopped-vm').props.stoppedDays, 21);
  assert.equal(by('dealloc-vm').props.state, 'deallocated');
  assert.equal(by('dealloc-vm').props.pricing, 'spot');
  assert.equal(by('vmss-member'), undefined, 'scale-set members are excluded');

  assert.equal(by('free').props.associated, false);
  assert.equal(by('used').props.associated, true);
  assert.equal(by('lb1').props.backendCount, 0);
  assert.equal(by('agw1').props.kind, 'applicationGateway');
  assert.equal(by('agw1').props.requestsPerDay, Math.round((72 * 10) / 30));

  const acr = by('myacr');
  assert.equal(acr.props.totalGb, 900);
  assert.equal(acr.props.untaggedGb, 20);
  assert.equal(acr.props.staleGb, 40); // tagged, beyond the newest 10, older than 90 days: 4 manifests x 10 GB
  assert.equal(acr.props.retentionPolicy, false);

  const store = by('mystore');
  assert.equal(store.props.sizeGb, 5000);
  assert.equal(store.props.hasLifecycle, false);
  assert.equal(by('files'), undefined);

  assert.equal(by('old').type, 'k8s_node_pool');
  assert.equal(by('old').props.nodeCount, 3);
  assert.equal(by('old').metrics.cpuAvg, 1.2);
  assert.equal(by('parked'), undefined, 'stopped pools are skipped');

  const law = by('law1');
  assert.equal(law.props.retentionDays, 365);
  assert.equal(law.props.ingestGbPerDay, 25);

  const chat = by('chat');
  assert.equal(chat.props.billing, 'provisioned');
  assert.equal(chat.props.units, 25);
  assert.equal(chat.props.utilisationP95Pct, 17);
  assert.equal(by('embed').props.billing, 'standard');
  assert.equal(by('vision'), undefined);
  assert.deepEqual(inv.meta.commitments, { reservationCount: 1, savingsPlanCount: null, coveragePct: null });
});

test('azure collector output flows through the rules and finds the planted waste', async () => {
  const inv = await collectAzure({ subscriptionId: SUB, clients: mockClients(), now: NOW });
  const { findings, errors } = runAudit({ inventories: [inv], rules, prices });
  assert.deepEqual(errors, []);
  const ids = new Set(findings.map((f) => f.ruleId));
  for (const expected of ['unattached-disk', 'old-snapshot', 'stopped-compute', 'unused-public-ip', 'idle-load-balancer', 'registry-bloat', 'storage-no-lifecycle', 'orphaned-nodepool', 'log-retention-excess', 'ai-provisioned-underused']) {
    assert.ok(ids.has(expected), `expected a ${expected} finding, got ${[...ids].join(',')}`);
  }
});

test('azure collector only issues read operations', async () => {
  const calls = [];
  await collectAzure({ subscriptionId: SUB, clients: recorded(mockClients(), calls), now: NOW });
  assert.ok(calls.length > 15);
  for (const c of calls) assert.match(c, /\.(list|listAll|get|listUsages|queryWorkspace)$|^registryData$/, `non-read call: ${c}`);
});

test('azure collector records permission failures instead of crashing', async () => {
  const clients = mockClients();
  clients.compute.disks.list = () => { throw new Error('AuthorizationFailed: no permission to list disks'); };
  clients.reservations.reservationOrder.list = () => { throw new Error('403 forbidden'); };
  const inv = await collectAzure({ subscriptionId: SUB, clients, now: NOW });
  assert.equal(inv.meta.commitments, null);
  assert.ok(inv.meta.skipped.some((s) => s.step === 'compute.disks' && /AuthorizationFailed/.test(s.reason)));
  assert.ok(inv.resources.some((r) => r.type === 'vm'), 'other services still collected');
});

test('collector source files contain no write operations', () => {
  const az = readFileSync(new URL('../src/providers/azure.js', import.meta.url), 'utf8');
  assert.doesNotMatch(az, /\.(create|createOrUpdate|delete|update|begin\w*|start|restart|deallocate|powerOff|put|post|patch|resize|attach|detach)\(/);
});
