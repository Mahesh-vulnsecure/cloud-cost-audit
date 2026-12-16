import { ofType, rgOf, usd, vmCost, oversizedTarget, opt, round2 } from './_util.js';

const MAX_VMS_WITH_COMMANDS = 6;

export default {
  id: 'oversized-compute',
  title: 'Oversized VMs (low utilisation)',
  category: 'Compute',
  providers: ['azure', 'aws'],
  description: 'VMs that never use more than about a third of their CPU can usually drop one size. Reported as one finding per account, largest saving first.',
  evaluate(ctx) {
    const hits = [];
    for (const r of ofType(ctx, 'vm')) {
      const target = oversizedTarget(ctx, r);
      if (!target) continue;
      const current = vmCost(ctx, r);
      const next = round2(target.hourly * ctx.prices.hoursPerMonth);
      hits.push({ r, target, current, next, saving: round2(current - next) });
    }
    if (!hits.length) return [];
    hits.sort((a, b) => b.saving - a.saving);
    const provider = ctx.inventory.meta.provider;
    const total = round2(hits.reduce((s, h) => s + h.saving, 0));
    const commands = [];
    for (const { r, target } of hits.slice(0, MAX_VMS_WITH_COMMANDS)) {
      if (provider === 'azure') commands.push(`az vm resize -g ${rgOf(r)} -n ${r.name} --size ${target.size}`);
      else {
        commands.push(
          `aws ec2 stop-instances --instance-ids ${r.id} --region ${r.region}`,
          `aws ec2 modify-instance-attribute --instance-id ${r.id} --instance-type "{\\"Value\\": \\"${target.size}\\"}" --region ${r.region}`,
          `aws ec2 start-instances --instance-ids ${r.id} --region ${r.region}`,
        );
      }
    }
    if (hits.length > MAX_VMS_WITH_COMMANDS) commands.push(`# ...and ${hits.length - MAX_VMS_WITH_COMMANDS} more VMs: same pattern, see the evidence list`);
    const maxP95 = opt(ctx, 'oversizedCpuP95');
    return [{
      resource: { id: `oversized:${ctx.inventory.meta.account}`, name: `${hits.length} oversized VMs`, type: 'vm', region: 'multiple' },
      evidence: hits.slice(0, 8).map(({ r, target, current, next }) => `${r.name}: ${r.props.size} -> ${target.size}; CPU avg ${r.metrics.cpuAvg}%, p95 ${r.metrics.cpuP95}%, peak ${r.metrics.cpuMax}% over ${r.metrics.windowDays} days; ${usd(current)} -> ${usd(next)}/month`)
        .concat(hits.length > 8 ? [`...and ${hits.length - 8} more`] : []),
      monthlySaving: total,
      assumption: `Halving vCPU doubles utilisation, so only VMs with p95 CPU at or below ${maxP95}% (average at or below ${opt(ctx, 'oversizedCpuAvg')}%) qualify, keeping post-change p95 under ${maxP95 * 2}%. Saving = current minus next size, same family, list price. Memory was not measured: check it before resizing.`,
      effort: 'medium',
      risk: 'medium',
      fix: {
        summary: provider === 'azure'
          ? 'Resize in a maintenance window (each VM restarts). Check memory first, start with non-critical VMs, and resize one VM per pool at a time.'
          : 'Stop, change instance type, start (brief downtime each). Check memory first via the CloudWatch agent, and change one instance per pool at a time.',
        commands,
      },
    }];
  },
};
