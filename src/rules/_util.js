import { round2, vmMonthly, downsize, diskPerGb } from '../pricing.js';

export { round2 };

export const OPTION_DEFAULTS = {
  snapshotMaxAgeDays: 90,
  unattachedMinDays: 7,
  idleCpuP95: 5,
  idleCpuMax: 15,
  oversizedCpuP95: 35,
  oversizedCpuAvg: 15,
  steadyMinRunningDays: 60,
  commitmentCoverageTarget: 0.7,
  assumedColdFraction: 0.4,
  minLifecycleGb: 100,
  prodLogRetentionDays: 90,
  nonProdLogRetentionDays: 30,
  aiTargetUtilisationPct: 70,
  aiLowUtilisationP95Pct: 40,
  businessHoursPerWeek: 60,
};

export const opt = (ctx, key) => ctx.options?.[key] ?? OPTION_DEFAULTS[key];

export const usd = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const ref = (r) => ({ id: r.id, name: r.name, type: r.type, region: r.region });

export function rgOf(r) {
  const m = /\/resourceGroups\/([^/]+)/i.exec(r.id);
  return m ? m[1] : '<resource-group>';
}

/** A VM that does essentially nothing for the whole window. */
export function isIdleVm(ctx, r) {
  const m = r.metrics;
  if (r.type !== 'vm' || r.props.state !== 'running' || !m || m.windowDays < 14) return false;
  if (r.props.managedBy) return false; // scale-set / node-pool members are handled elsewhere
  return m.cpuP95 < opt(ctx, 'idleCpuP95') && m.cpuMax < opt(ctx, 'idleCpuMax');
}

export function vmCost(ctx, r) {
  return vmMonthly(ctx.prices, r.provider, r.props.size);
}

export function oversizedTarget(ctx, r) {
  const m = r.metrics;
  if (r.type !== 'vm' || r.props.state !== 'running' || !m || m.windowDays < 14) return null;
  if (r.props.managedBy || isIdleVm(ctx, r)) return null;
  if (m.cpuP95 > opt(ctx, 'oversizedCpuP95') || m.cpuAvg > opt(ctx, 'oversizedCpuAvg')) return null;
  return downsize(ctx.prices, r.provider, r.props.size);
}

/** Monthly cost of the disks attached to a VM. */
export function vmDiskCost(ctx, r) {
  const p = r.props;
  const os = (p.osDiskGb ?? 0) * (diskPerGb(ctx.prices, r.provider, p.osDiskSku) ?? 0);
  const data = (p.dataDiskGb ?? 0) * (diskPerGb(ctx.prices, r.provider, p.dataDiskSku ?? p.osDiskSku) ?? 0);
  return round2(os + data);
}

export const ofType = (ctx, type) => ctx.resources.filter((r) => r.type === type);

/** Monthly list price of a named VM size. */
export const vmMonthlyOf = (ctx, r, size) => vmMonthly(ctx.prices, r.provider, size);
