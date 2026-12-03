/** SQLite persistence for usage records, limit samples and account metadata (bun:sqlite). */
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ANALYTICS_DIMENSIONS,
  type AnalyticsDimension,
  type AnalyticsFilters,
  type LimitAccount,
} from '@/features/insights/model/contracts';
import { HOUR_MS } from '@/features/insights/model/calendar';
import { clientName } from '@/features/insights/model/clients';
import type { ModelTokenPoint } from '@/features/insights/model/limitAnalysis';
import { sameInstance, type LimitWindow } from '@/features/insights/model/limitWindow';
import { tokens, type LimitProvider } from '@/features/insights/model/tokens';
import type { UsageRow } from './records';

export interface AggregateRow {
  group: string;
  model: string;
  requests: number;
  failed: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
  latencySum: number;
  latencyCount: number;
  ttftSum: number;
  ttftCount: number;
}

export interface StoredLimitSample extends LimitWindow {
  account: string;
  labelKey: string | null;
}

export interface AccountRecord extends LimitAccount {
  disabled: boolean;
}

/** Column per analytics dimension; never interpolate user input into SQL. */
export const DIMENSION_COLUMNS: Record<AnalyticsDimension, string> = {
  model: 'model',
  provider: 'provider',
  account: 'auth_index',
  apiKey: "COALESCE(api_key_hash, '')",
  clientIp: 'client_ip',
  client: 'client',
  session: "COALESCE(session_id, '')",
  endpoint: 'endpoint',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  provider TEXT NOT NULL,
  executor TEXT NOT NULL,
  model TEXT NOT NULL,
  alias TEXT NOT NULL,
  auth_index TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  source TEXT NOT NULL,
  api_key_hash TEXT,
  api_key_label TEXT,
  client_ip TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT '',
  endpoint TEXT NOT NULL,
  session_id TEXT,
  latency_ms INTEGER NOT NULL,
  ttft_ms INTEGER,
  stream INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  status_code INTEGER,
  fail_message TEXT,
  reasoning_effort TEXT,
  service_tier TEXT,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER NOT NULL,
  total INTEGER NOT NULL,
  unclassified INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_ts ON requests (ts);
CREATE INDEX IF NOT EXISTS requests_auth_ts ON requests (auth_index, ts);
CREATE TABLE IF NOT EXISTS limit_samples (
  account TEXT NOT NULL,
  provider TEXT NOT NULL,
  window_id TEXT NOT NULL,
  label TEXT NOT NULL,
  label_key TEXT,
  used_percent REAL NOT NULL,
  resets_at INTEGER,
  length_ms INTEGER,
  sample_time INTEGER NOT NULL,
  PRIMARY KEY (account, window_id, sample_time)
);
CREATE TABLE IF NOT EXISTS accounts (
  auth_index TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  plan TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  last_sample INTEGER
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** 2: `requests.client` (client tool parsed from the User-Agent). */
const SCHEMA_VERSION = '2';

interface LimitSampleDbRow {
  account: string;
  provider: LimitProvider;
  window_id: string;
  label: string;
  label_key: string | null;
  used_percent: number;
  resets_at: number | null;
  length_ms: number | null;
  sample_time: number;
}

const toSample = (row: LimitSampleDbRow): StoredLimitSample => ({
  account: row.account,
  provider: row.provider,
  id: row.window_id,
  label: row.label,
  labelKey: row.label_key,
  usedPercent: row.used_percent,
  resetsAt: row.resets_at,
  lengthMs: row.length_ms,
  sampleTime: row.sample_time,
});

export interface Where {
  sql: string;
  params: SQLQueryBindings[];
}

export function whereClause(from: number, to: number, filters: AnalyticsFilters = {}): Where {
  const parts = ['ts >= ?', 'ts < ?'];
  const params: SQLQueryBindings[] = [from, to];
  for (const dimension of ANALYTICS_DIMENSIONS) {
    const value = filters[dimension];
    if (value !== undefined) {
      parts.push(`${DIMENSION_COLUMNS[dimension]} = ?`);
      params.push(value);
    }
  }
  if (filters.failed !== undefined) {
    parts.push('failed = ?');
    params.push(filters.failed ? 1 : 0);
  }
  return { sql: parts.join(' AND '), params };
}

export class InsightsStore {
  readonly db: Database;
  private readonly insert;

  constructor(dataDir: string | ':memory:') {
    if (dataDir === ':memory:') {
      this.db = new Database(':memory:');
    } else {
      mkdirSync(dataDir, { recursive: true });
      this.db = new Database(join(dataDir, 'insights.sqlite'), { create: true });
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.migrate();
    this.db
      .query('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run('schema_version', SCHEMA_VERSION);
    this.insert = this.db.query(`INSERT OR IGNORE INTO requests (
      id, ts, provider, executor, model, alias, auth_index, auth_type, source, api_key_hash,
      api_key_label, client_ip, user_agent, client, endpoint, session_id, latency_ms, ttft_ms,
      stream, failed, status_code, fail_message, reasoning_effort, service_tier, input,
      cache_read, cache_write, output, reasoning, total, unclassified
    ) VALUES (${new Array(31).fill('?').join(', ')})`);
  }

  /** Brings databases of older companion versions up to the current schema. */
  private migrate() {
    const columns = this.db
      .query<{ name: string }, []>('PRAGMA table_info(requests)')
      .all()
      .map((column) => column.name);
    if (!columns.includes('client')) {
      this.db.transaction(() => {
        this.db.exec("ALTER TABLE requests ADD COLUMN client TEXT NOT NULL DEFAULT ''");
        const agents = this.db
          .query<{ user_agent: string }, []>('SELECT DISTINCT user_agent FROM requests')
          .all();
        const update = this.db.query('UPDATE requests SET client = ? WHERE user_agent = ?');
        for (const { user_agent } of agents) update.run(clientName(user_agent), user_agent);
      })();
    }
  }

  close() {
    this.db.close();
  }

  /** Returns false when the record was already stored (feed/backfill duplicate). */
  insertRequest(row: UsageRow): boolean {
    const result = this.insert.run(
      row.id,
      row.ts,
      row.provider,
      row.executor,
      row.model,
      row.alias,
      row.authIndex,
      row.authType,
      row.source,
      row.apiKeyHash,
      row.apiKeyLabel,
      row.clientIp,
      row.userAgent,
      row.client,
      row.endpoint,
      row.sessionId,
      row.latencyMs,
      row.ttftMs,
      row.stream ? 1 : 0,
      row.failed ? 1 : 0,
      row.statusCode,
      row.failMessage,
      row.reasoningEffort,
      row.serviceTier,
      row.tokens.input,
      row.tokens.cacheRead,
      row.tokens.cacheWrite,
      row.tokens.output,
      row.tokens.reasoning,
      row.tokens.total,
      row.unclassified
    );
    return result.changes > 0;
  }

  prune(retentionDays: number, now = Date.now()): number {
    const cutoff = now - retentionDays * 24 * HOUR_MS;
    const requests = this.db.query('DELETE FROM requests WHERE ts < ?').run(cutoff).changes;
    const samples = this.db.query('DELETE FROM limit_samples WHERE sample_time < ?').run(cutoff).changes;
    return requests + samples;
  }

  stats(): { stored: number; firstRecordAt: number | null } {
    const row = this.db
      .query<{ stored: number; first: number | null }, []>(
        'SELECT COUNT(*) AS stored, MIN(ts) AS first FROM requests'
      )
      .get();
    return { stored: row?.stored ?? 0, firstRecordAt: row?.first ?? null };
  }

  // --- accounts -------------------------------------------------------------------------

  upsertAccount(account: AccountRecord) {
    this.db
      .query(
        `INSERT INTO accounts (auth_index, provider, name, email, plan, disabled, last_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (auth_index) DO UPDATE SET provider = excluded.provider, name = excluded.name,
           email = excluded.email, plan = COALESCE(excluded.plan, accounts.plan),
           disabled = excluded.disabled,
           last_sample = COALESCE(excluded.last_sample, accounts.last_sample)`
      )
      .run(
        account.authIndex,
        account.provider,
        account.name,
        account.email,
        account.plan,
        account.disabled ? 1 : 0,
        account.lastSample
      );
  }

  accounts(): AccountRecord[] {
    return this.db
      .query<
        {
          auth_index: string;
          provider: string;
          name: string;
          email: string | null;
          plan: string | null;
          disabled: number;
          last_sample: number | null;
        },
        []
      >('SELECT * FROM accounts ORDER BY provider, name')
      .all()
      .map((row) => ({
        authIndex: row.auth_index,
        provider: row.provider,
        name: row.name,
        email: row.email,
        plan: row.plan,
        disabled: row.disabled === 1,
        lastSample: row.last_sample,
      }));
  }

  accountNames(): Map<string, string> {
    return new Map(this.accounts().map((account) => [account.authIndex, account.name]));
  }

  // --- limit samples ----------------------------------------------------------------------

  private latestSample(account: string, windowId: string): StoredLimitSample | null {
    const row = this.db
      .query<LimitSampleDbRow, [string, string]>(
        `SELECT * FROM limit_samples WHERE account = ? AND window_id = ?
         ORDER BY sample_time DESC LIMIT 1`
      )
      .get(account, windowId);
    return row ? toSample(row) : null;
  }

  /**
   * FinalToken sampling policy: store a sample when the use or the reset instance changed,
   * otherwise at most hourly (a drifting but unchanged reset is not a change).
   */
  addLimitSample(account: string, window: LimitWindow, labelKey: string | null): boolean {
    const last = this.latestSample(account, window.id);
    if (last && window.sampleTime <= last.sampleTime) return false;
    const unchanged =
      last !== null &&
      last.usedPercent === window.usedPercent &&
      last.lengthMs === window.lengthMs &&
      (sameInstance(last, window) || (last.resetsAt === null && window.resetsAt === null));
    if (unchanged && window.sampleTime - last.sampleTime < HOUR_MS) return false;
    this.db
      .query(
        `INSERT OR REPLACE INTO limit_samples (account, provider, window_id, label, label_key,
          used_percent, resets_at, length_ms, sample_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        account,
        window.provider,
        window.id,
        window.label,
        labelKey,
        window.usedPercent,
        window.resetsAt,
        window.lengthMs,
        window.sampleTime
      );
    return true;
  }

  limitSamples(account: string, since: number): StoredLimitSample[] {
    return this.db
      .query<LimitSampleDbRow, [string, number]>(
        'SELECT * FROM limit_samples WHERE account = ? AND sample_time >= ? ORDER BY sample_time'
      )
      .all(account, since)
      .map(toSample);
  }

  /** Newest sample per window of an account. */
  latestWindows(account: string): StoredLimitSample[] {
    return this.db
      .query<LimitSampleDbRow, [string, string]>(
        `SELECT s.* FROM limit_samples s JOIN (
           SELECT window_id, MAX(sample_time) AS latest FROM limit_samples
           WHERE account = ? GROUP BY window_id
         ) m ON s.window_id = m.window_id AND s.sample_time = m.latest
         WHERE s.account = ? ORDER BY s.window_id`
      )
      .all(account, account)
      .map(toSample)
      .filter((sample, index, all) => all.findIndex((s) => s.id === sample.id) === index);
  }

  // --- tokens -----------------------------------------------------------------------------

  /** Hourly token buckets per model of one account, the input of FinalToken's estimates. */
  tokenHours(authIndex: string, since: number): ModelTokenPoint[] {
    return this.db
      .query<
        {
          hour: number;
          model: string;
          input: number;
          cache_read: number;
          cache_write: number;
          output: number;
          reasoning: number;
        },
        [number, number, string]
      >(
        `SELECT (ts / ?) AS hour, model, SUM(input) AS input, SUM(cache_read) AS cache_read,
           SUM(cache_write) AS cache_write, SUM(output) AS output, SUM(reasoning) AS reasoning
         FROM requests WHERE ts >= ? AND auth_index = ?
         GROUP BY hour, model ORDER BY hour`
      )
      .all(HOUR_MS, since, authIndex)
      .map((row) => ({
        time: row.hour * HOUR_MS,
        model: row.model,
        counts: tokens({
          input: row.input,
          cacheRead: row.cache_read,
          cacheWrite: row.cache_write,
          output: row.output,
          reasoning: row.reasoning,
        }),
      }));
  }

  // --- aggregation --------------------------------------------------------------------------

  aggregate(where: Where, groupExpr: string | null): AggregateRow[] {
    const group = groupExpr ?? "''";
    return this.db
      .query<AggregateRow, SQLQueryBindings[]>(
        `SELECT ${group} AS "group", model, COUNT(*) AS requests, SUM(failed) AS failed,
           SUM(input) AS input, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite,
           SUM(output) AS output, SUM(reasoning) AS reasoning, SUM(total) AS total,
           SUM(latency_ms) AS latencySum, COUNT(latency_ms) AS latencyCount,
           COALESCE(SUM(ttft_ms), 0) AS ttftSum, COUNT(ttft_ms) AS ttftCount
         FROM requests WHERE ${where.sql} GROUP BY "group", model`
      )
      .all(...where.params);
  }

  /** Request counts per 15-minute slot, folded into local weekday/hour by the caller. */
  quarterHours(where: Where): Array<{ slot: number; requests: number }> {
    return this.db
      .query<{ slot: number; requests: number }, SQLQueryBindings[]>(
        `SELECT ts / 900000 AS slot, COUNT(*) AS requests FROM requests WHERE ${where.sql}
         GROUP BY slot`
      )
      .all(...where.params);
  }

  /** Per-second traffic for the live chart. */
  seconds(where: Where): AggregateRow[] {
    return this.aggregate(where, '(ts / 1000) * 1000');
  }

  percentile(where: Where, column: 'latency_ms' | 'ttft_ms', fraction: number): number | null {
    const filter = column === 'ttft_ms' ? ' AND ttft_ms IS NOT NULL' : '';
    const total = this.db
      .query<{ n: number }, SQLQueryBindings[]>(
        `SELECT COUNT(*) AS n FROM requests WHERE ${where.sql}${filter}`
      )
      .get(...where.params)!.n;
    if (total === 0) return null;
    const offset = Math.min(total - 1, Math.max(0, Math.ceil(fraction * total) - 1));
    return (
      this.db
        .query<{ v: number }, SQLQueryBindings[]>(
          `SELECT ${column} AS v FROM requests WHERE ${where.sql}${filter}
           ORDER BY ${column} LIMIT 1 OFFSET ${offset}`
        )
        .get(...where.params)?.v ?? null
    );
  }

  failures(where: Where): Array<{
    statusCode: number | null;
    count: number;
    lastAt: number;
    lastMessage: string | null;
  }> {
    return this.db
      .query<
        { status_code: number | null; n: number; last_at: number; last_message: string | null },
        SQLQueryBindings[]
      >(
        `SELECT status_code, COUNT(*) AS n, MAX(ts) AS last_at,
           (SELECT fail_message FROM requests r2 WHERE r2.failed = 1
              AND r2.status_code IS r.status_code ORDER BY r2.ts DESC LIMIT 1) AS last_message
         FROM requests r WHERE ${where.sql} AND failed = 1
         GROUP BY status_code ORDER BY n DESC LIMIT 20`
      )
      .all(...where.params)
      .map((row) => ({
        statusCode: row.status_code,
        count: row.n,
        lastAt: row.last_at,
        lastMessage: row.last_message,
      }));
  }

  /** Display labels of masked API keys by fingerprint. */
  apiKeyLabels(): Map<string, string> {
    const rows = this.db
      .query<{ hash: string; label: string }, []>(
        `SELECT api_key_hash AS hash, MAX(api_key_label) AS label FROM requests
         WHERE api_key_hash IS NOT NULL GROUP BY api_key_hash`
      )
      .all();
    return new Map(rows.map((row) => [row.hash, row.label]));
  }

  requests(where: Where, before: { ts: number; id: string } | null, limit: number): UsageRow[] {
    const cursor = before ? ' AND (ts < ? OR (ts = ? AND id < ?))' : '';
    const params = before ? [...where.params, before.ts, before.ts, before.id] : where.params;
    return this.db
      .query<Record<string, unknown>, SQLQueryBindings[]>(
        `SELECT * FROM requests WHERE ${where.sql}${cursor} ORDER BY ts DESC, id DESC LIMIT ${limit}`
      )
      .all(...params)
      .map(rowFromDb);
  }
}

export function rowFromDb(row: Record<string, unknown>): UsageRow {
  const n = (key: string) => Number(row[key] ?? 0);
  const s = (key: string) => (row[key] === null || row[key] === undefined ? null : String(row[key]));
  return {
    id: String(row.id),
    ts: n('ts'),
    provider: String(row.provider),
    executor: String(row.executor),
    model: String(row.model),
    alias: String(row.alias),
    authIndex: String(row.auth_index),
    authType: String(row.auth_type),
    source: String(row.source),
    apiKeyHash: s('api_key_hash'),
    apiKeyLabel: s('api_key_label'),
    clientIp: String(row.client_ip),
    userAgent: String(row.user_agent),
    client: String(row.client ?? ''),
    endpoint: String(row.endpoint),
    sessionId: s('session_id'),
    latencyMs: n('latency_ms'),
    ttftMs: row.ttft_ms === null ? null : n('ttft_ms'),
    stream: n('stream') === 1,
    failed: n('failed') === 1,
    statusCode: row.status_code === null ? null : n('status_code'),
    failMessage: s('fail_message'),
    reasoningEffort: s('reasoning_effort'),
    serviceTier: s('service_tier'),
    tokens: tokens({
      input: n('input'),
      cacheRead: n('cache_read'),
      cacheWrite: n('cache_write'),
      output: n('output'),
      reasoning: n('reasoning'),
      total: n('total'),
    }),
    unclassified: n('unclassified'),
  };
}

