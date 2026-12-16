/** Reduce a series of hourly samples into the normalised MetricSummary. */

const percentile = (sorted, p) => {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * @param {{t: Date|string|number, v: number}[]} points hourly average CPU samples
 * @param {{businessStart?: number, businessEnd?: number, utcOffsetMinutes?: number}} opts
 */
export function summarizeCpu(points, opts = {}) {
  const { businessStart = 8, businessEnd = 20, utcOffsetMinutes = 0 } = opts;
  const clean = points.filter((p) => Number.isFinite(p.v));
  if (!clean.length) return null;
  const values = clean.map((p) => p.v).sort((a, b) => a - b);
  const off = [];
  for (const p of clean) {
    const d = new Date(new Date(p.t).getTime() + utcOffsetMinutes * 60000);
    const hour = d.getUTCHours();
    const day = d.getUTCDay();
    const business = day >= 1 && day <= 5 && hour >= businessStart && hour < businessEnd;
    if (!business) off.push(p.v);
  }
  const first = new Date(clean[0].t).getTime();
  const last = new Date(clean[clean.length - 1].t).getTime();
  return {
    windowDays: Math.max(1, Math.round((last - first + 3600000) / 86400000)),
    cpuAvg: r1(mean(values)),
    cpuP95: r1(percentile(values, 95)),
    cpuMax: r1(values[values.length - 1]),
    offHoursCpuAvg: r1(mean(off)),
  };
}
