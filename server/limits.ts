/** FinalToken limit analysis per account and window, served by /insights/api/limits. */
import type {
  AccountLimits,
  LimitsResponse,
  ResetSummary,
  WindowInsight,
} from '@/features/insights/model/contracts';
import { DAY_MS } from '@/features/insights/model/calendar';
import { combineWindows, type CombinedInput } from '@/features/insights/model/combinedForecast';
import {
  analyzeLimit,
  averageUseAtReset,
  finalPoint,
  recentForecast,
  resetHistory,
  timeAtLimit,
} from '@/features/insights/model/limitAnalysis';
import {
  calculatePace,
  seriesKey,
  windowFamily,
  windowMatchesModel,
  type LimitWindow,
} from '@/features/insights/model/limitWindow';
import type { PriceTable } from '@/features/insights/model/pricing';
import { emptyTotals, totalsOf } from './analytics';
import type { QuotaStatus } from './quotaSampler';
import { whereClause, type InsightsStore } from './store';

/** Enough history for 8 past weekly instances plus the running one. */
const HISTORY_MS = 10 * 7 * DAY_MS;

function summarizeResets(history: ReturnType<typeof resetHistory>): ResetSummary {
  return {
    rows: history.instances.map((row) => {
      const final = finalPoint(row);
      return {
        start: row.start,
        reset: row.reset,
        end: row.end,
        durationMs: row.durationMs,
        running: row.running,
        early: row.early,
        skippedMs: row.skippedMs,
        final: final.used,
        finalOrigin: final.origin,
        peak: row.burnUp.peak,
        reachedLimit: row.burnUp.reachedLimit,
        timeAtLimitMs: timeAtLimit(row),
        tokens: row.tokens,
        apiValue: row.apiValue,
        unpricedTokens: row.unpricedTokens,
        valuePerPercent: row.valuePerPercent,
        unused: row.unused,
        gift: row.gift,
      };
    }),
    totals: {
      instances: history.totals.instances,
      finished: history.totals.finished,
      early: history.totals.early,
      tokens: history.totals.tokens,
      apiValue: history.totals.apiValue,
      unused: history.totals.unused,
      gift: history.totals.gift,
      skippedMs: history.totals.skippedMs,
      reachedLimit: history.totals.reachedLimit,
      timeAtLimitMs: history.totals.timeAtLimitMs,
    },
    earlyByHour: history.earlyByHour,
    earlyByWeekday: history.earlyByWeekday,
    medianDurationMs: history.medianDurationMs,
    firstSample: history.firstSample,
  };
}

export function buildLimits(
  store: InsightsStore,
  prices: PriceTable,
  quota: QuotaStatus,
  tz: string,
  now = Date.now()
): LimitsResponse {
  const since = now - HISTORY_MS;
  const accounts: AccountLimits[] = [];
  const combinable = new Map<string, CombinedInput[]>();
  for (const account of store.accounts()) {
    if (account.disabled && account.lastSample === null) continue;
    const latest = store.latestWindows(account.authIndex);
    if (latest.length === 0) continue;
    const samples = store.limitSamples(account.authIndex, since);
    const tokenPoints = store.tokenHours(account.authIndex, since);
    const dataSince = tokenPoints.reduce(
      (earliest, point) => Math.min(earliest, point.time),
      samples[0]?.sampleTime ?? now
    );
    const windows: WindowInsight[] = latest.map((stored) => {
      const { labelKey } = stored;
      const window: LimitWindow = {
        provider: stored.provider,
        id: stored.id,
        label: stored.label,
        usedPercent: stored.usedPercent,
        resetsAt: stored.resetsAt,
        lengthMs: stored.lengthMs,
        sampleTime: stored.sampleTime,
      };
      const series = samples.filter((sample) => seriesKey(sample) === seriesKey(window));
      const pace = calculatePace(window, now);
      const estimate = analyzeLimit(window, series, tokenPoints, now, tz);
      const isLong = (window.lengthMs ?? 0) > DAY_MS;
      const start =
        window.resetsAt !== null && window.lengthMs ? window.resetsAt - window.lengthMs : null;
      const usageRows =
        start !== null
          ? store
              .aggregate(whereClause(start, now, { account: account.authIndex }), null)
              .filter((row) => windowMatchesModel(window, row.model))
          : [];
      const history = isLong
        ? resetHistory(window, series, tokenPoints, prices, Number.NEGATIVE_INFINITY, now, tz)
        : null;
      if (history) {
        const inputs = combinable.get(seriesKey(window)) ?? [];
        inputs.push({
          authIndex: account.authIndex,
          name: account.name,
          window,
          labelKey,
          samples: series,
          tokens: tokenPoints,
          measured: history.instances.map((row) => ({
            tokens: row.tokens,
            used: finalPoint(row).used,
          })),
          dataSince,
        });
        combinable.set(seriesKey(window), inputs);
      }
      return {
        key: `${account.authIndex}|${seriesKey(window)}`,
        window,
        labelKey,
        family: windowFamily(window),
        pace,
        average: averageUseAtReset(window, now, pace),
        recent: recentForecast(window, series, now, pace),
        current: estimate?.current ?? null,
        previous: estimate?.past[0] ?? null,
        past: (estimate?.past ?? []).map(({ start: s, end, peak, reachedLimit, scale }) => ({
          start: s,
          end,
          peak,
          reachedLimit,
          scale,
        })),
        days: estimate?.days ?? null,
        resets: history ? summarizeResets(history) : null,
        usage: start !== null ? totalsOf(usageRows, prices) : emptyTotals(),
      };
    });
    windows.sort(
      (a, b) =>
        (a.window.lengthMs ?? 0) - (b.window.lengthMs ?? 0) || a.window.id.localeCompare(b.window.id)
    );
    accounts.push({
      account: {
        authIndex: account.authIndex,
        provider: account.provider,
        name: account.name,
        email: account.email,
        plan: account.plan,
        lastSample: account.lastSample,
      },
      windows,
    });
  }
  const combined = [...combinable.values()]
    .map((inputs) => combineWindows(inputs, now))
    .filter((window) => window !== null)
    .sort(
      (a, b) =>
        a.provider.localeCompare(b.provider) ||
        Number(windowFamily(a.window) !== null) - Number(windowFamily(b.window) !== null) ||
        a.key.localeCompare(b.key)
    );
  return { generatedAt: now, tz, accounts, combined, quota };
}
