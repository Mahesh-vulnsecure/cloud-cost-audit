#!/usr/bin/env node
/**
 * Generates the SYNTHETIC fixtures in ./fixtures.
 *
 * Everything here is invented: "Examplia Labs" is a fictional company, the
 * subscription and account ids are placeholders, and no number was read from a
 * real cloud account. Output is deterministic, so re-running produces the same
 * files.
 *
 *   node scripts/gen-fixtures.js
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
mkdirSync(outDir, { recursive: true });

const NOTICE = 'SYNTHETIC DATA. Examplia Labs is a fictional company; every resource, id and number below was invented for demonstration. Nothing was read from a real cloud account.';
const COLLECTED_AT = '2026-12-01T09:00:00Z';

// Small deterministic id helper (no randomness needed).
const hex = (n, width = 17) => (0xa1b2c3d4e5f60000 + n * 7919).toString(16).slice(-width).padStart(width, '0');

const m = (cpuAvg, cpuP95, cpuMax, offHoursCpuAvg, windowDays = 30) => ({ windowDays, cpuAvg, cpuP95, cpuMax, offHoursCpuAvg });

/* ----------------------------------------------------------------------- *
 * AZURE
 * ----------------------------------------------------------------------- */
function azure() {
  const sub = '00000000-0000-0000-0000-000000000000';
  const region = 'westeurope';
  const rid = (rg, provider, type, name) => `/subscriptions/${sub}/resourceGroups/${rg}/providers/${provider}/${type}/${name}`;
  const resources = [];
  const add = (r) => resources.push({ provider: 'azure', region, tags: {}, ...r });

  const vm = (rg, name, size, tags, props, metrics) => add({
    id: rid(rg, 'Microsoft.Compute', 'virtualMachines', name), name, type: 'vm', tags,
    props: { size, state: 'running', runningDays: 300, pricing: 'on-demand', os: 'linux', osDiskGb: 128, osDiskSku: 'Premium_LRS', ...props }, metrics,
  });

  // Production app tier: four D8s running at ~10% CPU.
  for (let i = 1; i <= 4; i++) vm('rg-prod-app', `app-api-0${i}`, 'Standard_D8s_v5', { env: 'prod', owner: 'platform' }, { runningDays: 410 }, m(9 + i, 22 + i * 2, 51, 8));
  // Production database: well used, correctly sized.
  vm('rg-prod-data', 'sql-primary-01', 'Standard_E16s_v5', { env: 'prod', owner: 'data' }, { runningDays: 520, osDiskGb: 256, dataDiskGb: 2048, dataDiskSku: 'Premium_LRS' }, m(41, 63, 88, 30));
  vm('rg-prod-data', 'sql-replica-01', 'Standard_E16s_v5', { env: 'prod', owner: 'data' }, { runningDays: 520, osDiskGb: 256, dataDiskGb: 2048, dataDiskSku: 'Premium_LRS' }, m(34, 58, 80, 26));
  // Bursty batch box: low average but busy peaks, so it must NOT be flagged as oversized.
  vm('rg-prod-data', 'etl-nightly-01', 'Standard_D16s_v5', { env: 'prod', owner: 'data' }, { runningDays: 380 }, m(6.2, 71, 96, 14));
  // Forgotten machines.
  vm('rg-legacy', 'jump-old-01', 'Standard_D4s_v5', { env: 'prod', owner: 'unknown' }, { runningDays: 700 }, m(0.6, 1.9, 7, 0.5));
  vm('rg-legacy', 'legacy-report-02', 'Standard_D8s_v5', { owner: 'unknown' }, { runningDays: 640 }, m(1.1, 2.8, 9, 1));
  // Non-production, running 24x7 with nothing happening overnight.
  for (let i = 1; i <= 3; i++) vm('rg-dev', `dev-app-0${i}`, 'Standard_D4s_v5', { env: 'dev', owner: 'engineering' }, { runningDays: 200 }, m(11, 38, 70, 1.4));
  for (let i = 1; i <= 2; i++) vm('rg-dev', `qa-runner-0${i}`, 'Standard_D8s_v5', { env: 'qa', owner: 'engineering' }, { runningDays: 180 }, m(14, 45, 80, 1.8));
  vm('rg-dev', 'staging-web-01', 'Standard_D8s_v5', { env: 'staging', owner: 'platform' }, { runningDays: 260 }, m(10, 30, 62, 2.1));
  // A dev box that already has an auto-shutdown schedule: must not be flagged.
  vm('rg-dev', 'dev-sandbox-01', 'Standard_D4s_v5', { env: 'dev', owner: 'engineering' }, { runningDays: 90, schedule: 'auto-shutdown 20:00' }, m(7, 25, 60, 0.4));
  // Stopped inside the OS, so still billed.
  vm('rg-dev', 'build-agent-03', 'Standard_D8s_v5', { env: 'dev', owner: 'engineering' }, { state: 'stopped', stoppedDays: 21 }, null);
  // Deallocated long ago, disks still billing.
  vm('rg-legacy', 'poc-vision-01', 'Standard_D16s_v5', { env: 'dev', owner: 'former-employee' }, { state: 'deallocated', stoppedDays: 134, osDiskGb: 512, osDiskSku: 'Premium_LRS', dataDiskGb: 1024, dataDiskSku: 'Premium_LRS' }, null);
  // Spot instance: ignored by commitment logic.
  vm('rg-dev', 'ci-spot-01', 'Standard_D8s_v5', { env: 'dev', owner: 'platform' }, { pricing: 'spot', runningDays: 120 }, m(35, 80, 97, 20));

  // Unattached disks.
  const disk = (name, rg, sizeGb, sku, unattachedDays, tags = {}) => add({
    id: rid(rg, 'Microsoft.Compute', 'disks', name), name, type: 'disk', tags,
    props: { sizeGb, sku, attached: false, unattachedDays, ageDays: unattachedDays + 90 },
  });
  disk('sql-old-data-disk', 'rg-prod-data', 2048, 'Premium_LRS', 212, { owner: 'data' });
  disk('poc-vision-data-1', 'rg-legacy', 1024, 'Premium_LRS', 134);
  disk('poc-vision-data-2', 'rg-legacy', 1024, 'Premium_LRS', 134);
  disk('migration-scratch-01', 'rg-legacy', 512, 'Premium_LRS', 301);
  disk('dev-app-old-os', 'rg-dev', 128, 'Premium_LRS', 66);
  disk('qa-runner-data-old', 'rg-dev', 512, 'StandardSSD_LRS', 48);
  disk('ci-cache-disk-1', 'rg-dev', 256, 'StandardSSD_LRS', 90);
  disk('ci-cache-disk-2', 'rg-dev', 256, 'StandardSSD_LRS', 90);
  disk('backup-staging-tmp', 'rg-shared', 1024, 'Standard_LRS', 400);
  disk('new-detached-disk', 'rg-dev', 128, 'Premium_LRS', 2); // too recent: not flagged
  // Attached disk for contrast.
  add({ id: rid('rg-prod-app', 'Microsoft.Compute', 'disks', 'app-api-01-osdisk'), name: 'app-api-01-osdisk', type: 'disk', tags: { env: 'prod' }, props: { sizeGb: 128, sku: 'Premium_LRS', attached: true } });

  // Old snapshots (38) plus a few recent / protected ones.
  for (let i = 1; i <= 38; i++) {
    add({
      id: rid('rg-backup', 'Microsoft.Compute', 'snapshots', `snap-${String(i).padStart(3, '0')}`), name: `snap-${String(i).padStart(3, '0')}`, type: 'snapshot',
      tags: i % 11 === 0 ? { retain: 'legal-hold' } : {},
      props: { sizeGb: 128 + (i % 6) * 128, storedGb: 40 + (i % 7) * 30, ageDays: 120 + i * 9, sourceExists: i % 3 !== 0 },
    });
  }
  for (let i = 1; i <= 6; i++) add({ id: rid('rg-backup', 'Microsoft.Compute', 'snapshots', `recent-${i}`), name: `recent-${i}`, type: 'snapshot', tags: {}, props: { sizeGb: 256, storedGb: 60, ageDays: 5 + i, sourceExists: true } });

  // Public IPs.
  const pip = (name, associated, rg = 'rg-legacy') => add({ id: rid(rg, 'Microsoft.Network', 'publicIPAddresses', name), name, type: 'public_ip', props: { sku: 'Standard', address: `203.0.113.${10 + resources.length % 200}`, associated } });
  ['pip-old-vpn', 'pip-poc-1', 'pip-poc-2', 'pip-migration', 'pip-test-lb', 'pip-ci-old', 'pip-demo-2023', 'pip-unused-aks', 'pip-appgw-old'].forEach((n) => pip(n, false));
  pip('pip-app-gateway-prod', true, 'rg-prod-app');
  pip('pip-prod-egress', true, 'rg-prod-app');

  // Load balancers.
  const lb = (name, kind, backendCount, requestsPerDay, rg, createdDaysAgo) => add({ id: rid(rg, kind === 'applicationGateway' ? 'Microsoft.Network' : 'Microsoft.Network', kind === 'applicationGateway' ? 'applicationGateways' : 'loadBalancers', name), name, type: 'load_balancer', props: { kind, backendCount, requestsPerDay, createdDaysAgo } });
  lb('lb-poc-vision', 'standard', 0, 0, 'rg-legacy', 500);
  lb('lb-migration-test', 'standard', 0, 0, 'rg-legacy', 310);
  lb('agw-old-portal', 'applicationGateway', 0, 3, 'rg-legacy', 640);
  lb('agw-prod-main', 'applicationGateway', 4, 2400000, 'rg-prod-app', 600);

  // Container registries.
  add({ id: rid('rg-shared', 'Microsoft.ContainerRegistry', 'registries', 'examplialabsacr'), name: 'examplialabsacr', type: 'container_registry', props: { sku: 'Standard', totalGb: 1850, imageCount: 14200, untaggedGb: 760, staleGb: 420, retentionPolicy: false } });
  add({ id: rid('rg-dev', 'Microsoft.ContainerRegistry', 'registries', 'examplialabsdevacr'), name: 'examplialabsdevacr', type: 'container_registry', props: { sku: 'Basic', totalGb: 210, imageCount: 3100, untaggedGb: 140, staleGb: 30, retentionPolicy: false } });
  add({ id: rid('rg-shared', 'Microsoft.ContainerRegistry', 'registries', 'examplialabsprodacr'), name: 'examplialabsprodacr', type: 'container_registry', props: { sku: 'Premium', totalGb: 640, imageCount: 5200, untaggedGb: 10, staleGb: 20, retentionPolicy: true } });

  // Storage accounts.
  const st = (name, rg, sizeGb, tier, hasLifecycle, coldFraction) => add({ id: rid(rg, 'Microsoft.Storage', 'storageAccounts', name), name, type: 'object_store', props: { sizeGb, tier, hasLifecycle, coldFraction } });
  st('examplialogsarchive', 'rg-shared', 61000, 'hot', false, 0.78);
  st('examplialabsmldata', 'rg-prod-data', 24500, 'hot', false, 0.55);
  st('examplialabsbackups', 'rg-backup', 38000, 'hot', false, null); // age unknown: assumption applies
  st('examplialabsassets', 'rg-prod-app', 420, 'hot', true, 0.2);
  st('examplialabsscratch', 'rg-dev', 60, 'hot', false, null); // too small to matter

  // AKS node pools.
  const pool = (cluster, poolName, vmSize, nodeCount, mode, podCount, metrics, extra = {}) => add({ id: rid('rg-aks-prod', 'Microsoft.ContainerService', `managedClusters/${cluster}/agentPools`, poolName), name: poolName, type: 'k8s_node_pool', props: { clusterName: cluster, poolName, vmSize, nodeCount, mode, podCount, autoscale: false, ...extra }, metrics });
  pool('aks-prod-weu', 'system', 'Standard_D4s_v5', 3, 'System', 14, m(22, 40, 60, 18));
  pool('aks-prod-weu', 'apps', 'Standard_D8s_v5', 6, 'User', 48, m(44, 66, 85, 33), { autoscale: true, minCount: 4 });
  pool('aks-prod-weu', 'gpuold', 'Standard_D16s_v5', 3, 'User', 0, m(1.2, 2.4, 6, 1.1));
  pool('aks-prod-weu', 'batchold', 'Standard_E8s_v5', 2, 'User', null, m(1.8, 3.9, 11, 1.5));

  // Log Analytics workspaces.
  const logw = (name, rg, retentionDays, ingestGbPerDay, tags) => add({ id: rid(rg, 'Microsoft.OperationalInsights', 'workspaces', name), name, type: 'log_store', tags, props: { retentionDays, ingestGbPerDay, storedGb: Math.round(ingestGbPerDay * retentionDays) } });
  logw('law-prod-central', 'rg-shared', 365, 25, { env: 'prod' });
  logw('law-dev', 'rg-dev', 180, 12, { env: 'dev' });
  logw('law-security', 'rg-shared', 90, 8, { env: 'prod' }); // fine

  // Azure OpenAI.
  add({ id: rid('rg-ai', 'Microsoft.CognitiveServices', 'accounts/examplia-aoai/deployments', 'chat-assistant-ptu'), name: 'chat-assistant-ptu', type: 'ai_deployment', tags: { env: 'prod' },
    props: { billing: 'provisioned', model: 'gpt-4o (2024-11-20)', modelName: 'gpt-4o', modelVersion: '2024-11-20', accountName: 'examplia-aoai', units: 25, minUnits: 15, utilisationAvgPct: 8.5, utilisationP95Pct: 17, windowDays: 30 }, metrics: { windowDays: 30 } });
  add({ id: rid('rg-ai', 'Microsoft.CognitiveServices', 'accounts/examplia-aoai/deployments', 'embeddings-paygo'), name: 'embeddings-paygo', type: 'ai_deployment', tags: { env: 'prod' },
    props: { billing: 'standard', model: 'text-embedding-3-large', units: 0 } });

  return {
    meta: {
      provider: 'azure', account: `${sub}`, label: 'Examplia Labs: Azure subscription (synthetic)', synthetic: true, notice: NOTICE,
      collectedAt: COLLECTED_AT, windowDays: 30, source: 'fixture',
      commitments: { reservationCount: 1, savingsPlanCount: 0, coveragePct: 14 },
    },
    resources,
  };
}

/* ----------------------------------------------------------------------- *
 * AWS
 * ----------------------------------------------------------------------- */
function aws() {
  const account = '123456789012';
  const region = 'eu-west-1';
  const resources = [];
  let n = 0;
  const add = (r) => resources.push({ provider: 'aws', region, tags: {}, ...r });

  const ec2 = (name, size, tags, props, metrics) => {
    n += 1;
    return add({ id: `i-${hex(n)}`, name, type: 'vm', tags: { Name: name, ...tags }, props: { size, state: 'running', runningDays: 300, pricing: 'on-demand', os: 'linux', osDiskGb: 100, osDiskSku: 'gp3', ...props }, metrics });
  };

  for (let i = 1; i <= 6; i++) ec2(`worker-${i}`, 'm5.2xlarge', { env: 'prod', owner: 'platform' }, { runningDays: 330 }, m(10 + i * 0.7, 25 + i, 55, 9));
  ec2('api-gw-1', 'c5.2xlarge', { env: 'prod', owner: 'platform' }, { runningDays: 330 }, m(38, 62, 81, 20));
  ec2('api-gw-2', 'c5.2xlarge', { env: 'prod', owner: 'platform' }, { runningDays: 330 }, m(36, 60, 79, 19));
  ec2('pg-primary', 'r5.4xlarge', { env: 'prod', owner: 'data' }, { runningDays: 600, osDiskGb: 200, dataDiskGb: 3000, dataDiskSku: 'gp3' }, m(47, 69, 90, 33));
  ec2('ml-notebook-tmp', 'm5.4xlarge', { env: 'prod', owner: 'ml' }, { runningDays: 150 }, m(0.4, 1.5, 6, 0.3));
  ec2('old-bastion', 'm5.large', { owner: 'unknown' }, { runningDays: 800 }, m(0.8, 2.1, 9, 0.7));
  // Non-production, 24x7.
  for (let i = 1; i <= 4; i++) ec2(`dev-svc-${i}`, 'm5.xlarge', { env: 'dev', owner: 'engineering' }, { runningDays: 240 }, m(9, 33, 66, 1.1));
  for (let i = 1; i <= 2; i++) ec2(`test-int-${i}`, 't3.large', { env: 'test', owner: 'engineering' }, { runningDays: 150 }, m(6, 20, 55, 0.9));
  // Stopped for ages: EBS still billing.
  for (let i = 1; i <= 5; i++) ec2(`old-experiment-${i}`, 'm5.xlarge', { env: 'dev', owner: 'former-employee' }, { state: 'stopped', stoppedDays: 60 + i * 25, osDiskGb: 100, dataDiskGb: 500, dataDiskSku: 'gp2' }, null);

  // Unattached EBS volumes.
  const vol = (sizeGb, sku, unattachedDays, tags = {}) => { n += 1; add({ id: `vol-${hex(n)}`, name: `vol-${hex(n).slice(-6)}`, type: 'disk', tags, props: { sizeGb, sku, attached: false, unattachedDays, ageDays: unattachedDays + 120 } }); };
  [[1000, 'gp2', 340], [1000, 'gp2', 340], [2000, 'gp3', 190], [500, 'gp2', 410], [500, 'gp2', 410], [250, 'gp3', 95], [250, 'gp3', 95], [1000, 'io1', 120], [100, 'gp2', 220], [100, 'gp2', 220], [300, 'gp3', 30], [8, 'gp2', 600]].forEach(([s, k, d]) => vol(s, k, d));
  vol(500, 'gp3', 3); // recent: skipped
  vol(800, 'gp3', null, { owner: 'data' }); // detach date unknown

  // Old snapshots in two regions.
  for (let i = 1; i <= 120; i++) {
    n += 1;
    add({ id: `snap-${hex(n)}`, name: `snap-${hex(n).slice(-6)}`, type: 'snapshot', region: i % 4 === 0 ? 'us-east-1' : 'eu-west-1', tags: i % 25 === 0 ? { keep: 'true' } : {}, props: { sizeGb: 100 + (i % 8) * 100, storedGb: 25 + (i % 9) * 22, ageDays: 100 + i * 5, sourceExists: i % 4 !== 0 } });
  }

  // Elastic IPs.
  for (let i = 1; i <= 7; i++) { n += 1; add({ id: `eipalloc-${hex(n)}`, name: `eip-${i}`, type: 'public_ip', props: { sku: 'standard', address: `198.51.100.${i}`, associated: false } }); }
  for (let i = 8; i <= 10; i++) { n += 1; add({ id: `eipalloc-${hex(n)}`, name: `eip-${i}`, type: 'public_ip', props: { sku: 'standard', address: `198.51.100.${i}`, associated: true } }); }

  // Load balancers.
  const alb = (name, kind, backendCount, requestsPerDay) => add({ id: `arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/${kind === 'network' ? 'net' : 'app'}/${name}/${hex(++n, 16)}`, name, type: 'load_balancer', props: { kind, backendCount, requestsPerDay, createdDaysAgo: 400 } });
  alb('alb-prod-public', 'application', 8, 3100000);
  alb('alb-old-staging', 'application', 0, 0);
  alb('alb-poc-demo', 'application', 2, 12);
  alb('nlb-legacy-tcp', 'network', 0, 0);

  // ECR repositories (one resource per repository).
  const ecr = (name, totalGb, imageCount, untaggedGb, staleGb, retentionPolicy) => add({ id: `arn:aws:ecr:${region}:${account}:repository/${name}`, name, type: 'container_registry', props: { sku: 'standard', totalGb, imageCount, untaggedGb, staleGb, retentionPolicy } });
  ecr('examplia/api', 920, 4800, 610, 150, false);
  ecr('examplia/worker', 640, 3300, 380, 120, false);
  ecr('examplia/ml-inference', 1400, 900, 90, 700, false);
  ecr('examplia/web', 80, 600, 5, 10, true);

  // S3 buckets.
  const s3 = (name, sizeGb, hasLifecycle, coldFraction, tier = 'standard') => add({ id: `arn:aws:s3:::${name}`, name, type: 'object_store', props: { sizeGb, tier, hasLifecycle, coldFraction } });
  s3('examplia-datalake-raw', 92000, false, 0.72);
  s3('examplia-ml-training-sets', 31000, false, 0.6);
  s3('examplia-user-uploads', 8800, false, null);
  s3('examplia-app-logs-archive', 15000, true, 0.9); // has a lifecycle already
  s3('examplia-tmp', 40, false, null);

  // EKS node groups.
  const ng = (cluster, poolName, vmSize, nodeCount, mode, podCount, metrics, extra = {}) => add({ id: `arn:aws:eks:${region}:${account}:nodegroup/${cluster}/${poolName}/${hex(++n, 12)}`, name: poolName, type: 'k8s_node_pool', props: { clusterName: cluster, poolName, vmSize, nodeCount, mode, podCount, autoscale: false, ...extra }, metrics });
  ng('eks-prod', 'core', 'm5.2xlarge', 5, 'User', 61, m(46, 68, 88, 35), { autoscale: true, minCount: 3 });
  ng('eks-prod', 'spot-experiments', 'c5.2xlarge', 4, 'User', 0, m(0.9, 2.1, 5, 0.8));
  ng('eks-staging', 'default', 'm5.xlarge', 2, 'User', 11, m(12, 33, 60, 2));

  // CloudWatch log groups.
  const lg = (name, retentionDays, ingestGbPerDay, storedGb, tags = {}) => add({ id: `arn:aws:logs:${region}:${account}:log-group:${name}`, name, type: 'log_store', tags, props: { retentionDays, ingestGbPerDay, storedGb } });
  lg('/aws/eks/eks-prod/cluster', null, 40, 22000, { env: 'prod' });
  lg('/aws/lambda/ingest-events', null, 18, 9500, { env: 'prod' });
  lg('/app/dev/debug', 365, 6, 2100, { env: 'dev' });
  lg('/app/prod/audit', 90, 3, 270, { env: 'prod' }); // fine

  // Bedrock: on-demand only in this fixture, nothing provisioned.
  add({ id: `arn:aws:bedrock:${region}:${account}:inference-profile/summariser`, name: 'summariser-on-demand', type: 'ai_deployment', props: { billing: 'on-demand', model: 'example-model', units: 0 } });

  return {
    meta: {
      provider: 'aws', account, label: 'Examplia Labs: AWS account (synthetic)', synthetic: true, notice: NOTICE,
      collectedAt: COLLECTED_AT, windowDays: 30, source: 'fixture',
      commitments: { reservationCount: 0, savingsPlanCount: 0, coveragePct: 0 },
    },
    resources,
  };
}

const files = { 'examplia-azure.json': azure(), 'examplia-aws.json': aws() };
for (const [name, data] of Object.entries(files)) {
  writeFileSync(join(outDir, name), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`wrote fixtures/${name} (${data.resources.length} resources)`);
}
