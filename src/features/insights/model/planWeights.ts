/**
 * Relative size of subscription plans, for adding up the limits of several accounts.
 *
 * Only ratios the provider states are used: Claude sells Max as 5x and 20x the Pro plan.
 * Accounts on the same plan always weigh the same. Any other mix (an unknown plan, an
 * undifferentiated Claude "Max", or Codex plans of different size) has no known ratio, so
 * no shares are given rather than a guess.
 */
import {
  BUSINESS_PREMIUM_CODEX_PLAN_TYPE,
  PRO_LITE_CODEX_PLAN_TYPES,
  PRO_MAX_CODEX_PLAN_TYPES,
} from '@/utils/quota/planTier';
import type { LimitProvider } from './tokens';

/** Claude plans relative to Pro, as Anthropic sells them. */
const CLAUDE_PLAN_WEIGHTS = new Map<string, number>([
  ['plan_pro', 1],
  ['plan_max5', 5],
  ['plan_max20', 20],
]);

/** Plans that do not name their size, so two of them may still differ. */
const AMBIGUOUS_PLANS: Partial<Record<LimitProvider, Set<string>>> = {
  claude: new Set(['plan_max']),
};

/**
 * One spelling per plan, matching the quota page's labels: `claude_quota.<key>` for Claude
 * (the stored plan is already `plan_max20` and so on) and `codex_quota.plan_<key>` for Codex.
 */
export function planKey(provider: LimitProvider, plan: string | null | undefined): string | null {
  const value = plan?.trim().toLowerCase();
  if (!value) return null;
  if (provider !== 'codex') return value;
  if (value === BUSINESS_PREMIUM_CODEX_PLAN_TYPE) return 'business_premium';
  if (PRO_MAX_CODEX_PLAN_TYPES.has(value)) return 'promax';
  if (PRO_LITE_CODEX_PLAN_TYPES.has(value)) return 'prolite';
  return value;
}

/** Each account's share of the combined capacity (0–100), or null without known ratios. */
export function planShares(
  provider: LimitProvider,
  plans: Array<string | null | undefined>
): number[] | null {
  const keys = plans.map((plan) => planKey(provider, plan));
  if (keys.length === 0 || keys.some((key) => key === null)) return null;
  if (keys.some((key) => AMBIGUOUS_PLANS[provider]?.has(key!))) return null;
  let weights: number[];
  if (keys.every((key) => key === keys[0])) {
    weights = keys.map(() => 1);
  } else if (provider === 'claude' && keys.every((key) => CLAUDE_PLAN_WEIGHTS.has(key!))) {
    weights = keys.map((key) => CLAUDE_PLAN_WEIGHTS.get(key!)!);
  } else {
    return null;
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (weight * 100) / total);
}
