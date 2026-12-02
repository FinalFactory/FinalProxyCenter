/**
 * Combined forecast for one limit that several accounts of the same provider share, such as
 * the weekly limit of every Claude account: "do all my accounts together last the week?"
 *
 * Percentages of different plans are not comparable (1 % of a 20x plan is more than 1 % of a
 * 5x plan), so every account is first converted to a common unit: weighted tokens per 1 % of
 * its window, measured from its own reset history. The combined capacity is the sum over the
 * measured accounts, and every percentage here is a share of that combined capacity. Demand is
 * the weighted token rate of all accounts together, which does not depend on which account
 * served a request, so using alt accounts first does not distort it.
 */
import { DAY_MS, HOUR_MS, hourFloor } from './calendar';
import { median, type ModelTokenPoint } from './limitAnalysis';
import { seriesKey, windowMatchesModel, type LimitWindow } from './limitWindow';
import { weightedTokens, type LimitProvider, type TokenCounts } from './tokens';

/** Windows with less use than this are too small to measure an account's capacity. */
export const MIN_MEASURED_PERCENT = 5;
/** The recent rate needs this much data; the average needs a day. */
const MIN_RECENT_SPAN_MS = 3 * HOUR_MS;
const EPSILON = 1e-9;

export interface CombinedPoint {
  time: number;
  /** Used share of the combined capacity, 0–100. */
  used: number;
}

export interface CombinedScenario {
  /** Demand in percent of the combined capacity per day. */
  ratePerDay: number;
  /** When every account is used up, or null if the pool lasts until the horizon. */
  runsOutAt: number | null;
  /** The first reset after running out. */
  resumesAt: number | null;
  /** Time without any capacity left before the horizon. */
  blockedMs: number;
  /** Lowest remaining share of the combined capacity before the horizon. */
  lowest: number;
  lowestAt: number;
  /** Capacity that resets before it is used, in percent of the combined capacity. */
  expiresUnused: number;
  path: CombinedPoint[];
}

export interface CombinedAccount {
  authIndex: string;
  name: string;
  usedPercent: number;
  resetsAt: number | null;
  /** Share of the combined capacity (0–100), or null until the account has a measured window. */
  share: number | null;
  /** Windows the capacity was measured from. */
  measuredWindows: number;
}

export interface CombinedWindow {
  key: string;
  provider: LimitProvider;
  /** The first account's window, for the title. */
  window: LimitWindow;
  labelKey: string | null;
  lengthMs: number;
  accounts: CombinedAccount[];
  /** Used share of the combined capacity now, or null when no account is measured yet. */
  used: number | null;
  /** End of the forecasts: one window length from now. */
  horizon: number;
  /** Combined use over the last window length. */
  history: CombinedPoint[];
  /** Demand at the average of the last window length. */
  average: CombinedScenario | null;
  /** Demand at the rate of the last 24 hours. */
  recent: CombinedScenario | null;
}

export interface CombinedInput {
  authIndex: string;
  name: string;
  window: LimitWindow;
  labelKey: string | null;
  /** Samples of this account's series, any order. */
  samples: LimitWindow[];
  tokens: ModelTokenPoint[];
  /** Tokens and final use of this account's windows of the series, including the running one. */
  measured: Array<{ tokens: TokenCounts; used: number }>;
  /** Earliest data the companion has for this account. */
  dataSince: number;
}

interface PoolMember {
  share: number;
  usedPercent: number;
  resetsAt: number | null;
}

type UseSample = Pick<LimitWindow, 'sampleTime' | 'usedPercent' | 'resetsAt'>;

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

/** Median weighted tokens per 1 % over windows with enough use, or null. */
export function measuredTokensPerPercent(
  provider: LimitProvider,
  windows: Array<{ tokens: TokenCounts; used: number }>
): { tokensPerPercent: number; windows: number } | null {
  const rates = windows
    .filter((window) => window.used >= MIN_MEASURED_PERCENT)
    .map((window) => weightedTokens(provider, window.tokens) / window.used)
    .filter((rate) => Number.isFinite(rate) && rate > 0);
  const value = median(rates);
  return value === null ? null : { tokensPerPercent: value, windows: rates.length };
}

/** Weighted tokens per day that count against the window, from the hour of `from` until now. */
export function weightedTokenRate(
  window: LimitWindow,
  tokens: ModelTokenPoint[],
  from: number,
  now: number
): number {
  const start = hourFloor(from);
  const span = now - start;
  if (span <= 0) return 0;
  let sum = 0;
  for (const point of tokens) {
    if (point.time < start || point.time > now) continue;
    if (!windowMatchesModel(window, point.model)) continue;
    sum += weightedTokens(window.provider, point.counts);
  }
  return sum / (span / DAY_MS);
}

/** A reset in the past that was not sampled yet means the account is full again. */
function startOf(member: PoolMember, lengthMs: number, now: number) {
  let reset = member.resetsAt ?? Number.POSITIVE_INFINITY;
  let remaining = (member.share * (100 - clampPercent(member.usedPercent))) / 100;
  if (reset <= now) {
    reset += (Math.floor((now - reset) / lengthMs) + 1) * lengthMs;
    remaining = member.share;
  }
  return { share: member.share, remaining, reset };
}

function pushPoint(path: CombinedPoint[], time: number, used: number) {
  const point = { time, used: clampPercent(used) };
  const last = path[path.length - 1];
  if (last && last.time === point.time && Math.abs(last.used - point.used) < EPSILON) return;
  path.push(point);
}

/**
 * Steps the pool from now to the horizon at a constant demand. Accounts are used in order of
 * their next reset, which wastes the least: whatever an account has left expires at its reset.
 */
export function simulatePool(
  members: PoolMember[],
  lengthMs: number,
  ratePerDay: number,
  now: number,
  horizon = now + lengthMs
): CombinedScenario {
  const state = members.map((member) => startOf(member, lengthMs, now));
  const rate = Math.max(0, ratePerDay) / DAY_MS;
  const pool = () => state.reduce((sum, account) => sum + account.remaining, 0);
  const path: CombinedPoint[] = [];
  pushPoint(path, now, 100 - pool());
  let time = now;
  let lowest = pool();
  let lowestAt = now;
  let runsOutAt: number | null = null;
  let resumesAt: number | null = null;
  let blockedMs = 0;
  let expiresUnused = 0;

  while (time < horizon) {
    const next = Math.min(horizon, ...state.map((account) => account.reset));
    const available = pool();
    const need = rate * (next - time);
    let emptyAt: number | null = null;
    if (rate > 0 && need >= available - EPSILON) {
      emptyAt = Math.min(next, time + available / rate);
      pushPoint(path, emptyAt, 100);
      for (const account of state) account.remaining = 0;
      runsOutAt ??= emptyAt;
      blockedMs += next - emptyAt;
    } else {
      let left = need;
      for (const account of [...state].sort((a, b) => a.reset - b.reset)) {
        const take = Math.min(account.remaining, left);
        account.remaining -= take;
        left -= take;
      }
    }
    const left = pool();
    if (left < lowest - EPSILON) {
      lowest = left;
      lowestAt = emptyAt ?? next;
    }
    pushPoint(path, next, 100 - left);
    if (next >= horizon) break;
    for (const account of state) {
      if (account.reset > next) continue;
      expiresUnused += account.remaining;
      account.remaining = account.share;
      account.reset += lengthMs;
    }
    if (runsOutAt !== null && resumesAt === null && left <= EPSILON) resumesAt = next;
    pushPoint(path, next, 100 - pool());
    time = next;
  }

  return {
    ratePerDay,
    runsOutAt,
    resumesAt,
    blockedMs,
    lowest: Math.max(0, lowest),
    lowestAt,
    expiresUnused,
    path,
  };
}

/** A sample's use at `time`: zero once its reset has passed. */
const useAt = (sample: UseSample, time: number) =>
  sample.resetsAt !== null && time >= sample.resetsAt ? 0 : clampPercent(sample.usedPercent);

/** Combined use between `from` and now, stepping at every sample and reset. */
export function combinedHistory(
  members: Array<{ share: number; samples: UseSample[] }>,
  from: number,
  now: number
): CombinedPoint[] {
  const sorted = members.map((member) => ({
    share: member.share,
    samples: [...member.samples].sort((a, b) => a.sampleTime - b.sampleTime),
  }));
  const times = new Set<number>([from, now]);
  for (const member of sorted) {
    for (const sample of member.samples) {
      if (sample.sampleTime > from && sample.sampleTime < now) times.add(sample.sampleTime);
      if (sample.resetsAt !== null && sample.resetsAt > from && sample.resetsAt < now) {
        times.add(sample.resetsAt);
      }
    }
  }
  const cursors = sorted.map(() => -1);
  const points: CombinedPoint[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    let used = 0;
    let known = true;
    sorted.forEach((member, index) => {
      while (
        cursors[index] + 1 < member.samples.length &&
        member.samples[cursors[index] + 1].sampleTime <= time
      ) {
        cursors[index] += 1;
      }
      const sample = member.samples[cursors[index]];
      if (!sample) known = false;
      else used += (member.share * useAt(sample, time)) / 100;
    });
    if (!known) continue;
    const last = points[points.length - 1];
    if (last && Math.abs(last.used - used) < EPSILON && time !== now) continue;
    points.push({ time, used: clampPercent(used) });
  }
  return points;
}

/** Combines one long window over two or more accounts of one provider. */
export function combineWindows(inputs: CombinedInput[], now: number): CombinedWindow | null {
  if (inputs.length < 2) return null;
  const first = inputs[0].window;
  const lengthMs = first.lengthMs;
  if (!lengthMs || lengthMs <= 0) return null;
  const provider = first.provider;

  const rates = inputs.map((input) => measuredTokensPerPercent(provider, input.measured));
  const capacity = rates.reduce((sum, rate) => sum + (rate ? rate.tokensPerPercent * 100 : 0), 0);
  const accounts: CombinedAccount[] = inputs.map((input, index) => {
    const rate = rates[index];
    const latest = [...input.samples, input.window].reduce((a, b) =>
      b.sampleTime > a.sampleTime ? b : a
    );
    return {
      authIndex: input.authIndex,
      name: input.name,
      usedPercent: useAt(latest, now),
      resetsAt: input.window.resetsAt,
      share: rate && capacity > 0 ? (rate.tokensPerPercent * 100 * 100) / capacity : null,
      measuredWindows: rate?.windows ?? 0,
    };
  });
  const horizon = now + lengthMs;
  const base: CombinedWindow = {
    key: seriesKey(first),
    provider,
    window: first,
    labelKey: inputs[0].labelKey,
    lengthMs,
    accounts,
    used: null,
    horizon,
    history: [],
    average: null,
    recent: null,
  };
  if (capacity <= 0) return base;

  const members: PoolMember[] = [];
  const historyMembers: Array<{ share: number; samples: UseSample[] }> = [];
  accounts.forEach((account, index) => {
    if (account.share === null) return;
    members.push({ share: account.share, usedPercent: account.usedPercent, resetsAt: account.resetsAt });
    historyMembers.push({ share: account.share, samples: [...inputs[index].samples, inputs[index].window] });
  });

  const tokens = inputs.flatMap((input) => input.tokens);
  const dataSince = Math.min(...inputs.map((input) => input.dataSince));
  const scenario = (span: number, minimum: number) => {
    const from = Math.max(now - span, dataSince);
    if (now - hourFloor(from) < minimum) return null;
    const percentPerDay = (weightedTokenRate(first, tokens, from, now) / capacity) * 100;
    return simulatePool(members, lengthMs, percentPerDay, now, horizon);
  };
  const average = scenario(lengthMs, DAY_MS);
  const recent = scenario(DAY_MS, MIN_RECENT_SPAN_MS);
  const used = members.reduce((sum, member) => sum + (member.share * member.usedPercent) / 100, 0);

  return {
    ...base,
    accounts: [...accounts].sort((a, b) => (b.share ?? -1) - (a.share ?? -1)),
    used: clampPercent(used),
    history: combinedHistory(historyMembers, now - lengthMs, now),
    average,
    recent,
  };
}
