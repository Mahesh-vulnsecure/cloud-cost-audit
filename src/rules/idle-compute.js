import { ofType, ref, rgOf, usd, vmCost, isIdleVm, opt } from './_util.js';

export default {
  id: 'idle-compute',
  title: 'Idle running VM',
  category: 'Compute',
  providers: ['azure', 'aws'],
  description: 'Running VMs whose CPU never rises above a few percent over two weeks or more are usually forgotten.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'vm')) {
      if (!isIdleVm(ctx, r)) continue;
      const cost = vmCost(ctx, r);
      if (cost == null) continue;
      const m = r.metrics;
      out.push({
        resource: ref(r),
        evidence: [
          `CPU over ${m.windowDays} days: average ${m.cpuAvg}%, 95th percentile ${m.cpuP95}%, peak ${m.cpuMax}%`,
          `Size ${r.props.size}, running ${r.props.runningDays ?? '?'} days; owner tag: ${r.tags?.owner ?? 'none'}`,
        ],
        monthlySaving: cost,
        assumption: `Thresholds: p95 CPU < ${opt(ctx, 'idleCpuP95')}% and peak < ${opt(ctx, 'idleCpuMax')}%. Saving = full compute price of ${r.props.size} (${usd(cost)}/month); memory, disk and network activity were not checked, so confirm with the owner first.`,
        effort: 'low',
        risk: 'medium',
        fix: r.provider === 'azure'
          ? {
              summary: 'Ask the owner, then deallocate for two weeks. Delete if nobody complains.',
              commands: [`az vm deallocate -g ${rgOf(r)} -n ${r.name}`, `# after the grace period: az vm delete -g ${rgOf(r)} -n ${r.name} --yes`],
            }
          : {
              summary: 'Ask the owner, then stop the instance for two weeks. Terminate if nobody complains.',
              commands: [`aws ec2 stop-instances --instance-ids ${r.id} --region ${r.region}`, `# after the grace period: aws ec2 terminate-instances --instance-ids ${r.id} --region ${r.region}`],
            },
      });
    }
    return out;
  },
};
