import { ofType, ref, rgOf, usd, vmMonthlyOf } from './_util.js';

export default {
  id: 'orphaned-nodepool',
  title: 'Kubernetes node pool with nothing scheduled',
  category: 'Containers',
  providers: ['azure', 'aws'],
  description: 'User node pools that still have nodes but run no workload pods are paid-for capacity nobody uses.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'k8s_node_pool')) {
      const p = r.props;
      if (p.mode === 'System' || !(p.nodeCount > 0)) continue;
      const noPods = p.podCount === 0;
      const lowCpu = p.podCount == null && r.metrics && r.metrics.cpuP95 < 5;
      if (!noPods && !lowCpu) continue;
      const perNode = vmMonthlyOf(ctx, r, p.vmSize);
      if (perNode == null) continue;
      out.push({
        resource: ref(r),
        evidence: [
          `${p.nodeCount} x ${p.vmSize} nodes in pool ${p.poolName} of cluster ${p.clusterName}`,
          noPods ? 'Zero non-system pods scheduled on the pool' : `Pod count not readable (no cluster API access); node CPU p95 ${r.metrics.cpuP95}% over ${r.metrics.windowDays} days`,
          `Autoscaler: ${p.autoscale ? `on (min ${p.minCount ?? 0})` : 'off'}`,
        ],
        monthlySaving: perNode * p.nodeCount,
        assumption: `${p.nodeCount} nodes x ${usd(perNode)}/month for ${p.vmSize}, list price. ${noPods ? '' : 'Pod count is inferred from CPU, so verify with kubectl before scaling down. '}Node OS disks are not counted.`,
        effort: 'low',
        risk: 'medium',
        fix: r.provider === 'azure'
          ? {
              summary: 'Confirm with kubectl that nothing is scheduled, scale the pool to zero, delete it after a grace period.',
              commands: [
                `kubectl get pods -A -o wide | grep <node-name>`,
                `az aks nodepool scale -g ${rgOf(r)} --cluster-name ${p.clusterName} -n ${p.poolName} --node-count 0   # autoscaler pools: az aks nodepool update --update-cluster-autoscaler --min-count 0`,
              ],
            }
          : {
              summary: 'Confirm with kubectl that nothing is scheduled, scale the node group to zero, delete it after a grace period.',
              commands: [
                `kubectl get pods -A -o wide | grep <node-name>`,
                `aws eks update-nodegroup-config --cluster-name ${p.clusterName} --nodegroup-name ${p.poolName} --scaling-config minSize=0,desiredSize=0 --region ${r.region}`,
              ],
            },
      });
    }
    return out;
  },
};
