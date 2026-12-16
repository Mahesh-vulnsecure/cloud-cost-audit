import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rules } from '../src/rules/index.js';
import { ctx, res, vm, metrics, assertFindingShape } from './helpers.js';

const rule = (id) => rules.find((r) => r.id === id);
const run = (id, c) => rule(id).evaluate(c);
const near = (a, b, eps = 0.011) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('there are at least 12 rules and every rule follows the interface', () => {
  assert.ok(rules.length >= 12);
  const ids = new Set();
  for (const r of rules) {
    assert.ok(r.id && r.title && r.category && r.description, r.id);
    assert.ok(Array.isArray(r.providers) && r.providers.length > 0, r.id);
    assert.equal(typeof r.evaluate, 'function');
    assert.ok(!ids.has(r.id), `duplicate rule id ${r.id}`);
    ids.add(r.id);
  }
});

// ---------------------------------------------------------------- unattached-disk
test('unattached-disk: azure flags detached premium disk, skips attached and recent', () => {
  const big = res('azure', 'disk', { props: { sizeGb: 1024, sku: 'Premium_LRS', attached: false, unattachedDays: 100 } });
  const attached = res('azure', 'disk', { props: { sizeGb: 1024, sku: 'Premium_LRS', attached: true } });
  const recent = res('azure', 'disk', { props: { sizeGb: 1024, sku: 'Premium_LRS', attached: false, unattachedDays: 2 } });
  const [f] = run('unattached-disk', ctx('azure', [big, attached, recent]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 135.17);
  assert.match(f.fix.commands.join('\n'), /az snapshot create/);
  assert.match(f.fix.commands.join('\n'), /az disk delete/);
  assert.match(f.resource.name, /^1 unattached/);
});
test('unattached-disk: aws volumes with unknown detach date are flagged; none -> no finding', () => {
  const v = res('aws', 'disk', { props: { sizeGb: 500, sku: 'gp3', attached: false, unattachedDays: null } });
  const [f] = run('unattached-disk', ctx('aws', [v]));
  near(f.monthlySaving, 40);
  assert.match(f.fix.commands[0], /aws ec2 create-snapshot/);
  assert.deepEqual(run('unattached-disk', ctx('aws', [])), []);
});

// ---------------------------------------------------------------- old-snapshot
test('old-snapshot: uses stored size, respects keep tags and age threshold', () => {
  const mk = (ageDays, extra = {}) => res('aws', 'snapshot', { props: { sizeGb: 200, storedGb: 100, ageDays, sourceExists: true }, ...extra });
  const [f] = run('old-snapshot', ctx('aws', [mk(200), mk(300), mk(400, { tags: { keep: 'true' } }), mk(30)]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 200 * 0.05); // two snapshots x 100 GB x $0.05
  assert.equal(f.risk, 'low');
});
test('old-snapshot: orphaned source raises risk; estimates 50% when stored size unknown', () => {
  const s = res('azure', 'snapshot', { props: { sizeGb: 400, ageDays: 500, sourceExists: false } });
  const [f] = run('old-snapshot', ctx('azure', [s]));
  assert.equal(f.risk, 'medium');
  near(f.monthlySaving, 200 * 0.05);
  assert.match(f.fix.commands.join(' '), /az snapshot/);
});
test('old-snapshot: custom retention option', () => {
  const s = res('aws', 'snapshot', { props: { sizeGb: 100, ageDays: 40, sourceExists: true } });
  assert.equal(run('old-snapshot', ctx('aws', [s])).length, 0);
  assert.equal(run('old-snapshot', ctx('aws', [s], {}, { snapshotMaxAgeDays: 30 })).length, 1);
});

// ---------------------------------------------------------------- stopped-compute
test('stopped-compute: azure OS-stopped VM still bills compute', () => {
  const v = vm('azure', { props: { state: 'stopped', stoppedDays: 21 } });
  const [f] = run('stopped-compute', ctx('azure', [v]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 280.32);
  assert.match(f.fix.commands[0], /az vm deallocate/);
});
test('stopped-compute: long-stopped VM is priced on its disks; short-stopped aws VM is not flagged', () => {
  const old = vm('aws', { props: { state: 'stopped', stoppedDays: 100, osDiskGb: 100, osDiskSku: 'gp3', dataDiskGb: 500, dataDiskSku: 'gp2' } });
  const fresh = vm('aws', { props: { state: 'stopped', stoppedDays: 5 } });
  const out = run('stopped-compute', ctx('aws', [old, fresh]));
  assert.equal(out.length, 1);
  near(out[0].monthlySaving, 100 * 0.08 + 500 * 0.1);
  assert.match(out[0].fix.commands.join(' '), /create-image/);
});
test('stopped-compute: azure deallocated VM is not billed for compute', () => {
  const d = vm('azure', { props: { state: 'deallocated', stoppedDays: 3 } });
  assert.equal(run('stopped-compute', ctx('azure', [d])).length, 0);
});

// ---------------------------------------------------------------- idle-compute
test('idle-compute: flags idle VM at full compute price', () => {
  const v = vm('aws', { metrics: metrics(0.5, 1.9, 7) });
  const [f] = run('idle-compute', ctx('aws', [v]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 0.384 * 730);
  assert.match(f.fix.commands[0], /stop-instances/);
});
test('idle-compute: ignores busy, spiky, short-window, managed and stopped VMs', () => {
  const busy = vm('aws', { metrics: metrics(6, 30, 90) });
  const spiky = vm('aws', { metrics: metrics(1, 2, 60) });
  const short = vm('aws', { metrics: metrics(0.5, 1, 3, 0.5, 7) });
  const managed = vm('aws', { metrics: metrics(0.5, 1, 3), props: { managedBy: 'asg:x' } });
  const stopped = vm('aws', { metrics: metrics(0.5, 1, 3), props: { state: 'stopped' } });
  assert.equal(run('idle-compute', ctx('aws', [busy, spiky, short, managed, stopped])).length, 0);
});

// ---------------------------------------------------------------- oversized-compute
test('oversized-compute: halves vCPU within the same family and prices the difference', () => {
  const v = vm('azure', { metrics: metrics(10, 25, 50) });
  const [f] = run('oversized-compute', ctx('azure', [v]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, (0.384 - 0.192) * 730);
  assert.match(f.fix.commands[0], /az vm resize .* --size Standard_D4s_v5/);
  assert.equal(f.effort, 'medium');
});
test('oversized-compute: bursty p95, busy average, idle, unknown size and smallest size are not flagged', () => {
  const bursty = vm('aws', { metrics: metrics(6, 71, 96) });
  const busy = vm('aws', { metrics: metrics(40, 60, 80) });
  const idle = vm('aws', { metrics: metrics(0.5, 1, 3) });
  const unknown = vm('aws', { props: { size: 'x9.weird' }, metrics: metrics(10, 20, 40) });
  const smallest = vm('aws', { props: { size: 't3.medium' }, metrics: metrics(10, 20, 40) });
  assert.equal(run('oversized-compute', ctx('aws', [bursty, busy, idle, unknown, smallest])).length, 0);
});
test('oversized-compute: aws fix stops, modifies, starts', () => {
  const [f] = run('oversized-compute', ctx('aws', [vm('aws', { metrics: metrics(10, 25, 50) })]));
  assert.equal(f.fix.commands.length, 3);
  assert.match(f.fix.commands[1], /modify-instance-attribute/);
  assert.match(f.fix.commands[1], /m5\.xlarge/);
});

// ---------------------------------------------------------------- unused-public-ip
test('unused-public-ip: counts only unassociated addresses', () => {
  const a = res('azure', 'public_ip', { props: { associated: false, address: '203.0.113.1' } });
  const b = res('azure', 'public_ip', { props: { associated: false } });
  const c = res('azure', 'public_ip', { props: { associated: true } });
  const [f] = run('unused-public-ip', ctx('azure', [a, b, c]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 2 * 3.65);
  assert.match(f.fix.commands[0], /az network public-ip delete/);
  const [g] = run('unused-public-ip', ctx('aws', [res('aws', 'public_ip', { props: { associated: false } })]));
  assert.match(g.fix.commands[0], /release-address/);
});

// ---------------------------------------------------------------- idle-load-balancer
test('idle-load-balancer: empty and near-idle balancers priced by kind', () => {
  const empty = res('azure', 'load_balancer', { props: { kind: 'applicationGateway', backendCount: 0, requestsPerDay: 0 } });
  const quiet = res('aws', 'load_balancer', { props: { kind: 'application', backendCount: 2, requestsPerDay: 12 } });
  const busy = res('aws', 'load_balancer', { props: { kind: 'application', backendCount: 2, requestsPerDay: 100000 } });
  const [f] = run('idle-load-balancer', ctx('azure', [empty]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 146);
  assert.equal(f.risk, 'low');
  const out = run('idle-load-balancer', ctx('aws', [quiet, busy]));
  assert.equal(out.length, 1);
  near(out[0].monthlySaving, 16.43);
  assert.equal(out[0].risk, 'medium');
  assert.match(out[0].fix.commands[0], /delete-load-balancer/);
});
test('idle-load-balancer: free basic LB is ignored', () => {
  const b = res('azure', 'load_balancer', { props: { kind: 'basic', backendCount: 0, requestsPerDay: 0 } });
  assert.equal(run('idle-load-balancer', ctx('azure', [b])).length, 0);
});

// ---------------------------------------------------------------- registry-bloat
test('registry-bloat: saving excludes the tier-included storage', () => {
  const r = res('azure', 'container_registry', { props: { sku: 'Standard', totalGb: 1850, imageCount: 100, untaggedGb: 760, staleGb: 420, retentionPolicy: false } });
  const [f] = run('registry-bloat', ctx('azure', [r]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 118); // (1750 - 570) GB x $0.10
  assert.match(f.fix.commands.join(' '), /acr purge/);
});
test('registry-bloat: respects retention policy, small waste and unknown size', () => {
  const withPolicy = res('aws', 'container_registry', { props: { sku: 'standard', totalGb: 900, untaggedGb: 500, staleGb: 0, retentionPolicy: true } });
  const tiny = res('aws', 'container_registry', { props: { sku: 'standard', totalGb: 900, untaggedGb: 1, staleGb: 2, retentionPolicy: false } });
  const unknown = res('aws', 'container_registry', { props: { sku: 'standard', totalGb: null, untaggedGb: 50, staleGb: 0, retentionPolicy: false } });
  assert.equal(run('registry-bloat', ctx('aws', [withPolicy, tiny, unknown])).length, 0);
  const aws = res('aws', 'container_registry', { props: { sku: 'standard', totalGb: 900, untaggedGb: 610, staleGb: 150, retentionPolicy: false } });
  const [f] = run('registry-bloat', ctx('aws', [aws]));
  near(f.monthlySaving, 76);
  assert.match(f.fix.commands[0], /put-lifecycle-policy/);
  JSON.parse(/--lifecycle-policy-text '(.*)'/.exec(f.fix.commands[0])[1]); // policy is valid JSON
});

// ---------------------------------------------------------------- storage-no-lifecycle
test('storage-no-lifecycle: uses measured cold fraction, else the stated assumption', () => {
  const known = res('azure', 'object_store', { props: { sizeGb: 61000, tier: 'hot', hasLifecycle: false, coldFraction: 0.78 } });
  const [f] = run('storage-no-lifecycle', ctx('azure', [known]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 61000 * 0.78 * (0.0208 - 0.0152));
  const unknown = res('aws', 'object_store', { props: { sizeGb: 10000, tier: 'standard', hasLifecycle: false, coldFraction: null } });
  const [g] = run('storage-no-lifecycle', ctx('aws', [unknown]));
  near(g.monthlySaving, 10000 * 0.4 * (0.023 - 0.0125));
  assert.match(g.assumption, /assum/i);
});
test('storage-no-lifecycle: skips existing policy, unknown policy, small and already-cool stores', () => {
  const has = res('aws', 'object_store', { props: { sizeGb: 10000, tier: 'standard', hasLifecycle: true } });
  const unknownPolicy = res('aws', 'object_store', { props: { sizeGb: 10000, tier: 'standard', hasLifecycle: null } });
  const small = res('aws', 'object_store', { props: { sizeGb: 10, tier: 'standard', hasLifecycle: false } });
  const cool = res('azure', 'object_store', { props: { sizeGb: 10000, tier: 'cool', hasLifecycle: false } });
  assert.equal(run('storage-no-lifecycle', ctx('aws', [has, unknownPolicy, small])).length, 0);
  assert.equal(run('storage-no-lifecycle', ctx('azure', [cool])).length, 0);
});

// ---------------------------------------------------------------- missing-commitment
test('missing-commitment: sized at the coverage target times the plan discount', () => {
  const mk = () => vm('azure', { props: { size: 'Standard_D4s_v5', runningDays: 300 }, tags: { env: 'prod' } });
  const [f] = run('missing-commitment', ctx('azure', [mk(), mk()], { commitments: { reservationCount: 0, savingsPlanCount: 0, coveragePct: 0 } }));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 2 * 0.192 * 730 * 0.7 * 0.2);
  assert.match(f.fix.commands[0], /az advisor/);
});
test('missing-commitment: skips covered accounts, spot, non-prod, young and single VMs', () => {
  const steady = () => vm('aws', { props: { runningDays: 300 }, tags: { env: 'prod' } });
  assert.equal(run('missing-commitment', ctx('aws', [steady(), steady()], { commitments: { coveragePct: 75 } })).length, 0);
  const spot = vm('aws', { props: { pricing: 'spot', runningDays: 300 } });
  const dev = vm('aws', { props: { runningDays: 300 }, tags: { env: 'dev' } });
  const young = vm('aws', { props: { runningDays: 10 } });
  assert.equal(run('missing-commitment', ctx('aws', [steady(), spot, dev, young])).length, 0);
});
test('missing-commitment: unreadable commitments are disclosed in the evidence', () => {
  const [f] = run('missing-commitment', ctx('aws', [vm('aws'), vm('aws')], { commitments: null }));
  assert.match(f.evidence.join(' '), /could not be read/);
  assert.match(f.fix.commands[0], /get-savings-plans-purchase-recommendation/);
});

// ---------------------------------------------------------------- nonprod-out-of-hours
test('nonprod-out-of-hours: 60 business hours a week leaves 64% of compute saveable', () => {
  const mk = (over = {}) => vm('azure', { tags: { env: 'dev' }, props: { size: 'Standard_D4s_v5' }, metrics: metrics(11, 38, 70, 1.4), ...over });
  const [f] = run('nonprod-out-of-hours', ctx('azure', [mk(), mk()]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 2 * 0.192 * 730 * (1 - 60 / 168));
  assert.match(f.fix.commands[0], /az vm auto-shutdown/);
});
test('nonprod-out-of-hours: skips prod, scheduled, busy-at-night and spot VMs', () => {
  const dev = { tags: { env: 'dev' } };
  const prod = vm('aws', { tags: { env: 'prod' }, metrics: metrics(5, 10, 20, 1) });
  const scheduled = vm('aws', { ...dev, props: { schedule: 'office-hours' }, metrics: metrics(5, 10, 20, 1) });
  const night = vm('aws', { ...dev, metrics: metrics(30, 50, 80, 25) });
  const spot = vm('aws', { ...dev, props: { pricing: 'spot' }, metrics: metrics(5, 10, 20, 1) });
  assert.equal(run('nonprod-out-of-hours', ctx('aws', [prod, scheduled, night, spot])).length, 0);
  const ok = vm('aws', { ...dev, metrics: metrics(9, 30, 60, 1) });
  const [f] = run('nonprod-out-of-hours', ctx('aws', [ok]));
  assert.match(f.fix.commands[0], /create-tags/);
});

// ---------------------------------------------------------------- orphaned-nodepool
test('orphaned-nodepool: zero pods on a user pool is priced as nodes x VM price', () => {
  const p = res('azure', 'k8s_node_pool', { props: { clusterName: 'aks1', poolName: 'gpuold', vmSize: 'Standard_D16s_v5', nodeCount: 3, mode: 'User', podCount: 0 } });
  const [f] = run('orphaned-nodepool', ctx('azure', [p]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 3 * 0.768 * 730);
  assert.match(f.fix.commands.join(' '), /az aks nodepool scale/);
});
test('orphaned-nodepool: unknown pod count needs near-zero CPU; system, busy and empty pools are skipped', () => {
  const base = { clusterName: 'c', poolName: 'p', vmSize: 'm5.xlarge', nodeCount: 2, mode: 'User' };
  const lowCpu = res('aws', 'k8s_node_pool', { props: { ...base, podCount: null }, metrics: metrics(1, 2, 5) });
  const noInfo = res('aws', 'k8s_node_pool', { props: { ...base, podCount: null } });
  const system = res('aws', 'k8s_node_pool', { props: { ...base, mode: 'System', podCount: 0 } });
  const busy = res('aws', 'k8s_node_pool', { props: { ...base, podCount: 30 } });
  const empty = res('aws', 'k8s_node_pool', { props: { ...base, nodeCount: 0, podCount: 0 } });
  const out = run('orphaned-nodepool', ctx('aws', [lowCpu, noInfo, system, busy, empty]));
  assert.equal(out.length, 1);
  assert.match(out[0].assumption, /inferred from CPU/);
  assert.match(out[0].fix.commands.join(' '), /update-nodegroup-config/);
});

// ---------------------------------------------------------------- log-retention-excess
test('log-retention-excess: azure bills only retention beyond the free 31 days', () => {
  const w = res('azure', 'log_store', { tags: { env: 'prod' }, props: { retentionDays: 365, ingestGbPerDay: 25, storedGb: 9125 } });
  const [f] = run('log-retention-excess', ctx('azure', [w]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 687.5);
  assert.match(f.fix.commands[0], /--retention-time 90/);
});
test('log-retention-excess: aws never-expire group, non-prod target, and compliant groups', () => {
  const never = res('aws', 'log_store', { tags: { env: 'prod' }, props: { retentionDays: null, ingestGbPerDay: 40, storedGb: 22000 } });
  const [f] = run('log-retention-excess', ctx('aws', [never]));
  near(f.monthlySaving, (22000 - 40 * 90) * 0.03);
  assert.match(f.fix.commands[0], /put-retention-policy .* --retention-in-days 90/);
  const dev = res('aws', 'log_store', { tags: { env: 'dev' }, props: { retentionDays: 365, ingestGbPerDay: 6, storedGb: 2100 } });
  const [g] = run('log-retention-excess', ctx('aws', [dev]));
  assert.match(g.fix.commands[0], /--retention-in-days 30/);
  const ok = res('aws', 'log_store', { tags: { env: 'prod' }, props: { retentionDays: 90, ingestGbPerDay: 3, storedGb: 270 } });
  assert.equal(run('log-retention-excess', ctx('aws', [ok])).length, 0);
});
test('log-retention-excess: unknown ingest volume produces no finding rather than NaN', () => {
  const w = res('azure', 'log_store', { props: { retentionDays: 730, ingestGbPerDay: null, storedGb: null } });
  assert.equal(run('log-retention-excess', ctx('azure', [w])).length, 0);
});

// ---------------------------------------------------------------- ai-provisioned-underused
test('ai-provisioned-underused: shrinks to p95 at 70% target but not below the minimum', () => {
  const d = res('azure', 'ai_deployment', { props: { billing: 'provisioned', model: 'gpt-4o', modelName: 'gpt-4o', modelVersion: 'v', accountName: 'acct', units: 25, minUnits: 15, utilisationAvgPct: 8, utilisationP95Pct: 17 } });
  const [f] = run('ai-provisioned-underused', ctx('azure', [d]));
  assertFindingShape(f, assert);
  near(f.monthlySaving, 10 * 1.0 * 730);
  assert.match(f.fix.commands[0], /--sku-capacity 15/);
  const big = res('azure', 'ai_deployment', { props: { billing: 'provisioned', model: 'm', modelName: 'm', modelVersion: 'v', accountName: 'a', units: 100, minUnits: 15, utilisationAvgPct: 10, utilisationP95Pct: 28 } });
  const [g] = run('ai-provisioned-underused', ctx('azure', [big]));
  near(g.monthlySaving, 60 * 730); // ceil(100*28/70) = 40 units
});
test('ai-provisioned-underused: skips busy, standard, unmeasured, at-minimum; bedrock fix recreates', () => {
  const mk = (props) => res('azure', 'ai_deployment', { props: { billing: 'provisioned', units: 25, minUnits: 15, utilisationP95Pct: 17, ...props } });
  assert.equal(run('ai-provisioned-underused', ctx('azure', [mk({ utilisationP95Pct: 80 }), mk({ billing: 'standard' }), mk({ utilisationP95Pct: null }), mk({ units: 15 })])).length, 0);
  const b = res('aws', 'ai_deployment', { props: { billing: 'provisioned', model: 'x', modelId: 'arn:x', units: 4, minUnits: 1, commitmentTerm: null, utilisationAvgPct: 5, utilisationP95Pct: 20 } });
  const [f] = run('ai-provisioned-underused', ctx('aws', [b]));
  assert.match(f.fix.commands.join(' '), /delete-provisioned-model-throughput/);
  assert.match(f.fix.commands.join(' '), /create-provisioned-model-throughput/);
  assert.match(f.assumption, /placeholder/);
});

test('ai-provisioned-underused: states the real resulting p95 when the minimum size is the binding constraint', () => {
  const mk = (units, p95, minUnits = 15) => res('azure', 'ai_deployment', { props: { billing: 'provisioned', model: 'gpt-4o', modelName: 'gpt-4o', modelVersion: 'v', accountName: 'a', units, minUnits, utilisationAvgPct: 8, utilisationP95Pct: p95 } });
  // 25 units at 17% p95 -> 7 would do, but 15 is the minimum: real p95 = 25*17/15 = 28%.
  const [clamped] = run('ai-provisioned-underused', ctx('azure', [mk(25, 17)]));
  const text = `${clamped.evidence.join(' ')} ${clamped.assumption}`;
  assert.match(text, /minimum deployable size/);
  assert.match(text, /about 28%/);
  assert.doesNotMatch(text, /near 70%|lands at 70%/);
  // Unclamped: 100 units at 28% -> 40 units, real p95 = 100*28/40 = 70%.
  const [free] = run('ai-provisioned-underused', ctx('azure', [mk(100, 28)]));
  assert.match(free.evidence.join(' '), /about 70% \(target 70%/);
  assert.doesNotMatch(free.evidence.join(' '), /minimum deployable/);
  // Rounding up to whole units: 30 units at 17% -> needed 8 -> min 15 clamps; use min 1 to see the rounding: 30*17/8 = 64%.
  const [rounded] = run('ai-provisioned-underused', ctx('azure', [mk(30, 17, 1)]));
  assert.match(rounded.evidence.join(' '), /about 64%/);
});
