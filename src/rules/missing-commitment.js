import { ofType, usd, vmCost, isIdleVm, oversizedTarget, opt, round2 } from './_util.js';
import { isNonProd } from '../model.js';

export default {
  id: 'missing-commitment',
  title: 'Steady workloads with no reservation or savings plan',
  category: 'Commitments',
  providers: ['azure', 'aws'],
  description: 'VMs that have run around the clock for two months or more, on pay-as-you-go, are the textbook case for a reservation or savings plan.',
  evaluate(ctx) {
    const meta = ctx.inventory.meta;
    const c = meta.commitments ?? null;
    if (c && c.coveragePct != null && c.coveragePct >= 60) return [];
    const minDays = opt(ctx, 'steadyMinRunningDays');
    const steady = ofType(ctx, 'vm').filter((r) => {
      const p = r.props;
      return p.state === 'running' && (p.pricing ?? 'on-demand') === 'on-demand' && (p.runningDays ?? 0) >= minDays
        && !p.managedBy && !isNonProd(r) && !isIdleVm(ctx, r) && vmCost(ctx, r) != null;
    });
    if (steady.length < 2) return [];
    // Commit to the right-sized shape, not the current oversized one.
    const monthly = steady.reduce((s, r) => {
      const t = oversizedTarget(ctx, r);
      return s + (t ? t.hourly * ctx.prices.hoursPerMonth : vmCost(ctx, r));
    }, 0);
    const disc = meta.provider === 'azure' ? ctx.prices.commitment.azure.savingsPlan1yr : ctx.prices.commitment.aws.computeSavingsPlan1yr;
    const planName = meta.provider === 'azure' ? 'Azure savings plan for compute' : 'Compute Savings Plan';
    const target = opt(ctx, 'commitmentCoverageTarget');
    const known = c ? `${c.reservationCount ?? 0} reservations and ${c.savingsPlanCount ?? 0} savings plans found` : 'existing commitments could not be read (permission or API unavailable)';
    return [{
      resource: { id: `commitment:${meta.account}`, name: `${steady.length} steady VMs on pay-as-you-go`, type: 'vm', region: 'multiple' },
      evidence: [
        `${steady.length} production VMs running 24x7 for ${minDays}+ days at on-demand rates, about ${usd(round2(monthly))}/month combined`,
        `Commitments: ${known}`,
        ...steady.slice(0, 4).map((r) => `${r.name} (${r.props.size}), up ${r.props.runningDays} days`),
      ],
      monthlySaving: monthly * target * disc,
      assumption: `Commit to ${Math.round(target * 100)}% of the steady spend (leave headroom) with a 1-year, no-upfront ${planName} at ${Math.round(disc * 100)}% below on-demand. Sized after the right-sizing findings above are applied. Real discounts vary by family and region.`,
      effort: 'low',
      risk: 'medium',
      fix: meta.provider === 'azure'
        ? {
            summary: 'Check Azure Advisor for the exact recommended commitment, then buy a 1-year savings plan or reservations. Do this after right-sizing, not before.',
            commands: ['az advisor recommendation list --category Cost --query "[?contains(shortDescription.solution, \'eservation\') || contains(shortDescription.solution, \'avings plan\')]" -o table', '# Purchase: Azure portal > Cost Management > Savings plans (needs a role with purchase rights, which this audit never uses)'],
          }
        : {
            summary: 'Ask Cost Explorer for the recommended hourly commitment, then purchase a 1-year Compute Savings Plan. Do this after right-sizing.',
            commands: ['aws ce get-savings-plans-purchase-recommendation --savings-plans-type COMPUTE_SP --term-in-years ONE_YEAR --payment-option NO_UPFRONT --lookback-period-in-days SIXTY_DAYS', '# Purchase: console > Savings Plans > Purchase (needs rights this audit never uses)'],
          },
    }];
  },
};
