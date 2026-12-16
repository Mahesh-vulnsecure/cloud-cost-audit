#!/usr/bin/env node
/* eslint-disable no-control-regex -- parsing ANSI escape sequences is the point of this script */
/**
 * Builds docs/demo.svg: a silent, looping terminal "recording" of `--demo`.
 *
 * It runs the real CLI (colour forced on), converts the ANSI output to SVG text, and reveals it
 * line by line with CSS animation. No screen recorder, no paid tool: plain Node, zero dependencies.
 * GitHub renders animated SVGs referenced from an <img> tag.
 *
 *   node scripts/make-cast.js
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMMAND = 'npx cloud-cost-audit --demo';
const run = spawnSync(process.execPath, ['bin/cca.js', '--demo', '--color', '--top', '10', '--format', 'terminal'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '' } });
if (run.status !== 0) { console.error(run.stderr); process.exit(1); }

const PALETTE = { 1: '#ffffff', 2: '#7d8b99', 31: '#ff6b6b', 32: '#4ade80', 33: '#fbbf24', 34: '#60a5fa', 36: '#22d3ee' };
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** Convert one ANSI-coloured line to [{text, fill, bold}] runs. */
function runs(line) {
  const out = []; let fill = '#d7e4f0'; let bold = false;
  for (const part of line.split(/(\u001b\[\d+m)/)) {
    const m = /^\u001b\[(\d+)m$/.exec(part);
    if (m) {
      const c = Number(m[1]);
      if (c === 0) { fill = '#d7e4f0'; bold = false; } else if (c === 1) bold = true; else if (PALETTE[c]) fill = PALETTE[c];
    } else if (part) out.push({ text: part, fill, bold });
  }
  return out;
}
const visibleLength = (line) => line.replace(/\u001b\[\d+m/g, '').length;

const lines = run.stdout.replace(/\n+$/, '').split('\n');
const CH = 7.9; const LH = 19; const PADX = 22; const TOP = 52;
const cols = Math.max(COMMAND.length + 2, ...lines.map(visibleLength));
const width = Math.ceil(cols * CH + PADX * 2);
const height = TOP + (lines.length + 3) * LH + 24;
const LOOP = 22; // seconds
const HOLD_FROM = 0.93;

// Reveal schedule (fraction of LOOP): command typed first, then output in short bursts.
const t0 = 0.04; const t1 = 0.12;
const at = (i) => t1 + ((HOLD_FROM - 0.06 - t1) * i) / Math.max(1, lines.length - 1);

let css = `.t{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,"DejaVu Sans Mono",monospace;white-space:pre}.b{font-weight:700}`;
const body = [];
const row = (i, content, start) => {
  const y = TOP + (i + 1) * LH;
  css += `@keyframes k${i}{0%,${(start * 100).toFixed(2)}%{opacity:0}${(start * 100 + 0.01).toFixed(2)}%,${(HOLD_FROM * 100).toFixed(1)}%{opacity:1}${(HOLD_FROM * 100 + 2).toFixed(1)}%,100%{opacity:0}}.r${i}{opacity:0;animation:k${i} ${LOOP}s linear infinite}`;
  body.push(`<g class="r${i}"><text class="t" x="${PADX}" y="${y}">${content}</text></g>`);
};

row(0, `<tspan fill="#4ade80">$</tspan> <tspan fill="#ffffff">${esc(COMMAND)}</tspan>`, t0);
lines.forEach((line, i) => {
  const spans = runs(line).map((r) => `<tspan fill="${r.fill}"${r.bold ? ' class="b"' : ''}>${esc(r.text)}</tspan>`).join('');
  row(i + 2, spans || ' ', at(i));
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Silent terminal recording of cloud-cost-audit --demo on synthetic data">
<title>cloud-cost-audit --demo (synthetic data, silent recording)</title>
<style>${css}</style>
<rect width="${width}" height="${height}" rx="10" fill="#0f1b26"/>
<rect width="${width}" height="34" rx="10" fill="#1b2b3a"/><rect y="24" width="${width}" height="10" fill="#1b2b3a"/>
<circle cx="20" cy="17" r="6" fill="#ff5f56"/><circle cx="40" cy="17" r="6" fill="#ffbd2e"/><circle cx="60" cy="17" r="6" fill="#27c93f"/>
<text x="${width / 2}" y="22" fill="#7d8b99" text-anchor="middle" font-family="sans-serif" font-size="12">cloud-cost-audit: demo on synthetic data (no credentials)</text>
${body.join('\n')}
</svg>
`;
writeFileSync(join(root, 'docs', 'demo.svg'), svg);
console.log(`wrote docs/demo.svg (${width}x${height}, ${lines.length} lines)`);
