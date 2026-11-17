import type { TFunction } from 'i18next';
import type { WindowInsight } from '@/features/insights/model/contracts';

/** Translated window title; Codex additional limits carry their model name in "(…)". */
export function windowTitle(t: TFunction, insight: Pick<WindowInsight, 'labelKey' | 'window'>): string {
  const { labelKey, window } = insight;
  if (!labelKey) return window.label;
  const name = /\(([^()]*)\)\s*$/.exec(window.label)?.[1];
  const text = t(labelKey, name ? { name } : undefined);
  return text === labelKey ? window.label : text;
}
