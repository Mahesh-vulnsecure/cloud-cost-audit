import { moneyExact, money, pct } from './format.js';

const codes = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, cyan: 36 };

export function makePaint(enabled) {
  const paint = (style, s) => (enabled ? `\u001b[${codes[style]}m${s}\u001b[0m` : String(s));
  return paint;
}

const pad = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s + ' '.repeat(n - s.length));
const padL = (s, n) => ' '.repeat(Math.max(0, n - s.length)) + s;
const effortStyle = { low: 'green', medium: 'yellow', high: 'red' };

export function renderTerminal({ audit, inventories, prices, color = false, top = 12 }) {
  const p = makePaint(color);
  const { summary, findings } = audit;
  const synthetic = inventories.every((i) => i.meta.synthetic);
  const lines = [];
  lines.push('');
  lines.push(p('bold', 'Cloud cost audit') + (synthetic ? p('yellow', '   SYNTHETIC DEMO DATA (fictional company)') : ''));
  lines.push(p('dim', inventories.map((i) => i.meta.label ?? i.meta.account).join('  +  ')));
  lines.push('');
  lines.push(`${p('bold', 'Estimated saving')}   ${p('green', `${moneyExact(summary.totalMonthlySaving)} / month`)}   ${p('dim', `(${money(summary.totalAnnualSaving)} / year, ${summary.findingCount} findings)`)}`);
  lines.push(`${p('bold', 'Quick wins')}         ${moneyExact(summary.quickWinMonthlySaving)} / month from ${summary.quickWinCount} low-effort, low-risk fixes`);
  lines.push('');
  lines.push(p('bold', 'By category'));
  const max = Math.max(1, ...summary.byCategory.map((c) => c.monthlySaving));
  for (const c of summary.byCategory) {
    const bar = '█'.repeat(Math.max(1, Math.round((c.monthlySaving / max) * 28)));
    lines.push(`  ${pad(c.key, 22)} ${padL(moneyExact(c.monthlySaving), 9)}  ${p('cyan', bar)} ${p('dim', `${pct(c.monthlySaving, summary.totalMonthlySaving)}%`)}`);
  }
  lines.push('');
  lines.push(p('bold', `Top ${Math.min(top, findings.length)} findings, ranked by saving over effort`));
  lines.push(p('dim', `  ${padL('#', 2)}  ${padL('$/month', 9)}  ${pad('effort', 6)}  ${pad('risk', 6)}  ${pad('cloud', 5)}  finding`));
  for (const f of findings.slice(0, top)) {
    lines.push(`  ${padL(String(f.rank), 2)}  ${padL(moneyExact(f.monthlySaving), 9)}  ${p(effortStyle[f.effort], pad(f.effort, 6))}  ${p(effortStyle[f.risk], pad(f.risk, 6))}  ${pad(f.provider, 5)}  ${f.title}: ${p('dim', f.resource.name)}`);
  }
  if (findings.length > top) lines.push(p('dim', `  … and ${findings.length - top} more in the JSON and HTML reports`));
  if (audit.errors.length) {
    lines.push('');
    lines.push(p('red', `${audit.errors.length} rule(s) failed and were skipped:`));
    for (const e of audit.errors) lines.push(`  ${e.ruleId}: ${e.message}`);
  }
  const skipped = inventories.flatMap((i) => (i.meta.skipped ?? []).map((s) => ({ ...s, account: i.meta.account })));
  if (skipped.length) {
    lines.push('');
    lines.push(p('yellow', `${skipped.length} collection step(s) could not read data (see the report's limits section):`));
    for (const s of skipped.slice(0, 5)) lines.push(`  ${s.step}: ${s.reason}`);
  }
  lines.push('');
  lines.push(p('dim', `Prices: ${prices.version} (${prices.date}), indicative list prices, not live. Estimates, not invoices.`));
  lines.push('');
  return lines.join('\n');
}
