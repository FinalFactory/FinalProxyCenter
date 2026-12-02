import type { TFunction } from 'i18next';
import { planKey } from '@/features/insights/model/planWeights';

/**
 * The quota page's label for a stored plan (`claude_quota.plan_max20` → "Max 20x",
 * `codex_quota.plan_pro` → "Pro 200"), or the stored value when there is no label.
 */
export function planLabel(t: TFunction, provider: string, plan: string): string {
  if (provider !== 'claude' && provider !== 'codex') return plan;
  const key = planKey(provider, plan) ?? plan;
  return t(provider === 'claude' ? `claude_quota.${key}` : `codex_quota.plan_${key}`, {
    defaultValue: plan,
  });
}
