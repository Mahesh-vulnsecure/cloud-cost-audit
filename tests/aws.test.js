import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectAws } from '../src/providers/aws.js';
import { validateInventory } from '../src/model.js';
import { runAudit } from '../src/engine.js';
import { rules } from '../src/rules/index.js';
import { prices } from './helpers.js';

const GIB = 1024 ** 3;
const NOW = new Date('2026-12-01T00:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000);
const hourly = (v, hours = 72) => Array.from({ length: hours }, (_, i) => ({ Timestamp: new Date(NOW.getTime() - (hours - i) * 3600000), Average: v, Sum: v }));
const err = (name) => Object.assign(new Error(name), { name });

function mockTransport(sent, overrides = {}) {
  const handlers = {
    DescribeVolumesCommand: () => ({ Volumes: [
      { VolumeId: 'vol-orphan', Size: 500, VolumeType: 'gp3', Attachments: [], CreateTime: daysAgo(300), Tags: [{ Key: 'Name', Value: 'orphan' }] },
      { VolumeId: 'vol-root', Size: 100, VolumeType: 'gp3', Attachments: [{ Device: '/dev/xvda', InstanceId: 'i-run' }], CreateTime: daysAgo(300) },
      { VolumeId: 'vol-stopped', Size: 300, VolumeType: 'gp2', Attachments: [{ Device: '/dev/xvda', InstanceId: 'i-stop' }], CreateTime: daysAgo(300) },
      { VolumeId: 'vol-data', Size: 400, VolumeType: 'gp2', Attachments: [{ Device: '/dev/sdf', InstanceId: 'i-run' }], CreateTime: daysAgo(300) },
    ] }),
    DescribeSnapshotsCommand: (i) => (i.NextToken
      ? { Snapshots: [{ SnapshotId: 'snap-2', VolumeId: 'vol-orphan', VolumeSize: 500, StartTime: daysAgo(10) }] }
      : { Snapshots: [{ SnapshotId: 'snap-1', VolumeId: 'vol-gone', VolumeSize: 200, StartTime: daysAgo(400) }], NextToken: 'page2' }),
    DescribeInstancesCommand: () => ({ Reservations: [{ Instances: [
      { InstanceId: 'i-run', InstanceType: 'm5.2xlarge', State: { Name: 'running' }, LaunchTime: daysAgo(150), RootDeviceName: '/dev/xvda', BlockDeviceMappings: [{ Ebs: { VolumeId: 'vol-root' } }, { Ebs: { VolumeId: 'vol-data' } }], Tags: [{ Key: 'Name', Value: 'worker' }, { Key: 'env', Value: 'dev' }] },
      { InstanceId: 'i-stop', InstanceType: 'm5.xlarge', State: { Name: 'stopped' }, StateTransitionReason: 'User initiated (2026-09-01 10:00:00 GMT)', RootDeviceName: '/dev/xvda', BlockDeviceMappings: [{ Ebs: { VolumeId: 'vol-stopped' } }], Tags: [] },
      { InstanceId: 'i-node', InstanceType: 'm5.large', State: { Name: 'running' }, LaunchTime: daysAgo(90), BlockDeviceMappings: [], Tags: [{ Key: 'eks:nodegroup-name', Value: 'ng1' }, { Key: 'eks:cluster-name', Value: 'c1' }] },
      { InstanceId: 'i-dead', InstanceType: 'm5.large', State: { Name: 'terminated' }, Tags: [] },
    ] }] }),
    DescribeAddressesCommand: () => ({ Addresses: [{ AllocationId: 'eipalloc-free', PublicIp: '198.51.100.1' }, { AllocationId: 'eipalloc-used', PublicIp: '198.51.100.2', AssociationId: 'eipassoc-1' }] }),
    DescribeReservedInstancesCommand: () => ({ ReservedInstances: [] }),
    DescribeLoadBalancersCommand: () => ({ LoadBalancers: [{ LoadBalancerArn: 'arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/my-alb/abc123', LoadBalancerName: 'my-alb', Type: 'application', CreatedTime: daysAgo(200) }] }),
    DescribeTargetGroupsCommand: () => ({ TargetGroups: [{ TargetGroupArn: 'arn:tg', TargetGroupName: 'tg' }] }),
    DescribeTargetHealthCommand: () => ({ TargetHealthDescriptions: [] }),
    DescribeRepositoriesCommand: () => ({ repositories: [{ repositoryName: 'app', repositoryArn: 'arn:aws:ecr:eu-west-1:123456789012:repository/app' }] }),
    DescribeImagesCommand: () => ({ imageDetails: Array.from({ length: 14 }, (_, i) => ({ imageSizeInBytes: 10 * GIB, imageTags: i < 2 ? undefined : ['t'], imagePushedAt: daysAgo(i + (i >= 10 ? 200 : 1)) })) }),
    GetLifecyclePolicyCommand: () => { throw err('LifecyclePolicyNotFoundException'); },
    ListClustersCommand: () => ({ clusters: ['c1'] }),
    ListNodegroupsCommand: () => ({ nodegroups: ['ng1'] }),
    DescribeNodegroupCommand: () => ({ nodegroup: { nodegroupArn: 'arn:ng1', instanceTypes: ['m5.large'], scalingConfig: { minSize: 0, maxSize: 3, desiredSize: 2 } } }),
    DescribeLogGroupsCommand: () => ({ logGroups: [{ logGroupName: '/big', arn: 'arn:lg', storedBytes: 5000 * GIB }, { logGroupName: '/small', storedBytes: 100 }] }),
    ListProvisionedModelThroughputsCommand: () => ({ provisionedModelSummaries: [{ provisionedModelName: 'pm', provisionedModelArn: 'arn:pm', modelArn: 'arn:model', modelUnits: 2 }] }),
    ListBucketsCommand: () => ({ Buckets: [{ Name: 'data-bucket' }] }),
    GetBucketLocationCommand: () => ({ LocationConstraint: 'eu-west-1' }),
    GetBucketLifecycleConfigurationCommand: () => { throw err('NoSuchLifecycleConfiguration'); },
    DescribeSavingsPlansCommand: () => ({ savingsPlans: [] }),
    GetSavingsPlansCoverageCommand: () => ({ SavingsPlansCoverages: [{ Coverage: { CoveragePercentage: '12.5' } }] }),
    GetMetricStatisticsCommand: (i) => {
      if (i.Namespace === 'AWS/EC2') return { Datapoints: hourly(3) };
      if (i.Namespace === 'AWS/ApplicationELB') return { Datapoints: [{ Timestamp: NOW, Sum: 30 }] };
      if (i.Namespace === 'AWS/S3') return { Datapoints: [{ Timestamp: NOW, Average: 3000 * GIB }] };
      if (i.Namespace === 'AWS/Logs') return { Datapoints: [{ Timestamp: NOW, Sum: 30 * 40 * GIB }] };
      return { Datapoints: [] };
    },
    ...overrides,
  };
  return async (service, region) => ({
    send: async (command) => {
      const name = command.constructor.name;
      sent.push(name);
      const h = handlers[name];
      if (!h) throw new Error(`unmocked command ${name} (${service}/${region})`);
      return h(command.input ?? {});
    },
  });
}

test('aws collector maps SDK responses to the normalised inventory', async () => {
  const sent = [];
  const inv = await collectAws({ accountId: '123456789012', regions: ['eu-west-1'], makeClient: mockTransport(sent), now: NOW });
  assert.deepEqual(validateInventory(inv), []);
  assert.equal(inv.meta.provider, 'aws');
  assert.deepEqual(inv.meta.skipped, []);
  const by = (id) => inv.resources.find((r) => r.id === id || r.name === id);

  assert.equal(by('vol-orphan').props.attached, false);
  assert.equal(by('vol-root').props.attached, true);
  assert.equal(by('snap-1').props.sourceExists, false);
  assert.equal(by('snap-2').props.sourceExists, true, 'pagination follows NextToken');
  assert.equal(by('snap-1').props.ageDays, 400);

  const worker = by('i-run');
  assert.equal(worker.name, 'worker');
  assert.equal(worker.props.osDiskGb, 100);
  assert.equal(worker.props.dataDiskGb, 400);
  assert.equal(worker.props.dataDiskSku, 'gp2');
  assert.equal(worker.metrics.cpuAvg, 3);
  assert.equal(by('i-stop').props.state, 'stopped');
  assert.equal(by('i-stop').props.stoppedDays, 90);
  assert.equal(by('i-dead'), undefined, 'terminated instances are ignored');
  assert.equal(by('i-node').props.managedBy, 'eks:ng1');

  assert.equal(by('eipalloc-free').props.associated, false);
  assert.equal(by('eipalloc-used').props.associated, true);
  const lb = by('my-alb');
  assert.equal(lb.props.backendCount, 0);
  assert.equal(lb.props.requestsPerDay, 1);

  const repo = by('app');
  assert.equal(repo.props.untaggedGb, 20);
  assert.equal(repo.props.staleGb, 40);
  assert.equal(repo.props.retentionPolicy, false);

  const ng = by('ng1');
  assert.equal(ng.props.nodeCount, 2);
  assert.equal(ng.props.vmSize, 'm5.large');
  assert.equal(ng.metrics.cpuAvg, 3, 'node group CPU is derived from its member instances');

  const lg = by('/big');
  assert.equal(lg.props.retentionDays, null);
  assert.equal(lg.props.storedGb, 5000);
  assert.equal(lg.props.ingestGbPerDay, 40);
  assert.equal(by('/small'), undefined, 'tiny log groups are not measured');

  const bucket = by('data-bucket');
  assert.equal(bucket.props.sizeGb, 3000);
  assert.equal(bucket.props.hasLifecycle, false);
  assert.equal(bucket.region, 'eu-west-1');

  assert.equal(by('pm').props.units, 2);
  assert.equal(by('pm').props.utilisationP95Pct, null, 'Bedrock does not expose utilisation');
  assert.deepEqual(inv.meta.commitments, { reservationCount: 0, savingsPlanCount: 0, coveragePct: 13 });
});

test('aws collector output flows through the rules and finds the planted waste', async () => {
  const inv = await collectAws({ accountId: '123456789012', regions: ['eu-west-1'], makeClient: mockTransport([]), now: NOW });
  const { findings, errors } = runAudit({ inventories: [inv], rules, prices });
  assert.deepEqual(errors, []);
  const ids = new Set(findings.map((f) => f.ruleId));
  for (const expected of ['unattached-disk', 'old-snapshot', 'stopped-compute', 'unused-public-ip', 'idle-load-balancer', 'registry-bloat', 'storage-no-lifecycle', 'log-retention-excess', 'orphaned-nodepool']) {
    assert.ok(ids.has(expected), `expected a ${expected} finding, got ${[...ids].join(',')}`);
  }
  assert.ok(!findings.some((f) => f.resource.name === 'i-node'), 'EKS node instances are handled by the node-pool rule only');
});

test('aws collector only sends Describe, List and Get commands', async () => {
  const sent = [];
  await collectAws({ accountId: 'x', regions: ['eu-west-1'], makeClient: mockTransport(sent), now: NOW });
  assert.ok(sent.length > 20);
  for (const name of sent) assert.match(name, /^(Describe|List|Get)[A-Za-z]+Command$/, `non-read command ${name}`);
});

test('aws collector records access-denied steps instead of crashing', async () => {
  const sent = [];
  const makeClient = mockTransport(sent, {
    DescribeVolumesCommand: () => { throw err('UnauthorizedOperation'); },
    GetSavingsPlansCoverageCommand: () => { throw err('AccessDeniedException'); },
    DescribeSavingsPlansCommand: () => { throw err('AccessDeniedException'); },
    DescribeReservedInstancesCommand: () => { throw err('UnauthorizedOperation'); },
  });
  const inv = await collectAws({ accountId: 'x', regions: ['eu-west-1'], makeClient, now: NOW });
  assert.ok(inv.meta.skipped.some((s) => /DescribeVolumes/.test(s.step) && /UnauthorizedOperation/.test(s.reason)));
  assert.equal(inv.meta.commitments, null);
  assert.ok(inv.resources.some((r) => r.type === 'vm'), 'other services still collected');
});

test('collector source only constructs read-only AWS commands', () => {
  const src = readFileSync(new URL('../src/providers/aws.js', import.meta.url), 'utf8');
  const used = [...src.matchAll(/sdk\.\w+\.(\w+Command)/g)].map((m) => m[1]);
  assert.ok(used.length >= 20);
  for (const name of used) assert.match(name, /^(Describe|List|Get)/, name);
});
