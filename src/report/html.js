import { loadVersion } from '../version.js';
import { money, moneyExact, pct } from './format.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root{--ink:#14202b;--muted:#5b6b7a;--line:#e3e8ee;--bg:#f5f7fa;--card:#fff;--brand:#0f3d5e;--accent:#0e9f6e;--accent-soft:#e3f6ee;--warn:#b7791f;--warn-soft:#fdf3dc;--bad:#c0392b;--bad-soft:#fbe8e5;--blue-soft:#e6f0f8}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:1000px;margin:0 auto;padding:0 24px}
header.top{background:var(--brand);color:#fff;padding:36px 0 30px}
header.top h1{margin:0 0 4px;font-size:28px;letter-spacing:-.01em}
header.top .sub{color:#b9cde0;font-size:14px}
.banner{background:var(--warn-soft);border-left:4px solid var(--warn);color:#6b4a0f;padding:12px 16px;margin:20px 0 0;border-radius:4px;font-size:14px}
section{margin:34px 0}
h2{font-size:20px;margin:0 0 14px;letter-spacing:-.01em}
h3{font-size:15px;margin:18px 0 6px}
.hero{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px}
.kpi .label{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.kpi .value{font-size:34px;font-weight:700;letter-spacing:-.02em;line-height:1.15;margin-top:2px}
.kpi.big .value{color:var(--accent);font-size:42px}
.kpi .note{color:var(--muted);font-size:13px;margin-top:2px}
.lede{font-size:16px;margin:18px 0 0}
ol.top5{margin:10px 0 0;padding-left:20px}
ol.top5 li{margin:5px 0}
.amt{font-weight:600;color:var(--accent);white-space:nowrap}
.bars{display:grid;grid-template-columns:170px 1fr 90px;gap:8px 12px;align-items:center;font-size:14px}
.bar{height:14px;background:var(--blue-soft);border-radius:7px;overflow:hidden}
.bar>i{display:block;height:100%;background:var(--brand);border-radius:7px}
.bars .n{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}
.chip{border:1px solid var(--line);background:#fff;border-radius:999px;padding:4px 12px;font-size:13px;cursor:pointer;color:var(--ink)}
.chip[aria-pressed=true]{background:var(--brand);color:#fff;border-color:var(--brand)}
article.f{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 12px;overflow:hidden}

.fsum::-webkit-details-marker{display:none}
.rank{width:30px;height:30px;border-radius:50%;background:var(--blue-soft);color:var(--brand);display:grid;place-items:center;font-weight:700;font-size:13px}
.ft{font-weight:600}
.fr{color:var(--muted);font-size:13px;word-break:break-all}
.right{text-align:right}
.right .amt{font-size:18px;display:block}
.badges{display:flex;gap:6px;justify-content:flex-end;margin-top:3px}
.b{font-size:11px;padding:2px 8px;border-radius:999px;text-transform:uppercase;letter-spacing:.04em;font-weight:600}
.b.low{background:var(--accent-soft);color:#08704c}.b.medium{background:var(--warn-soft);color:#8a5a0b}.b.high{background:var(--bad-soft);color:var(--bad)}
.b.cloud{background:#eef1f5;color:#44546a}
.body{padding:2px 18px 18px 64px;border-top:1px solid var(--line)}
.body h4{margin:14px 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.body ul{margin:0;padding-left:18px}
.fixbox{position:relative;margin-top:6px}
pre{margin:0;background:#0f1b26;color:#d7e4f0;border-radius:8px;padding:12px 64px 12px 14px;overflow:auto;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all}
button.copy{position:absolute;top:6px;right:6px;font-size:11px;background:#23384a;color:#d7e4f0;border:0;border-radius:4px;padding:3px 8px;cursor:pointer}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.muted{color:var(--muted)}
footer{padding:26px 0 40px;color:var(--muted);font-size:13px}
code.i{background:#eef1f5;padding:1px 5px;border-radius:4px;font-size:12.5px}
@media (max-width:760px){.hero{grid-template-columns:1fr}.bars{grid-template-columns:120px 1fr 70px}.body{padding-left:18px}.fsum{grid-template-columns:30px 1fr!important}.right{grid-column:1/-1;text-align:left}.badges{justify-content:flex-start}}
@media print{body{background:#fff}header.top{-webkit-print-color-adjust:exact;print-color-adjust:exact}article.f{break-inside:avoid}.filters,button.copy{display:none}details:not([open])>.body{display:block}}
`;

const SCRIPT = `
(function(){
  var chips=[].slice.call(document.querySelectorAll('.chip'));
  var cards=[].slice.call(document.querySelectorAll('article.f'));
  chips.forEach(function(c){c.addEventListener('click',function(){
    chips.forEach(function(x){x.setAttribute('aria-pressed','false')});
    c.setAttribute('aria-pressed','true');
    var k=c.getAttribute('data-cat');
    cards.forEach(function(a){a.style.display=(k==='*'||a.getAttribute('data-cat')===k)?'':'none'});
  })});
  [].slice.call(document.querySelectorAll('button.copy')).forEach(function(b){b.addEventListener('click',function(e){
    e.preventDefault();var t=b.parentNode.querySelector('pre').innerText;
    if(navigator.clipboard){navigator.clipboard.writeText(t).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1200)})}
  })});
})();
`;

function topCategoryText(summary) {
  const c = summary.byCategory[0];
  return c ? `${c.key} (${moneyExact(c.monthlySaving)}/month)` : 'none';
}

function lede(audit, accounts) {
  const { summary, findings } = audit;
  if (!findings.length) return 'No savings opportunities were found with the rules in this version. That is a good result, but see the limits section for what was not checked.';
  const top = findings[0];
  const cloudBits = summary.byProvider.map((p) => `${moneyExact(p.monthlySaving)} on ${p.key === 'azure' ? 'Azure' : 'AWS'}`).join(' and ');
  return `Across ${accounts.length} account${accounts.length > 1 ? 's' : ''}, ${summary.findingCount} findings add up to an estimated <strong>${moneyExact(summary.totalMonthlySaving)} a month</strong> (${cloudBits}). `
    + `${summary.quickWinCount} of them are low-effort, low-risk and worth ${moneyExact(summary.quickWinMonthlySaving)} a month by themselves: start there. `
    + `The single best-ranked action is <em>${esc(top.title.toLowerCase())}</em> on <code class="i">${esc(top.resource.name)}</code>.`;
}

function findingCard(f) {
  return `
<article class="f" data-cat="${esc(f.category)}">
  <details${f.rank === 1 ? " open" : ""}>
    <summary class="fsum" style="list-style:none;cursor:pointer;display:grid;grid-template-columns:34px 1fr auto;gap:12px;align-items:center;padding:14px 18px">
      <span class="rank">${f.rank}</span>
      <span><span class="ft">${esc(f.title)}</span><br><span class="fr">${esc(f.resource.name)}${f.resource.region && f.resource.region !== 'multiple' ? ` &middot; ${esc(f.resource.region)}` : ''}</span></span>
      <span class="right"><span class="amt">${moneyExact(f.monthlySaving)}/mo</span>
        <span class="badges"><span class="b cloud">${esc(f.provider)}</span><span class="b ${f.effort}" title="Effort">effort ${esc(f.effort)}</span><span class="b ${f.risk}" title="Risk">risk ${esc(f.risk)}</span></span></span>
    </summary>
    <div class="body">
      <h4>Evidence</h4><ul>${f.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
      <h4>Estimated saving and assumption</h4><p style="margin:0">${moneyExact(f.monthlySaving)} per month (${money(f.monthlySaving * 12)} a year). ${esc(f.assumption)}</p>
      <h4>The fix</h4><p style="margin:0 0 6px">${esc(f.fix.summary)}</p>
      <div class="fixbox"><button class="copy" type="button">Copy</button><pre>${esc(f.fix.commands.join('\n'))}</pre></div>
      <h4>Category and rule</h4><p style="margin:0" class="muted">${esc(f.category)} &middot; <code class="i">${esc(f.ruleId)}</code> &middot; account ${esc(f.account)}</p>
    </div>
  </details>
</article>`;
}

export function renderHtml({ audit, inventories, prices, rules, generatedAt = new Date() }) {
  const { summary, findings } = audit;
  const synthetic = inventories.every((i) => i.meta.synthetic);
  const accounts = inventories.map((i) => i.meta);
  const maxCat = Math.max(1, ...summary.byCategory.map((c) => c.monthlySaving));
  const skipped = inventories.flatMap((i) => (i.meta.skipped ?? []).map((s) => ({ ...s, account: i.meta.account })));
  const cats = summary.byCategory.map((c) => c.key);
  const top5 = findings.slice(0, 5);
  const resourceCount = inventories.reduce((n, i) => n + i.resources.length, 0);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cloud cost audit${synthetic ? ' (synthetic demo)' : ''}</title>
<style>${CSS}</style>
</head>
<body>
<header class="top"><div class="wrap">
  <h1>Cloud cost audit</h1>
  <div class="sub">${esc(accounts.map((a) => a.label ?? a.account).join('  |  '))}</div>
  <div class="sub">Data as of ${esc(accounts.map((a) => a.collectedAt).sort().pop()?.slice(0, 10) ?? '')} &middot; report generated ${esc(generatedAt.toISOString().slice(0, 10))} &middot; prices ${esc(prices.version)}</div>
  ${synthetic ? banner(accounts[0].notice) : ''}
</div></header>

<main class="wrap">
<section id="summary">
  <h2>Executive summary</h2>
  <div class="hero">
    <div class="card kpi big"><div class="label">Estimated monthly saving</div><div class="value">${moneyExact(summary.totalMonthlySaving)}</div><div class="note">${money(summary.totalAnnualSaving)} a year at list prices</div></div>
    <div class="card kpi"><div class="label">Findings</div><div class="value">${summary.findingCount}</div><div class="note">across ${resourceCount} inspected resources</div></div>
    <div class="card kpi"><div class="label">Quick wins</div><div class="value">${moneyExact(summary.quickWinMonthlySaving)}</div><div class="note">${summary.quickWinCount} fixes, low effort and low risk</div></div>
  </div>
  <p class="lede">${lede(audit, accounts)}</p>
  ${top5.length ? `<h3>Do these first</h3><ol class="top5">${top5.map((f) => `<li>${esc(f.title)}: <code class="i">${esc(f.resource.name)}</code> <span class="amt">${moneyExact(f.monthlySaving)}/mo</span> <span class="muted">(effort ${esc(f.effort)}, risk ${esc(f.risk)})</span></li>`).join('')}</ol>` : ''}
  <p class="muted" style="font-size:13px;margin-top:14px">Largest category: ${esc(topCategoryText(summary))}. Savings are estimates at indicative list prices; see the method and limits section before quoting them.</p>
</section>

<section id="categories">
  <h2>Where the savings are</h2>
  <div class="card"><div class="bars">
    ${summary.byCategory.map((c) => `<div>${esc(c.key)} <span class="muted">(${c.count})</span></div><div class="bar"><i style="width:${Math.max(2, Math.round((c.monthlySaving / maxCat) * 100))}%"></i></div><div class="n">${moneyExact(c.monthlySaving)}</div>`).join('')}
  </div></div>
</section>

<section id="findings">
  <h2>Findings, ranked by saving over effort</h2>
  <p class="muted" style="margin-top:-6px">Rank = monthly saving divided by effort (low = 1, medium = 3, high = 8), discounted slightly for risk. Click a finding for evidence and the exact fix.</p>
  <div class="filters" role="group" aria-label="Filter by category">
    <button class="chip" type="button" data-cat="*" aria-pressed="true">All (${findings.length})</button>
    ${cats.map((c) => `<button class="chip" type="button" data-cat="${esc(c)}" aria-pressed="false">${esc(c)}</button>`).join('')}
  </div>
  ${findings.map(findingCard).join('\n')}
</section>

<section id="method">
  <h2>Method and limits</h2>
  <div class="card">
    <h3 style="margin-top:0">How this was produced</h3>
    <ul>
      <li><strong>Read-only.</strong> The collectors only call list, describe and get operations and never change anything. The exact minimal role or policy is documented in <code class="i">docs/PERMISSIONS.md</code>.</li>
      <li><strong>Inventory and metrics.</strong> ${resourceCount} resources across ${accounts.length} account${accounts.length > 1 ? 's' : ''}; CPU and utilisation metrics summarised over ${esc([...new Set(accounts.map((a) => a.windowDays))].join('/'))} days.</li>
      <li><strong>Prices.</strong> Price table <code class="i">${esc(prices.version)}</code> dated ${esc(prices.date)}, ${esc(prices.currency)}. ${esc(prices.source)}</li>
      <li><strong>Ranking.</strong> Monthly saving divided by effort weight (low 1, medium 3, high 8), divided by a small risk factor (1, 1.25, 1.6).</li>
    </ul>
    <h3>What this report does not do</h3>
    <ul>
      <li>It does not read your bill. Savings are modelled from resource inventory and list prices, so negotiated discounts (EA, MACC, EDP, private pricing) will change the figures.</li>
      <li>Utilisation is CPU based. Memory, disk I/O and network were not measured, so every right-sizing and idle-VM finding needs an owner check before action.</li>
      <li>Findings can overlap (for example a right-sizing change and a schedule on the same VM). Totals are therefore an upper-bound estimate, not a guarantee; the commitment finding is sized after right-sizing to limit double counting.</li>
      <li>Software licences, data transfer, support plans, marketplace items and PaaS services outside the rules below are not covered.</li>
      <li>Fix commands are suggestions for a human to review. They need write permissions, which this tool never requests or uses.</li>
    </ul>
    ${skipped.length ? `<h3>Data that could not be collected</h3><table><thead><tr><th>Step</th><th>Reason</th></tr></thead><tbody>${skipped.slice(0, 30).map((s) => `<tr><td>${esc(s.step)}</td><td>${esc(s.reason)}</td></tr>`).join('')}</tbody></table>` : ''}
    <h3>Rules evaluated</h3>
    <table><thead><tr><th>Rule</th><th>Category</th><th>What it checks</th></tr></thead><tbody>
      ${rules.map((r) => `<tr><td><code class="i">${esc(r.id)}</code></td><td>${esc(r.category)}</td><td>${esc(r.description)}</td></tr>`).join('')}
    </tbody></table>
  </div>
</section>
</main>

<footer><div class="wrap">Generated by cloud-cost-audit v${esc(loadVersion())} (MIT). ${pct(summary.quickWinMonthlySaving, summary.totalMonthlySaving)}% of the estimated saving is in low-effort, low-risk fixes. ${synthetic ? 'This report contains only synthetic data.' : ''}</div></footer>
<script>${SCRIPT}</script>
</body>
</html>
`;
}


function banner(notice) {
  const text = notice ?? 'SYNTHETIC DATA. Every resource and number in this report was invented for demonstration.';
  const i = text.indexOf('. ');
  return `<div class="banner"><strong>${esc(i > 0 ? text.slice(0, i + 1) : text)}</strong>${i > 0 ? ` ${esc(text.slice(i + 2))}` : ''}</div>`;
}
