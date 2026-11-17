/** Display helpers shared by the Live, Analytics and Limits pages. */
import type { UsageTotals } from './model/contracts';
import i18next from 'i18next';

export const DASH = '—';

export type Metric = 'tokens' | 'cost' | 'requests' | 'output';
export const METRICS: Metric[] = ['tokens', 'cost', 'requests', 'output'];

export function metricValue(totals: UsageTotals, metric: Metric): number {
  if (metric === 'cost') return totals.cost;
  if (metric === 'requests') return totals.requests;
  if (metric === 'output') return totals.output;
  return totals.total;
}

export function formatMetric(value: number, metric: Metric): string {
  return metric === 'cost' ? formatCost(value) : formatCount(value);
}

/**
 * Numbers and dates follow the UI language rather than the browser locale, so a page never
 * mixes "4,91" with "3.9M" or shows German weekdays in an English UI.
 */
export function displayLocale(): string {
  return i18next.resolvedLanguage || i18next.language || 'en';
}

const numberFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(kind: 'exact' | 'compact' | 'usd' | 'usdCompact'): Intl.NumberFormat {
  const locale = displayLocale();
  const key = `${locale}|${kind}`;
  let format = numberFormats.get(key);
  if (!format) {
    const options: Intl.NumberFormatOptions =
      kind === 'exact'
        ? { maximumFractionDigits: 0 }
        : kind === 'compact'
          ? { notation: 'compact', maximumFractionDigits: 1 }
          : kind === 'usd'
            ? { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }
            : { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 };
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
}

/** Exact below 100k, compact above (fits tiles and axes). */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return DASH;
  return numberFormat(Math.abs(value) < 100_000 ? 'exact' : 'compact').format(value);
}

export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return DASH;
  if (usd === 0) return numberFormat('usd').format(0).replace(/[.,]00(?!\d)/, '');
  if (Math.abs(usd) < 0.01) return `<${numberFormat('usd').format(0.01)}`;
  return numberFormat(Math.abs(usd) >= 10_000 ? 'usdCompact' : 'usd').format(usd);
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function formatPct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `${value.toFixed(digits)}%`;
}

/** Compact span such as "3d 4h", "5h 12m" or "42m". */
export function formatSpan(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH;
  const sign = ms < 0 ? '-' : '';
  let rest = Math.abs(ms);
  const days = Math.floor(rest / 86_400_000);
  rest -= days * 86_400_000;
  const hours = Math.floor(rest / 3_600_000);
  rest -= hours * 3_600_000;
  const minutes = Math.floor(rest / 60_000);
  if (days > 0) return `${sign}${days}d ${hours}h`;
  if (hours > 0) return `${sign}${hours}h ${minutes}m`;
  if (minutes > 0) return `${sign}${minutes}m`;
  return `${sign}${Math.max(0, Math.round(rest / 1000))}s`;
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function formatTime(
  ts: number,
  zone: string,
  style: 'time' | 'seconds' | 'day' | 'dayTime' | 'weekday' | 'shortWeekday' | 'full'
): string {
  const locale = displayLocale();
  const key = `${locale}|${zone}|${style}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions =
      style === 'shortWeekday'
        ? { weekday: 'short' }
        : style === 'time'
        ? { hour: '2-digit', minute: '2-digit' }
        : style === 'seconds'
          ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
          : style === 'day'
            ? { month: 'short', day: 'numeric' }
            : style === 'weekday'
              ? { weekday: 'short', month: 'short', day: 'numeric' }
              : style === 'dayTime'
                ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                : {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  };
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
    formatters.set(key, formatter);
  }
  return formatter.format(ts);
}

export function changeRatio(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}

export function errorRate(totals: Pick<UsageTotals, 'requests' | 'failed'>): number | null {
  return totals.requests > 0 ? (totals.failed / totals.requests) * 100 : null;
}

/** Series color slot → CSS variable; slot 8+ never cycles (folds into "other"). */
export function seriesColor(slot: number | null): string {
  return slot === null || slot < 0 || slot > 7 ? 'var(--viz-other)' : `var(--viz-cat-${slot + 1})`;
}

/**
 * Keeps the color of an entity stable while filters change the visible set: survivors keep
 * their slot, newcomers take the lowest free slot (colour follows the entity, not its rank).
 */
export function assignSlots(previous: Map<string, number>, keys: string[]): Map<string, number> {
  const next = new Map<string, number>();
  for (const key of keys) {
    const slot = previous.get(key);
    if (slot !== undefined) next.set(key, slot);
  }
  const used = new Set(next.values());
  for (const key of keys) {
    if (next.has(key)) continue;
    let slot = 0;
    while (used.has(slot)) slot += 1;
    if (slot > 7) continue;
    next.set(key, slot);
    used.add(slot);
  }
  return next;
}
