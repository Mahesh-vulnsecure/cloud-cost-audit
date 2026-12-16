import { ofType, ref, rgOf, usd, opt, round2 } from './_util.js';
import { isNonProd } from '../model.js';

export default {
  id: 'log-retention-excess',
  title: 'Log retention longer than needed',
  category: 'Observability',
  providers: ['azure', 'aws'],
  description: 'Log workspaces and log groups kept for a year or "never expire" quietly accumulate storage charges.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'log_store')) {
      const p = r.props;
      const target = isNonProd(r) ? opt(ctx, 'nonProdLogRetentionDays') : opt(ctx, 'prodLogRetentionDays');
      const forever = p.retentionDays == null || p.retentionDays === 0;
      if (!forever && p.retentionDays <= target) continue;
      const ingest = p.ingestGbPerDay ?? 0;
      const storedNow = p.storedGb ?? ingest * (forever ? 0 : p.retentionDays);
      const storedAfter = Math.min(storedNow, ingest * target);
      let saving;
      let billedNote;
      if (r.provider === 'azure') {
        const rate = ctx.prices.logs.azure.retentionPerGbMonthBeyondFree;
        const freeGb = ingest * ctx.prices.logs.azure.freeRetentionDays;
        saving = (Math.max(0, storedNow - freeGb) - Math.max(0, storedAfter - freeGb)) * rate;
        billedNote = `retention beyond ${ctx.prices.logs.azure.freeRetentionDays} days is billed at ${usd(rate)}/GB-month`;
      } else {
        const rate = ctx.prices.logs.aws.storagePerGbMonth;
        saving = (storedNow - storedAfter) * rate;
        billedNote = `CloudWatch Logs storage at ${usd(rate)}/GB-month`;
      }
      saving = round2(saving);
      if (saving <= 0) continue;
      out.push(build(r, p, target, forever, ingest, storedNow, saving, billedNote));
    }
    return out;
  },
};

function build(r, p, target, forever, ingest, storedNow, saving, billedNote) {
  return {
    resource: ref(r),
    evidence: [
      `Retention ${forever ? 'never expires' : `${p.retentionDays} days`}; target for ${isNonProd(r) ? 'non-production' : 'production'} is ${target} days`,
      `About ${Math.round(storedNow)} GB stored, ${ingest} GB/day ingested`,
    ],
    monthlySaving: saving,
    assumption: `Stored volume falls from ${Math.round(storedNow)} GB to about ${Math.round(Math.min(storedNow, ingest * target))} GB; ${billedNote}. Compliance or audit duties may require longer retention for security logs: archive those to cheap storage instead of deleting.`,
    effort: 'low',
    risk: 'low',
    fix: r.provider === 'azure'
      ? {
          summary: `Set workspace retention to ${target} days (export anything compliance needs to a storage account first).`,
          commands: [`az monitor log-analytics workspace update -g ${rgOf(r)} -n ${r.name} --retention-time ${target}`],
        }
      : {
          summary: `Set the log group retention to ${nearestCloudWatch(target)} days (CloudWatch only accepts fixed values) (export anything compliance needs to S3 first).`,
          commands: [`aws logs put-retention-policy --log-group-name ${r.name} --retention-in-days ${nearestCloudWatch(target)} --region ${r.region}`],
        },
  };
}

// CloudWatch Logs only accepts a fixed set of retention values.
function nearestCloudWatch(days) {
  const allowed = [1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653];
  return allowed.find((d) => d >= days) ?? 3653;
}
