/**
 * FinalToken limit analysis (D7/D12), ported from FinalToken.Core LimitAnalysis*.cs and
 * ResetHistory.cs. Pure functions: callers pass every sample, token bucket and clock.
 *
 * "Will my allowance last until the reset?" is answered from three angles:
 * - average: current use divided by the elapsed share of the window,
 * - recent: the last 24 hours' measured rate projected to the reset,
 * - plan: today's budget and the per-day budget that keeps the rest of the window even.
 * Missing baselines use token estimates calibrated against measured samples and are
 * marked "estimated"; nothing estimated is ever presented as measured.
 */
import { DAY_MS, HOUR_MS, hourFloor, localWeekdayHour, nextDayStart, startOfDay } from './calendar';
import {
  calculatePace,
  canForecastWith,
  INSTANCE_DRIFT_MS,
  isUsableSample,
  sameInstance,
  seriesKey,
  windowMatchesModel,
  type LimitWindow,
  type PaceResult,
} from './limitWindow';
import { costOf, type PriceTable } from './pricing';
import { addTokens, weightedTokens, ZERO_TOKENS, type TokenCounts } from './tokens';

export type UseOrigin = 'measured' | 'estimated';

/** Tokens one account spent on one model within one UTC hour. */
export interface ModelTokenPoint {
  time: number;
  model: string | null;
  counts: TokenCounts;
}

export interface RateForecast {
  percentPerDay: number;
  useAtReset: number;
  reachesLimit: number | null;
  increase: number;
  spanMs: number;
}

export interface LimitDay {
  start: number;
  end: number;
  used: number | null;
  cumulative: number | null;
  isToday: boolean;
  isFuture: boolean;
  origin: UseOrigin;
  shareMs: number;
  evenPace: number;
  budget: number | null;
  isPartial: boolean;
  budgetOrigin: UseOrigin | null;
}

export interface WindowDays {
  current: LimitDay[];
  previous: LimitDay[];
  today: number | null;
  evenPace: number;
  todayBudget: number | null;
  laterBudget: number | null;
  todayOrigin: UseOrigin;
  budgetOrigin: UseOrigin | null;
  instanceStart: number;
  reset: number;
}

export interface LimitPoint {
  time: number;
  used: number;
  origin: UseOrigin;
}

export interface LimitInstance {
  start: number;
  reset: number;
  points: LimitPoint[];
  days: LimitDay[];
  scale: number | null;
  peak: number | null;
  reachedLimit: number | null;
  end: number;
  reachedOrigin: UseOrigin | null;
}

export interface LimitEstimate {
  current: LimitInstance;
  past: LimitInstance[];
  days: WindowDays | null;
}

interface InstanceSpan {
  anchor: LimitWindow;
  samples: LimitWindow[];
  start: number;
  end: number;
}

interface WeightedHour {
  time: number;
  weight: number;
}

const hasData = (instance: LimitInstance) => instance.points.length > 1;

function sampleIdentity(window: LimitWindow): string {
  return [
    window.provider,
    window.id,
    window.label,
    window.usedPercent,
    window.resetsAt,
    window.lengthMs,
    window.sampleTime,
  ].join('|');
}

function distinct(samples: LimitWindow[]): LimitWindow[] {
  const seen = new Set<string>();
  return samples.filter((sample) => {
    const key = sampleIdentity(sample);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const byTime = (a: LimitWindow, b: LimitWindow) => a.sampleTime - b.sampleTime;

function instanceSamples(window: LimitWindow, samples: LimitWindow[]): LimitWindow[] {
  return samples.filter((sample) => sameInstance(window, sample) && isUsableSample(sample));
}

export function averageUseAtReset(window: LimitWindow, now: number, pace?: PaceResult) {
  const result = pace ?? calculatePace(window, now);
  const elapsed = result.elapsedFraction ?? 0;
  return canForecastWith(window, now, result) && elapsed > 0 ? window.usedPercent / elapsed : null;
}

export function recentForecast(
  window: LimitWindow,
  samples: LimitWindow[],
  now: number,
  pace?: PaceResult
): RateForecast | null {
  const result = pace ?? calculatePace(window, now);
  const reset = window.resetsAt;
  const length = window.lengthMs;
  if (!canForecastWith(window, now, result) || reset === null || !length || length <= 0) return null;
  if (reset <= now) return null;
  const points = [...instanceSamples(window, samples), window]
    .filter(
      (sample) =>
        sample.sampleTime >= now - 24 * HOUR_MS &&
        sample.sampleTime >= reset - length &&
        sample.sampleTime <= now
    )
    .sort(byTime);
  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const span = last.sampleTime - first.sampleTime;
  if (span < 3 * HOUR_MS) return null;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].usedPercent < points[index - 1].usedPercent) return null;
  }
  const rate = (last.usedPercent - first.usedPercent) / (span / DAY_MS);
  const projected = window.usedPercent + rate * ((reset - now) / DAY_MS);
  const reachesLimit =
    rate > 0 && projected > 100 ? now + ((100 - window.usedPercent) / rate) * DAY_MS : null;
  return {
    percentPerDay: rate,
    useAtReset: projected,
    reachesLimit,
    increase: last.usedPercent - first.usedPercent,
    spanMs: span,
  };
}

/**
 * The recent-rate forecast as a line from now. A forecast that reaches the limit before the
 * reset ends at 100% when it gets there, not at the reset.
 */
export function recentForecastPath(
  forecast: RateForecast,
  usedPercent: number,
  now: number,
  reset: number
): Array<{ time: number; used: number }> {
  const start = { time: now, used: Math.min(100, usedPercent) };
  if (forecast.reachesLimit !== null && forecast.reachesLimit < reset) {
    return [start, { time: Math.max(now, forecast.reachesLimit), used: 100 }];
  }
  return [start, { time: reset, used: Math.min(100, forecast.useAtReset) }];
}

// --- token weighting -------------------------------------------------------------------

function weightedHours(window: LimitWindow, tokens: ModelTokenPoint[]): WeightedHour[] {
  const sums = new Map<number, number>();
  for (const point of tokens) {
    if (!windowMatchesModel(window, point.model)) continue;
    sums.set(point.time, (sums.get(point.time) ?? 0) + weightedTokens(window.provider, point.counts));
  }
  return [...sums.entries()]
    .map(([time, weight]) => ({ time, weight }))
    .sort((a, b) => a.time - b.time);
}

/** Hour buckets of one instance in [from, to); tokenEnd excludes a successor's boundary hour. */
function weightBetween(
  weighted: WeightedHour[],
  start: number,
  tokenEnd: number,
  from: number,
  to: number
): number {
  const hour = hourFloor(from < start ? start : from);
  let sum = 0;
  for (const point of weighted) {
    if (point.time >= hour && point.time < to && point.time < tokenEnd) sum += point.weight;
  }
  return sum;
}

function tokenEndOf(end: number, successorStart: number | null): number {
  const hour = hourFloor(end);
  return end === hour || (successorStart !== null && hourFloor(successorStart) === hour)
    ? hour
    : hour + HOUR_MS;
}

// --- instance spans ----------------------------------------------------------------------

function realSpans(window: LimitWindow, samples: LimitWindow[], now: number): InstanceSpan[] {
  const key = seriesKey(window);
  const observations = distinct(
    [...samples, window].filter(
      (sample) =>
        seriesKey(sample) === key &&
        sample.resetsAt !== null &&
        (sample.lengthMs ?? 0) > 0 &&
        sample.sampleTime <= now &&
        isUsableSample(sample)
    )
  ).sort((a, b) => b.sampleTime - a.sampleTime);

  const groups: LimitWindow[][] = [[window]];
  for (const sample of observations) {
    const group = groups.find((candidate) => sameInstance(candidate[0], sample));
    if (group) group.push(sample);
    else groups.push([sample]);
  }

  const toSpan = (anchor: LimitWindow, spanSamples: LimitWindow[]): InstanceSpan => ({
    anchor,
    samples: spanSamples,
    start: anchor.resetsAt! - anchor.lengthMs!,
    end: anchor.resetsAt!,
  });

  const candidates = groups.map((group) => {
    let anchor: LimitWindow;
    if (sameInstance(group[0], window)) anchor = window;
    else anchor = group.reduce((best, sample) => (sample.sampleTime > best.sampleTime ? sample : best));
    return toSpan(anchor, distinct(group).sort(byTime));
  });

  const current = candidates[0];
  const accepted = [current];
  let latestStart = current.start;
  // D7 / #9: earlier observations cannot put an instance after a later observed instance.
  const firstObserved = (span: InstanceSpan) =>
    Math.min(...span.samples.map((sample) => sample.sampleTime));
  for (const span of candidates.slice(1).sort((a, b) => firstObserved(b) - firstObserved(a))) {
    if (span.start > latestStart) continue;
    accepted.push(span);
    latestStart = span.start;
  }

  const clampEnds = (spans: InstanceSpan[]) => {
    for (let index = 0; index + 1 < spans.length; index += 1) {
      if (spans[index + 1].start < spans[index].end) {
        spans[index] = { ...spans[index], end: spans[index + 1].start };
      }
    }
  };

  let result = accepted.sort((a, b) => a.start - b.start);
  clampEnds(result);
  // A late sample of the old instance after an early reset is stale too.
  result = result
    .map((span) => {
      const valid = span.samples.filter((sample) => sample.sampleTime <= span.end);
      const anchor = sameInstance(span.anchor, window)
        ? window
        : (valid[valid.length - 1] ?? span.anchor);
      return toSpan(anchor, valid);
    })
    .filter((span) => span.samples.length > 0 || sameInstance(span.anchor, window))
    .sort((a, b) => a.start - b.start);
  clampEnds(result);
  return result.map((span) => ({
    ...span,
    samples: span.samples.filter((sample) => sample.sampleTime <= span.end),
  }));
}

/** Current span first, then real or inferred predecessors (inferred only for windows > 1 day). */
function* spansWithSuccessors(
  window: LimitWindow,
  spans: InstanceSpan[]
): Generator<[InstanceSpan, number | null]> {
  const current = spans.find((span) => sameInstance(span.anchor, window))!;
  yield [current, null];
  const realPast = spans
    .filter((span) => span.start < current.start)
    .sort((a, b) => b.start - a.start);
  const length = window.lengthMs!;
  const canInfer = length > DAY_MS;
  let realIndex = 0;
  let cursor = current.start;
  while (canInfer || realIndex < realPast.length) {
    const inferredStart = cursor - length;
    // D7: a candidate overlapping the nearest real span yields to that whole span.
    const span: InstanceSpan =
      realIndex < realPast.length && (!canInfer || realPast[realIndex].end > inferredStart)
        ? realPast[realIndex++]
        : { anchor: { ...window, resetsAt: cursor }, samples: [], start: inferredStart, end: cursor };
    yield [span, cursor];
    cursor = span.start;
  }
}

// --- burn-up instances ---------------------------------------------------------------------

function buildInstance(
  anchor: LimitWindow,
  observations: LimitWindow[],
  weighted: WeightedHour[],
  start: number,
  end: number,
  until: number,
  fallback: number | null,
  tokenEnd: number,
  now: number,
  zone: string
): LimitInstance {
  const weight = (from: number, to: number) => weightBetween(weighted, start, tokenEnd, from, to);

  const lastByTime = new Map<number, LimitWindow>();
  for (const sample of instanceSamples(anchor, observations)) {
    if (sample.sampleTime >= start - INSTANCE_DRIFT_MS && sample.sampleTime <= until) {
      lastByTime.set(sample.sampleTime, sample);
    }
  }
  const measured = [...lastByTime.values()].sort(byTime);
  const last = measured.length > 0 ? measured[measured.length - 1] : null;
  const denominator = last ? weight(start, last.sampleTime) : 0;
  const total = weight(start, until);
  const scale =
    total <= 0 ? null : last ? (denominator > 0 ? last.usedPercent / denominator : null) : fallback;

  const points = new Map<number, LimitPoint>([[start, { time: start, used: 0, origin: 'measured' }]]);
  if (scale !== null) {
    const times: number[] = [];
    for (const point of weighted) {
      if (point.time >= hourFloor(start) && point.time < until && point.time < tokenEnd) {
        times.push(point.time, point.time + HOUR_MS);
      }
    }
    times.push(until);
    for (const time of new Set(times)) {
      const cutoff = time < until ? time : until;
      if (cutoff <= start) continue;
      // Samples own the measured span; tokens fill before the first sample and after the last.
      if (measured.length === 0 || cutoff < measured[0].sampleTime) {
        points.set(cutoff, { time: cutoff, used: scale * weight(start, cutoff), origin: 'estimated' });
      } else if (last && cutoff > last.sampleTime) {
        points.set(cutoff, {
          time: cutoff,
          used: last.usedPercent + scale * (weight(start, cutoff) - weight(start, last.sampleTime)),
          origin: 'estimated',
        });
      }
    }
  }
  for (const sample of measured) {
    points.set(sample.sampleTime, {
      time: sample.sampleTime,
      used: sample.usedPercent,
      origin: 'measured',
    });
  }

  let reached: number | null = null;
  let reachedOrigin: UseOrigin | null = null;
  const raw = [...points.values()].sort((a, b) => a.time - b.time);
  for (let index = 1; index < raw.length; index += 1) {
    const point = raw[index];
    const prior = raw[index - 1];
    if (reached === null && point.used >= 100) {
      reached =
        point.origin === 'measured' || point.used <= prior.used
          ? point.time
          : prior.time +
            Math.floor(
              (point.time - prior.time) *
                Math.min(1, Math.max(0, (100 - prior.used) / (point.used - prior.used)))
            );
      reachedOrigin = point.origin;
      if (point.origin === 'estimated') {
        points.set(reached, { time: reached, used: 100, origin: 'estimated' });
      }
    }
    if (point.origin === 'estimated') {
      points.set(point.time, { ...point, used: reached !== null ? 100 : Math.min(100, point.used) });
    }
  }

  const estimatedAt = (time: number, factor: number) =>
    reachedOrigin === 'estimated' && reached !== null && time >= reached
      ? 100
      : Math.min(100, factor * weight(start, time));
  const lastAt = (time: number): number | null => {
    for (let index = measured.length - 1; index >= 0; index -= 1) {
      if (measured[index].sampleTime <= time) return measured[index].usedPercent;
    }
    return null;
  };

  const today = startOfDay(now, zone);
  const days: LimitDay[] = [];
  for (let day = startOfDay(start, zone); day < end; day = nextDayStart(day, zone)) {
    const next = nextDayStart(day, zone);
    const dayEnd = next < end ? next : end;
    const cutoff = dayEnd < until ? dayEnd : until;
    const future = day > until;
    const baseline = day <= start ? 0 : lastAt(day);
    let cumulative = cutoff >= start ? lastAt(cutoff) : null;
    if (
      last &&
      scale !== null &&
      cutoff > last.sampleTime &&
      weight(start, cutoff) > weight(start, last.sampleTime)
    ) {
      cumulative = null;
    }
    let used = !future && baseline !== null && cumulative !== null ? Math.max(0, cumulative - baseline) : null;
    let origin: UseOrigin = 'measured';
    if (!future && used === null && scale !== null) {
      used = Math.max(0, estimatedAt(cutoff, scale) - (day > start ? estimatedAt(day, scale) : 0));
      origin = 'estimated';
      cumulative ??= estimatedAt(cutoff, scale);
    }
    days.push({
      start: day,
      end: dayEnd,
      used,
      cumulative: future ? null : cumulative,
      isToday: day === today,
      isFuture: future,
      origin,
      shareMs: 0,
      evenPace: 0,
      budget: null,
      isPartial: false,
      budgetOrigin: null,
    });
  }

  const series = [...points.values()].sort((a, b) => a.time - b.time);
  return {
    start,
    reset: anchor.resetsAt!,
    points: series,
    days,
    scale,
    peak: series.length > 1 ? Math.max(...series.map((point) => point.used)) : null,
    reachedLimit: reached,
    end,
    reachedOrigin,
  };
}

// --- day plan --------------------------------------------------------------------------

/** D7: plan from the day baseline; spending within that plan does not take from later days. */
function planDays(
  window: LimitWindow,
  current: LimitInstance,
  previous: LimitInstance | null,
  today: LimitDay | null,
  observations: LimitWindow[],
  weighted: WeightedHour[],
  tokenEnd: number,
  now: number,
  zone: string
): WindowDays {
  const length = window.lengthMs!;
  let baseline: number | null = null;
  let origin: UseOrigin | null = null;
  let todayBudget: number | null = null;
  let laterBudget: number | null = null;
  if (today && current.start <= now && current.reset > now) {
    const start = today.start > current.start ? today.start : current.start;
    const samples = instanceSamples(window, observations);
    const before = [...samples]
      .reverse()
      .find((sample) => sample.sampleTime >= current.start && sample.sampleTime <= start);
    if (start === current.start) {
      baseline = 0;
      origin = 'measured';
    } else if (before) {
      baseline = before.usedPercent;
      origin = 'measured';
    } else {
      const first = samples.find((sample) => sample.sampleTime >= start);
      if (first) {
        // D7: use only completed hours before the first sample; its own hour can still grow.
        const sampleHour = hourFloor(first.sampleTime);
        const baselineEnd = start < sampleHour ? start : sampleHour;
        const denominator = weightBetween(weighted, current.start, tokenEnd, current.start, sampleHour);
        if (denominator > 0) {
          baseline =
            (first.usedPercent *
              weightBetween(weighted, current.start, tokenEnd, current.start, baselineEnd)) /
            denominator;
          origin = 'estimated';
        }
      }
    }
    if (baseline !== null) {
      todayBudget = (Math.max(0, 100 - baseline) * (today.end - start)) / (current.reset - start);
      if (today.end < current.reset) {
        laterBudget =
          Math.max(0, 100 - Math.max(window.usedPercent, baseline + todayBudget)) /
          ((current.reset - today.end) / DAY_MS);
      }
    }
  }

  const plan = (day: LimitDay, isCurrent: boolean): LimitDay => {
    const instance = isCurrent ? current : previous!;
    const start = day.start > instance.start ? day.start : instance.start;
    const share = day.end - start;
    let budget: number | null = null;
    if (isCurrent && day.isToday) budget = todayBudget;
    else if (isCurrent && day.isFuture && laterBudget !== null) budget = laterBudget * (share / DAY_MS);
    return {
      ...day,
      shareMs: share,
      evenPace: (100 * share) / (instance.reset - instance.start),
      budget,
      isPartial: share !== nextDayStart(day.start, zone) - day.start,
      budgetOrigin: isCurrent && (day.isToday || day.isFuture) ? origin : null,
    };
  };

  return {
    current: current.days.map((day) => plan(day, true)),
    previous: previous ? previous.days.map((day) => plan(day, false)) : [],
    today: today?.used ?? null,
    evenPace: 100 / (length / DAY_MS),
    todayBudget,
    laterBudget,
    todayOrigin: today?.origin ?? 'measured',
    budgetOrigin: origin,
    instanceStart: current.start,
    reset: current.reset,
  };
}

/** D7: pure estimates from hourly token buckets, calibrated to the newest sample. */
export function analyzeLimit(
  window: LimitWindow,
  samples: LimitWindow[],
  tokens: ModelTokenPoint[],
  now: number,
  zone: string
): LimitEstimate | null {
  if (window.resetsAt === null || !window.lengthMs || window.lengthMs <= 0) return null;
  if (calculatePace(window, now).state === 'unknown') return null;
  const spans = realSpans(window, samples, now);
  const observations = spans.flatMap((span) => span.samples);
  const weighted = weightedHours(window, tokens);
  const currentSpan = spans.find((span) => sameInstance(span.anchor, window))!;
  const currentTokenEnd = tokenEndOf(currentSpan.end, null);
  const current = buildInstance(
    window,
    observations,
    weighted,
    currentSpan.start,
    currentSpan.end,
    now < currentSpan.end ? now : currentSpan.end,
    null,
    currentTokenEnd,
    now,
    zone
  );
  const past: LimitInstance[] = [];
  let taken = 0;
  let skippedCurrent = false;
  for (const [span, successorStart] of spansWithSuccessors(window, spans)) {
    if (!skippedCurrent) {
      skippedCurrent = true;
      continue;
    }
    if (taken >= 8) break;
    taken += 1;
    const instance = buildInstance(
      span.anchor,
      observations,
      weighted,
      span.start,
      span.end,
      span.end < now ? span.end : now,
      current.scale,
      tokenEndOf(span.end, successorStart),
      now,
      zone
    );
    if (hasData(instance)) past.push(instance);
  }
  let days: WindowDays | null = null;
  if (window.lengthMs > DAY_MS) {
    const today = current.days.find((day) => day.isToday) ?? null;
    days = planDays(
      window,
      current,
      past[0] ?? null,
      today,
      observations,
      weighted,
      currentTokenEnd,
      now,
      zone
    );
  }
  return { current, past, days };
}

export function limitDays(window: LimitWindow, samples: LimitWindow[], now: number, zone: string) {
  return analyzeLimit(window, samples, [], now, zone)?.days ?? null;
}

// --- reset history (D12) -------------------------------------------------------------------

export type PercentBasis = 'ownInstance' | 'seriesMedian';

export interface PercentRate {
  tokens: number;
  apiValue: number | null;
  basis: PercentBasis;
}

export interface ResetValue {
  percent: number;
  tokens: number | null;
  apiValue: number | null;
}

export interface ResetModel {
  model: string | null;
  tokens: TokenCounts;
  apiValue: number | null;
}

export interface ResetInstance {
  burnUp: LimitInstance;
  start: number;
  reset: number;
  end: number;
  durationMs: number;
  running: boolean;
  early: boolean;
  skippedMs: number;
  tokens: TokenCounts;
  models: ResetModel[];
  apiValue: number | null;
  unpricedTokens: number;
  valuePerPercent: PercentRate | null;
  unused: ResetValue | null;
  gift: ResetValue | null;
}

export interface ResetTotals {
  instances: number;
  finished: number;
  early: number;
  tokens: TokenCounts;
  apiValue: number | null;
  unpricedTokens: number;
  unused: ResetValue;
  gift: ResetValue;
  skippedMs: number;
  reachedLimit: number;
  timeAtLimitMs: number;
}

export interface ResetHistory {
  instances: ResetInstance[];
  totals: ResetTotals;
  earlyByHour: number[];
  earlyByWeekday: number[];
  medianDurationMs: number | null;
  firstSample: number;
}

export const finalPoint = (row: ResetInstance) => row.burnUp.points[row.burnUp.points.length - 1];

export function timeAtLimit(row: ResetInstance): number {
  const reached = row.burnUp.reachedLimit;
  return reached !== null && row.end > reached ? row.end - reached : 0;
}

export function median(values: number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n === 0 ? null : (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
}

function sumKnown(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0);
}

/** D12: only observed real instances; values cover whole overlapping instances. */
export function resetHistory(
  window: LimitWindow,
  samples: LimitWindow[],
  tokens: ModelTokenPoint[],
  prices: PriceTable,
  from: number,
  now: number,
  zone: string
): ResetHistory {
  const rows: ResetInstance[] = [];
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  let firstSample = window.sampleTime;
  const length = window.lengthMs ?? 0;
  if (
    window.resetsAt !== null &&
    length > DAY_MS &&
    calculatePace(window, now).state !== 'unknown'
  ) {
    const spans = realSpans(window, samples, now);
    const observed = spans.flatMap((span) => span.samples).map((sample) => sample.sampleTime);
    firstSample = observed.length > 0 ? Math.min(...observed) : window.sampleTime;
    const weighted = weightedHours(window, tokens);
    for (const [span, successorStart] of spansWithSuccessors(window, spans)) {
      if (span.start < spans[0].start) break;
      if (span.samples.length === 0 || span.end <= from || span.start > now) continue;
      const running = span.end > now;
      const end = running ? now : span.end;
      const tokenEnd = tokenEndOf(span.end, successorStart);
      const burnUp = buildInstance(
        span.anchor,
        span.samples,
        weighted,
        span.start,
        span.end,
        end,
        null,
        tokenEnd,
        now,
        zone
      );
      const byModel = new Map<string | null, TokenCounts>();
      for (const point of tokens) {
        if (
          point.time >= hourFloor(span.start) &&
          point.time < end &&
          point.time < tokenEnd &&
          windowMatchesModel(window, point.model)
        ) {
          byModel.set(point.model, addTokens(byModel.get(point.model) ?? ZERO_TOKENS, point.counts));
        }
      }
      const models: ResetModel[] = [...byModel.entries()]
        .map(([model, counts]) => ({ model, tokens: counts, apiValue: costOf(prices, model, counts) }))
        .sort((a, b) => b.tokens.total - a.tokens.total);
      const early = !running && span.anchor.resetsAt! - end > INSTANCE_DRIFT_MS;
      rows.push({
        burnUp,
        start: burnUp.start,
        reset: burnUp.reset,
        end,
        durationMs: end - burnUp.start,
        running,
        early,
        skippedMs: early ? span.anchor.resetsAt! - end : 0,
        tokens: models.reduce((sum, model) => addTokens(sum, model.tokens), { ...ZERO_TOKENS }),
        models,
        apiValue: sumKnown(models.map((model) => model.apiValue)),
        unpricedTokens: models
          .filter((model) => model.apiValue === null)
          .reduce((sum, model) => sum + model.tokens.total, 0),
        valuePerPercent: null,
        unused: null,
        gift: null,
      });
      if (early) {
        const local = localWeekdayHour(end, zone);
        hours[local.hour] += 1;
        weekdays[local.weekday] += 1;
      }
    }
    const qualifying = rows.filter((row) => finalPoint(row).used >= 5);
    const medianTokens = median(qualifying.map((row) => row.tokens.total / finalPoint(row).used));
    const medianMoney = median(
      qualifying
        .filter((row) => row.apiValue !== null)
        .map((row) => row.apiValue! / finalPoint(row).used)
    );
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const used = finalPoint(row).used;
      const rate: PercentRate | null =
        used >= 5
          ? {
              tokens: row.tokens.total / used,
              apiValue: row.apiValue === null ? null : row.apiValue / used,
              basis: 'ownInstance',
            }
          : medianTokens !== null
            ? { tokens: medianTokens, apiValue: medianMoney, basis: 'seriesMedian' }
            : null;
      const value = (percent: number): ResetValue => ({
        percent,
        tokens: rate ? rate.tokens * percent : null,
        apiValue: rate && rate.apiValue !== null ? rate.apiValue * percent : null,
      });
      rows[index] = {
        ...row,
        valuePerPercent: rate,
        unused: row.running ? null : value(100 - used),
        gift: row.early ? value((100 * row.skippedMs) / length) : null,
      };
    }
  }

  const totalValue = (values: Array<ResetValue | null>): ResetValue => {
    const known = values.filter((value): value is ResetValue => value !== null);
    return {
      percent: known.reduce((sum, value) => sum + value.percent, 0),
      tokens: known.every((value) => value.tokens !== null)
        ? known.reduce((sum, value) => sum + value.tokens!, 0)
        : null,
      apiValue: known.every((value) => value.apiValue !== null)
        ? known.reduce((sum, value) => sum + value.apiValue!, 0)
        : null,
    };
  };
  const finished = rows.filter((row) => !row.running);
  return {
    instances: rows,
    totals: {
      instances: rows.length,
      finished: finished.length,
      early: rows.filter((row) => row.early).length,
      tokens: rows.reduce((sum, row) => addTokens(sum, row.tokens), { ...ZERO_TOKENS }),
      apiValue: sumKnown(rows.map((row) => row.apiValue)),
      unpricedTokens: rows.reduce((sum, row) => sum + row.unpricedTokens, 0),
      unused: totalValue(rows.map((row) => row.unused)),
      gift: totalValue(rows.map((row) => row.gift)),
      skippedMs: rows.reduce((sum, row) => sum + row.skippedMs, 0),
      reachedLimit: rows.filter((row) => row.burnUp.reachedLimit !== null).length,
      timeAtLimitMs: rows.reduce((sum, row) => sum + timeAtLimit(row), 0),
    },
    earlyByHour: hours,
    earlyByWeekday: weekdays,
    medianDurationMs: median(finished.map((row) => row.durationMs)),
    firstSample,
  };
}
