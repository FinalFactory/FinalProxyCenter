import { describe, expect, test } from 'bun:test';
import { DEFAULT_PRICES } from '@/features/insights/model/pricing';
import { buildAnalytics, bucketStarts, liveSeconds } from '../server/analytics';
import { loadConfig } from '../server/config';
import { buildLimits } from '../server/limits';
import { Authenticator, csvCell, isLoopback } from '../server/http';
import { maskApiKey, normalizeUsageRecord, parseUsagePayload } from '../server/records';
import { bulkText, encodeCommand, RespParser } from '../server/resp';
import { InsightsStore, whereClause } from '../server/store';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const H = 3_600_000;

function record(overrides: Record<string, unknown> = {}) {
  return {
    timestamp: '2026-11-16T10:00:00Z',
    latency_ms: 1200,
    ttft_ms: 300,
    source: 'cli',
    auth_index: 'a1',
    provider: 'claude',
    executor_type: 'claude',
    model: 'claude-sonnet-4-5',
    endpoint: '/v1/messages',
    auth_type: 'oauth',
    api_key: 'sk-test-0123456789',
    request_id: 'req-1',
    execution_id: 'exec-1',
    failed: false,
    stream: true,
    tokens: {
      input_tokens: 1000,
      output_tokens: 200,
      reasoning_tokens: 0,
      cached_tokens: 0,
      cache_read_tokens: 4000,
      cache_creation_tokens: 500,
      total_tokens: 5700,
    },
    token_breakdown: {
      schema_version: 2,
      quality: 'complete',
      total_tokens: 5700,
      input: { total_tokens: 5500, uncached_tokens: 1000, cache_read_tokens: 4000, cache_write_tokens: 500 },
      output: { total_tokens: 200, non_reasoning_tokens: 200, reasoning_tokens: 0 },
      unclassified_tokens: 0,
    },
    ...overrides,
  };
}

describe('RESP codec', () => {
  test('encodes commands as bulk string arrays', () => {
    expect(decoder.decode(encodeCommand(['AUTH', 'kéy']))).toBe('*2\r\n$4\r\nAUTH\r\n$4\r\nkéy\r\n');
  });

  test('parses push messages split across chunks', () => {
    const payload = JSON.stringify({ hello: 'wörld' });
    const bytes = encoder.encode(
      `+OK\r\n*3\r\n$7\r\nmessage\r\n$5\r\nusage\r\n$${encoder.encode(payload).length}\r\n${payload}\r\n`
    );
    const parser = new RespParser();
    const values = [];
    for (let i = 0; i < bytes.length; i += 3) values.push(...parser.push(bytes.slice(i, i + 3)));
    expect(values).toHaveLength(2);
    expect(values[0]).toEqual({ kind: 'simple', value: 'OK' });
    const push = values[1];
    expect(push.kind).toBe('array');
    if (push.kind !== 'array' || !push.value) throw new Error('expected array');
    expect(push.value.map(bulkText)).toEqual(['message', 'usage', payload]);
  });

  test('parses errors, integers and nil', () => {
    const values = new RespParser().push(encoder.encode('-ERR nope\r\n:42\r\n$-1\r\n*-1\r\n'));
    expect(values).toEqual([
      { kind: 'error', value: 'ERR nope' },
      { kind: 'integer', value: 42 },
      { kind: 'bulk', value: null },
      { kind: 'array', value: null },
    ]);
  });
});

describe('usage records', () => {
  test('normalizes token breakdown and hides the API key', () => {
    const row = normalizeUsageRecord(record());
    expect(row).not.toBeNull();
    expect(row!.id).toBe('exec-1');
    expect(row!.ts).toBe(Date.parse('2026-11-16T10:00:00Z'));
    expect(row!.tokens).toMatchObject({ input: 1000, cacheRead: 4000, cacheWrite: 500, output: 200 });
    expect(row!.apiKeyLabel).not.toContain('0123456');
    expect(row!.apiKeyHash).toHaveLength(16);
    expect(JSON.stringify(row)).not.toContain('sk-test-0123456789');
  });

  test('never keeps an upstream API key that CPA reports as the source', () => {
    // CPA v8.0.77 sets source to the provider key for API-key credentials.
    const row = normalizeUsageRecord(
      record({ auth_type: 'apikey', source: 'sk-or-v1-upstream-secret-9876' })
    );
    expect(JSON.stringify(row)).not.toContain('upstream-secret');
    expect(row!.source).toBe(maskApiKey('sk-or-v1-upstream-secret-9876'));
    const looksLikeKey = normalizeUsageRecord(record({ auth_type: 'unknown', source: 'sk-ant-api03-abcdefghijklmnop' }));
    expect(JSON.stringify(looksLikeKey)).not.toContain('abcdefghijklmnop');
    expect(normalizeUsageRecord(record({ source: 'me@example.com' }))!.source).toBe('me@example.com');
  });

  test('ignores control payloads and junk', () => {
    expect(parseUsagePayload('{"support_refresh":true}')).toBeNull();
    expect(parseUsagePayload('{"refresh":true}')).toBeNull();
    expect(parseUsagePayload('not json')).toBeNull();
    expect(parseUsagePayload('[]')).toBeNull();
  });
});

describe('store and analytics', () => {
  function seeded() {
    const store = new InsightsStore(':memory:');
    const base = Date.parse('2026-11-16T10:00:00Z');
    for (let i = 0; i < 6; i++) {
      const row = normalizeUsageRecord(
        record({
          execution_id: `e${i}`,
          timestamp: new Date(base + i * H).toISOString(),
          model: i % 2 === 0 ? 'claude-sonnet-4-5' : 'gpt-5.4(high)',
          provider: i % 2 === 0 ? 'claude' : 'codex',
          failed: i === 5,
          fail: i === 5 ? { status_code: 429, body: 'rate limited' } : undefined,
          latency_ms: (i + 1) * 100,
        })
      )!;
      expect(store.insertRequest(row)).toBe(true);
    }
    return { store, base };
  }

  test('deduplicates records by id', () => {
    const store = new InsightsStore(':memory:');
    const row = normalizeUsageRecord(record())!;
    expect(store.insertRequest(row)).toBe(true);
    expect(store.insertRequest(row)).toBe(false);
    expect(store.stats().stored).toBe(1);
  });

  test('aggregates totals, groups, heatmap, failures and percentiles', () => {
    const { store, base } = seeded();
    const result = buildAnalytics(store, DEFAULT_PRICES, {
      from: base,
      to: base + 6 * H,
      bucket: 'hour',
      groupBy: 'provider',
      tz: 'UTC',
      filters: {},
    });
    expect(result.totals.requests).toBe(6);
    expect(result.totals.failed).toBe(1);
    expect(result.totals.cost).toBeGreaterThan(0);
    expect(result.series).toHaveLength(6);
    expect(result.series.every((point) => point.totals.requests === 1)).toBe(true);
    expect(result.groups.map((group) => group.key).sort()).toEqual(['claude', 'codex']);
    expect(result.breakdowns.model).toHaveLength(2);
    expect(result.heatmap[0][10]).toBe(1); // 2026-11-16 is a Monday
    expect(result.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(6);
    expect(result.failures).toEqual([
      expect.objectContaining({ statusCode: 429, count: 1, lastMessage: 'rate limited' }),
    ]);
    expect(result.latency.p50).toBe(300);
    expect(result.latency.p99).toBe(600);
    expect(result.previous.requests).toBe(0);
  });

  test('filters by dimension and paginates requests by keyset', () => {
    const { store, base } = seeded();
    const where = whereClause(base, base + 6 * H, { provider: 'codex' });
    const first = store.requests(where, null, 2);
    expect(first.map((row) => row.id)).toEqual(['e5', 'e3']);
    const next = store.requests(where, { ts: first[1].ts, id: first[1].id }, 2);
    expect(next.map((row) => row.id)).toEqual(['e1']);
  });

  test('builds local day buckets across DST', () => {
    const from = Date.parse('2026-10-24T22:00:00Z'); // 2026-10-25 00:00 Berlin (CEST)
    const starts = bucketStarts(from, from + 3 * 24 * H, 'day', 'Europe/Berlin');
    expect(starts[1] - starts[0]).toBe(25 * H);
    expect(() => bucketStarts(0, 400 * 24 * H, 'minute', 'UTC')).toThrow(RangeError);
  });

  test('live seconds sum per second', () => {
    const { store, base } = seeded();
    const seconds = liveSeconds(store, DEFAULT_PRICES, base, base + 1000);
    expect(seconds).toHaveLength(1);
    expect(seconds[0][0]).toBe(base);
    expect(seconds[0][1]).toBe(1);
  });

  test('limit samples are kept on change or hourly', () => {
    const store = new InsightsStore(':memory:');
    const window = {
      provider: 'claude' as const,
      id: 'five-hour',
      label: 'five-hour',
      usedPercent: 10,
      resetsAt: 10 * H,
      lengthMs: 5 * H,
      sampleTime: 6 * H,
    };
    expect(store.addLimitSample('a1', window, null)).toBe(true);
    expect(store.addLimitSample('a1', { ...window, sampleTime: 6 * H + 300_000 }, null)).toBe(false);
    expect(store.addLimitSample('a1', { ...window, usedPercent: 12, sampleTime: 6 * H + 600_000 }, null)).toBe(true);
    expect(store.addLimitSample('a1', { ...window, usedPercent: 12, sampleTime: 7 * H + 600_000 }, null)).toBe(true);
    expect(store.limitSamples('a1', 0)).toHaveLength(3);
    expect(store.latestWindows('a1')).toHaveLength(1);
  });

  test('limits combine long windows that two accounts of one provider share', () => {
    const store = new InsightsStore(':memory:');
    const now = Date.parse('2026-11-18T12:00:00Z');
    const D = 24 * H;
    const accounts = [
      ['a1', 'claude'],
      ['a2', 'claude'],
      ['c1', 'codex'],
    ] as const;
    for (const [authIndex, provider] of accounts) {
      store.upsertAccount({
        authIndex,
        provider,
        name: authIndex,
        email: null,
        plan: provider === 'claude' ? 'plan_max20' : null,
        disabled: false,
        lastSample: now,
      });
      for (const [id, lengthMs] of [
        ['seven-day', 7 * D],
        ['five-hour', 5 * H],
      ] as const) {
        for (const [offset, usedPercent] of [
          [2 * H, 10],
          [0, 20],
        ]) {
          store.addLimitSample(
            authIndex,
            {
              provider,
              id,
              label: id,
              usedPercent,
              resetsAt: now + lengthMs / 2,
              lengthMs,
              sampleTime: now - offset,
            },
            null
          );
        }
      }
    }
    const status = { enabled: true, lastRun: now, nextRun: null, accounts: 3, errors: [] };
    const result = buildLimits(store, DEFAULT_PRICES, status, 'UTC', now);
    expect(result.accounts).toHaveLength(3);
    expect(result.combined.map((window) => window.key)).toEqual([`claude|seven-day|${7 * D}`]);
    expect(result.combined[0].accounts.map((account) => account.authIndex).sort()).toEqual([
      'a1',
      'a2',
    ]);
    expect(result.combined[0].horizon).toBe(now + 7 * D);
    // Both accounts are Max 20x, so each holds half of the combined capacity.
    expect(result.combined[0].accounts.map((account) => account.share)).toEqual([50, 50]);
    expect(result.combined[0].accounts.map((account) => account.plan)).toEqual([
      'plan_max20',
      'plan_max20',
    ]);
    expect(result.combined[0].used).toBeCloseTo(20, 8);
  });
});

describe('http guards', () => {
  test('authenticator accepts the key and throttles repeated failures', () => {
    const auth = new Authenticator('secret');
    expect(() => auth.check('Bearer secret', '1.2.3.4')).not.toThrow();
    for (let i = 0; i < 9; i++) expect(() => auth.check('Bearer nope', '1.2.3.4', 1000)).toThrow();
    expect(() => auth.check('Bearer nope', '1.2.3.4', 1000)).toThrow('invalid');
    expect(() => auth.check('Bearer secret', '1.2.3.4', 2000)).toThrow('too many');
    expect(() => auth.check('Bearer secret', '5.6.7.8', 2000)).not.toThrow();
  });

  test('loopback detection', () => {
    expect(isLoopback('127.0.0.1')).toBe(true);
    expect(isLoopback('::1')).toBe(true);
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopback('10.0.0.2')).toBe(false);
    expect(isLoopback('')).toBe(false);
  });

  test('csv cells are quoted and formula-safe', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(null)).toBe('');
    expect(csvCell(-5)).toBe('-5');
  });

  test('config requires a key and validates options', () => {
    expect(() => loadConfig({})).toThrow('CPA_MANAGEMENT_KEY');
    const config = loadConfig({ CPA_MANAGEMENT_KEY: 'k' });
    expect(config.allowRemote).toBe(false);
    expect(config.cpaUrl.origin).toBe('http://127.0.0.1:8317');
    expect(() => loadConfig({ CPA_MANAGEMENT_KEY: 'k', CPA_URL: 'ftp://x' })).toThrow();
  });
});

describe('server browser shim', () => {
  // Runs in a child process so the shim's globals never leak into the other test files.
  test('CPAMC auth store can persist the reported server version', () => {
    const script = [
      "import '../server/browserShim';",
      "const { useAuthStore } = await import('@/stores/useAuthStore');",
      "useAuthStore.getState().updateServerVersion('8.0.77', '2026-11-17');",
      'useAuthStore.getState().updateServerPluginSupport(true);',
      "console.log(useAuthStore.getState().serverVersion);",
    ].join('\n');
    const result = Bun.spawnSync([process.execPath, '--eval', script], {
      cwd: import.meta.dir,
      stderr: 'pipe',
      stdout: 'pipe',
    });
    expect(result.stderr.toString()).toBe('');
    expect(result.stdout.toString().trim()).toBe('8.0.77');
    expect(result.exitCode).toBe(0);
  });
});
