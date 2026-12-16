import { loadVersion } from '../version.js';

export function buildJson({ audit, prices, inventories, rules, generatedAt = new Date() }) {
  return {
    tool: { name: 'cloud-cost-audit', version: loadVersion() },
    generatedAt: generatedAt.toISOString(),
    synthetic: inventories.every((i) => i.meta.synthetic),
    priceTable: { version: prices.version, date: prices.date, currency: prices.currency, source: prices.source },
    accounts: inventories.map((i) => ({ provider: i.meta.provider, account: i.meta.account, label: i.meta.label, synthetic: Boolean(i.meta.synthetic), collectedAt: i.meta.collectedAt, windowDays: i.meta.windowDays, resources: i.resources.length, skipped: i.meta.skipped ?? [] })),
    summary: audit.summary,
    findings: audit.findings,
    ruleErrors: audit.errors,
    rules: rules.map((r) => ({ id: r.id, title: r.title, category: r.category, providers: r.providers, description: r.description })),
  };
}
