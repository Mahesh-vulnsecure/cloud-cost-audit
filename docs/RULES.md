# Rule reference

Each rule is one file in `src/rules/` exporting `{ id, title, category, providers, description, evaluate(ctx) }`.
`evaluate` receives `{ inventory, resources, prices, now, options }` and returns findings:
`{ resource, evidence[], monthlySaving, assumption, effort, risk, fix: { summary, commands[] } }`.
The engine adds `ruleId`, `category`, `provider`, `account`, `rank` and `priority`, and isolates any rule that throws.

All thresholds below are defaults and can be overridden through `options` (see `OPTION_DEFAULTS` in
`src/rules/_util.js`). All prices come from `data/prices.json`.

Ranking: `priority = monthlySaving / effortWeight / riskWeight`, where effort is low 1, medium 3, high 8 and risk is
low 1, medium 1.25, high 1.6.

| Rule | Flags when | Saving = | Effort / risk |
|---|---|---|---|
| `unattached-disk` | Disk / volume not attached, and (detached 7+ days or detach date unknown). One finding per account. | provisioned GB x list price of its SKU, gross of an optional final snapshot | low / low |
| `old-snapshot` | Snapshot older than 90 days, no `retain` / `keep` tag. One finding per account. | stored GB (50% of provisioned when unknown, because snapshots are incremental) x snapshot price | low / low, medium if a source disk no longer exists |
| `stopped-compute` | Azure VM in OS-stopped (not deallocated) state; or any VM stopped 30+ days that still has disks | Azure: full compute price. Otherwise: price of its attached disks | low / low (azure stopped), medium (long-stopped) |
| `idle-compute` | Running 14+ days of metrics, p95 CPU < 5% and peak < 15%, not a scale-set / node-pool member | full compute price of the VM | low / medium |
| `oversized-compute` | p95 CPU <= 35% and average <= 15% (so the halved size stays under 70% p95), a smaller size exists in the same family. One finding per account. | current minus next-size-down compute price | medium / medium |
| `unused-public-ip` | Public / Elastic IP not associated. One finding per account. | count x public IPv4 price | low / low |
| `idle-load-balancer` | No backend targets, or under 100 requests a day | fixed monthly price of that balancer kind | low / low (empty), medium (quiet) |
| `registry-bloat` | No retention / lifecycle policy and 5+ GB of untagged or stale images (tagged, older than 90 days, beyond newest 10 per repository) | (billable GB now - billable GB after) x storage price, after the tier's included GB | low / low |
| `storage-no-lifecycle` | 100+ GB on the hot tier, lifecycle policy confirmed absent | cold fraction (measured, else assumed 40%) x GB x (hot - cool price) | low / low |
| `missing-commitment` | 2+ production VMs, on-demand, running 24x7 for 60+ days, account coverage under 60% | 70% of steady spend (after right-sizing) x 1-year plan discount | low / medium |
| `nonprod-out-of-hours` | VMs tagged dev / test / qa / staging etc., on-demand, no schedule, off-hours CPU < 5%. One finding per account. | compute price x (1 - 60 business hours / 168) | medium / low |
| `orphaned-nodepool` | User node pool with nodes and zero pods, or (pods unknown) p95 node CPU < 5% | nodes x VM price | low / medium |
| `log-retention-excess` | Retention over 90 days (30 non-prod), or never-expire | storage removed x retention price (Azure: only beyond 31 free days) | low / low |
| `ai-provisioned-underused` | Provisioned capacity with p95 utilisation under 40% | (units - right-sized units) x hourly price x 730; right-sized = ceil(units x p95 / 70%), never below the deployment minimum | medium / medium |

## Deliberate non-findings

The rules are written to stay quiet when the evidence does not support a claim. The synthetic fixtures include cases
for each of these, and the tests assert they are not flagged:

- a nightly batch VM with a low average but a 71% p95 (not oversized);
- a dev VM that already has an auto-shutdown schedule;
- a registry that already has a retention policy;
- log retention already at the target;
- a disk detached two days ago;
- well-utilised databases;
- stores whose lifecycle policy status could not be read (unknown is not the same as absent).

## Writing a rule

1. Create `src/rules/my-rule.js` exporting the rule object.
2. Add it to `src/rules/index.js` and use an existing category from `src/model.js`.
3. Write the tests next to the others in `tests/rules.test.js` using the helpers in `tests/helpers.js`: one case that
   fires (check the saving arithmetic), and the cases that must not fire.
4. If it needs data the collectors do not yet gather, add it to the normalised `props` in `azure.js` / `aws.js`, and to
   the fixture generator.
