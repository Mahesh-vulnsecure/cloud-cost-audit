import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFixtures } from '../src/providers/fixture.js';
import { runAudit } from '../src/engine.js';
import { rules } from '../src/rules/index.js';
import { renderTerminal } from '../src/report/terminal.js';
import { renderHtml } from '../src/report/html.js';
import { buildJson } from '../src/report/json.js';
import { main } from '../src/cli.js';
import { prices } from './helpers.js';

const inventories = loadFixtures();
const audit = runAudit({ inventories, rules, prices });

test('fixtures are labelled synthetic and valid', () => {
  assert.equal(inventories.length, 2);
  for (const inv of inventories) {
    assert.equal(inv.meta.synthetic, true);
    assert.match(inv.meta.notice, /SYNTHETIC/);
    assert.match(inv.meta.label, /synthetic/i);
  }
  const files = readdirSync(new URL('../fixtures/', import.meta.url));
  assert.ok(files.includes('README.md'), 'fixtures/README.md explains the data is invented');
});

test('the demo audit exercises every rule and every finding is complete', () => {
  assert.deepEqual(audit.errors, []);
  const fired = new Set(audit.findings.map((f) => f.ruleId));
  for (const r of rules) assert.ok(fired.has(r.id), `rule ${r.id} never fires on the fixtures`);
  for (const f of audit.findings) {
    assert.ok(f.resource.id && f.evidence.length && f.assumption && f.fix.commands.length, f.ruleId);
    assert.ok(Number.isFinite(f.monthlySaving) && f.monthlySaving > 0, `${f.ruleId} saving ${f.monthlySaving}`);
    assert.ok(['low', 'medium', 'high'].includes(f.effort) && ['low', 'medium', 'high'].includes(f.risk));
  }
  const clouds = new Set(audit.findings.map((f) => f.provider));
  assert.deepEqual([...clouds].sort(), ['aws', 'azure']);
  assert.ok(audit.summary.totalMonthlySaving > 5000);
});

test('the demo does not flag the things it should leave alone', () => {
  const names = audit.findings.flatMap((f) => [f.resource.name, ...f.evidence]).join('\n');
  assert.doesNotMatch(names, /etl-nightly-01/, 'bursty batch VM must not be called oversized');
  assert.ok(!audit.findings.filter((f) => f.ruleId === 'nonprod-out-of-hours').some((f) => f.evidence.join(' ').includes('dev-sandbox-01')), 'VM with a schedule is not out-of-hours');
  assert.doesNotMatch(names, /examplialabsprodacr/, 'registry with retention is fine');
  assert.doesNotMatch(names, /law-security/, 'compliant retention is fine');
  assert.doesNotMatch(names, /new-detached-disk/, 'recently detached disk is not flagged');
  assert.doesNotMatch(names, /sql-primary-01|pg-primary/, 'well-used databases are fine');
});

test('findings are ranked by priority, best first', () => {
  const p = audit.findings.map((f) => f.priority);
  assert.deepEqual(p, [...p].sort((a, b) => b - a));
});

test('terminal report has no colour codes unless asked, and shows the headline number', () => {
  const plain = renderTerminal({ audit, inventories, prices, color: false });
  assert.ok(!plain.includes('\u001b['));
  assert.match(plain, /SYNTHETIC/);
  assert.match(plain, /Estimated saving/);
  assert.ok(renderTerminal({ audit, inventories, prices, color: true }).includes('\u001b['));
});

test('html report is self-contained and carries the required sections', () => {
  const html = renderHtml({ audit, inventories, prices, rules, generatedAt: new Date('2026-12-16T00:00:00Z') });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /Executive summary/);
  assert.match(html, /Findings, ranked by saving over effort/);
  assert.match(html, /Method and limits/);
  assert.match(html, /SYNTHETIC DATA./);
  assert.match(html, /Estimated monthly saving/);
  assert.doesNotMatch(html, /<link\b/i, 'no external stylesheets');
  assert.doesNotMatch(html, /<script[^>]+src=/i, 'no external scripts');
  assert.doesNotMatch(html, /(src|href)=["']https?:/i, 'no external resources');
  assert.doesNotMatch(html, /url\(\s*['"]?https?:/i);
  assert.equal((html.match(/<article class="f"/g) ?? []).length, audit.findings.length);
});

test('html report escapes untrusted text from resource names and tags', () => {
  const evil = structuredClone(inventories[0]);
  const target = evil.resources.find((r) => r.type === 'public_ip' && !r.props.associated);
  target.name = '<img src=x onerror=alert(1)>';
  const a = runAudit({ inventories: [evil], rules, prices });
  const html = renderHtml({ audit: a, inventories: [evil], prices, rules });
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
});

test('json report has the documented shape', () => {
  const j = buildJson({ audit, prices, inventories, rules, generatedAt: new Date('2026-12-16T00:00:00Z') });
  assert.equal(j.synthetic, true);
  assert.equal(j.priceTable.version, prices.version);
  assert.equal(j.findings.length, audit.findings.length);
  assert.equal(j.rules.length, rules.length);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(j)));
});

function capture() {
  const out = []; const err = [];
  return { io: { out: (s) => out.push(s), err: (s) => err.push(s), isTTY: false }, out, err };
}

test('cli --demo writes JSON and HTML and exits 0 with zero credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cca-'));
  const c = capture();
  const code = await main(['--demo', '--out', dir], c.io);
  assert.equal(code, 0);
  assert.ok(existsSync(join(dir, 'report.html')) && existsSync(join(dir, 'report.json')));
  assert.match(c.out.join(''), /Estimated saving/);
  const json = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
  assert.ok(json.findings.length > 10);
});

test('cli handles bad input with exit code 2 and a helpful message', async () => {
  for (const args of [[], ['--format', 'pdf', '--demo'], ['nonsense'], ['--bogus-flag'], ['fixture'], ['azure']]) {
    const c = capture();
    const saved = process.env.AZURE_SUBSCRIPTION_ID;
    delete process.env.AZURE_SUBSCRIPTION_ID;
    const code = await main(args, c.io);
    if (saved) process.env.AZURE_SUBSCRIPTION_ID = saved;
    assert.equal(code, 2, `args ${JSON.stringify(args)}`);
    assert.ok(c.err.join('').length > 0);
  }
  const c = capture();
  assert.equal(await main(['--help'], c.io), 0);
  assert.match(c.out.join(''), /--demo/);
  assert.equal(await main(['--version'], capture().io), 0);
});

test('cli --min-saving filters and re-ranks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cca-'));
  const c = capture();
  assert.equal(await main(['--demo', '--out', dir, '--min-saving', '500', '--format', 'json'], c.io), 0);
  const json = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
  assert.ok(json.findings.length > 0 && json.findings.every((f) => f.monthlySaving >= 500));
  assert.deepEqual(json.findings.map((f) => f.rank), json.findings.map((_, i) => i + 1));
});

test('cli can audit a user-supplied fixture file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cca-'));
  const c = capture();
  const file = new URL('../fixtures/examplia-aws.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  assert.equal(await main(['fixture', file, '--out', dir, '--format', 'json'], c.io), 0);
  const json = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
  assert.deepEqual([...new Set(json.findings.map((f) => f.provider))], ['aws']);
});
