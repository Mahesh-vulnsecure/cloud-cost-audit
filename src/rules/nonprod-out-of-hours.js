import { ofType, usd, vmCost, isIdleVm, oversizedTarget, opt, round2 } from './_util.js';
import { isNonProd } from '../model.js';

export default {
  id: 'nonprod-out-of-hours',
  title: 'Non-production VMs running out of hours',
  category: 'Compute',
  providers: ['azure', 'aws'],
  description: 'Dev, test and staging machines that sit idle at night and at weekends can be switched off on a schedule.',
  evaluate(ctx) {
    const hoursPerWeek = opt(ctx, 'businessHoursPerWeek');
    const offShare = 1 - hoursPerWeek / 168;
    const hits = ofType(ctx, 'vm').filter((r) => {
      const m = r.metrics;
      return isNonProd(r) && r.props.state === 'running' && !r.props.schedule && !r.props.managedBy && !isIdleVm(ctx, r)
        && m && m.offHoursCpuAvg != null && m.offHoursCpuAvg < 5 && (r.props.pricing ?? 'on-demand') === 'on-demand' && vmCost(ctx, r) != null;
    });
    if (!hits.length) return [];
    // Sized after any right-sizing finding is applied, so the two findings do not double count.
    const monthly = hits.reduce((s, r) => { const t = oversizedTarget(ctx, r); return s + (t ? t.hourly * ctx.prices.hoursPerMonth : vmCost(ctx, r)); }, 0);
    const provider = ctx.inventory.meta.provider;
    return [{
      resource: { id: `nonprod:${ctx.inventory.meta.account}`, name: `${hits.length} non-production VMs running 24x7`, type: 'vm', region: 'multiple' },
      evidence: [
        `${hits.length} VMs tagged non-production, running around the clock, combined ${usd(round2(monthly))}/month`,
        ...hits.slice(0, 5).map((r) => `${r.name} (${r.props.size}, env=${r.tags.env ?? r.tags.environment}): off-hours CPU ${r.metrics.offHoursCpuAvg}%`),
      ],
      monthlySaving: monthly * offShare,
      assumption: `Run only ${hoursPerWeek} business hours a week (default Mon-Fri 08:00-20:00), so ${Math.round(offShare * 100)}% of the compute bill disappears. Sized after any right-sizing finding is applied. Disks keep billing. Teams working across time zones or running nightly jobs may need a wider window.`,
      effort: 'medium',
      risk: 'low',
      fix: provider === 'azure'
        ? {
            summary: 'Enable auto-shutdown on each VM and start them on weekday mornings from an Automation runbook or the Start/Stop VMs v2 solution.',
            commands: hits.slice(0, 5).map((r) => `az vm auto-shutdown -g <rg> -n ${r.name} --time 2000`).concat(['# morning start: Azure Automation runbook or Start/Stop VMs v2 (schedule Mon-Fri 08:00)']),
          }
        : {
            summary: 'Tag the instances and let AWS Instance Scheduler or EventBridge Scheduler stop them at 20:00 and start them at 08:00 on weekdays.',
            commands: hits.slice(0, 5).map((r) => `aws ec2 create-tags --resources ${r.id} --tags Key=Schedule,Value=office-hours --region ${r.region}`).concat(['# deploy AWS Instance Scheduler with an "office-hours" period (Mon-Fri 08:00-20:00)']),
          },
    }];
  },
};
