import { ofType, ref, rgOf, usd, opt, round2 } from './_util.js';

export default {
  id: 'storage-no-lifecycle',
  title: 'Object storage with no lifecycle policy',
  category: 'Storage',
  providers: ['azure', 'aws'],
  description: 'Buckets and storage accounts without a lifecycle rule keep cold data on the most expensive tier forever.',
  evaluate(ctx) {
    const out = [];
    for (const r of ofType(ctx, 'object_store')) {
      const p = r.props;
      if (p.hasLifecycle !== false || p.sizeGb < opt(ctx, 'minLifecycleGb')) continue;
      const rates = ctx.prices.objectStoragePerGbMonth[r.provider];
      const [hotKey, coolKey] = r.provider === 'azure' ? ['hot', 'cool'] : ['standard', 'standardIa'];
      if ((p.tier ?? hotKey) !== hotKey) continue;
      const known = p.coldFraction != null;
      const cold = known ? p.coldFraction : opt(ctx, 'assumedColdFraction');
      const coldGb = p.sizeGb * cold;
      const saving = round2(coldGb * (rates[hotKey] - rates[coolKey]));
      out.push({
        resource: ref(r),
        evidence: [
          `${p.sizeGb} GB on ${p.tier ?? hotKey}, no lifecycle rule`,
          known ? `${Math.round(cold * 100)}% of data not modified in 90+ days (from storage inventory)` : `Data age not measured; assuming ${Math.round(cold * 100)}% is older than 90 days`,
        ],
        monthlySaving: saving,
        assumption: `${Math.round(coldGb)} GB moved ${hotKey} -> ${coolKey} saves ${usd(rates[hotKey] - rates[coolKey])}/GB-month at list price${known ? '' : '; the cold fraction is an assumption until a storage inventory report confirms it'}. Retrieval and early-deletion fees are not netted.`,
        effort: 'low',
        risk: 'low',
        fix: r.provider === 'azure'
          ? {
              summary: 'Add a management policy: cool after 90 days, archive/delete as your retention rules allow.',
              commands: [`az storage account management-policy create --account-name ${r.name} -g ${rgOf(r)} --policy @lifecycle.json   # rule: baseBlob tierToCool daysAfterModificationGreaterThan 90`],
            }
          : {
              summary: 'Add a lifecycle rule: Standard-IA after 90 days (or Intelligent-Tiering if access is unpredictable).',
              commands: [`aws s3api put-bucket-lifecycle-configuration --bucket ${r.name} --lifecycle-configuration file://lifecycle.json   # rule: Transitions Days=90 StorageClass=STANDARD_IA`],
            },
      });
    }
    return out;
  },
};
