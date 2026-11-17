import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import i18next, { type TFunction } from 'i18next';
import { niceAxisMax, spreadIndexes } from '@/features/insights/charts/scale';
import { assignSlots, formatCost, formatCount, formatSpan } from '@/features/insights/format';
import { applyEvents, LIVE_RECENT_LIMIT, type LiveState } from '@/features/insights/hooks/useLiveFeed';
import type { LiveSnapshot, RequestRow } from '@/features/insights/model/contracts';
import { ZERO_TOKENS, tokens } from '@/features/insights/model/tokens';
import { windowTitle } from '@/features/limits/windowTitle';
import { insightsCandidates, parseSseBlock } from '@/services/api/insights';

const emptyState: LiveState = {
  stream: 'connecting',
  skewMs: 0,
  todayStart: 0,
  today: null,
  seconds: new Map(),
  recent: [],
  feed: null,
  fresh: new Set(),
};

function row(id: string, ts: number, overrides: Partial<RequestRow> = {}): RequestRow {
  return {
    id,
    ts,
    provider: 'claude',
    model: 'claude-sonnet-4-5',
    alias: 'claude-sonnet-4-5',
    authIndex: 'a1',
    account: 'me@example.com',
    authType: 'oauth',
    source: 'cli',
    apiKeyHash: null,
    apiKeyLabel: null,
    clientIp: '127.0.0.1',
    userAgent: 'test',
    endpoint: '/v1/messages',
    sessionId: null,
    latencyMs: 100,
    ttftMs: 50,
    stream: true,
    failed: false,
    statusCode: null,
    failMessage: null,
    reasoningEffort: null,
    serviceTier: null,
    tokens: tokens({ input: 10, output: 5 }),
    unclassified: 0,
    cost: 0.5,
    ...overrides,
  };
}

function snapshot(now: number): LiveSnapshot {
  return {
    serverTime: now,
    todayStart: now - 3_600_000,
    today: { ...ZERO_TOKENS, requests: 1, failed: 0, cost: 1, unpricedTokens: 0 },
    seconds: [[now - 2000, 1, 0, 15, 5, 1]],
    recent: [row('r0', now - 2000)],
    feed: {
      connected: true,
      connectedSince: now - 60_000,
      lastError: null,
      lastRecordAt: null,
      ingested: 1,
      stored: 1,
      firstRecordAt: now - 2000,
      quota: { enabled: false, lastRun: null, nextRun: null, accounts: 0, errors: [] },
    },
  };
}

describe('live event folding', () => {
  const now = 1_800_000_000_000;

  test('snapshot then requests update totals, seconds and recent without mutating input', () => {
    const afterSnapshot = applyEvents(emptyState, [{ type: 'snapshot', data: snapshot(now) }], now);
    const frozenSecond = afterSnapshot.seconds.get(now - 2000);
    const next = applyEvents(
      afterSnapshot,
      [
        { type: 'request', data: row('r1', now - 2000) },
        { type: 'request', data: row('r2', now - 500, { failed: true, cost: null }) },
        { type: 'request', data: row('r1', now - 2000) },
      ],
      now
    );
    expect(next.today?.requests).toBe(3);
    expect(next.today?.failed).toBe(1);
    expect(next.today?.cost).toBe(1.5);
    expect(next.today?.unpricedTokens).toBe(15);
    expect(next.seconds.get(now - 2000)).toEqual([now - 2000, 2, 0, 30, 10, 1.5]);
    expect(next.seconds.get(now - 1000)).toEqual([now - 1000, 1, 1, 15, 5, 0]);
    expect(next.recent.map((r) => r.id)).toEqual(['r2', 'r1', 'r0']);
    expect(next.fresh.has('r1')).toBe(true);
    // The previous state is untouched.
    expect(frozenSecond).toEqual([now - 2000, 1, 0, 15, 5, 1]);
    expect(afterSnapshot.recent).toHaveLength(1);
  });

  test('requests before the local day start do not count towards today', () => {
    const state = applyEvents(emptyState, [{ type: 'snapshot', data: snapshot(now) }], now);
    const next = applyEvents(state, [{ type: 'request', data: row('old', now - 7_200_000) }], now);
    expect(next.today?.requests).toBe(1);
  });

  test('old seconds are pruned and the recent buffer is capped', () => {
    const state = applyEvents(emptyState, [{ type: 'snapshot', data: snapshot(now) }], now);
    const events = Array.from({ length: LIVE_RECENT_LIMIT + 20 }, (_, index) => ({
      type: 'request' as const,
      data: row(`x${index}`, now - index),
    }));
    const next = applyEvents(state, events, now + 20 * 60_000);
    expect(next.recent).toHaveLength(LIVE_RECENT_LIMIT);
    expect(next.seconds.size).toBe(0);
    expect(next.fresh.size).toBeLessThanOrEqual(LIVE_RECENT_LIMIT);
  });
});

describe('insights client helpers', () => {
  // Formatting follows the UI language; other test files may have initialised i18next with
  // another language, so pin English here and restore it afterwards.
  let previousLanguage: string | undefined;
  beforeAll(async () => {
    previousLanguage = i18next.language;
    if (i18next.isInitialized) await i18next.changeLanguage('en');
  });
  afterAll(async () => {
    if (i18next.isInitialized && previousLanguage) await i18next.changeLanguage(previousLanguage);
  });

  test('parses SSE blocks and ignores comments and unknown events', () => {
    expect(parseSseBlock('event: status\ndata: {"connected":true}')).toEqual({
      type: 'status',
      data: { connected: true },
    } as never);
    expect(parseSseBlock(': ping 1')).toBeNull();
    expect(parseSseBlock('event: other\ndata: {}')).toBeNull();
    expect(parseSseBlock('event: request\ndata: {broken')).toBeNull();
  });

  test('candidate bases are ordered and de-duplicated', () => {
    expect(
      insightsCandidates('http://cpa.local:8317/v8/management', 'http://box:8318/')
    ).toEqual(['http://box:8318', 'http://cpa.local:8317']);
    expect(insightsCandidates('', 'javascript:alert(1)')).toEqual([]);
  });

  test('colour slots follow the entity, not its rank', () => {
    const first = assignSlots(new Map(), ['a', 'b', 'c']);
    expect([...first.entries()]).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
    const second = assignSlots(first, ['c', 'd', 'a']);
    expect(second.get('c')).toBe(2);
    expect(second.get('a')).toBe(0);
    expect(second.get('d')).toBe(1);
    const many = assignSlots(new Map(), Array.from({ length: 10 }, (_, i) => `k${i}`));
    expect(many.size).toBe(8);
  });

  test('nice axis maxima allow fractions', () => {
    expect(niceAxisMax(0)).toBe(4);
    expect(niceAxisMax(87)).toBe(100);
    expect(niceAxisMax(0.031)).toBeCloseTo(0.04, 10);
    expect(niceAxisMax(1234)).toBe(2000);
    expect(spreadIndexes(10, 4)).toEqual([0, 3, 6, 9]);
  });

  test('formats spans and costs', () => {
    expect(formatSpan(90_061_000)).toBe('1d 1h');
    expect(formatSpan(3_720_000)).toBe('1h 2m');
    expect(formatSpan(42_000)).toBe('42s');
    expect(formatCost(0.004)).toBe('<$0.01');
    expect(formatCost(null)).toBe('—');
  });

  test('numbers use one locale (the UI language) for exact, compact and currency values', () => {
    expect(formatCount(73_920)).toBe('73,920');
    expect(formatCount(3_900_000)).toBe('3.9M');
    expect(formatCost(4.91)).toBe('$4.91');
    expect(formatCost(12_345)).toBe('$12.3K');
    expect(formatCost(0)).toBe('$0');
  });

  test('window titles translate label keys and keep Codex model names', () => {
    const t = ((key: string, options?: { name?: string }) =>
      key === 'codex_quota.additional_secondary_window'
        ? `${options?.name} weekly limit`
        : key === 'claude_quota.seven_day'
          ? 'Weekly limit'
          : key) as unknown as TFunction;
    const window = {
      provider: 'codex' as const,
      id: 'x',
      label: 'codex_quota.additional_secondary_window (GPT-5.3-Codex-Spark)',
      usedPercent: 1,
      resetsAt: null,
      lengthMs: null,
      sampleTime: 0,
    };
    expect(windowTitle(t, { labelKey: 'codex_quota.additional_secondary_window', window })).toBe(
      'GPT-5.3-Codex-Spark weekly limit'
    );
    expect(
      windowTitle(t, { labelKey: 'claude_quota.seven_day', window: { ...window, label: 'claude_quota.seven_day' } })
    ).toBe('Weekly limit');
    expect(windowTitle(t, { labelKey: 'missing.key', window: { ...window, label: 'Raw' } })).toBe('Raw');
  });
});
