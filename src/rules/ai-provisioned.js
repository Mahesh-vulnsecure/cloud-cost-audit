import { ofType, ref, rgOf, usd, opt } from './_util.js';

export default {
  id: 'ai-provisioned-underused',
  title: 'Provisioned AI model capacity with low utilisation',
  category: 'AI spend',
  providers: ['azure', 'aws'],
  description: 'Provisioned throughput (Azure OpenAI PTU, Bedrock provisioned model units) is billed by the hour whether or not requests arrive.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'ai_deployment')) {
      const p = r.props;
      if (p.billing !== 'provisioned' || !(p.units > 0) || p.utilisationP95Pct == null) continue;
      if (p.utilisationP95Pct >= opt(ctx, 'aiLowUtilisationP95Pct')) continue;
      const hourly = r.provider === 'azure' ? ctx.prices.aiProvisioned.azureOpenAiPtuHourly : ctx.prices.aiProvisioned.bedrockModelUnitHourly;
      const needed = Math.ceil((p.units * p.utilisationP95Pct) / opt(ctx, 'aiTargetUtilisationPct'));
      const newUnits = Math.max(p.minUnits ?? 1, needed);
      if (newUnits >= p.units) continue;
      const saving = (p.units - newUnits) * hourly * ctx.prices.hoursPerMonth;
      const unit = r.provider === 'azure' ? 'PTU' : 'model unit';
      out.push({
        resource: ref(r),
        evidence: [
          `${p.model}: ${p.units} provisioned ${unit}s; utilisation average ${p.utilisationAvgPct}%, 95th percentile ${p.utilisationP95Pct}% over ${r.metrics?.windowDays ?? p.windowDays ?? 30} days`,
          `Reducing to ${newUnits} ${unit}s keeps p95 near ${opt(ctx, 'aiTargetUtilisationPct')}% utilisation`,
          p.commitmentTerm ? `Commitment term: ${p.commitmentTerm}` : 'No commitment term: capacity can be changed',
        ],
        monthlySaving: saving,
        assumption: `${p.units - newUnits} ${unit}s x ${usd(hourly)}/h x ${ctx.prices.hoursPerMonth} h. Sized so p95 load lands at ${opt(ctx, 'aiTargetUtilisationPct')}% of the smaller capacity; bursts above that are throttled (HTTP 429), so keep a pay-as-you-go deployment as spill-over. ${r.provider === 'aws' ? 'The model-unit price is a placeholder mid-range value: replace it with your contracted rate.' : ''}`.trim(),
        effort: 'medium',
        risk: 'medium',
        fix: r.provider === 'azure'
          ? {
              summary: `Lower the provisioned capacity to ${newUnits} PTU and route overflow to a standard (pay-as-you-go) deployment.`,
              commands: [`az cognitiveservices account deployment create -g ${rgOf(r)} -n ${p.accountName} --deployment-name ${r.name} --model-name ${p.modelName} --model-version ${p.modelVersion} --model-format OpenAI --sku-name ProvisionedManaged --sku-capacity ${newUnits}`],
            }
          : {
              summary: `Bedrock provisioned throughput cannot be resized in place: recreate it with ${newUnits} model unit(s) (only possible without a commitment term) and keep on-demand inference as spill-over.`,
              commands: [
                `aws bedrock delete-provisioned-model-throughput --provisioned-model-id ${r.id} --region ${r.region}`,
                `aws bedrock create-provisioned-model-throughput --provisioned-model-name ${r.name}-v2 --model-id ${p.modelId} --model-units ${newUnits} --region ${r.region}`,
              ],
            },
      });
    }
    return out;
  },
};
