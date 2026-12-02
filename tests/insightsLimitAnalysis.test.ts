/**
 * Ports of FinalToken.Core.Tests LimitAnalysisTests, PaceTests, TokenEstimateTests and
 * LimitInstanceTests (store and popup cases are FinalToken-only and not ported).
 */
import { describe, expect, test } from 'bun:test';
import { startOfDate, startOfDay } from '../src/features/insights/model/calendar';
import {
  analyzeLimit,
  averageUseAtReset,
  limitDays,
  recentForecast,
  recentForecastPath,
  type LimitEstimate,
  type ModelTokenPoint,
} from '../src/features/insights/model/limitAnalysis';
import {
  calculatePace,
  sameInstance,
  type LimitWindow,
} from '../src/features/insights/model/limitWindow';
import { tokens, weightedTokens } from '../src/features/insights/model/tokens';
import { at, D, H, M, PLUS_02, token, UTC, W } from './insightsFixtures';

describe('LimitAnalysis', () => {
  const now = at('2026-10-14T12:00:00Z');
  const window = (use = 60): LimitWindow => ({
    provider: 'claude',
    id: 'week',
    label: 'Week',
    usedPercent: use,
    resetsAt: now + 3.5 * D,
    lengthMs: W,
    sampleTime: now,
  });

  for (const minutes of [-1, 1]) {
    test(`minute drift (${minutes}) across midnight keeps days, recent rate and previous week`, () => {
      const w = { ...window(), resetsAt: at('2026-10-18T20:00:00Z') };
      const reset = w.resetsAt!;
      const samples: LimitWindow[] = [
        { ...w, sampleTime: now - 2 * D + 9 * H, usedPercent: 30, resetsAt: reset + minutes * M },
        { ...w, sampleTime: now - 15 * H, usedPercent: 40, resetsAt: reset + minutes * M },
        { ...w, sampleTime: now - 6 * H, usedPercent: 50, resetsAt: reset - minutes * M },
        { ...w, sampleTime: now - 3 * D + 7 * H, usedPercent: 90, resetsAt: reset - W },
      ];
      const days = limitDays(w, samples, now, PLUS_02)!;
      expect(days.today).toBe(20);
      expect(days.current.filter((d) => d.isToday).map((d) => d.used)).toEqual([20]);
      const yesterday = startOfDay(now - D, PLUS_02);
      expect(days.current.filter((d) => d.start === yesterday).map((d) => d.used)).toEqual([10]);
      expect(days.previous.filter((d) => d.cumulative !== null).at(-1)?.cumulative).toBe(90);
      const recent = recentForecast(w, samples, now)!;
      expect(recent.increase).toBe(20);
      expect(recent.percentPerDay).toBeCloseTo(32, 8);
      expect(recent.reachesLimit).toBe(now + 1.25 * D);
    });
  }

  test('real week reset starts at zero and keeps the old week separate', () => {
    const old = { ...window(), usedPercent: 90, sampleTime: window().resetsAt! - 3 * H };
    const later = old.resetsAt! + H;
    const current = { ...old, resetsAt: old.resetsAt! + W, sampleTime: later, usedPercent: 5 };
    const days = limitDays(current, [old], later, UTC)!;
    expect(days.today).toBe(5);
    expect(days.previous.filter((d) => d.cumulative !== null).at(-1)?.cumulative).toBe(90);
    expect(recentForecast(current, [old], later)).toBeNull();
  });

  for (const [seconds, same] of [
    [-900, true],
    [900, true],
    [-901, false],
    [901, false],
    [604800, false],
  ] as const) {
    test(`instance tolerance ${seconds}s is inclusive and keeps window and provider identity`, () => {
      const w = window();
      const other = { ...w, resetsAt: w.resetsAt! + seconds * 1000 };
      expect(sameInstance(w, other)).toBe(same);
      expect(sameInstance(other, w)).toBe(same);
      expect(sameInstance(w, { ...w, id: 'session' })).toBe(false);
      expect(sameInstance(w, { ...w, provider: 'codex' })).toBe(false);
      expect(sameInstance({ ...w, resetsAt: null }, { ...w, resetsAt: null })).toBe(false);
    });
  }

  for (const minutes of [-1, 1]) {
    test(`session recent rate survives minute drift (${minutes}) across midnight`, () => {
      const sessionNow = at('2026-10-14T02:00:00Z');
      const session: LimitWindow = {
        provider: 'claude',
        id: 'session',
        label: 'Session',
        usedPercent: 30,
        resetsAt: sessionNow + 2 * H,
        lengthMs: 5 * H,
        sampleTime: sessionNow,
      };
      const samples = [
        { ...session, usedPercent: 0, sampleTime: sessionNow - 3 * H, resetsAt: session.resetsAt! + minutes * M },
        { ...session, usedPercent: 10, sampleTime: sessionNow - 2 * H, resetsAt: session.resetsAt! - minutes * M },
      ];
      const recent = recentForecast(session, samples, sessionNow)!;
      expect(recent.percentPerDay).toBeCloseTo(240, 8);
      expect(recent.useAtReset).toBeCloseTo(50, 8);
    });
  }

  test('average and recent are independent', () => {
    const w = window();
    expect(averageUseAtReset(w, now)).toBeCloseTo(120, 8);
    const recent = recentForecast(w, [{ ...w, sampleTime: now - 12 * H, usedPercent: 50 }], now)!;
    expect(recent.percentPerDay).toBeCloseTo(20, 8);
    expect(recent.useAtReset).toBeCloseTo(130, 8);
    expect(recent.reachesLimit).toBe(now + 2 * D);
  });

  test('forecast line ends where it reaches the limit, not at the reset', () => {
    const w = window();
    const recent = recentForecast(w, [{ ...w, sampleTime: now - 12 * H, usedPercent: 50 }], now)!;
    expect(recentForecastPath(recent, w.usedPercent, now, w.resetsAt!)).toEqual([
      { time: now, used: 60 },
      { time: now + 2 * D, used: 100 },
    ]);
    const flat = recentForecast(w, [{ ...w, sampleTime: now - 4 * H }], now)!;
    expect(recentForecastPath(flat, w.usedPercent, now, w.resetsAt!)).toEqual([
      { time: now, used: 60 },
      { time: w.resetsAt!, used: 60 },
    ]);
  });

  test('recent requires three hours of the same reset within the last 24 hours', () => {
    const w = window();
    expect(recentForecast(w, [{ ...w, sampleTime: now - 2 * H, usedPercent: 40 }], now)).toBeNull();
    expect(
      recentForecast(w, [{ ...w, sampleTime: now - 4 * H, resetsAt: now, usedPercent: 40 }], now)
    ).toBeNull();
    expect(recentForecast(w, [{ ...w, sampleTime: now - 25 * H, usedPercent: 40 }], now)).toBeNull();
    expect(recentForecast(w, [{ ...w, sampleTime: now - 3 * H, usedPercent: 40 }], now)).not.toBeNull();
  });

  test('flat recent rate has no limit date and decreasing samples are unknown', () => {
    const w = window();
    const recent = recentForecast(w, [{ ...w, sampleTime: now - 4 * H }], now)!;
    expect(recent.useAtReset).toBe(60);
    expect(recent.reachesLimit).toBeNull();
    expect(recentForecast(w, [{ ...w, sampleTime: now - 4 * H, usedPercent: 70 }], now)).toBeNull();
  });

  test('days use the prior sample and keep unknown baselines unknown', () => {
    const w = window();
    const days = limitDays(w, [{ ...w, sampleTime: now - 14 * H, usedPercent: 51 }], now, UTC)!;
    expect(days.today).toBe(9);
    expect(days.evenPace).toBeCloseTo(100 / 7, 10);
    expect(days.todayBudget!).toBeCloseTo(49 / 4, 10);
    expect(days.current.some((d) => d.isFuture && d.used === null)).toBe(true);
    expect(days.current.some((d) => d.start === now - 36 * H && d.used === null)).toBe(true);
    expect(limitDays(w, [], now, UTC)!.today).toBeNull();
  });

  test('first day starts at zero and the previous instance is returned', () => {
    const w = { ...window(), resetsAt: now + W - 2 * H };
    const previous = { ...w, resetsAt: w.resetsAt - W, sampleTime: now - 3 * H, usedPercent: 80 };
    const days = limitDays(w, [previous], now, UTC)!;
    expect(days.today).toBe(60);
    expect(days.previous.length).toBeGreaterThan(0);
    expect(limitDays({ ...w, lengthMs: 5 * H }, [], now, UTC)).toBeNull();
  });

  for (const [zone, year, month, day, hours] of [
    ['Europe/Berlin', 2026, 3, 29, 23],
    ['Europe/Berlin', 2026, 10, 25, 25],
    ['America/Santiago', 2026, 9, 6, 23],
  ] as const) {
    test(`days follow the calendar in ${zone} on ${year}-${month}-${day}`, () => {
      const start = startOfDate(year, month, day, zone);
      const later = start + 12 * H;
      const w = { ...window(), resetsAt: start + 5 * D, sampleTime: later };
      const days = limitDays(w, [{ ...w, sampleTime: start - H, usedPercent: 50 }], later, zone)!;
      const today = days.current.filter((d) => d.isToday);
      expect(today).toHaveLength(1);
      expect((today[0].end - today[0].start) / H).toBe(hours);
      expect(today[0].used).toBe(10);
    });
  }
});

describe('Pace', () => {
  const now = at('2026-10-14T16:00:00Z');
  const window = (used: number, elapsed = 0.5): LimitWindow => ({
    provider: 'claude',
    id: 'session',
    label: 'Session',
    usedPercent: used,
    resetsAt: now + 5 * H * (1 - elapsed),
    lengthMs: 5 * H,
    sampleTime: now,
  });

  for (const [used, elapsed, expected] of [
    [0, 0, 'onTrack'],
    [0, 0.5, 'behind'],
    [60, 0.5, 'ahead'],
    [50, 0.5, 'onTrack'],
    [10, 0.4, 'onTrack'],
    [0, 1.2, 'behind'],
  ] as const) {
    test(`used ${used} at elapsed ${elapsed} is ${expected}`, () => {
      expect(calculatePace(window(used, elapsed), now).state).toBe(expected);
    });
  }

  test('clamps elapsed after the reset', () => {
    expect(calculatePace(window(50, 2), now).elapsedFraction).toBe(1);
  });
  test('missing length or reset is unknown', () => {
    expect(calculatePace({ ...window(40), lengthMs: null }, now).state).toBe('unknown');
    expect(calculatePace({ ...window(40), resetsAt: null }, now).state).toBe('unknown');
  });
  test('ahead projection precedes the reset', () => {
    const w = window(80);
    expect(calculatePace(w, now).projection).toBe(now + 37.5 * M);
    expect(calculatePace(w, now).projection!).toBeLessThan(w.resetsAt!);
  });
  test('projection after the reset, at zero elapsed or zero usage is hidden', () => {
    expect(calculatePace(window(10), now).projection).toBeUndefined();
    expect(calculatePace(window(50, 0), now).projection).toBeUndefined();
    expect(calculatePace(window(0), now).projection).toBeUndefined();
  });
  test('below the alert threshold still projects', () => {
    const w = window(55);
    const pace = calculatePace(w, now);
    expect(pace.state).toBe('onTrack');
    expect(pace.projection!).toBeLessThan(w.resetsAt!);
  });
});

describe('TokenEstimates', () => {
  const start = at('2026-10-08T00:00:00Z');
  const now = start + 6 * D + 12 * H;
  const window = (): LimitWindow => ({
    provider: 'claude',
    id: 'week',
    label: 'Week · all models',
    usedPercent: 65,
    resetsAt: start + W,
    lengthMs: W,
    sampleTime: now,
  });
  const tok = (time: number, input = 100, model = 'claude-fable') => token(time, input, model);
  const weekTokens = (): ModelTokenPoint[] => [
    ...[0, 1, 2, 3, 4, 5].map((i) => tok(start + i * D)),
    tok(start + 6 * D, 50),
  ];

  test('provider weights do not double count cached input or reasoning', () => {
    const counts = tokens({ input: 100, cacheRead: 40, cacheWrite: 20, output: 10, reasoning: 8 });
    expect(weightedTokens('claude', counts)).toBeCloseTo(179, 10);
    // CLIProxyAPI v2 input is already uncached: FinalToken's Codex 100 input incl. 40 cached = 60 here.
    expect(weightedTokens('codex', { ...counts, input: 60 })).toBeCloseTo(144, 10);
  });

  test('newest sample calibrates the scale and days mix measured and estimated', () => {
    const w = window();
    const baseline = { ...w, sampleTime: start + 6 * D, usedPercent: 60 };
    const result = analyzeLimit(w, [baseline], weekTokens(), now, UTC)!;
    expect(result.current.scale!).toBeCloseTo(0.1, 12);
    expect(result.days!.today).toBe(5);
    expect(result.days!.todayOrigin).toBe('measured');
    expect(result.days!.current[0].used!).toBeCloseTo(10, 10);
    expect(result.days!.current[0].origin).toBe('estimated');
    expect(result.current.points.some((p) => p.origin === 'estimated')).toBe(true);
    expect(result.current.points).toContainEqual({ time: now, used: 65, origin: 'measured' });
  });

  for (const drift of [-1, 1]) {
    test(`drift (${drift}) and missing baseline fall back to tokens`, () => {
      const w = window();
      const sample = { ...w, resetsAt: w.resetsAt! + drift * M, sampleTime: now - 2 * H, usedPercent: 64 };
      const result = analyzeLimit(w, [sample], weekTokens(), now, UTC)!;
      expect(result.days!.today!).toBeCloseTo(5, 10);
      expect(result.days!.todayOrigin).toBe('estimated');
      expect(result.current.points.some((p) => p.used === 64 && p.origin === 'measured')).toBe(true);
      expect(result.current.scale!).toBeCloseTo(0.1, 12);
    });
  }

  test('family window uses only matching models case-insensitively', () => {
    const w = { ...window(), label: 'Current week (FABLE)', usedPercent: 50 };
    const points = [
      tok(start, 100, 'claude-fable-5'),
      tok(start, 10000, 'claude-sonnet'),
      tok(start, 10000, 'unrelated'),
    ];
    expect(analyzeLimit(w, [], points, now, UTC)!.current.scale!).toBeCloseTo(0.5, 12);
    expect(analyzeLimit({ ...w, label: 'Week' }, [], points, now, UTC)!.current.scale!).toBeCloseTo(
      50 / 20100,
      12
    );
  });

  for (const label of ['Current week (Cedar)', 'Week · Cedar']) {
    test(`family names are not limited to known model names (${label})`, () => {
      const w = { ...window(), label, usedPercent: 50 };
      const points = [tok(start, 100, 'claude-CEDAR-7'), tok(start, 10000, 'claude-fable')];
      expect(analyzeLimit(w, [], points, now, UTC)!.current.scale!).toBeCloseTo(0.5, 12);
    });
  }

  test('finished instances use their own sample or the current scale', () => {
    const w = { ...window(), usedPercent: 50 };
    const points = [tok(start, 100), tok(start - W, 100), tok(start - 2 * W, 300)];
    const previous = { ...w, resetsAt: start, sampleTime: start - H, usedPercent: 90 };
    const result = analyzeLimit(w, [previous], points, now, UTC)!;
    expect(result.current.scale!).toBeCloseTo(0.5, 12);
    expect(result.past[0].scale!).toBeCloseTo(0.9, 12);
    expect(result.past[0].peak).toBe(90);
    expect(result.past[1].scale!).toBeCloseTo(0.5, 12);
    expect(result.past[1].peak).toBe(100);
    expect(result.past[1].reachedLimit).not.toBeNull();
    expect(result.past[1].points.slice(1).every((p) => p.origin === 'estimated')).toBe(true);
  });

  test('an expired instance never consumes tokens from the next window', () => {
    const w = window();
    const afterReset = w.resetsAt! + H;
    const result = analyzeLimit(w, [], [...weekTokens(), tok(afterReset, 1000000)], afterReset + H, UTC)!;
    expect(result.current.points.every((p) => p.time <= w.resetsAt!)).toBe(true);
    expect(result.current.peak).toBe(65);
  });

  test('new tokens after the last sample add only the new bucket', () => {
    const w = { ...window(), sampleTime: now - 30 * M };
    const result = analyzeLimit(w, [], [...weekTokens(), tok(now, 100)], now + 30 * M, UTC)!;
    expect(result.current.scale!).toBeCloseTo(0.1, 12);
    const last = result.current.points.at(-1)!;
    expect(last.used).toBeCloseTo(75, 10);
    expect(last.origin).toBe('estimated');
  });

  test('estimates stop at the crossing and daily use cannot spend the limit twice', () => {
    const w = { ...window(), usedPercent: 50 };
    const pastStart = start - W;
    const points = [tok(start, 100), tok(pastStart, 300), tok(pastStart + D, 300)];
    const past = analyzeLimit(w, [], points, now, UTC)!.past[0];
    expect(past.peak).toBe(100);
    expect(past.reachedLimit).toBe(pastStart + 40 * M);
    expect(past.reachedOrigin).toBe('estimated');
    expect(past.points.every((p) => p.used >= 0 && p.used <= 100)).toBe(true);
    expect(past.points).toContainEqual({ time: past.reachedLimit!, used: 100, origin: 'estimated' });
    expect(past.days.reduce((sum, d) => sum + (d.used ?? 0), 0)).toBeCloseTo(100, 10);
    expect(past.days[1].used).toBe(0);
  });

  test('measured samples remain unchanged when later estimates reach the limit', () => {
    const w = window();
    const pastStart = start - W;
    const measured = { ...w, resetsAt: start, sampleTime: pastStart + 2 * H, usedPercent: 10 };
    const points = [tok(start, 100), tok(pastStart, 100), tok(pastStart + D, 10000)];
    const past = analyzeLimit(w, [measured], points, now, UTC)!.past[0];
    expect(past.peak).toBe(100);
    expect(past.reachedOrigin).toBe('estimated');
    expect(past.points.filter((p) => p.time === measured.sampleTime)).toEqual([
      { time: measured.sampleTime, used: 10, origin: 'measured' },
    ]);
    expect(past.reachedLimit).toBe(pastStart + D + 5.4 * M);
    expect(past.days.every((d) => (d.used ?? 0) >= 0 && (d.used ?? 0) <= 100)).toBe(true);
    expect(past.days.reduce((sum, d) => sum + (d.used ?? 0), 0)).toBeCloseTo(100, 10);
  });

  test('an early replacement ends the previous instance and owns its boundary hour', () => {
    const transition = at('2026-10-15T08:18:00Z');
    const later = transition + H;
    const current = { ...window(), resetsAt: transition + W, sampleTime: later, usedPercent: 2 };
    const first = { ...current, sampleTime: transition, usedPercent: 1 };
    const previous = { ...current, resetsAt: transition + 5 * D, sampleTime: transition - D, usedPercent: 20 };
    const previousStart = previous.resetsAt - W;
    const points = [tok(previousStart, 100), tok(transition - 18 * M, 100), tok(transition + 42 * M, 1000)];
    const result = analyzeLimit(current, [previous, first], points, later, UTC)!;
    const past = result.past[0];
    expect(past.points.every((p) => p.time <= transition)).toBe(true);
    expect(past.days.every((d) => d.end <= transition)).toBe(true);
    expect(past.end).toBe(transition);
    expect(past.start).toBe(previousStart);
    expect(past.points.filter((p) => p.time === previous.sampleTime).map((p) => p.used)).toEqual([20]);
    expect(past.peak).toBe(20);
    expect(result.current.scale!).toBeCloseTo(2 / 1100, 12);
    expect(result.past.some((p) => p.points.some((v) => v.time > transition))).toBe(false);
  });

  for (const hours of [5, 168]) {
    test(`forecasts begin at exactly two percent (${hours}h) without changing state`, () => {
      const length = hours * H;
      const atThreshold = start + Math.floor(length / 50);
      const before = atThreshold - 1;
      let w: LimitWindow = {
        ...window(),
        resetsAt: start + length,
        lengthMs: length,
        sampleTime: before,
        usedPercent: 11,
      };
      const pace = calculatePace(w, before);
      expect(pace.state).toBe('onTrack');
      expect(pace.projection).toBeUndefined();
      expect(averageUseAtReset(w, before)).toBeNull();
      expect(recentForecast(w, [{ ...w, sampleTime: start, usedPercent: 0 }], before)).toBeNull();
      w = { ...w, sampleTime: atThreshold };
      expect(calculatePace(w, atThreshold).projection).toBeDefined();
      expect(averageUseAtReset(w, atThreshold)).not.toBeNull();
      if (hours === 168) {
        expect(
          recentForecast(w, [{ ...w, sampleTime: start, usedPercent: 0 }], atThreshold)
        ).not.toBeNull();
      }
    });
  }

  test('no tokens means no estimates', () => {
    const result = analyzeLimit(window(), [], [], now, UTC)!;
    expect(result.current.scale).toBeNull();
    expect(result.days!.today).toBeNull();
    expect(result.past).toEqual([]);
    expect(result.current.points.some((p) => p.origin === 'estimated')).toBe(false);
  });
});

describe('LimitInstances', () => {
  const day = at('2026-10-15T00:00:00Z');
  const window = (start: number, length: number, sample: number, used: number): LimitWindow => ({
    provider: 'codex',
    id: 'window',
    label: 'Window',
    usedPercent: used,
    resetsAt: start + length,
    lengthMs: length,
    sampleTime: sample,
  });
  const tok = (time: number, input: number) => token(time, input, 'model');
  const analyze = (current: LimitWindow, samples: LimitWindow[], points: ModelTokenPoint[], now: number) =>
    analyzeLimit(current, samples, points, now, UTC)!;
  const assertNoOverlap = (result: LimitEstimate) => {
    const spans = [...result.past, result.current].sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i += 1) expect(spans[i - 1].end).toBeLessThanOrEqual(spans[i].start);
  };

  test("a session gap keeps the measured session and its own scale", () => {
    const length = 5 * H;
    const current = window(day + 14 * H, length, day + 15 * H, 50);
    const previous = window(day + 3 * H, length, day + 7.5 * H, 80);
    const first = { ...previous, sampleTime: day + 3.5 * H, usedPercent: 10 };
    const result = analyze(
      current,
      [previous, first],
      [tok(day + 3 * H, 50), tok(day + 7 * H, 350), tok(day + 9 * H, 1000000), tok(day + 14 * H, 100)],
      current.sampleTime
    );
    expect(result.past).toHaveLength(1);
    const past = result.past[0];
    expect(past.start).toBe(day + 3 * H);
    expect(past.end).toBe(day + 8 * H);
    expect(past.scale!).toBeCloseTo(0.2, 12);
    expect(past.peak).toBe(80);
    expect(past.reachedLimit).toBeNull();
    expect(past.points).toContainEqual({ time: first.sampleTime, used: 10, origin: 'measured' });
    expect(past.points).toContainEqual({ time: previous.sampleTime, used: 80, origin: 'measured' });
    expect(result.current.scale!).toBeCloseTo(0.5, 12);
  });

  test('several real sessions leave every gap unassigned', () => {
    const length = 5 * H;
    const current = window(day + 24 * H, length, day + 25 * H, 50);
    const previous = [0, 8, 16].map((hour, i) => window(day + hour * H, length, day + (hour + 2) * H, 20 * (i + 1)));
    const points = [
      ...[0, 8, 16, 24].map((hour) => tok(day + hour * H, 100)),
      ...[6, 14, 22].map((hour) => tok(day + hour * H, 1000000)),
    ];
    const result = analyze(current, previous, points, current.sampleTime);
    expect(result.past).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      const sample = previous[2 - i];
      const past = result.past[i];
      expect(past.start).toBe(sample.resetsAt! - length);
      expect(past.end).toBe(sample.resetsAt!);
      expect(past.peak).toBe(sample.usedPercent);
      expect(past.scale!).toBeCloseTo(sample.usedPercent / 100, 12);
      expect(past.points).toContainEqual({ time: sample.sampleTime, used: sample.usedPercent, origin: 'measured' });
    }
    assertNoOverlap(result);
  });

  for (const hours of [5, 168]) {
    test(`an early Codex replacement (${hours}h) splits at its reset-derived start`, () => {
      const length = hours * H;
      const start = day + 10 * H;
      const oldStart = hours === 5 ? start - 3 * H : start - 3 * D;
      const previous = window(oldStart, length, oldStart + 2 * H, 50);
      const current = window(start, length, start + 1.5 * H, 40);
      const first = { ...current, sampleTime: start + H, usedPercent: 20 };
      const result = analyze(
        current,
        [previous, first],
        [tok(oldStart, 100), tok(start, 300), tok(start + H, 200)],
        start + 2 * H
      );
      expect(result.past).toHaveLength(1);
      const past = result.past[0];
      expect(result.current.start).toBe(start);
      expect(past.end).toBe(start);
      expect(past.start).toBe(oldStart);
      expect(past.scale!).toBeCloseTo(0.5, 12);
      expect(past.peak).toBe(50);
      expect(past.reachedLimit).toBeNull();
      expect(result.current.scale!).toBeCloseTo(40 / 500, 12);
      expect(past.points.every((p) => p.time <= start)).toBe(true);
      assertNoOverlap(result);
    });
  }

  test('earlier weeks without samples are inferred in whole non-overlapping windows', () => {
    const current = window(day, W, day + 2 * D, 20);
    const points = [tok(day, 100), tok(day - W, 100), tok(day - 2 * W, 200), tok(day - 3 * W, 300)];
    const result = analyze(current, [], points, current.sampleTime);
    expect(result.past).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      const past = result.past[i];
      expect(past.start).toBe(day - W * (i + 1));
      expect(past.end).toBe(past.start + W);
      expect(past.scale!).toBeCloseTo(0.2, 12);
      expect(past.peak!).toBeCloseTo(20 * (i + 1), 10);
      expect(past.points.slice(1).every((p) => p.origin === 'estimated')).toBe(true);
    }
    assertNoOverlap(result);
  });

  test('a real week between inferred weeks keeps its samples and leaves the short gap empty', () => {
    const current = window(day, W, day + 2 * D, 20);
    const start = day - 17 * D;
    const previous = window(start, W, start + 6 * D, 60);
    const first = { ...previous, sampleTime: start + H, usedPercent: 10 };
    const result = analyze(
      current,
      [first, previous],
      [
        tok(day, 100),
        tok(day - W, 100),
        tok(start, 100),
        tok(start + 5 * D, 100),
        tok(start - W, 200),
        tok(previous.resetsAt! + D, 1000000),
      ],
      current.sampleTime
    );
    expect(result.past).toHaveLength(3);
    expect(result.past[0].start).toBe(day - W);
    expect(result.past[0].peak!).toBeCloseTo(20, 10);
    const real = result.past[1];
    expect(real.start).toBe(start);
    expect(real.end).toBe(previous.resetsAt!);
    expect(real.scale!).toBeCloseTo(0.3, 12);
    expect(real.peak).toBe(60);
    expect(real.points).toContainEqual({ time: first.sampleTime, used: 10, origin: 'measured' });
    expect(real.points).toContainEqual({ time: previous.sampleTime, used: 60, origin: 'measured' });
    expect(result.past[2].start).toBe(start - W);
    expect(result.past[2].scale!).toBeCloseTo(0.2, 12);
    expect(result.past[2].peak!).toBeCloseTo(40, 10);
    assertNoOverlap(result);
  });

  test('adjacent inferred weeks assign the boundary hour only to the starting week', () => {
    const start = day + 13 * M;
    const current = window(start, W, start + 2 * H, 20);
    const result = analyze(current, [], [tok(day, 100), tok(day - W, 100)], current.sampleTime);
    expect(result.past).toHaveLength(1);
    expect(result.past[0].start).toBe(start - W);
    expect(result.past[0].peak!).toBeCloseTo(20, 10);
    assertNoOverlap(result);
  });

  for (const hours of [5, 24]) {
    test(`a window of ${hours}h never infers an unobserved window`, () => {
      const length = hours * H;
      const current = window(day, length, day + H, 20);
      const result = analyze(current, [], [tok(day, 100), tok(day - length, 10000)], current.sampleTime);
      expect(result.past).toEqual([]);
    });
  }
});
