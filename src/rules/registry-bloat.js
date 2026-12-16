import { ofType, ref, usd, round2 } from './_util.js';

export default {
  id: 'registry-bloat',
  title: 'Container registry bloat, no retention',
  category: 'Containers',
  providers: ['azure', 'aws'],
  description: 'Registries without a retention or lifecycle policy keep every untagged and long-unpulled image forever.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'container_registry')) {
      const p = r.props;
      if (p.retentionPolicy || p.totalGb == null) continue;
      const stale = (p.untaggedGb ?? 0) + (p.staleGb ?? 0);
      if (stale < 5) continue;
      const included = ctx.prices.registryIncludedGb[r.provider]?.[p.sku] ?? 0;
      const billableNow = Math.max(0, p.totalGb - included);
      const billableAfter = Math.max(0, p.totalGb - stale - included);
      const rate = ctx.prices.registryStoragePerGbMonth[r.provider];
      const saving = round2((billableNow - billableAfter) * rate);
      if (saving <= 0) continue;
      out.push({
        resource: ref(r),
        evidence: [
          `${p.totalGb} GB across ${p.imageCount} images; ${p.untaggedGb ?? 0} GB untagged, ${p.staleGb ?? 0} GB stale (tagged, older than 90 days, beyond the newest 10 per repository)`,
          'No retention / lifecycle policy configured',
        ],
        monthlySaving: saving,
        assumption: `Removing the stale and untagged ${stale} GB at ${usd(rate)}/GB-month${included ? `, after the ${included} GB included in the ${p.sku} tier` : ''}. Keep the latest 10 tags per repository to stay safe.`,
        effort: 'low',
        risk: 'low',
        fix: r.provider === 'azure'
          ? {
              summary: 'Purge untagged and old manifests now; enable automatic retention (Premium tier) or schedule the purge task.',
              commands: [
                `az acr run --registry ${r.name} --cmd "acr purge --filter '.*:.*' --ago 90d --untagged --keep 10" /dev/null`,
                `az acr config retention update -r ${r.name} --status enabled --days 14 --type UntaggedManifests   # Premium tier only`,
              ],
            }
          : {
              summary: 'Attach a lifecycle policy that expires untagged images and keeps the latest 10 tagged images.',
              commands: [
                `aws ecr put-lifecycle-policy --repository-name ${r.name} --region ${r.region} --lifecycle-policy-text '{"rules":[{"rulePriority":1,"description":"expire untagged after 14 days","selection":{"tagStatus":"untagged","countType":"sinceImagePushed","countUnit":"days","countNumber":14},"action":{"type":"expire"}},{"rulePriority":2,"description":"keep last 10 tagged","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}'`,
              ],
            },
      });
    }
    return out;
  },
};
