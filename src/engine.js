import { priorityScore } from './model.js';
import { round2 } from './pricing.js';


/**
 * Run every rule against every inventory. A rule that throws is recorded in
 * `errors` and never aborts the audit.
 */
export function runAudit({ inventories, rules, prices, now = new Date(), options = {} }) {
  const findings = [];
  const errors = [];
  const rulesRun = new Set();
  for (const inventory of inventories) {
    const provider = inventory.meta.provider;
    for (const rule of rules) {
      if (!rule.providers.includes(provider)) continue;
      rulesRun.add(rule.id);
      const ctx = { inventory, resources: inventory.resources, prices, now, options };
      try {
        for (const f of rule.evaluate(ctx)) {
          findings.push({
            ruleId: rule.id,
            title: rule.title,
            category: rule.category,
            provider,
            account: inventory.meta.account,
            ...f,
            monthlySaving: round2(f.monthlySaving),
          });
        }
      } catch (err) {
        errors.push({ ruleId: rule.id, account: inventory.meta.account, message: String(err?.message ?? err) });
      }
    }
  }
  for (const f of findings) f.priority = round2(priorityScore(f));
  findings.sort((a, b) => b.priority - a.priority || b.monthlySaving - a.monthlySaving || a.resource.id.localeCompare(b.resource.id));
  findings.forEach((f, i) => { f.rank = i + 1; });
  return { findings, errors, summary: summarise(findings, inventories, rulesRun) };
}

export function summarise(findings, inventories, rulesRun = new Set()) {
  const total = round2(findings.reduce((s, f) => s + f.monthlySaving, 0));
  const by = (key) => {
    const m = new Map();
    for (const f of findings) {
      const e = m.get(f[key]) ?? { key: f[key], count: 0, monthlySaving: 0 };
      e.count += 1;
      e.monthlySaving = round2(e.monthlySaving + f.monthlySaving);
      m.set(f[key], e);
    }
    return [...m.values()].sort((a, b) => b.monthlySaving - a.monthlySaving);
  };
  const quick = findings.filter((f) => f.effort === 'low' && f.risk === 'low');
  return {
    totalMonthlySaving: total,
    totalAnnualSaving: round2(total * 12),
    findingCount: findings.length,
    quickWinCount: quick.length,
    quickWinMonthlySaving: round2(quick.reduce((s, f) => s + f.monthlySaving, 0)),
    byCategory: by('category'),
    byProvider: by('provider'),
    accounts: inventories.map((i) => ({ provider: i.meta.provider, account: i.meta.account, label: i.meta.label ?? i.meta.account, resources: i.resources.length })),
    rulesRun: [...rulesRun].sort(),
  };
}
