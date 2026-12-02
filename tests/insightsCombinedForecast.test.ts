import { describe, expect, test } from 'bun:test';
import {
  combinedHistory,
  combinedRate,
  combineWindows,
  simulatePool,
  type CombinedInput,
} from '../src/features/insights/model/combinedForecast';
import type { LimitWindow } from '../src/features/insights/model/limitWindow';
import { planKey, planShares } from '../src/features/insights/model/planWeights';
import { planLabel } from '../src/features/limits/planLabel';
import en from '../src/i18n/locales/en.json';
import type { TFunction } from 'i18next';
import { at, D, H, W } from './insightsFixtures';

const now = at('2026-10-14T12:00:00Z');

describe('plan shares', () => {
  test('equal plans share equally, whatever the provider', () => {
    const third = 100 / 3;
    for (const share of planShares('claude', ['plan_max20', 'plan_max20', 'plan_max20'])!) {
      expect(share).toBeCloseTo(third, 8);
    }
    expect(planShares('codex', ['pro', 'pro'])).toEqual([50, 50]);
    // Spellings of one Codex plan are the same plan.
    expect(planShares('codex', ['promax', 'pro-max'])).toEqual([50, 50]);
    expect(planKey('codex', 'Pro_Lite')).toBe('prolite');
  });

  test('Claude plans of different size follow the 1 : 5 : 20 ratio', () => {
    expect(planShares('claude', ['plan_max20', 'plan_max5'])).toEqual([80, 20]);
    expect(planShares('claude', ['plan_pro', 'plan_max5', 'plan_max20'])).toEqual([
      (1 * 100) / 26,
      (5 * 100) / 26,
      (20 * 100) / 26,
    ]);
  });

  test('no shares without known ratios', () => {
    expect(planShares('claude', ['plan_max20', null])).toBeNull();
    // "Max" without a tier may be 5x or 20x.
    expect(planShares('claude', ['plan_max', 'plan_max'])).toBeNull();
    expect(planShares('claude', ['plan_max20', 'plan_team'])).toBeNull();
    expect(planShares('claude', ['plan_max20', 'constructor'])).toBeNull();
    expect(planShares('codex', ['plus', 'pro'])).toBeNull();
  });
});

describe('plan labels', () => {
  /** Looks keys up in the English locale, like i18next with a default value. */
  const t = ((key: string, options?: { defaultValue?: string }) => {
    const value = key.split('.').reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      en
    );
    return typeof value === 'string' ? value : (options?.defaultValue ?? key);
  }) as unknown as TFunction;

  test('stored plans read like the quota page, unknown ones stay as stored', () => {
    expect(planLabel(t, 'claude', 'plan_max20')).toBe('Max 20x');
    expect(planLabel(t, 'claude', 'plan_max5')).toBe('Max 5x');
    expect(planLabel(t, 'codex', 'pro')).toBe('Pro 200');
    expect(planLabel(t, 'codex', 'Pro-Max')).toBe('Pro 500');
    expect(planLabel(t, 'claude', 'max')).toBe('max');
    expect(planLabel(t, 'openrouter', 'plan_max20')).toBe('plan_max20');
  });
});

describe('combined rate', () => {
  test('sums the share-weighted rise and counts use after a reset from zero', () => {
    const sample = (time: number, used: number, reset: number) => ({
      sampleTime: time,
      usedPercent: used,
      resetsAt: reset,
    });
    const a = [
      sample(now - 2 * D, 10, now + 5 * D),
      sample(now - D, 30, now + 5 * D),
      sample(now, 40, now + 5 * D),
    ];
    // Resets at now - 12 h: 90 % before, 5 % after.
    const b = [
      sample(now - D, 80, now - 12 * H),
      sample(now - 13 * H, 90, now - 12 * H),
      sample(now - 6 * H, 5, now - 12 * H + W),
    ];
    // Last day: a rose 10 (share 50 → 5), b rose 10 then 5 after the reset (share 50 → 7.5).
    expect(
      combinedRate(
        [
          { share: 50, samples: a },
          { share: 50, samples: b },
        ],
        now - D,
        now
      )
    ).toBeCloseTo(12.5, 8);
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
  const week = (used: number, reset: number, sampleTime = now): LimitWindow => ({
    provider: 'claude',
    id: 'seven-day',
    label: 'Week',
    usedPercent: used,
    resetsAt: reset,
    lengthMs: W,
    sampleTime,
  });
  /** An account whose use rose by `rise` over the last day, sampled hourly. */
  const input = (
    authIndex: string,
    plan: string | null,
    used: number,
    rise: number,
    reset = now + 3 * D,
    days = 2
  ): CombinedInput => {
    const samples: LimitWindow[] = [];
    for (let hour = days * 24; hour > 0; hour -= 1) {
      const progress = Math.max(0, 24 - hour) / 24;
      samples.push(week(used - rise + rise * progress, reset, now - hour * H));
    }
    return {
      authIndex,
      name: authIndex,
      plan,
      window: week(used, reset),
      labelKey: null,
      samples,
    };
  };

  test('three equal plans hold a third each and a reset frees a whole third', () => {
    // The reported case: three Max 20x accounts, the full one resets in a few hours.
    const result = combineWindows(
      [
        input('a', 'plan_max20', 42, 0, now + 6 * D),
        input('b', 'plan_max20', 42, 0, now + 4 * D),
        input('c', 'plan_max20', 100, 0, now + 5 * H),
      ],
      now
    )!;
    for (const account of result.accounts) expect(account.share).toBeCloseTo(100 / 3, 8);
    expect(result.used).toBeCloseTo(184 / 3, 8);
    const path = result.average!.path;
    const atReset = path.filter((point) => point.time === now + 5 * H);
    expect(atReset[0].used - atReset.at(-1)!.used).toBeCloseTo(100 / 3, 8);
  });

  test('weights Claude plans and counts demand in shares of the combined capacity', () => {
    const result = combineWindows(
      [input('small', 'plan_max5', 60, 10), input('big', 'plan_max20', 30, 5)],
      now
    )!;
    expect(result.accounts.map((account) => account.authIndex)).toEqual(['big', 'small']);
    expect(result.accounts.map((account) => account.share)).toEqual([80, 20]);
    expect(result.used).toBeCloseTo(36, 8);
    // Last day: 5 % of the big plan (4) plus 10 % of the small one (2).
    expect(result.recent!.ratePerDay).toBeCloseTo(6, 8);
    expect(result.horizon).toBe(now + W);
  });

  test('needs two accounts, known plan ratios, and a day of data for the average', () => {
    expect(combineWindows([input('a', 'plan_max20', 10, 0)], now)).toBeNull();
    const unknown = combineWindows(
      [input('a', 'plan_max20', 10, 0), input('b', null, 10, 0)],
      now
    )!;
    expect(unknown.used).toBeNull();
    expect(unknown.average).toBeNull();
    expect(unknown.accounts.every((account) => account.share === null)).toBe(true);
    expect(unknown.accounts.map((account) => account.plan)).toEqual(['plan_max20', null]);
    const fresh = combineWindows(
      [
        input('a', 'plan_max5', 10, 0, now + 3 * D, 0.5),
        input('b', 'plan_max5', 10, 0, now + 3 * D, 0.5),
      ],
      now
    )!;
    expect(fresh.average).toBeNull();
    expect(fresh.recent).not.toBeNull();
  });
});
