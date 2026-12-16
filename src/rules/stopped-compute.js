import { ofType, ref, rgOf, usd, vmCost, vmDiskCost, round2 } from './_util.js';

export default {
  id: 'stopped-compute',
  title: 'Stopped but still billed compute',
  category: 'Compute',
  providers: ['azure', 'aws'],
  description: 'Azure VMs stopped from inside the OS are not deallocated and keep billing compute. Long-stopped VMs on either cloud still pay for their disks.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'vm')) {
      const p = r.props;
      if (r.provider === 'azure' && p.state === 'stopped') {
        const cost = vmCost(ctx, r);
        if (cost == null) continue;
        out.push({
          resource: ref(r),
          evidence: [`Power state "stopped" (OS shut down, not deallocated) for ${p.stoppedDays ?? '?'} days`, `${p.size} still accrues compute charges in this state`],
          monthlySaving: cost,
          assumption: `Compute only: ${p.size} at ${usd(cost / ctx.prices.hoursPerMonth)}/h x ${ctx.prices.hoursPerMonth} h. Disks keep billing after deallocation.`,
          effort: 'low',
          risk: 'low',
          fix: {
            summary: 'Deallocate the VM so compute billing stops (dynamic public IPs may change on next start).',
            commands: [`az vm deallocate -g ${rgOf(r)} -n ${r.name}`],
          },
        });
      } else if ((p.state === 'stopped' || p.state === 'deallocated') && (p.stoppedDays ?? 0) >= 30) {
        const disk = vmDiskCost(ctx, r);
        if (!disk) continue;
        out.push({
          resource: ref(r),
          evidence: [`Stopped for ${p.stoppedDays} days`, `Attached disks: ${(p.osDiskGb ?? 0) + (p.dataDiskGb ?? 0)} GB still billed`],
          monthlySaving: round2(disk),
          assumption: 'Saving is the disk bill after converting the VM to a snapshot or image and deleting it; storage of that image (about a third of the disk price) is not netted.',
          effort: 'low',
          risk: 'medium',
          fix: r.provider === 'azure'
            ? {
                summary: 'Snapshot the OS disk, confirm the owner no longer needs the VM, then delete the VM and its disks.',
                commands: [
                  `az snapshot create -g ${rgOf(r)} -n ${r.name}-final --source <os-disk-id>`,
                  `az vm delete -g ${rgOf(r)} -n ${r.name} --yes`,
                ],
              }
            : {
                summary: 'Create an AMI, confirm the owner no longer needs the instance, then terminate it and delete orphaned volumes.',
                commands: [
                  `aws ec2 create-image --instance-id ${r.id} --name ${r.name}-final --region ${r.region}`,
                  `aws ec2 terminate-instances --instance-ids ${r.id} --region ${r.region}`,
                ],
              },
        });
      }
    }
    return out;
  },
};
