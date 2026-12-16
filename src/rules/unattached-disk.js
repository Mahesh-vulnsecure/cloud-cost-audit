import { ofType, rgOf, usd, opt, round2 } from './_util.js';
import { diskPerGb } from '../pricing.js';

const MAX_COMMANDS = 6;

export default {
  id: 'unattached-disk',
  title: 'Unattached disks and volumes',
  category: 'Orphaned resources',
  providers: ['azure', 'aws'],
  description: 'Managed disks (Azure) and EBS volumes (AWS) that are not attached to anything still bill for their full provisioned size. Reported as one finding per account, largest first.',
  evaluate(ctx) {
    const minDays = opt(ctx, 'unattachedMinDays');
    const hits = [];
    for (const r of ofType(ctx, 'disk')) {
      const p = r.props;
      if (p.attached) continue;
      if (p.unattachedDays != null && p.unattachedDays < minDays) continue;
      const rate = diskPerGb(ctx.prices, r.provider, p.sku);
      if (rate == null || !p.sizeGb) continue;
      hits.push({ r, cost: round2(p.sizeGb * rate) });
    }
    if (!hits.length) return [];
    hits.sort((a, b) => b.cost - a.cost);
    const total = round2(hits.reduce((s, h) => s + h.cost, 0));
    const gb = hits.reduce((s, h) => s + h.r.props.sizeGb, 0);
    const provider = ctx.inventory.meta.provider;
    const since = (p) => (p.unattachedDays != null ? `unattached ${p.unattachedDays} days` : 'detach date not available');
    const commands = [];
    for (const { r } of hits.slice(0, MAX_COMMANDS)) {
      if (provider === 'azure') {
        commands.push(`az snapshot create -g ${rgOf(r)} -n ${r.name}-final --source "${r.id}" --tags retain-until=<yyyy-mm-dd>`, `az disk delete --ids "${r.id}" --yes`);
      } else {
        commands.push(`aws ec2 create-snapshot --volume-id ${r.id} --description "final-before-delete" --region ${r.region}`, `aws ec2 delete-volume --volume-id ${r.id} --region ${r.region}`);
      }
    }
    if (hits.length > MAX_COMMANDS) commands.push(`# ...and ${hits.length - MAX_COMMANDS} more: repeat for each remaining disk in the JSON report (resource ids are listed in the evidence of report.json)`);
    return [{
      resource: { id: `unattached-disks:${ctx.inventory.meta.account}`, name: `${hits.length} unattached ${provider === 'azure' ? 'disks' : 'volumes'} (${gb.toLocaleString('en-US')} GB)`, type: 'disk', region: 'multiple' },
      evidence: [
        `${hits.length} ${provider === 'azure' ? 'managed disks' : 'EBS volumes'} not attached to any ${provider === 'azure' ? 'VM' : 'instance'}, ${gb.toLocaleString('en-US')} GB provisioned`,
        ...hits.slice(0, 5).map(({ r, cost }) => `${r.name}: ${r.props.sizeGb} GB ${r.props.sku}, ${since(r.props)}, ${usd(cost)}/month`),
        ...(hits.length > 5 ? [`...and ${hits.length - 5} more`] : []),
      ],
      monthlySaving: total,
      assumption: `Sum of provisioned size x list price per GB-month for each disk's SKU; ${provider === 'azure' ? 'Azure Premium uses the P30 per-GB rate, so smaller Premium disks are understated; ' : ''}gross of the optional final snapshots (about a quarter of the disk price if kept, for 30 days).`,
      effort: 'low',
      risk: 'low',
      fix: {
        summary: 'Take a final snapshot of each disk, keep it for 30 days, then delete the disk. Ask owners first for any disk with an owner tag.',
        commands,
      },
    }];
  },
};
