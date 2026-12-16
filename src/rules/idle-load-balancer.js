import { ofType, ref, rgOf, usd } from './_util.js';

export default {
  id: 'idle-load-balancer',
  title: 'Load balancer with no backends or traffic',
  category: 'Orphaned resources',
  providers: ['azure', 'aws'],
  description: 'Load balancers carry a fixed hourly charge. Ones with no backends, or almost no requests, are leftovers.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'load_balancer')) {
      const p = r.props;
      const empty = p.backendCount === 0;
      const quiet = p.requestsPerDay != null && p.requestsPerDay < 100;
      if (!empty && !quiet) continue;
      const rate = ctx.prices.loadBalancerMonthly[r.provider]?.[p.kind];
      if (!rate) continue;
      out.push({
        resource: ref(r),
        evidence: [
          empty ? 'No registered backend targets' : `${p.backendCount} backend(s) but only ${p.requestsPerDay} requests/day on average`,
          `Kind: ${p.kind}${p.createdDaysAgo != null ? `, created ${p.createdDaysAgo} days ago` : ''}`,
        ],
        monthlySaving: rate,
        assumption: `Fixed hourly charge only (${usd(rate)}/month list); usage-based charges (LCU / data processed) are near zero for an idle balancer and are not counted.`,
        effort: 'low',
        risk: empty ? 'low' : 'medium',
        fix: r.provider === 'azure'
          ? {
              summary: 'Confirm nothing resolves to its frontend IP, then delete it.',
              commands: p.kind === 'applicationGateway'
                ? [`az network application-gateway delete -g ${rgOf(r)} -n ${r.name}`]
                : [`az network lb delete -g ${rgOf(r)} -n ${r.name}`],
            }
          : {
              summary: 'Confirm nothing resolves to its DNS name, then delete it.',
              commands: [`aws elbv2 delete-load-balancer --load-balancer-arn ${r.id} --region ${r.region}`],
            },
      });
    }
    return out;
  },
};
