/** Port of FinalToken.Core.Tests ResetHistoryTests (D12) plus price lookups (D13). */
import { describe, expect, test } from 'bun:test';
import {
  analyzeLimit,
  finalPoint,
  recentForecast,
  resetHistory,
  timeAtLimit,
  type ModelTokenPoint,
} from '../src/features/insights/model/limitAnalysis';
import { sameInstance, type LimitWindow } from '../src/features/insights/model/limitWindow';
import { costOf, DEFAULT_PRICES, findPrice } from '../src/features/insights/model/pricing';
import { tokens } from '../src/features/insights/model/tokens';
import { at, D, H, M, PLUS_03, token, UTC, W } from './insightsFixtures';

const day = at('2026-10-01T00:00:00Z');
const window = (start: number, used = 50, sampleHour = 1): LimitWindow => ({
  provider: 'codex',
  id: 'codex:primary',
  label: 'Week',
  usedPercent: used,
  resetsAt: start + W,
  lengthMs: W,
  sampleTime: start + sampleHour * H,
});
const tok = (time: number, input = 1_000_000, model = 'gpt-6.1-sol'): ModelTokenPoint =>
  token(time, input, model);
const history = (
  current: LimitWindow,
  samples: LimitWindow[],
  points: ModelTokenPoint[],
  options: { from?: number; now?: number; zone?: string } = {}
) =>
  resetHistory(
    current,
    samples,
    points,
    DEFAULT_PRICES,
    options.from ?? Number.NEGATIVE_INFINITY,
    options.now ?? current.sampleTime,
    options.zone ?? UTC
  );

describe('ResetHistory', () => {
  test('a series merges Codex slots but separates lengths, names and providers', () => {
    const week = window(day);
    expect(sameInstance(week, { ...week, id: 'codex:secondary' })).toBe(true);
    expect(sameInstance(week, { ...week, lengthMs: 5 * H })).toBe(false);
    expect(sameInstance(week, { ...week, id: 'codex_bengalfox:primary' })).toBe(false);
    expect(sameInstance(week, { ...week, provider: 'claude' })).toBe(false);
    const previous = { ...window(day - W, 30), id: 'codex:secondary' };
    const wrong = { ...previous, id: week.id, lengthMs: 5 * H, usedPercent: 99 };
    const other = { ...previous, id: 'codex_bengalfox:secondary', usedPercent: 98 };
    const analysis = analyzeLimit(week, [previous, wrong, other], [], week.sampleTime, UTC)!;
    expect(analysis.past.map((p) => p.peak)).toEqual([30]);
    expect(finalPoint(history(week, [previous, wrong, other], []).instances[1]).used).toBe(30);
    const shortSample = { ...week, lengthMs: 5 * H, usedPercent: 0, sampleTime: week.sampleTime - 4 * H };
    expect(recentForecast(week, [shortSample], week.sampleTime)).toBeNull();
  });

  for (const model of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001']) {
    test(`price matches exact and dated model ${model}`, () => {
      expect(findPrice(DEFAULT_PRICES, model)!.input).toBe(1);
    });
  }

  for (const model of [
    'codex-auto-review',
    'gpt-6.1-sol-latest',
    'gpt-6.1-sol-20261301',
    'gpt-6.1-sol-20261018-extra',
    null,
  ]) {
    test(`unknown model ${model} has no value`, () => {
      expect(costOf(DEFAULT_PRICES, model, tokens({ input: 100 }))).toBeNull();
    });
  }

  test('provider values do not double count token subsets', () => {
    const claude = tokens({ input: 1_000_000, cacheRead: 400_000, cacheWrite: 200_000, output: 100_000 });
    expect(costOf(DEFAULT_PRICES, 'claude-fable-5-1', claude)!).toBeCloseTo(17.6, 10);
    // FinalToken's Codex input 1M includes 400k cached; CLIProxyAPI v2 reports 600k uncached.
    const codex = tokens({ input: 600_000, cacheRead: 400_000, output: 100_000 });
    expect(costOf(DEFAULT_PRICES, 'gpt-6.1-sol', codex)!).toBeCloseTo(2.24, 10);
  });

  test('CLIProxyAPI thinking suffixes keep their base model price', () => {
    expect(findPrice(DEFAULT_PRICES, 'gpt-5.4(high)')).toEqual(DEFAULT_PRICES['gpt-5.4']);
    expect(findPrice(DEFAULT_PRICES, 'claude-sonnet-4-5-20250929-thinking')).toEqual(
      DEFAULT_PRICES['claude-sonnet-4-5']
    );
    expect(findPrice(DEFAULT_PRICES, 'toString')).toBeNull();
  });

  test('on-time, early and running instances have their own values and totals', () => {
    const first = window(day, 40);
    const second = window(day + W, 50);
    const current = window(day + 9 * D, 20);
    const result = history(current, [first, second], [tok(day), tok(second.resetsAt! - W), tok(day + 9 * D)]);
    expect(result.instances).toHaveLength(3);
    const [running, early, onTime] = result.instances;
    expect(running.running).toBe(true);
    expect(running.unused).toBeNull();
    expect(running.gift).toBeNull();
    expect(running.durationMs).toBe(H);
    expect(running.end).toBe(current.sampleTime);
    expect(onTime.early).toBe(false);
    expect(onTime.durationMs).toBe(W);
    expect(onTime.unused!.percent).toBe(60);
    expect(early.early).toBe(true);
    expect(early.durationMs).toBe(2 * D);
    expect(early.skippedMs).toBe(5 * D);
    expect(early.gift!.percent).toBeCloseTo((100 * 5) / 7, 8);
    expect(early.unused!.percent).toBe(50);
    expect(early.valuePerPercent!.tokens).toBe(20_000);
    expect(early.valuePerPercent!.apiValue!).toBeCloseTo(0.04, 10);
    expect(early.valuePerPercent!.basis).toBe('ownInstance');
    expect(early.unused!.tokens).toBe(1_000_000);
    expect(early.unused!.apiValue!).toBeCloseTo(2, 10);
    expect(result.totals.instances).toBe(3);
    expect(result.totals.finished).toBe(2);
    expect(result.totals.early).toBe(1);
    expect(result.totals.tokens.total).toBe(3_000_000);
    expect(result.totals.apiValue!).toBeCloseTo(6, 10);
    expect(result.totals.unused.percent).toBe(110);
    expect(result.medianDurationMs).toBe(4.5 * D);
    expect(result.totals.skippedMs).toBe(5 * D);
  });

  test('a running instance has no finished duration or reset values', () => {
    const result = history(window(day), [], []);
    expect(result.instances).toHaveLength(1);
    expect(result.instances[0].running).toBe(true);
    expect(result.totals.finished).toBe(0);
    expect(result.totals.early).toBe(0);
    expect(result.medianDurationMs).toBeNull();
    expect(result.instances[0].unused).toBeNull();
    expect(result.instances[0].gift).toBeNull();
    expect(result.earlyByHour.every((count) => count === 0)).toBe(true);
    expect(result.earlyByWeekday.every((count) => count === 0)).toBe(true);
  });

  test('on-time finished instances have no early reset and exclude the running duration', () => {
    const result = history(window(day + 2 * W), [window(day), window(day + W)], []);
    expect(result.totals.finished).toBe(2);
    expect(result.totals.early).toBe(0);
    expect(result.medianDurationMs).toBe(W);
    for (const row of result.instances.filter((r) => !r.running)) expect(row.unused).not.toBeNull();
    for (const row of result.instances) expect(row.gift).toBeNull();
    expect(result.earlyByHour.every((count) => count === 0)).toBe(true);
  });

  test('low use takes the median of qualifying listed instances', () => {
    const first = window(day, 50);
    const second = window(day + W, 25);
    const current = window(day + 2 * W, 4);
    const result = history(current, [first, second], [tok(day), tok(day + W), tok(day + 2 * W)]);
    const rate = result.instances[0].valuePerPercent!;
    expect(rate.tokens).toBe(30_000);
    expect(rate.apiValue!).toBeCloseTo(0.06, 10);
    expect(rate.basis).toBe('seriesMedian');
    const onlyLow = history(current, [first, second], [tok(day + 2 * W)], {
      from: current.resetsAt! - W,
    });
    expect(onlyLow.instances).toHaveLength(1);
    expect(onlyLow.instances[0].valuePerPercent).toBeNull();
  });

  test('no qualifying instance keeps only unused and gift percent', () => {
    const row = history(window(day + 2 * D, 0), [window(day, 4)], []).instances[1];
    expect(row.valuePerPercent).toBeNull();
    expect(row.unused!.percent).toBe(96);
    expect(row.unused!.tokens).toBeNull();
    expect(row.unused!.apiValue).toBeNull();
    expect(row.gift!.tokens).toBeNull();
  });

  test('reached limit and time at limit reuse the burn-up including estimates', () => {
    const old = window(day, 50);
    const current = window(day + W, 20);
    const points = [tok(day), tok(day + 2 * H, 2_000_000), tok(day + W)];
    const row = history(current, [old], points).instances[1];
    const analysis = analyzeLimit(current, [old], points, current.sampleTime, UTC)!;
    expect(row.burnUp.points).toEqual(analysis.past[0].points);
    expect(row.burnUp.peak).toBe(100);
    expect(finalPoint(row).used).toBe(100);
    expect(finalPoint(row).origin).toBe('estimated');
    expect(row.burnUp.reachedLimit).toBe(day + 2.5 * H);
    expect(timeAtLimit(row)).toBe(W - 2.5 * H);
    expect(row.unused!.percent).toBe(0);
    const measured = history(current, [{ ...old, usedPercent: 100 }], [tok(day), tok(day + W)]).instances[1];
    expect(measured.burnUp.reachedLimit).toBe(old.sampleTime);
    expect(measured.burnUp.reachedOrigin).toBe('measured');
  });

  for (const [gapMinutes, ownsEndHour] of [
    [0, false],
    [20, false],
    [50, true],
  ] as const) {
    test(`a real week keeps its end hour only for a later-hour successor (gap ${gapMinutes})`, () => {
      const start = day + 13 * M;
      const previous = window(start);
      const currentStart = start + 2 * W + gapMinutes * M;
      const current = window(currentStart, 20, 2);
      const currentHour = currentStart - (currentStart % H);
      const points = [tok(day, 100), tok(day + W, 50), tok(currentHour, 100)];
      const analysis = analyzeLimit(current, [previous], points, current.sampleTime, UTC)!;
      const past = analysis.past.filter((p) => p.start === start);
      expect(past).toHaveLength(1);
      expect(past[0].points.at(-1)!.used).toBeCloseTo(ownsEndHour ? 75 : 50, 10);
      const result = history(current, [previous], points);
      const rows = result.instances.filter((r) => r.start === start);
      expect(rows).toHaveLength(1);
      expect(rows[0].burnUp.points).toEqual(past[0].points);
      expect(rows[0].tokens.total).toBe(ownsEndHour ? 150 : 100);
      expect(rows[0].models.map((m) => m.tokens)).toEqual([rows[0].tokens]);
      expect(rows[0].end).toBe(previous.resetsAt!);
      expect(rows[0].early).toBe(false);
      expect(result.instances).toHaveLength(2);
    });
  }

  test('reset history uses inferred successors beyond the eight past chart instances', () => {
    const start = day + 13 * M;
    const previous = window(start);
    const current = window(start + 11 * W, 20, 2);
    const points = [tok(day, 100), tok(day + W, 50), tok(day + 11 * W, 100)];
    const result = history(current, [previous], points);
    const rows = result.instances.filter((r) => r.start === start);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokens.total).toBe(100);
    expect(finalPoint(rows[0]).used).toBe(50);
    expect(result.instances).toHaveLength(2);
  });

  test('the family filter and unpriced models are explicit', () => {
    const current: LimitWindow = {
      ...window(day, 20),
      provider: 'claude',
      id: 'fable',
      label: 'Week (Fable)',
    };
    const rows = history(current, [], [
      tok(day, 100, 'claude-fable-5'),
      tok(day, 200, 'claude-fable-new'),
      tok(day, 10_000, 'claude-sonnet-5'),
    ]).instances;
    expect(rows).toHaveLength(1);
    expect(rows[0].tokens.total).toBe(300);
    expect(rows[0].unpricedTokens).toBe(200);
    expect(rows[0].apiValue!).toBeCloseTo(0.001, 12);
    expect(rows[0].models).toHaveLength(2);
    const zero = history({ ...current, usedPercent: 0 }, [], [tok(day, 100, 'claude-sonnet-5')]).instances;
    expect(zero).toHaveLength(1);
    expect(zero[0].tokens.total).toBe(0);
    expect(zero[0].apiValue).toBeNull();
    expect(zero[0].valuePerPercent).toBeNull();
  });

  test('a range includes a whole overlapping real instance and leaves inferred ones out', () => {
    const old = window(day, 30);
    const current = window(day + 2 * W, 20);
    const result = history(current, [old], [tok(day), tok(day + W), tok(day + 2 * W)], {
      from: day + 3 * D,
    });
    expect(result.instances).toHaveLength(2);
    expect(result.instances[1].start).toBe(day);
    expect(result.instances[1].tokens.total).toBe(1_000_000);
    expect(history(current, [old], [], { from: day + W }).instances).toHaveLength(1);
    expect(result.firstSample).toBe(old.sampleTime);
  });

  test('jitter and an interleaved old rollout after an early reset do not create another instance', () => {
    const transition = day + 10 * H + 48 * M + 56_000;
    const old = window(day - 2 * D, 90);
    const current = window(transition, 2);
    const newFirst = { ...current, sampleTime: transition, usedPercent: 0, resetsAt: current.resetsAt! - 11_000 };
    const stale = { ...old, sampleTime: transition + 4_000, usedPercent: 98, resetsAt: old.resetsAt! + 9_000 };
    const jitter = { ...old, sampleTime: old.sampleTime + H, usedPercent: 95, resetsAt: old.resetsAt! + 11_000 };
    const result = history(current, [old, jitter, newFirst, stale], [tok(day - 2 * D), tok(day + 10 * H)]);
    expect(result.instances).toHaveLength(2);
    expect(finalPoint(result.instances[1]).used).toBe(95);
    expect(result.instances[1].end).toBe(transition);
    expect(result.instances[0].tokens.total).toBe(1_000_000);
    expect(result.instances[1].reset).toBe(jitter.resetsAt);
    expect(result.instances[1].tokens.total).toBe(1_000_000);
    expect(result.instances[1].burnUp.points.some((p) => p.used === 98)).toBe(false);
  });

  test('histograms use the local end hour and a Monday-based weekday', () => {
    const transition = day + D + 22 * H; // Saturday 01:00 at +03.
    const result = history(window(transition), [window(day)], [], { zone: PLUS_03 });
    expect(result.earlyByHour[1]).toBe(1);
    expect(result.earlyByHour.reduce((a, b) => a + b, 0)).toBe(1);
    expect(result.earlyByWeekday[5]).toBe(1);
    expect(result.earlyByWeekday.reduce((a, b) => a + b, 0)).toBe(1);
  });

  for (const [minutes, early] of [
    [15, false],
    [16, true],
  ] as const) {
    test(`the early threshold is strictly more than fifteen minutes (${minutes})`, () => {
      const next = window(day + W - minutes * M);
      expect(history(next, [window(day)], []).instances[1].early).toBe(early);
    });
  }
});
