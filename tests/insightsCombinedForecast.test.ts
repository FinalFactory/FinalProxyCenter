import { describe, expect, test } from 'bun:test';
import {
  combinedHistory,
  combineWindows,
  measuredTokensPerPercent,
  simulatePool,
  type CombinedInput,
} from '../src/features/insights/model/combinedForecast';
import type { LimitWindow } from '../src/features/insights/model/limitWindow';
import { tokens } from '../src/features/insights/model/tokens';
import { at, D, H, token, W } from './insightsFixtures';

const now = at('2026-10-14T12:00:00Z');

describe('measured capacity', () => {
  test('median weighted tokens per percent, ignoring windows under 5 %', () => {
    expect(
      measuredTokensPerPercent('claude', [
        { tokens: tokens({ input: 1000 }), used: 10 },
        { tokens: tokens({ input: 3000 }), used: 10 },
        { tokens: tokens({ output: 200 }), used: 10 },
        { tokens: tokens({ input: 1_000_000 }), used: 4 },
      ])
    ).toEqual({ tokensPerPercent: 100, windows: 3 });
    expect(measuredTokensPerPercent('claude', [{ tokens: tokens({ input: 10 }), used: 2 }])).toBeNull();
  });
});

describe('pool simulation', () => {
  const members = [
    { share: 50, usedPercent: 60, resetsAt: now + D },
    { share: 50, usedPercent: 20, resetsAt: now + 5 * D },
  ];

  test('lasts the horizon and drains the account that resets first', () => {
    const result = simulatePool(members, W, 10, now);
    expect(result.runsOutAt).toBeNull();
    expect(result.blockedMs).toBe(0);
    expect(result.lowest).toBeCloseTo(50, 8);
    expect(result.lowestAt).toBe(now + D);
    // Only the 10 % the first account still had at its reset expire; draining the other
    // account first would have let 20 % expire.
    expect(result.expiresUnused).toBeCloseTo(10, 8);
    expect(result.path[0]).toEqual({ time: now, used: 40 });
    expect(result.path.at(-1)!.time).toBe(now + W);
    expect(result.path.at(-1)!.used).toBeCloseTo(20, 8);
  });

  test('runs out, waits for the next reset and counts the blocked time', () => {
    const result = simulatePool(members, W, 40, now);
    expect(result.runsOutAt).toBeCloseTo(now + 2.75 * D, 0);
    expect(result.resumesAt).toBe(now + 5 * D);
    expect(result.blockedMs).toBeCloseTo(3 * D, 0);
    expect(result.lowest).toBe(0);
    expect(result.lowestAt).toBeCloseTo(now + 2.75 * D, 0);
    expect(result.path.some((point) => point.used === 100)).toBe(true);
  });

  test('a reset that passed without a new sample starts full', () => {
    const result = simulatePool([{ share: 100, usedPercent: 90, resetsAt: now - H }], W, 0, now);
    expect(result.path[0]).toEqual({ time: now, used: 0 });
    expect(result.lowest).toBe(100);
  });
});

describe('combined history', () => {
  test('steps at samples and drops to zero at a reset', () => {
    const a = [
      { sampleTime: now - 2 * D, usedPercent: 40, resetsAt: now - D },
      { sampleTime: now - 12 * H, usedPercent: 10, resetsAt: now + 6 * D },
    ];
    const b = [{ sampleTime: now - 3 * D, usedPercent: 20, resetsAt: now + 2 * D }];
    expect(
      combinedHistory(
        [
          { share: 50, samples: a },
          { share: 50, samples: b },
        ],
        now - 2.5 * D,
        now
      )
    ).toEqual([
      { time: now - 2 * D, used: 30 },
      { time: now - D, used: 10 },
      { time: now - 12 * H, used: 15 },
      { time: now, used: 15 },
    ]);
  });
});

describe('combineWindows', () => {
  const week = (used: number, reset: number): LimitWindow => ({
    provider: 'claude',
    id: 'seven-day',
    label: 'Week',
    usedPercent: used,
    resetsAt: reset,
    lengthMs: W,
    sampleTime: now,
  });
  const input = (
    authIndex: string,
    used: number,
    measuredInput: number | null,
    demand: number,
    dataSince = now - 30 * D
  ): CombinedInput => ({
    authIndex,
    name: authIndex,
    window: week(used, now + 3 * D),
    labelKey: null,
    samples: [],
    tokens: [token(now - 10 * H, demand, 'claude-opus-5-5')],
    measured: measuredInput === null ? [] : [{ tokens: tokens({ input: measuredInput }), used: 10 }],
    dataSince,
  });

  test('converts plans to a common unit and counts all demand', () => {
    // 200 vs 100 weighted tokens per 1 %: the big plan holds two thirds of the capacity.
    const result = combineWindows(
      [input('small', 60, 1000, 1000), input('big', 30, 2000, 2000), input('new', 0, null, 300)],
      now
    )!;
    expect(result.accounts.map((account) => account.authIndex)).toEqual(['big', 'small', 'new']);
    expect(result.accounts[0].share).toBeCloseTo(200 / 3, 8);
    expect(result.accounts[1].share).toBeCloseTo(100 / 3, 8);
    expect(result.accounts[2].share).toBeNull();
    expect(result.used).toBeCloseTo(40, 8);
    // 3300 weighted tokens in the last day, including the unmeasured account, of 30000 capacity.
    expect(result.recent!.ratePerDay).toBeCloseTo(11, 8);
    expect(result.average!.ratePerDay).toBeCloseTo(11 / 7, 8);
    expect(result.horizon).toBe(now + W);
  });

  test('needs two accounts, a measured one for numbers and a day of data for the average', () => {
    expect(combineWindows([input('a', 10, 1000, 0)], now)).toBeNull();
    const unmeasured = combineWindows([input('a', 10, null, 0), input('b', 10, null, 0)], now)!;
    expect(unmeasured.used).toBeNull();
    expect(unmeasured.average).toBeNull();
    expect(unmeasured.accounts.every((account) => account.share === null)).toBe(true);
    const fresh = combineWindows(
      [input('a', 10, 1000, 500, now - 12 * H), input('b', 10, 1000, 500, now - 12 * H)],
      now
    )!;
    expect(fresh.average).toBeNull();
    // 1000 tokens in 12 hours of 20000 capacity: 10 % per day.
    expect(fresh.recent!.ratePerDay).toBeCloseTo(10, 8);
  });
});
