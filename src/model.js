/**
 * Shared vocabulary.
 *
 * INVENTORY (what providers return)
 *   { meta: { provider, account, label, synthetic, collectedAt, windowDays, source },
 *     resources: Resource[] }
 *
 * RESOURCE
 *   { id, name, provider: 'azure'|'aws', type, region, tags: {}, props: {}, metrics?: MetricSummary }
 *   Normalised types: vm, disk, snapshot, public_ip, load_balancer, container_registry,
 *   object_store, k8s_node_pool, log_store, ai_deployment.
 *
 * METRIC SUMMARY (all percentages 0-100, over `windowDays`)
 *   { windowDays, cpuAvg, cpuP95, cpuMax, offHoursCpuAvg }
 *
 * RULE (the interface every rule implements)
 *   { id, title, category, providers: ['azure'|'aws'...], description,
 *     evaluate(ctx) -> Finding[] }
 *   ctx = { inventory, resources, prices, now, options }
 *
 * FINDING
 *   { ruleId, title, category, provider, account, resource: {id,name,type,region},
 *     evidence: string[], monthlySaving: number (USD), assumption: string,
 *     effort: 'low'|'medium'|'high', risk: 'low'|'medium'|'high',
 *     fix: { summary: string, commands: string[] } }
 */

export const EFFORT_WEIGHT = { low: 1, medium: 3, high: 8 };
export const RISK_WEIGHT = { low: 1, medium: 1.25, high: 1.6 };
export const CATEGORIES = [
  'Orphaned resources',
  'Compute',
  'Commitments',
  'Storage',
  'Containers',
  'Observability',
  'AI spend',
];

export const RESOURCE_TYPES = [
  'vm', 'disk', 'snapshot', 'public_ip', 'load_balancer', 'container_registry',
  'object_store', 'k8s_node_pool', 'log_store', 'ai_deployment',
];

export function validateInventory(inv) {
  const errors = [];
  if (!inv || typeof inv !== 'object') return ['inventory is not an object'];
  const m = inv.meta ?? {};
  if (!['azure', 'aws'].includes(m.provider)) errors.push('meta.provider must be azure or aws');
  if (!m.account) errors.push('meta.account missing');
  if (!Array.isArray(inv.resources)) errors.push('resources must be an array');
  const ids = new Set();
  for (const r of inv.resources ?? []) {
    if (!r.id) errors.push('resource without id');
    if (ids.has(r.id)) errors.push(`duplicate id ${r.id}`);
    ids.add(r.id);
    if (!RESOURCE_TYPES.includes(r.type)) errors.push(`${r.id}: unknown type ${r.type}`);
    if (r.provider !== m.provider) errors.push(`${r.id}: provider mismatch`);
    if (typeof r.props !== 'object' || r.props === null) errors.push(`${r.id}: props missing`);
  }
  return errors;
}

/** Rank score: saving, divided by effort, discounted by risk. Higher is better. */
export function priorityScore(f) {
  return f.monthlySaving / EFFORT_WEIGHT[f.effort] / RISK_WEIGHT[f.risk];
}

export function isNonProd(resource) {
  const env = String(resource.tags?.env ?? resource.tags?.environment ?? '').toLowerCase();
  return ['dev', 'development', 'test', 'testing', 'qa', 'staging', 'stage', 'uat', 'sandbox', 'demo'].includes(env);
}
