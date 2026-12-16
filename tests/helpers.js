import { loadPrices } from '../src/pricing.js';

export const prices = loadPrices();
export const NOW = new Date('2026-12-01T00:00:00Z');

let counter = 0;

export function res(provider, type, over = {}) {
  counter += 1;
  const id = provider === 'azure'
    ? `/subscriptions/s/resourceGroups/rg-test/providers/X/${type}/r${counter}`
    : `${type === 'vm' ? 'i' : 'x'}-${String(counter).padStart(6, '0')}`;
  return { id, name: `${type}-${counter}`, provider, type, region: provider === 'azure' ? 'westeurope' : 'eu-west-1', tags: {}, props: {}, ...over };
}

export function vm(provider, over = {}) {
  const defaults = {
    size: provider === 'azure' ? 'Standard_D8s_v5' : 'm5.2xlarge',
    state: 'running', runningDays: 200, pricing: 'on-demand', osDiskGb: 128, osDiskSku: provider === 'azure' ? 'Premium_LRS' : 'gp3',
  };
  const { props, ...rest } = over;
  return res(provider, 'vm', { ...rest, props: { ...defaults, ...(props ?? {}) } });
}

export const metrics = (cpuAvg, cpuP95, cpuMax, offHoursCpuAvg = cpuAvg, windowDays = 30) => ({ windowDays, cpuAvg, cpuP95, cpuMax, offHoursCpuAvg });

export function ctx(provider, resources, meta = {}, options = {}) {
  return { inventory: { meta: { provider, account: 'acct', ...meta }, resources }, resources, prices, now: NOW, options };
}

export function assertFindingShape(f, assert) {
  assert.ok(f.resource?.id && f.resource?.name, 'resource');
  assert.ok(Array.isArray(f.evidence) && f.evidence.length > 0, 'evidence');
  assert.equal(typeof f.monthlySaving, 'number');
  assert.ok(f.monthlySaving > 0, 'positive saving');
  assert.ok(f.assumption && f.assumption.length > 20, 'assumption');
  assert.ok(['low', 'medium', 'high'].includes(f.effort));
  assert.ok(['low', 'medium', 'high'].includes(f.risk));
  assert.ok(f.fix?.summary && f.fix.commands.length > 0, 'fix');
}
