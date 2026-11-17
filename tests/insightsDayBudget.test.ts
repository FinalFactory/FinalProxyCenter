/** Port of FinalToken.Core.Tests DayBudgetTests (D7 day plan). */
import { describe, expect, test } from 'bun:test';
import { startOfDate, startOfDay } from '../src/features/insights/model/calendar';
import {
  analyzeLimit,
  limitDays,
  type ModelTokenPoint,
  type WindowDays,
} from '../src/features/insights/model/limitAnalysis';
import type { LimitWindow } from '../src/features/insights/model/limitWindow';
import { at, D, H, M, PLUS_02, PLUS_0530, token, W } from './insightsFixtures';

const zone = PLUS_02;
const start = at('2026-10-10T22:40:00+02:00');
const week = (now: number, used = 30): LimitWindow => ({
  provider: 'codex',
  id: 'week',
  label: 'Week',
  usedPercent: used,
  resetsAt: start + W,
  lengthMs: W,
  sampleTime: now,
});
const days = (now: number, used: number, ...samples: LimitWindow[]): WindowDays =>
  limitDays(week(now, used), samples, now, zone)!;
const tok = (time: number, input = 100): ModelTokenPoint => token(time, input, 'fixture');
const sum = (values: Array<number | null>) => values.reduce<number>((total, v) => total + (v ?? 0), 0);
const budgets = (result: WindowDays) => result.current.map((d) => d.budget);

describe('DayBudget', () => {
  test('eight dates have real partial shares and even pace', () => {
    const result = days(start + 20 * M, 1);
    expect(result.current).toHaveLength(8);
    expect(result.current[0].shareMs).toBe(80 * M);
    expect(result.current.at(-1)!.shareMs).toBe(22 * H + 40 * M);
    expect(result.current.reduce((total, d) => total + d.shareMs, 0)).toBe(W);
    expect(sum(result.current.map((d) => d.evenPace))).toBeCloseTo(100, 8);
    expect(result.current[0].evenPace).toBeCloseTo((100 * 80) / (7 * 24 * 60), 8);
    for (const d of result.current.slice(1, -1)) expect(d.shareMs).toBe(D);
  });

  for (const [month, date, hours] of [
    [3, 29, 23],
    [10, 25, 25],
  ] as const) {
    test(`daylight saving share on 2026-${month}-${date} uses ${hours} actual hours`, () => {
      const berlin = 'Europe/Berlin';
      const day = startOfDate(2026, month, date, berlin);
      const now = day + 12 * H;
      const w = { ...week(now), resetsAt: day + 3 * D };
      const result = limitDays(w, [{ ...w, sampleTime: day, usedPercent: 20 }], now, berlin)!;
      const today = result.current.filter((d) => d.isToday);
      expect(today).toHaveLength(1);
      expect(today[0].shareMs / H).toBe(hours);
      expect(today[0].evenPace).toBeCloseTo((100 * hours) / 168, 8);
      expect(today[0].budget!).toBeCloseTo((80 * hours) / 72, 8);
    });
  }

  test('the first partial day budget holds while spending', () => {
    const first = days(start + 10 * M, 0.2);
    const later = days(start + 50 * M, 0.7);
    expect(first.todayBudget!).toBeCloseTo(first.current[0].evenPace, 12);
    expect(later.todayBudget).toBe(first.todayBudget);
    expect(later.laterBudget).toBe(first.laterBudget);
    expect(first.budgetOrigin).toBe('measured');
    expect(sum(budgets(first))).toBeCloseTo(100, 8);
  });

  test('a measured baseline keeps today and the later plan until today exceeds its budget', () => {
    const day = startOfDay(start + 3 * D, zone);
    const baseline = week(day, 25);
    const first = days(day + 2 * H, 26, baseline);
    const within = days(day + 12 * H, 30, baseline);
    const exceeded = days(day + 16 * H, 60, baseline);
    const expected = 75 / ((start + W - day) / D);
    expect(first.todayBudget!).toBeCloseTo(expected, 8);
    expect(within.todayBudget).toBe(first.todayBudget);
    expect(exceeded.todayBudget).toBe(first.todayBudget);
    expect(within.laterBudget).toBe(first.laterBudget);
    expect(exceeded.laterBudget!).toBeLessThan(first.laterBudget!);
    expect(within.budgetOrigin).toBe('measured');
    for (const d of within.current.filter((d) => !d.isToday && !d.isFuture)) expect(d.budget).toBeNull();
    expect(within.current.filter((d) => d.isToday).map((d) => d.budget)).toEqual([within.todayBudget]);
    expect(sum(budgets(within))).toBeCloseTo(75, 8);
    expect(days(day + 17 * H, 100, baseline).laterBudget).toBe(0);
  });

  test('a token baseline is marked estimated', () => {
    const day = startOfDay(start + 3 * D, zone);
    const now = day + 12 * H;
    const w = week(now, 40);
    const result = analyzeLimit(w, [], [tok(start), tok(day)], now, zone)!.days!;
    expect(result.budgetOrigin).toBe('estimated');
    expect(result.todayBudget!).toBeCloseTo(80 / ((w.resetsAt! - day) / D), 8);
  });

  test('the first sample keeps the estimated budget stable when later use has no local tokens', () => {
    const day = startOfDay(start + 3 * D, zone);
    const first = week(day + 2 * H, 20);
    const newest = week(day + 12 * H, 22);
    const points = [tok(day - H), tok(day + H)];
    const initial = analyzeLimit(first, [], points, first.sampleTime, zone)!.days!;
    const later = analyzeLimit(newest, [first], points, newest.sampleTime, zone)!.days!;
    const remainingDays = (first.resetsAt! - day) / D;
    const expectedBudget = 90 / remainingDays;
    expect(expectedBudget).toBeCloseTo(18.202247191, 8);
    expect(initial.today).toBe(10);
    expect(later.today).toBe(11);
    for (const result of [initial, later]) {
      expect(100 - result.todayBudget! * remainingDays).toBeCloseTo(10, 8);
      expect(result.todayBudget!).toBeCloseTo(expectedBudget, 8);
      expect(result.laterBudget!).toBeCloseTo(expectedBudget, 8);
      expect(result.budgetOrigin).toBe('estimated');
      expect(result.todayOrigin).toBe('estimated');
      expect(result.today!).toBeLessThan(result.todayBudget!);
      for (const d of result.current.filter((d) => d.isToday || d.isFuture)) {
        expect(d.budgetOrigin).toBe('estimated');
      }
    }
    expect(budgets(later)).toEqual(budgets(initial));
  });

  test('tokens added in the first sample hour do not move estimated budgets', () => {
    const day = startOfDay(start + 3 * D, zone);
    const first = week(day + 2 * H + 5 * M, 20);
    const newest = week(day + 2 * H + 30 * M, 22);
    const points = [tok(day - H), tok(day + 2 * H)];
    const initial = analyzeLimit(first, [], points, first.sampleTime, zone)!.days!;
    const later = analyzeLimit(newest, [first], [...points, tok(day + 2 * H)], newest.sampleTime, zone)!
      .days!;
    const remainingDays = (first.resetsAt! - day) / D;
    const expectedBudget = 80 / remainingDays;
    expect(initial.today).toBe(10);
    expect(later.today!).toBeCloseTo((22 * 200) / 300, 8);
    for (const result of [initial, later]) {
      expect(100 - result.todayBudget! * remainingDays).toBeCloseTo(20, 8);
      expect(result.todayBudget!).toBeCloseTo(expectedBudget, 8);
      expect(result.laterBudget!).toBeCloseTo(expectedBudget, 8);
      expect(result.budgetOrigin).toBe('estimated');
      expect(result.todayOrigin).toBe('estimated');
      expect(result.today!).toBeLessThan(result.todayBudget!);
      for (const d of result.current.filter((d) => d.isToday || d.isFuture)) {
        expect(d.budgetOrigin).toBe('estimated');
      }
    }
    expect(later.todayBudget).toBe(initial.todayBudget);
    expect(later.laterBudget).toBe(initial.laterBudget);
    expect(budgets(later)).toEqual(budgets(initial));
  });

  test('a first sample in the first hour uses its percent as estimated baseline', () => {
    const day = startOfDay(start + 3 * D, zone);
    const first = week(day + 5 * M, 20);
    const result = analyzeLimit(first, [], [tok(day - H), tok(day)], first.sampleTime, zone)!.days!;
    const remainingDays = (first.resetsAt! - day) / D;
    expect(100 - result.todayBudget! * remainingDays).toBeCloseTo(first.usedPercent, 8);
    expect(result.todayBudget!).toBeCloseTo(80 / remainingDays, 8);
    expect(result.laterBudget!).toBeCloseTo(80 / remainingDays, 8);
    expect(result.budgetOrigin).toBe('estimated');
  });

  test('a half-hour zone excludes the UTC hour containing midnight from the estimated baseline', () => {
    const day = startOfDate(2026, 10, 13, PLUS_0530);
    const firstHour = day - 30 * M;
    const first = week(day + 5 * M, 20);
    const newest = week(day + 15 * M, 22);
    const points = [tok(firstHour - H), tok(firstHour)];
    const initial = analyzeLimit(first, [], points, first.sampleTime, PLUS_0530)!.days!;
    const later = analyzeLimit(newest, [first], [...points, tok(firstHour)], newest.sampleTime, PLUS_0530)!
      .days!;
    const remainingDays = (first.resetsAt! - day) / D;
    for (const result of [initial, later]) {
      expect(100 - result.todayBudget! * remainingDays).toBeCloseTo(first.usedPercent, 8);
      expect(result.todayBudget!).toBeCloseTo(80 / remainingDays, 8);
      expect(result.laterBudget!).toBeCloseTo(80 / remainingDays, 8);
      expect(result.budgetOrigin).toBe('estimated');
    }
    expect(later.todayBudget).toBe(initial.todayBudget);
    expect(later.laterBudget).toBe(initial.laterBudget);
    expect(budgets(later)).toEqual(budgets(initial));
  });

  test('no whole-hour tokens before the first sample leaves the budget unknown', () => {
    const day = startOfDay(start + 3 * D, zone);
    const first = week(day + 2 * H + 5 * M, 20);
    const newest = week(day + 2 * H + 30 * M, 22);
    const result = analyzeLimit(newest, [first], [tok(day + 2 * H)], newest.sampleTime, zone)!.days!;
    expect(result.today).not.toBeNull();
    expect(result.todayBudget).toBeNull();
    expect(result.laterBudget).toBeNull();
    expect(result.budgetOrigin).toBeNull();
    for (const d of result.current) {
      expect(d.budget).toBeNull();
      expect(d.budgetOrigin).toBeNull();
    }
  });

  test('a first sample without tokens cannot calibrate a budget from later tokens', () => {
    const day = startOfDay(start + 3 * D, zone);
    const first = week(day + 2 * H, 20);
    const newest = week(day + 12 * H, 22);
    const result = analyzeLimit(newest, [first], [tok(day + 3 * H)], newest.sampleTime, zone)!.days!;
    expect(result.today).not.toBeNull();
    expect(result.todayBudget).toBeNull();
    expect(result.laterBudget).toBeNull();
    expect(result.budgetOrigin).toBeNull();
    for (const d of result.current) {
      expect(d.budget).toBeNull();
      expect(d.budgetOrigin).toBeNull();
    }
  });

  for (const minutes of [-1, 0]) {
    test(`a measured baseline (${minutes} min) wins over first-sample token calibration`, () => {
      const day = startOfDay(start + 3 * D, zone);
      const baseline = week(day + minutes * M, 25);
      const first = week(day + 2 * H, 26);
      const newest = week(day + 12 * H, 30);
      const result = analyzeLimit(
        newest,
        [first, baseline, { ...baseline, sampleTime: day - H, usedPercent: 20 }],
        [tok(day - H), tok(day + H)],
        newest.sampleTime,
        zone
      )!.days!;
      const expected = 75 / ((newest.resetsAt! - day) / D);
      expect(result.todayBudget!).toBeCloseTo(expected, 8);
      expect(result.laterBudget!).toBeCloseTo(expected, 8);
      expect(result.budgetOrigin).toBe('measured');
      expect(result.todayOrigin).toBe('measured');
      expect(result.today).toBe(5);
    });
  }

  test('the last day has only its remaining budget', () => {
    const now = start + W - 2 * H;
    const result = days(now, 90, week(startOfDay(now, zone), 80));
    expect(result.todayBudget).toBe(20);
    expect(result.laterBudget).toBeNull();
    expect(result.current.at(-1)!.budget).toBe(20);
    expect(result.current.some((d) => d.isFuture)).toBe(false);
  });

  test('a missing baseline and an expired reset have no budget', () => {
    const unknown = days(start + 3 * D, 30);
    expect(unknown.todayBudget).toBeNull();
    expect(unknown.laterBudget).toBeNull();
    expect(unknown.budgetOrigin).toBeNull();
    for (const d of unknown.current) expect(d.budget).toBeNull();
    const expired = days(start + W, 90, week(start + 6 * D, 80));
    expect(expired.todayBudget).toBeNull();
    expect(expired.laterBudget).toBeNull();
    for (const d of expired.current) expect(d.budget).toBeNull();
  });
});
