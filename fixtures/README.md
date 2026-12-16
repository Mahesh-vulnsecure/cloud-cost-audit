# Synthetic fixtures

**Everything in this folder is invented.** "Examplia Labs" is a fictional company. The
subscription id is the all-zeros placeholder, the AWS account id is the one used in AWS
documentation examples, and every resource name, size, age and utilisation figure was made up
to exercise the audit rules. Nothing was read from a real cloud account.

| File | What it is |
|---|---|
| `examplia-azure.json` | Fictional Azure subscription, 106 resources |
| `examplia-aws.json` | Fictional AWS account, 187 resources |

They are generated deterministically by `scripts/gen-fixtures.js`; edit that script and run
`node scripts/gen-fixtures.js` rather than hand-editing the JSON.

The data deliberately includes things the audit must **leave alone** (a bursty batch VM, a VM with
an auto-shutdown schedule, a registry that already has retention, compliant log retention, a
recently detached disk), so the demo also shows what is not flagged.

## Format

Each file is one inventory: `{ meta, resources[] }`. `meta` names the provider, account, label and
collection window. Each resource has a normalised `type` (`vm`, `disk`, `snapshot`, `public_ip`,
`load_balancer`, `container_registry`, `object_store`, `k8s_node_pool`, `log_store`,
`ai_deployment`), `tags`, `props`, and for compute an optional metric summary
(`cpuAvg`, `cpuP95`, `cpuMax`, `offHoursCpuAvg` over `windowDays`). The real collectors emit the
same shape, so any inventory can be audited with `cloud-cost-audit fixture <file>`.
