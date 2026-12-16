import unattachedDisk from './unattached-disk.js';
import oldSnapshot from './old-snapshot.js';
import stoppedCompute from './stopped-compute.js';
import idleCompute from './idle-compute.js';
import oversizedCompute from './oversized-compute.js';
import unusedPublicIp from './unused-public-ip.js';
import idleLoadBalancer from './idle-load-balancer.js';
import registryBloat from './registry-bloat.js';
import storageLifecycle from './storage-lifecycle.js';
import missingCommitment from './missing-commitment.js';
import nonprodOutOfHours from './nonprod-out-of-hours.js';
import orphanedNodepool from './orphaned-nodepool.js';
import logRetention from './log-retention.js';
import aiProvisioned from './ai-provisioned.js';

export const rules = [
  unattachedDisk, oldSnapshot, stoppedCompute, idleCompute, oversizedCompute, unusedPublicIp,
  idleLoadBalancer, registryBloat, storageLifecycle, missingCommitment, nonprodOutOfHours,
  orphanedNodepool, logRetention, aiProvisioned,
];
