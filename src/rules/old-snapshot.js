import { ofType, usd, opt, round2 } from './_util.js';

export default {
  id: 'old-snapshot',
  title: 'Snapshots older than the retention window',
  category: 'Storage',
  providers: ['azure', 'aws'],
  description: 'Disk snapshots accumulate silently. Anything older than the retention window without a keep tag is a deletion candidate.',
  evaluate(ctx) {
    const max = opt(ctx, 'snapshotMaxAgeDays');
    const old = ofType(ctx, 'snapshot').filter((s) => s.props.ageDays > max && !s.tags?.retain && !s.tags?.keep);
    if (!old.length) return [];
    const rate = ctx.prices.snapshotPerGbMonth[ctx.inventory.meta.provider];
    // Snapshots are incremental: billed size is usually below the source volume size.
    const stored = (s) => s.props.storedGb ?? s.props.sizeGb * 0.5;
    const totalGb = old.reduce((n, s) => n + stored(s), 0);
    const orphaned = old.filter((s) => s.props.sourceExists === false).length;
    const top = [...old].sort((a, b) => stored(b) - stored(a)).slice(0, 4);
    const provider = ctx.inventory.meta.provider;
    const region = old[0].region;
    return [{
      resource: { id: `snapshots:${ctx.inventory.meta.account}`, name: `${old.length} snapshots older than ${max} days`, type: 'snapshot', region: 'multiple' },
      evidence: [
        `${old.length} snapshots older than ${max} days with no retain/keep tag, about ${Math.round(totalGb)} GB billed`,
        `${orphaned} of them have a source disk that no longer exists`,
        ...top.map((s) => `${s.name}: ${s.props.ageDays} days old, ${s.props.sizeGb} GB`),
      ],
      monthlySaving: round2(totalGb * rate),
      assumption: `Billed size = reported incremental size, or 50% of provisioned size when not reported; ${usd(rate)}/GB-month list price${provider === 'azure' ? ' (the standard HDD-stored snapshot rate; premium-stored snapshots cost more)' : ''}.`,
      effort: 'low',
      risk: orphaned ? 'medium' : 'low',
      fix: provider === 'azure'
        ? {
            summary: 'List candidates, confirm with owners, delete. Add a retention policy (Azure Backup or a scheduled automation) so they do not return.',
            commands: [
              `az snapshot list --query "[?timeCreated<'<cutoff-date>'].{n:name,rg:resourceGroup,gb:diskSizeGb,t:timeCreated}" -o table`,
              `az snapshot delete --ids <id> --yes   # repeat per confirmed snapshot`,
            ],
          }
        : {
            summary: 'List candidates, confirm with owners, delete. Use Data Lifecycle Manager so new snapshots expire automatically.',
            commands: [
              `aws ec2 describe-snapshots --owner-ids self --region ${region} --query "Snapshots[?StartTime<='<cutoff-date>'].[SnapshotId,VolumeSize,StartTime]" --output table`,
              `aws ec2 delete-snapshot --snapshot-id <snap-id> --region ${region}   # repeat per confirmed snapshot`,
            ],
          },
    }];
  },
};
