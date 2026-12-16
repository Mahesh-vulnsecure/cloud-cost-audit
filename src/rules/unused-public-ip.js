import { ofType, usd, round2 } from './_util.js';

export default {
  id: 'unused-public-ip',
  title: 'Unused public IP addresses',
  category: 'Orphaned resources',
  providers: ['azure', 'aws'],
  description: 'Public IPv4 addresses are billed hourly whether or not anything uses them. Reported as one finding per account.',
  evaluate(ctx) {
    const hits = ofType(ctx, 'public_ip').filter((r) => !r.props.associated);
    if (!hits.length) return [];
    const provider = ctx.inventory.meta.provider;
    const rate = ctx.prices.publicIpMonthly[provider];
    const commands = hits.slice(0, 8).map((r) => (provider === 'azure' ? `az network public-ip delete --ids "${r.id}"` : `aws ec2 release-address --allocation-id ${r.id} --region ${r.region}`));
    if (hits.length > 8) commands.push(`# ...and ${hits.length - 8} more in the JSON report`);
    return [{
      resource: { id: `unused-ips:${ctx.inventory.meta.account}`, name: `${hits.length} unassociated public IP addresses`, type: 'public_ip', region: 'multiple' },
      evidence: [`${hits.length} addresses attached to nothing`, ...hits.slice(0, 6).map((r) => `${r.name} (${r.props.address ?? 'no address'})`)],
      monthlySaving: round2(hits.length * rate),
      assumption: `${hits.length} x ${usd(rate)}/month list price per public IPv4 address. Check DNS records and allow-lists that reference an address before releasing it: it cannot be recovered.`,
      effort: 'low',
      risk: 'low',
      fix: { summary: provider === 'azure' ? 'Delete the unassociated public IPs.' : 'Release the unassociated Elastic IPs.', commands },
    }];
  },
};
