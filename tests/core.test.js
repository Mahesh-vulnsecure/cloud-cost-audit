import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAudit } from '../src/engine.js';
import { priorityScore, validateInventory, isNonProd, CATEGORIES } from '../src/model.js';
import { downsize, findVmSize, vmMonthly, loadPrices } from '../src/pricing.js';
import { summarizeCpu } from '../src/metrics.js';
import { rules } from '../src/rules/index.js';
import { prices } from './helpers.js';

const inv = (resources = []) => ({ meta: { provider: 'aws', account: 'a' }, resources });
const fakeRule = (id, savings, extra = {}) => ({
  id, title: id, category: 'Compute', providers: ['aws'], description: id,
  evaluate: () => savings.map((s, i) => ({ resource: { id: `${id}-${i}`, name: `${id}-${i}`, type: 'vm', region: 'r' }, evidence: ['e'], monthlySaving: s, assumption: 'a', effort: 'low', risk: 'low', fix: { summary: 's', commands: ['c'] }, ...extra })),
});

test('engine ranks by saving over effort and numbers the findings', () => {
  const cheapEasy = fakeRule('easy', [100], { effort: 'low' });
  const bigHard = fakeRule('hard', [400], { effort: 'high' }); // 400/8 = 50
  const mid = fakeRule('mid', [240], { effort: 'medium' }); // 240/3 = 80
  const { findings, summary } = runAudit({ inventories: [inv()], rules: [bigHard, mid, cheapEasy], prices });
  assert.deepEqual(findings.map((f) => f.ruleId), ['easy', 'mid', 'hard']);
  assert.deepEqual(findings.map((f) => f.rank), [1, 2, 3]);
  assert.equal(summary.totalMonthlySaving, 740);
  assert.equal(summary.totalAnnualSaving, 8880);
  assert.equal(summary.quickWinCount, 1);
});
test('engine isolates a crashing rule and reports it', () => {
  const bad = { id: 'bad', title: 'bad', category: 'Compute', providers: ['aws'], description: '', evaluate() { throw new Error('boom'); } };
  const { findings, errors } = runAudit({ inventories: [inv()], rules: [bad, fakeRule('ok', [5])], prices });
  assert.equal(findings.length, 1);
  assert.equal(errors[0].ruleId, 'bad');
  assert.match(errors[0].message, /boom/);
});
test('engine only runs rules for the inventory provider', () => {
  const azureOnly = { ...fakeRule('az', [1]), providers: ['azure'] };
  assert.equal(runAudit({ inventories: [inv()], rules: [azureOnly], prices }).findings.length, 0);
});
test('priority discounts risk', () => {
  const base = { monthlySaving: 100, effort: 'low' };
  assert.ok(priorityScore({ ...base, risk: 'low' }) > priorityScore({ ...base, risk: 'medium' }));
  assert.ok(priorityScore({ ...base, risk: 'medium' }) > priorityScore({ ...base, risk: 'high' }));
});
test('validateInventory catches structural mistakes', () => {
  assert.deepEqual(validateInventory({ meta: { provider: 'aws', account: 'a' }, resources: [] }), []);
  const errs = validateInventory({ meta: { provider: 'gcp' }, resources: [{ id: 'x', type: 'nope', provider: 'aws', props: {} }, { id: 'x', type: 'vm', provider: 'aws' }] });
  assert.ok(errs.length >= 4);
});
test('isNonProd reads env or environment tags', () => {
  assert.ok(isNonProd({ tags: { env: 'Dev' } }));
  assert.ok(isNonProd({ tags: { environment: 'staging' } }));
  assert.ok(!isNonProd({ tags: { env: 'prod' } }));
  assert.ok(!isNonProd({ tags: {} }));
});
test('price table is versioned, dated, sourced, and offline', () => {
  const p = loadPrices();
  assert.match(p.version, /^\d{4}\.\d{2}/);
  assert.match(p.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(p.source.length > 50);
  assert.equal(p.currency, 'USD');
});
test('pricing helpers: lookup, monthly price, downsizing', () => {
  assert.equal(findVmSize(prices, 'aws', 'm5.xlarge').family, 'm5');
  assert.equal(vmMonthly(prices, 'aws', 'm5.xlarge'), 140.16);
  assert.equal(downsize(prices, 'aws', 'm5.2xlarge').size, 'm5.xlarge');
  assert.equal(downsize(prices, 'azure', 'Standard_D2s_v5'), null);
  assert.equal(downsize(prices, 'aws', 'unknown.size'), null);
});
test('summarizeCpu computes average, percentile, peak and off-hours average', () => {
  const pts = [];
  const start = Date.UTC(2026, 10, 2, 0); // Monday 00:00 UTC
  for (let h = 0; h < 24 * 7; h++) {
    const t = new Date(start + h * 3600000);
    const business = t.getUTCDay() >= 1 && t.getUTCDay() <= 5 && t.getUTCHours() >= 8 && t.getUTCHours() < 20;
    pts.push({ t, v: business ? 40 : 2 });
  }
  const s = summarizeCpu(pts);
  assert.equal(s.cpuMax, 40);
  assert.equal(s.cpuP95, 40);
  assert.equal(s.offHoursCpuAvg, 2);
  assert.ok(s.cpuAvg > 2 && s.cpuAvg < 40);
  assert.equal(s.windowDays, 7);
  assert.equal(summarizeCpu([]), null);
  assert.equal(summarizeCpu([{ t: new Date(), v: NaN }]), null);
});
test('every rule uses a known category', () => {
  for (const r of rules) assert.ok(CATEGORIES.includes(r.category), `${r.id}: ${r.category}`);
});
