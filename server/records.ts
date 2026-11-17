/**
 * Normalizes CLIProxyAPI usage-queue payloads (redisqueue/plugin.go) into stored rows.
 * Payloads are untrusted: every field is type-checked, strings are bounded, and the
 * client API key is never kept in plain text (hash + masked label only).
 */
import { createHash } from 'node:crypto';
import { tokens, type TokenCounts } from '@/features/insights/model/tokens';

export interface UsageRow {
  id: string;
  ts: number;
  provider: string;
  executor: string;
  model: string;
  alias: string;
  authIndex: string;
  authType: string;
  source: string;
  apiKeyHash: string | null;
  apiKeyLabel: string | null;
  clientIp: string;
  userAgent: string;
  endpoint: string;
  sessionId: string | null;
  latencyMs: number;
  ttftMs: number | null;
  stream: boolean;
  failed: boolean;
  statusCode: number | null;
  failMessage: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  tokens: TokenCounts;
  unclassified: number;
}

const MAX_TEXT = 512;
const MAX_FAIL = 400;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function optionalText(value: unknown, max = MAX_TEXT): string | null {
  return text(value, max) || null;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Stable short fingerprint so per-key analytics work without storing the key. */
export function apiKeyFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function maskApiKey(key: string): string {
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

const KEY_PREFIX = /^(sk|rk|pk|ak|gsk|xai|key|AIza)[-_]?/i;
const OPAQUE_TOKEN = /^[A-Za-z0-9_\-.]{20,}$/;

/**
 * CPA reports the upstream provider key itself as `source` for API-key credentials (OAuth
 * credentials report the account instead). Mask anything that is or looks like a key; erring
 * towards masking only costs a less readable label.
 */
function safeSource(source: string, authType: string): string {
  if (!source) return source;
  const looksLikeKey =
    KEY_PREFIX.test(source) ||
    (OPAQUE_TOKEN.test(source) && /\d/.test(source) && !source.endsWith('.json'));
  return authType === 'oauth' && !looksLikeKey ? source : maskApiKey(source);
}

function tokenCounts(record: Json): { counts: TokenCounts; unclassified: number } {
  const breakdown = record.token_breakdown;
  if (isObject(breakdown) && count(breakdown.schema_version) >= 2) {
    const input = isObject(breakdown.input) ? breakdown.input : {};
    const output = isObject(breakdown.output) ? breakdown.output : {};
    const counts = tokens({
      input: count(input.uncached_tokens),
      cacheRead: count(input.cache_read_tokens),
      cacheWrite: count(input.cache_write_tokens),
      output: count(output.total_tokens),
      reasoning: count(output.reasoning_tokens),
    });
    const total = count(breakdown.total_tokens);
    return {
      counts: total > 0 ? { ...counts, total: Math.max(total, counts.total) } : counts,
      unclassified: count(breakdown.unclassified_tokens),
    };
  }
  // Legacy payloads: prompt tokens include the cached read share.
  const legacy = isObject(record.tokens) ? record.tokens : {};
  const cacheRead = count(legacy.cache_read_tokens) || count(legacy.cached_tokens);
  const counts = tokens({
    input: Math.max(0, count(legacy.input_tokens) - cacheRead),
    cacheRead,
    cacheWrite: count(legacy.cache_creation_tokens),
    output: count(legacy.output_tokens),
    reasoning: count(legacy.reasoning_tokens),
  });
  const total = count(legacy.total_tokens);
  return { counts: total > counts.total ? { ...counts, total } : counts, unclassified: 0 };
}

function timestamp(value: unknown, fallback: number): number {
  if (typeof value !== 'string') return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Returns null for control payloads ({"support_refresh":true}, {"refresh":true}) and junk. */
export function normalizeUsageRecord(raw: unknown, now = Date.now()): UsageRow | null {
  if (!isObject(raw)) return null;
  if (raw.support_refresh === true || raw.refresh === true) return null;
  if (!('model' in raw) && !('tokens' in raw) && !('token_breakdown' in raw)) return null;

  const { counts, unclassified } = tokenCounts(raw);
  const fail = isObject(raw.fail) ? raw.fail : {};
  const failed = raw.failed === true;
  const statusCode = count(fail.status_code) || null;
  const apiKey = typeof raw.api_key === 'string' ? raw.api_key.trim() : '';
  const ts = timestamp(raw.timestamp, now);
  const id =
    optionalText(raw.execution_id, 128) ??
    optionalText(raw.request_id, 128) ??
    createHash('sha256').update(JSON.stringify(raw)).digest('hex').slice(0, 32);
  const model = text(raw.model, 200) || 'unknown';
  const ttft = count(raw.ttft_ms);

  return {
    id,
    ts,
    provider: text(raw.provider, 64) || 'unknown',
    executor: text(raw.executor_type, 64) || 'unknown',
    model,
    alias: text(raw.alias, 200) || model,
    authIndex: text(raw.auth_index, 128),
    authType: text(raw.auth_type, 32) || 'unknown',
    source: safeSource(text(raw.source, 200), text(raw.auth_type, 32)),
    apiKeyHash: apiKey ? apiKeyFingerprint(apiKey) : null,
    apiKeyLabel: apiKey ? maskApiKey(apiKey) : null,
    clientIp: text(raw.resolved_client_ip, 64) || text(raw.client_ip, 64),
    userAgent: text(raw.user_agent, 256),
    endpoint: text(raw.endpoint, 200),
    sessionId: optionalText(raw.session_id, 64),
    latencyMs: count(raw.latency_ms),
    ttftMs: ttft > 0 ? ttft : null,
    stream: raw.stream === true,
    failed,
    statusCode,
    failMessage: failed ? optionalText(fail.body, MAX_FAIL) : null,
    reasoningEffort: optionalText(raw.reasoning_effort, 32),
    serviceTier: optionalText(raw.service_tier, 32),
    tokens: counts,
    unclassified,
  };
}

/** Parses one queue payload (bulk string bytes or JSON text). */
export function parseUsagePayload(payload: string, now = Date.now()): UsageRow | null {
  try {
    return normalizeUsageRecord(JSON.parse(payload), now);
  } catch {
    return null;
  }
}
