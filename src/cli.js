import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPrices } from './pricing.js';
import { runAudit } from './engine.js';
import { rules as allRules } from './rules/index.js';
import { loadFixtures, DEFAULT_FIXTURE_DIR } from './providers/fixture.js';
import { renderTerminal } from './report/terminal.js';
import { renderHtml } from './report/html.js';
import { buildJson } from './report/json.js';
import { loadVersion } from './version.js';

const HELP = `cloud-cost-audit ${loadVersion()}
Read-only Azure and AWS cost audit. Produces a prioritised savings report.

Usage
  cloud-cost-audit --demo                       Run on bundled synthetic fixtures (no credentials)
  cloud-cost-audit fixture <file|dir> ...       Run on your own fixture JSON files
  cloud-cost-audit azure --subscription <id>    Audit an Azure subscription (read-only)
  cloud-cost-audit aws [--regions a,b]          Audit an AWS account (read-only)

Options
  --out <dir>          Where to write report.html and report.json (default ./cca-report)
  --format <list>      Any of: terminal,json,html (default all)
  --top <n>            Rows in the terminal summary (default 12)
  --min-saving <usd>   Hide findings below this monthly saving
  --prices <file>      Use a different price table
  --window-days <n>    Metric window for live collectors (default 30)
  --account <label>    Account label for AWS (default "aws-account")
  --color / --no-color Force or disable ANSI colour in the terminal summary
  --help, --version

The azure and aws commands authenticate with the standard credential chain
(DefaultAzureCredential / AWS default provider). Use a read-only role: see
docs/PERMISSIONS.md.`;

export async function main(argv = process.argv.slice(2), io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s), isTTY: process.stdout.isTTY }) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        demo: { type: 'boolean' }, out: { type: 'string' }, format: { type: 'string' }, top: { type: 'string' },
        'min-saving': { type: 'string' }, prices: { type: 'string' }, 'window-days': { type: 'string' },
        subscription: { type: 'string' }, regions: { type: 'string' }, account: { type: 'string' },
        'no-color': { type: 'boolean' }, color: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    io.err(`${e.message}\n\n${HELP}\n`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) { io.out(`${HELP}\n`); return 0; }
  if (v.version) { io.out(`${loadVersion()}\n`); return 0; }

  const cmd = v.demo ? 'demo' : positionals[0];
  if (!cmd) { io.err(`${HELP}\n`); return 2; }

  const formats = new Set((v.format ?? 'terminal,json,html').split(',').map((s) => s.trim()));
  for (const f of formats) if (!['terminal', 'json', 'html'].includes(f)) { io.err(`Unknown format "${f}"\n`); return 2; }
  const prices = loadPrices(v.prices);
  const windowDays = Number(v['window-days'] ?? 30);
  const log = (m) => io.err(`  ${m}\n`);

  let inventories;
  try {
    if (cmd === 'demo') inventories = loadFixtures([DEFAULT_FIXTURE_DIR]);
    else if (cmd === 'fixture') {
      if (positionals.length < 2) { io.err('fixture needs at least one file or directory\n'); return 2; }
      inventories = loadFixtures(positionals.slice(1));
    } else if (cmd === 'azure') {
      const subscriptionId = v.subscription ?? process.env.AZURE_SUBSCRIPTION_ID;
      if (!subscriptionId) { io.err('azure needs --subscription <id> (or AZURE_SUBSCRIPTION_ID)\n'); return 2; }
      let DefaultAzureCredential;
      try { ({ DefaultAzureCredential } = await import('@azure/identity')); } catch { io.err('Missing @azure/identity. Run "npm install".\n'); return 1; }
      const { collectAzure } = await import('./providers/azure.js');
      io.err('Collecting from Azure (read-only)...\n');
      inventories = [await collectAzure({ subscriptionId, credential: new DefaultAzureCredential(), windowDays, log })];
    } else if (cmd === 'aws') {
      const regions = (v.regions ?? process.env.AWS_REGION ?? 'us-east-1').split(',').map((s) => s.trim()).filter(Boolean);
      const { collectAws } = await import('./providers/aws.js');
      io.err(`Collecting from AWS regions ${regions.join(', ')} (read-only)...\n`);
      inventories = [await collectAws({ accountId: v.account ?? 'aws-account', regions, windowDays, log })];
    } else {
      io.err(`Unknown command "${cmd}"\n\n${HELP}\n`);
      return 2;
    }
  } catch (e) {
    io.err(`Error: ${e.message}\n`);
    return 1;
  }

  const audit = runAudit({ inventories, rules: allRules, prices });
  const min = Number(v['min-saving'] ?? 0);
  if (min > 0) {
    audit.findings = audit.findings.filter((f) => f.monthlySaving >= min);
    audit.findings.forEach((f, i) => { f.rank = i + 1; });
    const { summarise } = await import('./engine.js');
    audit.summary = summarise(audit.findings, inventories, new Set(audit.summary.rulesRun));
  }

  const color = v.color || (!v['no-color'] && io.isTTY && !process.env.NO_COLOR);
  if (formats.has('terminal')) io.out(renderTerminal({ audit, inventories, prices, color, top: Number(v.top ?? 12) }));
  const outDir = v.out ?? 'cca-report';
  const generatedAt = new Date();
  const written = [];
  if (formats.has('json') || formats.has('html')) mkdirSync(outDir, { recursive: true });
  if (formats.has('json')) {
    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(buildJson({ audit, prices, inventories, rules: allRules, generatedAt }), null, 2)}\n`);
    written.push(join(outDir, 'report.json'));
  }
  if (formats.has('html')) {
    writeFileSync(join(outDir, 'report.html'), renderHtml({ audit, inventories, prices, rules: allRules, generatedAt }));
    written.push(join(outDir, 'report.html'));
  }
  if (written.length) io.out(`Wrote:\n${written.map((w) => `  ${w}`).join('\n')}\n`);
  return audit.errors.length ? 3 : 0;
}
