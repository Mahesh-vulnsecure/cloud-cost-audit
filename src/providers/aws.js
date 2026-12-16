import { summarizeCpu } from '../metrics.js';
import { GIB, DAY_MS, mapLimit, daysBetween, makeRecorder, tagsFromAws, mean } from './common.js';

/**
 * AWS collector. READ-ONLY: it only sends Describe, List and Get commands. See
 * docs/PERMISSIONS.md for the exact IAM policy.
 *
 * `makeClient(service, region)` returns an object with `send(command)`. The
 * default builds real AWS SDK v3 clients; tests pass a mock that inspects
 * `command.constructor.name` and `command.input`.
 */

const PACKAGES = {
  ec2: '@aws-sdk/client-ec2', elbv2: '@aws-sdk/client-elastic-load-balancing-v2', ecr: '@aws-sdk/client-ecr',
  s3: '@aws-sdk/client-s3', cloudwatch: '@aws-sdk/client-cloudwatch', eks: '@aws-sdk/client-eks',
  logs: '@aws-sdk/client-cloudwatch-logs', bedrock: '@aws-sdk/client-bedrock', savingsplans: '@aws-sdk/client-savingsplans',
  ce: '@aws-sdk/client-cost-explorer',
};
const CLIENT_CLASS = {
  ec2: 'EC2Client', elbv2: 'ElasticLoadBalancingV2Client', ecr: 'ECRClient', s3: 'S3Client', cloudwatch: 'CloudWatchClient',
  eks: 'EKSClient', logs: 'CloudWatchLogsClient', bedrock: 'BedrockClient', savingsplans: 'SavingsplansClient', ce: 'CostExplorerClient',
};

/** Load the real SDK module for a service (command classes + client class). */
export async function loadSdk(service) {
  try {
    return await import(PACKAGES[service]);
  } catch {
    throw new Error(`Missing optional dependency ${PACKAGES[service]}. Run "npm install" in the project folder.`);
  }
}

export function defaultMakeClient() {
  const cache = new Map();
  return async (service, region) => {
    const key = `${service}:${region}`;
    if (!cache.has(key)) {
      const sdk = await loadSdk(service);
      cache.set(key, new sdk[CLIENT_CLASS[service]]({ region }));
    }
    return cache.get(key);
  };
}

/** Send a command, following NextToken / Marker pagination, and merge the array field. */
async function paged(client, cmd, input, field, { token = 'NextToken', outToken = token } = {}) {
  const items = [];
  let next;
  do {
    const out = await client.send(new cmd({ ...input, ...(next ? { [token]: next } : {}) }));
    items.push(...(out[field] ?? []));
    next = out[outToken];
  } while (next);
  return items;
}

async function cwStat(cw, cmds, { namespace, metric, dimensions, stat, start, end, period = 86400 }) {
  const out = await cw.send(new cmds.GetMetricStatisticsCommand({
    Namespace: namespace, MetricName: metric, Dimensions: dimensions, StartTime: start, EndTime: end, Period: period, Statistics: [stat],
  }));
  return (out.Datapoints ?? []).sort((a, b) => new Date(a.Timestamp) - new Date(b.Timestamp));
}

export async function collectAws({ accountId = 'unknown', regions = ['us-east-1'], makeClient, now = new Date(), windowDays = 30, log = () => {}, businessHours = {} }) {
  const mk = makeClient ?? defaultMakeClient();
  const { step, skipped } = makeRecorder(log);
  const start = new Date(now.getTime() - windowDays * DAY_MS);
  const resources = [];
  const add = (r) => resources.push({ provider: 'aws', ...r, tags: r.tags ?? {} });
  const sdk = {};
  for (const s of ['ec2', 'elbv2', 'ecr', 's3', 'cloudwatch', 'eks', 'logs', 'bedrock', 'savingsplans', 'ce']) sdk[s] = await loadSdk(s);

  for (const region of regions) {
    const ec2 = await mk('ec2', region);
    const cw = await mk('cloudwatch', region);

    // ---- volumes & snapshots ----
    const volumes = await step(`${region} ec2.DescribeVolumes`, () => paged(ec2, sdk.ec2.DescribeVolumesCommand, {}, 'Volumes'), []);
    const volById = new Map(volumes.map((v) => [v.VolumeId, v]));
    for (const v of volumes) {
      const attached = (v.Attachments ?? []).length > 0;
      add({
        id: v.VolumeId, name: tagsFromAws(v.Tags).Name ?? v.VolumeId, type: 'disk', region, tags: tagsFromAws(v.Tags),
        props: { sizeGb: v.Size, sku: v.VolumeType, attached, unattachedDays: null, ageDays: v.CreateTime ? daysBetween(v.CreateTime, now) : null },
      });
    }
    const snaps = await step(`${region} ec2.DescribeSnapshots`, () => paged(ec2, sdk.ec2.DescribeSnapshotsCommand, { OwnerIds: ['self'] }, 'Snapshots'), []);
    for (const s of snaps) {
      add({
        id: s.SnapshotId, name: tagsFromAws(s.Tags).Name ?? s.SnapshotId, type: 'snapshot', region, tags: tagsFromAws(s.Tags),
        props: { sizeGb: s.VolumeSize, storedGb: null, ageDays: daysBetween(s.StartTime, now), sourceExists: s.VolumeId && s.VolumeId !== 'vol-ffffffff' ? volById.has(s.VolumeId) : null },
      });
    }

    // ---- instances ----
    const reservations = await step(`${region} ec2.DescribeInstances`, () => paged(ec2, sdk.ec2.DescribeInstancesCommand, {}, 'Reservations'), []);
    const instances = reservations.flatMap((r) => r.Instances ?? []).filter((i) => !['terminated', 'shutting-down'].includes(i.State?.Name));
    const nodegroupMetrics = new Map();
    await mapLimit(instances, 6, async (i) => {
      const tags = tagsFromAws(i.Tags);
      const state = i.State?.Name;
      let metrics = null;
      if (state === 'running') {
        const pts = await step(`${region} cloudwatch.CPU ${i.InstanceId}`, async () => {
          const dp = await cwStat(cw, sdk.cloudwatch, { namespace: 'AWS/EC2', metric: 'CPUUtilization', dimensions: [{ Name: 'InstanceId', Value: i.InstanceId }], stat: 'Average', start, end: now, period: 3600 });
          return dp.map((d) => ({ t: d.Timestamp, v: d.Average }));
        }, []);
        metrics = summarizeCpu(pts, businessHours);
      }
      const ngName = tags['eks:nodegroup-name'];
      const ngCluster = tags['eks:cluster-name'] ?? tags['aws:eks:cluster-name'];
      if (ngName && metrics) {
        const key = `${region}|${ngCluster}|${ngName}`;
        nodegroupMetrics.set(key, [...(nodegroupMetrics.get(key) ?? []), metrics]);
      }
      const vols = (i.BlockDeviceMappings ?? []).map((b) => volById.get(b.Ebs?.VolumeId)).filter(Boolean);
      const root = vols.find((v) => v.Attachments?.some((a) => a.Device === i.RootDeviceName)) ?? vols[0];
      const data = vols.filter((v) => v !== root);
      const stoppedAt = /\((\d{4}-\d{2}-\d{2}[^)]*)\)/.exec(i.StateTransitionReason ?? '')?.[1];
      add({
        id: i.InstanceId, name: tags.Name ?? i.InstanceId, type: 'vm', region, tags, metrics,
        props: {
          size: i.InstanceType, state, stoppedDays: state === 'stopped' && stoppedAt ? daysBetween(stoppedAt.replace(' GMT', 'Z').replace(' ', 'T'), now) : null,
          runningDays: state === 'running' && i.LaunchTime ? daysBetween(i.LaunchTime, now) : null, // lower bound: LaunchTime resets on stop/start
          pricing: i.InstanceLifecycle === 'spot' ? 'spot' : 'on-demand', os: i.Platform === 'windows' ? 'windows' : 'linux',
          osDiskGb: root?.Size ?? null, osDiskSku: root?.VolumeType ?? null, dataDiskGb: data.reduce((n, v) => n + v.Size, 0), dataDiskSku: data[0]?.VolumeType ?? null,
          managedBy: ngName ? `eks:${ngName}` : (tags['aws:autoscaling:groupName'] ? `asg:${tags['aws:autoscaling:groupName']}` : null),
          schedule: tags.Schedule ?? tags.schedule ?? null,
        },
      });
    });

    // ---- Elastic IPs ----
    const addrs = await step(`${region} ec2.DescribeAddresses`, async () => (await ec2.send(new sdk.ec2.DescribeAddressesCommand({}))).Addresses ?? [], []);
    for (const a of addrs) add({ id: a.AllocationId ?? a.PublicIp, name: tagsFromAws(a.Tags).Name ?? a.PublicIp, type: 'public_ip', region, tags: tagsFromAws(a.Tags), props: { sku: 'standard', address: a.PublicIp, associated: Boolean(a.AssociationId) } });

    // ---- load balancers ----
    const elb = await mk('elbv2', region);
    const lbs = await step(`${region} elbv2.DescribeLoadBalancers`, () => paged(elb, sdk.elbv2.DescribeLoadBalancersCommand, {}, 'LoadBalancers', { token: 'Marker', outToken: 'NextMarker' }), []);
    await mapLimit(lbs, 4, async (lb) => {
      const kind = lb.Type ?? 'application';
      const tgs = await step(`${region} elbv2.DescribeTargetGroups ${lb.LoadBalancerName}`, async () => (await elb.send(new sdk.elbv2.DescribeTargetGroupsCommand({ LoadBalancerArn: lb.LoadBalancerArn }))).TargetGroups ?? [], []);
      let backendCount = 0;
      for (const tg of tgs) {
        const h = await step(`${region} elbv2.DescribeTargetHealth ${tg.TargetGroupName}`, async () => (await elb.send(new sdk.elbv2.DescribeTargetHealthCommand({ TargetGroupArn: tg.TargetGroupArn }))).TargetHealthDescriptions ?? [], []);
        backendCount += h.length;
      }
      const dim = lb.LoadBalancerArn.split(':loadbalancer/')[1];
      const isNet = kind === 'network';
      const dp = await step(`${region} cloudwatch.requests ${lb.LoadBalancerName}`, () => cwStat(cw, sdk.cloudwatch, {
        namespace: isNet ? 'AWS/NetworkELB' : 'AWS/ApplicationELB', metric: isNet ? 'NewFlowCount' : 'RequestCount',
        dimensions: [{ Name: 'LoadBalancer', Value: dim }], stat: 'Sum', start, end: now,
      }), []);
      add({
        id: lb.LoadBalancerArn, name: lb.LoadBalancerName, type: 'load_balancer', region, props: {
          kind, backendCount, requestsPerDay: dp.length ? Math.round(dp.reduce((n, d) => n + d.Sum, 0) / windowDays) : 0,
          createdDaysAgo: lb.CreatedTime ? daysBetween(lb.CreatedTime, now) : null,
        },
      });
    });

    // ---- ECR (one resource per repository) ----
    const ecr = await mk('ecr', region);
    const repos = await step(`${region} ecr.DescribeRepositories`, () => paged(ecr, sdk.ecr.DescribeRepositoriesCommand, {}, 'repositories'), []);
    await mapLimit(repos, 4, async (repo) => {
      const images = await step(`${region} ecr.DescribeImages ${repo.repositoryName}`, () => paged(ecr, sdk.ecr.DescribeImagesCommand, { repositoryName: repo.repositoryName }, 'imageDetails'), []);
      let hasPolicy = false;
      try { await ecr.send(new sdk.ecr.GetLifecyclePolicyCommand({ repositoryName: repo.repositoryName })); hasPolicy = true; } catch (err) {
        if (err?.name !== 'LifecyclePolicyNotFoundException') skipped.push({ step: `${region} ecr.GetLifecyclePolicy ${repo.repositoryName}`, reason: String(err?.message ?? err).split('\n')[0] });
      }
      let total = 0; let untagged = 0; let stale = 0;
      const sorted = [...images].sort((a, b) => new Date(b.imagePushedAt) - new Date(a.imagePushedAt));
      sorted.forEach((im, idx) => {
        const gb = (im.imageSizeInBytes ?? 0) / GIB;
        total += gb;
        if (!im.imageTags?.length) untagged += gb;
        else if (idx >= 10 && daysBetween(im.imagePushedAt, now) > 90 && (!im.lastRecordedPullTime || daysBetween(im.lastRecordedPullTime, now) > 90)) stale += gb;
      });
      add({ id: repo.repositoryArn, name: repo.repositoryName, type: 'container_registry', region, props: { sku: 'standard', totalGb: Math.round(total), imageCount: images.length, untaggedGb: Math.round(untagged), staleGb: Math.round(stale), retentionPolicy: hasPolicy } });
    });

    // ---- EKS node groups ----
    const eks = await mk('eks', region);
    const clusters = await step(`${region} eks.ListClusters`, () => paged(eks, sdk.eks.ListClustersCommand, {}, 'clusters'), []);
    for (const clusterName of clusters) {
      const names = await step(`${region} eks.ListNodegroups ${clusterName}`, () => paged(eks, sdk.eks.ListNodegroupsCommand, { clusterName }, 'nodegroups'), []);
      for (const nodegroupName of names) {
        const ng = await step(`${region} eks.DescribeNodegroup ${nodegroupName}`, async () => (await eks.send(new sdk.eks.DescribeNodegroupCommand({ clusterName, nodegroupName }))).nodegroup, null);
        if (!ng) continue;
        const ms = nodegroupMetrics.get(`${region}|${clusterName}|${nodegroupName}`) ?? [];
        add({
          id: ng.nodegroupArn, name: nodegroupName, type: 'k8s_node_pool', region, tags: ng.tags,
          metrics: ms.length ? { windowDays, cpuAvg: round1(mean(ms.map((m) => m.cpuAvg))), cpuP95: Math.max(...ms.map((m) => m.cpuP95)), cpuMax: Math.max(...ms.map((m) => m.cpuMax)), offHoursCpuAvg: round1(mean(ms.map((m) => m.offHoursCpuAvg))) } : null,
          props: { clusterName, poolName: nodegroupName, vmSize: ng.instanceTypes?.[0], nodeCount: ng.scalingConfig?.desiredSize ?? 0, mode: 'User', podCount: null, autoscale: (ng.scalingConfig?.maxSize ?? 0) > (ng.scalingConfig?.minSize ?? 0), minCount: ng.scalingConfig?.minSize ?? null },
        });
      }
    }

    // ---- CloudWatch log groups ----
    const logs = await mk('logs', region);
    const groups = await step(`${region} logs.DescribeLogGroups`, () => paged(logs, sdk.logs.DescribeLogGroupsCommand, {}, 'logGroups'), []);
    const big = groups.filter((g) => (g.storedBytes ?? 0) > GIB).sort((a, b) => b.storedBytes - a.storedBytes).slice(0, 100);
    await mapLimit(big, 6, async (g) => {
      const dp = await step(`${region} cloudwatch.IncomingBytes ${g.logGroupName}`, () => cwStat(cw, sdk.cloudwatch, { namespace: 'AWS/Logs', metric: 'IncomingBytes', dimensions: [{ Name: 'LogGroupName', Value: g.logGroupName }], stat: 'Sum', start, end: now }), []);
      const ingest = dp.length ? round1(dp.reduce((n, d) => n + d.Sum, 0) / GIB / windowDays) : null;
      add({ id: g.arn ?? g.logGroupName, name: g.logGroupName, type: 'log_store', region, props: { retentionDays: g.retentionInDays ?? null, ingestGbPerDay: ingest, storedGb: Math.round(g.storedBytes / GIB) } });
    });

    // ---- Bedrock provisioned throughput (utilisation is not exposed by AWS, so it stays unknown) ----
    const bedrock = await mk('bedrock', region);
    const prov = await step(`${region} bedrock.ListProvisionedModelThroughputs`, () => paged(bedrock, sdk.bedrock.ListProvisionedModelThroughputsCommand, {}, 'provisionedModelSummaries', { token: 'nextToken' }), []);
    for (const p of prov) {
      add({ id: p.provisionedModelArn, name: p.provisionedModelName, type: 'ai_deployment', region, props: { billing: 'provisioned', model: p.modelArn, modelId: p.modelArn, units: p.modelUnits ?? p.desiredModelUnits ?? 0, minUnits: 1, commitmentTerm: p.commitmentDuration ?? null, utilisationAvgPct: null, utilisationP95Pct: null } });
    }
  }

  // ---- S3 (global listing, per-bucket region for metrics) ----
  const s3 = await mk('s3', regions[0]);
  const buckets = await step('s3.ListBuckets', async () => (await s3.send(new sdk.s3.ListBucketsCommand({}))).Buckets ?? [], []);
  await mapLimit(buckets, 4, async (b) => {
    const loc = await step(`s3.GetBucketLocation ${b.Name}`, async () => (await s3.send(new sdk.s3.GetBucketLocationCommand({ Bucket: b.Name }))).LocationConstraint, null);
    const region = !loc ? 'us-east-1' : loc === 'EU' ? 'eu-west-1' : loc;
    let hasLifecycle = null;
    try {
      const lc = await s3.send(new sdk.s3.GetBucketLifecycleConfigurationCommand({ Bucket: b.Name }));
      hasLifecycle = (lc.Rules ?? []).length > 0;
    } catch (err) {
      if (err?.name === 'NoSuchLifecycleConfiguration') hasLifecycle = false;
      else skipped.push({ step: `s3.GetBucketLifecycleConfiguration ${b.Name}`, reason: String(err?.message ?? err).split('\n')[0] });
    }
    const cwr = await mk('cloudwatch', region);
    const dp = await step(`cloudwatch.BucketSizeBytes ${b.Name}`, () => cwStat(cwr, sdk.cloudwatch, { namespace: 'AWS/S3', metric: 'BucketSizeBytes', dimensions: [{ Name: 'BucketName', Value: b.Name }, { Name: 'StorageType', Value: 'StandardStorage' }], stat: 'Average', start: new Date(now.getTime() - 3 * DAY_MS), end: now }), []);
    const bytes = dp.length ? dp[dp.length - 1].Average : null;
    add({ id: `arn:aws:s3:::${b.Name}`, name: b.Name, type: 'object_store', region, props: { sizeGb: bytes != null ? Math.round(bytes / GIB) : null, tier: 'standard', hasLifecycle, coldFraction: null } });
  });

  // ---- commitments ----
  const sp = await step('savingsplans.DescribeSavingsPlans', async () => (await (await mk('savingsplans', 'us-east-1')).send(new sdk.savingsplans.DescribeSavingsPlansCommand({ states: ['active'] }))).savingsPlans ?? [], null);
  const ri = await step('ec2.DescribeReservedInstances', async () => (await (await mk('ec2', regions[0])).send(new sdk.ec2.DescribeReservedInstancesCommand({ Filters: [{ Name: 'state', Values: ['active'] }] }))).ReservedInstances ?? [], null);
  const coverage = await step('ce.GetSavingsPlansCoverage', async () => {
    const ce = await mk('ce', 'us-east-1');
    const day = (d) => d.toISOString().slice(0, 10);
    const out = await ce.send(new sdk.ce.GetSavingsPlansCoverageCommand({ TimePeriod: { Start: day(start), End: day(now) }, Granularity: 'MONTHLY' }));
    const pct = Number(out.SavingsPlansCoverages?.at(-1)?.Coverage?.CoveragePercentage);
    return Number.isFinite(pct) ? Math.round(pct) : null;
  }, null);

  return {
    meta: {
      provider: 'aws', account: accountId, label: `AWS account ${accountId}`, synthetic: false, collectedAt: now.toISOString(), windowDays, source: 'aws-sdk', regions,
      commitments: sp == null && ri == null ? null : { reservationCount: ri?.length ?? null, savingsPlanCount: sp?.length ?? null, coveragePct: coverage },
      skipped,
    },
    resources,
  };
}

const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

