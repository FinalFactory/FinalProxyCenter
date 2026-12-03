import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiKeyNameFingerprint } from '@/features/config/apiKeyNames';
import { apiKeyNamesByFingerprint } from '@/features/insights/apiKeyNames';
import { apiKeyFingerprint, clientName, shortSessionId } from '@/features/insights/model/clients';
import { DEFAULT_PRICES } from '@/features/insights/model/pricing';
import { buildAnalytics } from '../server/analytics';
import { normalizeUsageRecord } from '../server/records';
import { InsightsStore, whereClause } from '../server/store';

const H = 3_600_000;
const BASE = Date.parse('2026-11-16T10:00:00Z');
const SESSION_A = '0b7e4a52-91f3-4c55-8d0e-3f1a2b3c4d5e';
const SESSION_B = 'f00dfeed-1234-4abc-9def-001122334455';

function record(index: number, overrides: Record<string, unknown>) {
  return normalizeUsageRecord({
    execution_id: `e${index}`,
    timestamp: new Date(BASE + index * 60_000).toISOString(),
    provider: 'claude',
    model: 'claude-sonnet-4-5',
    auth_index: 'a1',
    auth_type: 'oauth',
    endpoint: 'POST /v1/messages',
    latency_ms: 500,
    token_breakdown: {
      schema_version: 2,
      total_tokens: 1100,
      input: { uncached_tokens: 100, cache_read_tokens: 900 },
      output: { total_tokens: 100 },
    },
    ...overrides,
  })!;
}

/** Two machines: one runs Claude Code in two sessions, the other Codex without a session. */
function seeded(dataDir: string | ':memory:' = ':memory:') {
  const store = new InsightsStore(dataDir);
  const laptop = { client_ip: '192.0.2.10', user_agent: 'claude-cli/2.4.1 (external, cli)' };
  const server = { client_ip: '192.0.2.20', user_agent: 'codex_cli_rs/0.98.0 (Linux; x86_64)' };
  store.insertRequest(record(0, { ...laptop, session_id: SESSION_A }));
  store.insertRequest(record(1, { ...laptop, session_id: SESSION_A }));
  store.insertRequest(record(2, { ...laptop, session_id: SESSION_B, user_agent: 'claude-cli/2.5.0' }));
  store.insertRequest(record(3, server));
  return store;
}

describe('client identity', () => {
  test('client name is the User-Agent product without its version', () => {
    expect(clientName('claude-cli/2.4.1 (external, cli)')).toBe('claude-cli');
    expect(clientName('codex_cli_rs/0.98.0 (Windows 10.0.26100; x86_64) WindowsTerminal')).toBe(
      'codex_cli_rs'
    );
    expect(clientName('OpenAI/Python 1.52.0')).toBe('OpenAI');
    expect(clientName('github-actions/review-bot 1.8')).toBe('github-actions');
    expect(clientName('curl')).toBe('curl');
    expect(clientName('  ')).toBe('');
    expect(clientName(`${'x'.repeat(100)}/1`)).toHaveLength(64);
  });

  test('the shared key fingerprint matches the one stored by earlier companion versions', () => {
    const key = 'fixture-client-key';
    const legacy = createHash('sha256').update(key).digest('hex').slice(0, 16);
    expect(apiKeyFingerprint(key)).toBe(legacy);
    expect(normalizeUsageRecord({ model: 'm', api_key: key })!.apiKeyHash).toBe(legacy);
  });

  test('session labels are the first UUID block', () => {
    expect(shortSessionId(SESSION_A)).toBe('0b7e4a52');
    expect(shortSessionId('abc')).toBe('abc');
  });
});

describe('usage by IP, client and session', () => {
  test('breakdowns group by client IP, client tool and session', () => {
    const store = seeded();
    const result = buildAnalytics(store, DEFAULT_PRICES, {
      from: BASE,
      to: BASE + H,
      bucket: 'hour',
      groupBy: 'clientIp',
      tz: 'UTC',
      filters: {},
    });
    const requests = (rows: typeof result.breakdowns.model) =>
      Object.fromEntries(rows.map((row) => [row.label, row.totals.requests]));
    expect(requests(result.breakdowns.clientIp)).toEqual({ '192.0.2.10': 3, '192.0.2.20': 1 });
    // Two Claude Code versions are still one client.
    expect(requests(result.breakdowns.client)).toEqual({ 'claude-cli': 3, codex_cli_rs: 1 });
    expect(requests(result.breakdowns.session)).toEqual({ '0b7e4a52': 2, f00dfeed: 1, '': 1 });
    expect(result.breakdowns.session.find((row) => row.label === '0b7e4a52')!.key).toBe(SESSION_A);
    expect(result.groups.map((group) => group.key).sort()).toEqual(['192.0.2.10', '192.0.2.20']);
    expect(result.series[0].groups['192.0.2.10'].total).toBe(3300);
  });

  test('filters narrow to one session, client or IP', () => {
    const store = seeded();
    const ids = (filters: Parameters<typeof whereClause>[2]) =>
      store.requests(whereClause(BASE, BASE + H, filters), null, 10).map((row) => row.id);
    expect(ids({ session: SESSION_A })).toEqual(['e1', 'e0']);
    expect(ids({ session: '' })).toEqual(['e3']);
    expect(ids({ client: 'claude-cli', clientIp: '192.0.2.10' })).toEqual(['e2', 'e1', 'e0']);
    expect(store.requests(whereClause(BASE, BASE + H, {}), null, 1)[0].client).toBe('codex_cli_rs');
  });

  test('databases from before the client column are migrated and backfilled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fpc-migrate-'));
    try {
      const old = seeded(dir);
      old.db.exec('ALTER TABLE requests DROP COLUMN client');
      old.db.query("UPDATE meta SET value = '1' WHERE key = 'schema_version'").run();
      old.close();

      const store = new InsightsStore(dir);
      const clients = store.db
        .query<{ client: string; n: number }, []>(
          'SELECT client, COUNT(*) AS n FROM requests GROUP BY client ORDER BY client'
        )
        .all();
      expect(clients).toEqual([
        { client: 'claude-cli', n: 3 },
        { client: 'codex_cli_rs', n: 1 },
      ]);
      const version = store.db
        .query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema_version'")
        .get();
      expect(version?.value).toBe('2');
      expect(store.insertRequest(record(9, { user_agent: 'opencode/1.3.2' }))).toBe(true);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('API key names', () => {
  test('config page names are matched to companion fingerprints without sending keys', () => {
    const apiBase = 'http://127.0.0.1:8317';
    const stored = {
      [apiKeyNameFingerprint(apiBase, 'fixture-project-a')]: 'Project A',
      [apiKeyNameFingerprint('http://other.example.com', 'fixture-project-b')]: 'Other server',
    };
    const names = apiKeyNamesByFingerprint(
      apiBase,
      ['fixture-project-a', 'fixture-project-b', 'fixture-unnamed'],
      stored
    );
    expect([...names.entries()]).toEqual([[apiKeyFingerprint('fixture-project-a'), 'Project A']]);
  });
});
