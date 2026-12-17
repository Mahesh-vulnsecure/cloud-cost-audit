# cloud-cost-audit

**A read-only command-line tool that inspects an Azure subscription or AWS account and produces a prioritised savings report a founder can read.**

▶ [Watch the 2-minute narrated demo](https://mahesh-vulnsecure.github.io/portfolio/assets/videos/cloud-cost-audit-demo.mp4) (synthetic data).

[![CI](https://github.com/Mahesh-vulnsecure/cloud-cost-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/Mahesh-vulnsecure/cloud-cost-audit/actions/workflows/ci.yml)

![Executive summary, savings by category and the top-ranked finding from the HTML report](docs/report-screenshot.png)

*The HTML report, generated from the bundled **synthetic** fixtures for a fictional company. Open the full thing: [docs/sample-report.html](docs/sample-report.html) (download it and open it in a browser; it is one self-contained file).*

> **Honest status.** The Azure and AWS collectors are implemented against the official SDKs and unit-tested with
> **mocked SDK responses only. They have not been run against a live Azure subscription or AWS account.**
> Everything you see in the demo comes from synthetic fixtures. The rule engine, ranking and reports are
> fully tested; the first live run is the real test of the collectors. See [Tested, and not tested](#tested-and-not-tested).

## 60-second quickstart

Needs Node 20 or newer. The demo needs **no `npm install` and no credentials**.

```bash
git clone https://github.com/Mahesh-vulnsecure/cloud-cost-audit.git
cd cloud-cost-audit
node bin/cca.js --demo
```

That audits a synthetic company ("Examplia Labs", one Azure subscription and one AWS account), prints a terminal
summary, and writes `cca-report/report.html` and `cca-report/report.json`. Open the HTML file in a browser.

![Silent recording of the --demo run](docs/demo.svg)

## What you get

- **Terminal summary**: total estimated monthly saving, savings by category, the top findings.
- **HTML report**: one self-contained file with an executive summary, findings ranked by saving over effort, and a method-and-limits section. Each finding shows the resource, the evidence, the estimated monthly saving **with the assumption behind it**, effort, risk, and the exact fix commands. Print it to PDF if you need to send it.
- **JSON**: the same data, for pipelines or your own dashboards.

## 14 rules across both clouds

| Rule | What it finds | Azure | AWS |
|---|---|:-:|:-:|
| `unattached-disk` | Managed disks / EBS volumes attached to nothing | yes | yes |
| `old-snapshot` | Snapshots older than 90 days with no keep tag | yes | yes |
| `stopped-compute` | VMs stopped but still billed (Azure OS-stop) or long-stopped with disks still paid for | yes | yes |
| `idle-compute` | Running VMs with near-zero CPU for 14+ days | yes | yes |
| `oversized-compute` | VMs whose p95 CPU allows one size down | yes | yes |
| `unused-public-ip` | Public / Elastic IPs attached to nothing | yes | yes |
| `idle-load-balancer` | Load balancers and app gateways with no backends or traffic | yes | yes |
| `registry-bloat` | ACR registries / ECR repositories with no retention and stale or untagged images | yes | yes |
| `storage-no-lifecycle` | Blob accounts / S3 buckets with no lifecycle policy | yes | yes |
| `missing-commitment` | Steady 24x7 on-demand VMs with no reservation or savings plan | yes | yes |
| `nonprod-out-of-hours` | Dev / test / staging VMs running nights and weekends | yes | yes |
| `orphaned-nodepool` | AKS pools / EKS node groups with nodes but nothing scheduled | yes | yes |
| `log-retention-excess` | Log Analytics workspaces / CloudWatch log groups retained longer than needed | yes | yes |
| `ai-provisioned-underused` | Provisioned model capacity (Azure OpenAI PTU, Bedrock provisioned throughput) with low utilisation | yes | yes* |

\* On AWS the collector lists provisioned throughput but AWS does not expose a utilisation metric, so this rule
only fires on AWS data that supplies utilisation (for example a fixture). Details of each rule, its thresholds and
its saving arithmetic: [docs/RULES.md](docs/RULES.md).

Every finding carries: **resource, evidence, estimated monthly saving + stated assumption, effort, risk, exact fix**.
Findings are ranked by `monthly saving / effort weight` (low 1, medium 3, high 8), discounted slightly for risk.

## Running it on a real account

Use a dedicated read-only identity. The exact roles and the minimal IAM policy are in
[docs/PERMISSIONS.md](docs/PERMISSIONS.md). The tool only issues list, describe and get calls (two automated tests
enforce that), and it never executes the fix commands it prints.

```bash
npm install                                   # pulls the cloud SDKs (optional dependencies)

# Azure: uses DefaultAzureCredential (env vars, managed identity, `az login`, ...)
node bin/cca.js azure --subscription <subscription-id>

# AWS: uses the standard credential chain; choose regions
node bin/cca.js aws --regions eu-west-1,us-east-1 --account my-company-prod
```

Steps the identity is not allowed to perform are **recorded and shown in the report** ("Data that could not be
collected") rather than silently ignored, so a partial permission set produces an honest, partial report.

Other options: `--out <dir>`, `--format terminal,json,html`, `--top <n>`, `--min-saving <usd>`, `--prices <file>`,
`--window-days <n>`, `--no-color`. Run your own inventory through the engine with
`node bin/cca.js fixture my-inventory.json` (format in [fixtures/README.md](fixtures/README.md)).

## Prices

Estimates come from a small versioned table, [data/prices.json](data/prices.json): rounded pay-as-you-go list prices
with a version, a date and a source note. **No live pricing API is called.** The figures are indicative and rounded; negotiated discounts are not modelled.

- **Verified on 2026-12-16** against Microsoft's Retail Prices API (eastus): Azure VM sizes, public IP, Container Registry storage, Log Analytics retention, Standard SSD/HDD disks, blob tiers, Application Gateway v2 fixed cost, Azure OpenAI provisioned (Global) unit price. And against the JSON behind AWS's pricing pages (US East): EC2 sizes, EBS volume types and snapshots, S3 storage classes.
- **Not verified:** Azure Standard Load Balancer, AWS load balancers, AWS public IPv4, CloudWatch Logs storage, ECR storage, the commitment discount percentages, and the Bedrock model-unit price (a placeholder).
- Basis notes (Premium SSD is the P30 rate, snapshots are the HDD-stored rate, the OpenAI rate is Global not Regional, Application Gateway excludes capacity units) are in the `notes` field of the table.

Re-check against the client's own rates before quoting a saving.

## How it is built

```
src/
  providers/   fixture.js (JSON, no credentials)   azure.js   aws.js   -> normalised Inventory
  rules/       one file per rule, each { id, title, category, providers, evaluate(ctx) -> Finding[] }
  engine.js    runs rules, isolates crashes, ranks, summarises
  report/      terminal.js   json.js   html.js
data/prices.json   fixtures/   tests/   docs/
```

A provider turns a cloud (or a fixture) into the same normalised inventory, so every rule is cloud-agnostic and can
be tested with a hand-built inventory. Adding a rule means adding one file that exports the rule object and listing it
in `src/rules/index.js`; the test helpers in `tests/helpers.js` make a rule test about ten lines.

## Development

```bash
npm install
npm test        # node:test, 65+ tests
npm run lint    # eslint
npm run demo
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs lint and tests on Node 20 and 22, and separately runs the
demo from a bare checkout with no install to prove it needs nothing.

Regenerate the synthetic data, sample report, screenshot and demo recording:

```bash
node scripts/gen-fixtures.js     # fixtures/*.json
node scripts/make-cast.js        # docs/demo.svg (animated terminal recording, no external tool)
bash scripts/screenshot.sh <playwright-docker-image>   # docs/sample-report.html + report-screenshot.png
```

## Tested, and not tested

| Area | Status |
|---|---|
| 14 rules (thresholds, arithmetic, negative cases, fix commands) | Unit-tested on hand-built inventories |
| Ranking, summaries, crash isolation, JSON/HTML/terminal reports, HTML escaping, CLI | Unit- and integration-tested |
| Demo on synthetic fixtures, including things it must *not* flag | Tested |
| Azure collector (`@azure/arm-*`) | **Mocked SDK responses only. Never run against a live subscription.** |
| AWS collector (AWS SDK v3) | **Mocked SDK responses only. Never run against a live account.** |
| Read-only guarantee | Tested on mocks and by source inspection; not verified against real IAM / RBAC |
| Price table | Most compute, disk, storage and OpenAI figures verified 2026-12-16 against the official Azure and AWS price sources; load balancers, AWS public IPv4, log/ECR storage, commitment discounts and the Bedrock value are **not verified** |

## Limits worth knowing

- It does not read your bill; savings are modelled from inventory and list prices.
- Utilisation is CPU-based. Memory, disk I/O and network are not measured, so right-sizing and idle findings need an owner check.
- Findings can overlap. Totals are an upper-bound estimate; the commitment finding is sized after right-sizing to limit double counting.
- Orphaned node pools: AWS pool CPU is derived from member instances and Azure pool CPU is a best-effort platform metric; pod counts are not readable without cluster access, so the report says when a pool is judged on CPU alone.
- Not covered: data transfer, licences, support plans, marketplace items, PaaS services beyond those listed, GCP.

## Licence

MIT. See [LICENSE](LICENSE). All fixture data is synthetic and carries no real company, customer or account information.
