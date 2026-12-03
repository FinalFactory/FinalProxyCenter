/** HTTP surface: /insights/api (bearer auth), the SPA, and a reverse proxy to CPA. */
import type { Server } from 'bun';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  INSIGHTS_API_PREFIX,
  INSIGHTS_SERVICE_ID,
  ANALYTICS_DIMENSIONS,
  type AnalyticsBucket,
  type AnalyticsFilters,
  type AnalyticsGroupBy,
  type FeedStatus,
  type LiveSnapshot,
  type RequestRow,
} from '@/features/insights/model/contracts';
import { assertTimeZone, DAY_MS, startOfDay } from '@/features/insights/model/calendar';
import type { PriceTable } from '@/features/insights/model/pricing';
import { buildAnalytics, liveSeconds, requestRow, totalsOf } from './analytics';
import type { ServerConfig } from './config';
import { buildLimits } from './limits';
import type { QuotaSampler } from './quotaSampler';
import { whereClause, type InsightsStore } from './store';

declare const __FPC_VERSION__: string | undefined;
/** Release builds inject the version (`bun build --define`); runs from source report `dev`. */
export const VERSION = typeof __FPC_VERSION__ === 'string' ? __FPC_VERSION__ : 'dev';
const LIVE_WINDOW_MS = 15 * 60_000;
const MAX_RANGE_MS = 400 * DAY_MS;
const HEARTBEAT_MS = 15_000;
const FAILURE_LIMIT = 10;
const FAILURE_WINDOW_MS = 10 * 60_000;
const BAN_MS = 15 * 60_000;
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const BUCKETS: AnalyticsBucket[] = ['minute', 'hour', 'day'];

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface AppContext {
  config: ServerConfig;
  store: InsightsStore;
  prices: PriceTable;
  sampler: QuotaSampler;
  feedStatus: () => FeedStatus;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '600',
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS,
      ...extra,
    },
  });
}

export function isLoopback(address: string | undefined | null): boolean {
  if (!address) return false;
  return (
    address === '::1' || address === '127.0.0.1' || address.startsWith('127.') || address === '::ffff:127.0.0.1'
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Bearer check in constant time with a per-IP failure throttle. */
export class Authenticator {
  private readonly expected: Buffer;
  private readonly failures = new Map<string, { count: number; first: number; bannedUntil: number }>();

  constructor(key: string) {
    this.expected = digest(key);
  }

  check(header: string | null, ip: string, now = Date.now()): void {
    const entry = this.failures.get(ip);
    if (entry && entry.bannedUntil > now) throw new HttpError(429, 'too many failed attempts');
    const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
    const provided = match ? match[1].trim() : '';
    if (provided && timingSafeEqual(digest(provided), this.expected)) {
      this.failures.delete(ip);
      return;
    }
    const current =
      entry && now - entry.first < FAILURE_WINDOW_MS ? entry : { count: 0, first: now, bannedUntil: 0 };
    current.count += 1;
    if (current.count >= FAILURE_LIMIT) current.bannedUntil = now + BAN_MS;
    this.failures.set(ip, current);
    throw new HttpError(401, 'invalid management key');
  }
}

function zoneParam(url: URL): string {
  const zone = url.searchParams.get('tz')?.trim() || 'UTC';
  try {
    return assertTimeZone(zone);
  } catch {
    throw new HttpError(400, 'unknown time zone');
  }
}

function instantParam(url: URL, name: string, fallback: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new HttpError(400, `${name} must be epoch ms`);
  return Math.floor(value);
}

function rangeParams(url: URL, defaultSpan: number): { from: number; to: number } {
  const now = Date.now();
  const to = instantParam(url, 'to', now);
  const from = instantParam(url, 'from', to - defaultSpan);
  if (from >= to) throw new HttpError(400, 'from must be before to');
  if (to - from > MAX_RANGE_MS) throw new HttpError(400, 'range is limited to 400 days');
  return { from, to };
}

function filterParams(url: URL): AnalyticsFilters {
  const filters: AnalyticsFilters = {};
  for (const key of ANALYTICS_DIMENSIONS) {
    const value = url.searchParams.get(key);
    if (value !== null) filters[key] = value.slice(0, 256);
  }
  const failed = url.searchParams.get('failed');
  if (failed === 'true' || failed === 'false') filters.failed = failed === 'true';
  return filters;
}

const CSV_COLUMNS = [
  'time',
  'provider',
  'model',
  'alias',
  'account',
  'api_key',
  'client_ip',
  'client',
  'session_id',
  'endpoint',
  'latency_ms',
  'ttft_ms',
  'stream',
  'failed',
  'status_code',
  'input',
  'cache_read',
  'cache_write',
  'output',
  'reasoning',
  'total',
  'cost_usd',
] as const;

/** RFC 4180 cell; leading formula characters are neutralised for spreadsheet safety. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(row: RequestRow): string {
  return [
    new Date(row.ts).toISOString(),
    row.provider,
    row.model,
    row.alias,
    row.account ?? row.authIndex,
    row.apiKeyLabel,
    row.clientIp,
    row.client,
    row.sessionId,
    row.endpoint,
    row.latencyMs,
    row.ttftMs,
    row.stream,
    row.failed,
    row.statusCode,
    row.tokens.input,
    row.tokens.cacheRead,
    row.tokens.cacheWrite,
    row.tokens.output,
    row.tokens.reasoning,
    row.tokens.total,
    row.cost === null ? null : row.cost.toFixed(6),
  ]
    .map(csvCell)
    .join(',');
}

/** Server-sent events fan-out for the live dashboard. */
export class LiveHub {
  private readonly clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private readonly encoder = new TextEncoder();
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  get size() {
    return this.clients.size;
  }

  private send(controller: ReadableStreamDefaultController<Uint8Array>, text: string) {
    try {
      controller.enqueue(this.encoder.encode(text));
    } catch {
      this.clients.delete(controller);
    }
  }

  broadcast(event: string, data: unknown) {
    const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) this.send(client, text);
  }

  open(snapshot: LiveSnapshot, signal: AbortSignal): Response {
    let self: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        self = controller;
        this.clients.add(controller);
        this.send(controller, `retry: 3000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
        this.ensureHeartbeat();
      },
      cancel: () => {
        if (self) this.clients.delete(self);
      },
    });
    signal.addEventListener('abort', () => {
      if (self) {
        this.clients.delete(self);
        try {
          self.close();
        } catch {
          // already closed
        }
      }
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
        ...CORS,
      },
    });
  }

  private ensureHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) this.send(client, `: ping ${Date.now()}\n\n`);
    }, HEARTBEAT_MS);
  }

  close() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const client of this.clients) {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}

export function liveSnapshot(context: AppContext, zone: string, now = Date.now()): LiveSnapshot {
  const { store, prices } = context;
  const todayStart = startOfDay(now, zone);
  const accounts = store.accountNames();
  return {
    serverTime: now,
    todayStart,
    today: totalsOf(store.aggregate(whereClause(todayStart, now + 1), null), prices),
    seconds: liveSeconds(store, prices, now - LIVE_WINDOW_MS, now + 1),
    recent: store
      .requests(whereClause(now - DAY_MS, now + 1), null, 100)
      .map((row) => requestRow(row, prices, accounts)),
    feed: context.feedStatus(),
  };
}

export function createHandler(context: AppContext, hub: LiveHub) {
  const { config, store, prices, sampler } = context;
  const auth = new Authenticator(config.managementKey);
  const indexPath = config.staticDir ? join(config.staticDir, 'index.html') : null;
  const indexHtml = () => (indexPath && existsSync(indexPath) ? readFileSync(indexPath) : null);

  async function api(request: Request, url: URL): Promise<Response> {
    const path = url.pathname.slice(INSIGHTS_API_PREFIX.length);
    if (path === '/live/stream' && request.method === 'GET') {
      return hub.open(liveSnapshot(context, zoneParam(url)), request.signal);
    }
    if (path === '/live/snapshot' && request.method === 'GET') {
      return json(liveSnapshot(context, zoneParam(url)));
    }
    if (path === '/status' && request.method === 'GET') return json(context.feedStatus());
    if (path === '/analytics' && request.method === 'GET') {
      const bucket = (url.searchParams.get('bucket') ?? 'hour') as AnalyticsBucket;
      if (!BUCKETS.includes(bucket)) throw new HttpError(400, 'unknown bucket');
      const groupBy = (url.searchParams.get('groupBy') ?? 'model') as AnalyticsGroupBy;
      if (groupBy !== 'none' && !(ANALYTICS_DIMENSIONS as readonly string[]).includes(groupBy)) {
        throw new HttpError(400, 'unknown groupBy');
      }
      const { from, to } = rangeParams(url, DAY_MS);
      try {
        return json(
          buildAnalytics(store, prices, {
            from,
            to,
            bucket,
            groupBy,
            tz: zoneParam(url),
            filters: filterParams(url),
          })
        );
      } catch (error) {
        if (error instanceof RangeError) throw new HttpError(400, error.message);
        throw error;
      }
    }
    if (path === '/limits' && request.method === 'GET') {
      return json(buildLimits(store, prices, sampler.status, zoneParam(url)));
    }
    if (path === '/quota/refresh' && request.method === 'POST') {
      await sampler.run();
      return json(buildLimits(store, prices, sampler.status, zoneParam(url)));
    }
    if (path === '/requests' && request.method === 'GET') {
      const { from, to } = rangeParams(url, DAY_MS);
      const limit = Math.min(500, Math.max(1, Math.floor(Number(url.searchParams.get('limit') ?? 100)) || 100));
      const beforeTs = url.searchParams.get('beforeTs');
      const beforeId = url.searchParams.get('beforeId');
      const before =
        beforeTs !== null && beforeId !== null ? { ts: instantParam(url, 'beforeTs', 0), id: beforeId } : null;
      const accounts = store.accountNames();
      const rows = store
        .requests(whereClause(from, to, filterParams(url)), before, limit + 1)
        .map((row) => requestRow(row, prices, accounts));
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return json({ rows: page, next: rows.length > limit && last ? { ts: last.ts, id: last.id } : null });
    }
    if (path === '/export.csv' && request.method === 'GET') {
      const { from, to } = rangeParams(url, DAY_MS);
      const where = whereClause(from, to, filterParams(url));
      const accounts = store.accountNames();
      const encoder = new TextEncoder();
      let cursor: { ts: number; id: string } | null = null;
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`${CSV_COLUMNS.join(',')}\r\n`));
        },
        pull(controller) {
          const rows = store.requests(where, cursor, 5000);
          if (rows.length === 0 || sent >= 1_000_000) {
            controller.close();
            return;
          }
          sent += rows.length;
          const last = rows[rows.length - 1];
          cursor = { ts: last.ts, id: last.id };
          const lines = rows.map((row) => csvLine(requestRow(row, prices, accounts))).join('\r\n');
          controller.enqueue(encoder.encode(`${lines}\r\n`));
        },
      });
      const name = `usage-${new Date(from).toISOString().slice(0, 10)}-${new Date(to).toISOString().slice(0, 10)}.csv`;
      return new Response(body, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${name}"`,
          'Cache-Control': 'no-store',
          ...CORS,
        },
      });
    }
    throw new HttpError(404, 'not found');
  }

  async function proxy(request: Request, url: URL, ip: string): Promise<Response> {
    const target = new URL(url.pathname + url.search, config.cpaUrl);
    const headers = new Headers(request.headers);
    for (const name of [...HOP_BY_HOP, 'host']) headers.delete(name);
    const forwarded = request.headers.get('x-forwarded-for');
    headers.set('X-Forwarded-For', forwarded ? `${forwarded}, ${ip}` : ip);
    headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));
    headers.set('X-Forwarded-Host', url.host);
    // Keep upstream bodies byte-identical (no transparent decompression mismatch).
    headers.set('Accept-Encoding', 'identity');
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        body: hasBody ? request.body : undefined,
        redirect: 'manual',
        signal: request.signal,
        // @ts-expect-error Bun supports streaming request bodies with half duplex.
        duplex: 'half',
      });
    } catch (error) {
      return json({ error: `CLIProxyAPI is unreachable: ${String(error)}` }, 502);
    }
    const responseHeaders = new Headers(upstream.headers);
    for (const name of HOP_BY_HOP) responseHeaders.delete(name);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }

  return async function handle(request: Request, server: Server<unknown>): Promise<Response> {
    const url = new URL(request.url);
    const ip = server.requestIP(request)?.address ?? '';
    const local = isLoopback(ip);
    try {
      if (url.pathname.startsWith(`${INSIGHTS_API_PREFIX}/`)) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
        if (url.pathname === `${INSIGHTS_API_PREFIX}/health`) {
          return json({ service: INSIGHTS_SERVICE_ID, version: VERSION });
        }
        if (!config.allowRemote && !local) {
          throw new HttpError(403, 'remote access is disabled (set ALLOW_REMOTE=true)');
        }
        auth.check(request.headers.get('authorization'), ip);
        return await api(request, url);
      }
      if (
        request.method === 'GET' &&
        (url.pathname === '/' || url.pathname === '/management.html' || url.pathname === '/index.html')
      ) {
        const html = indexHtml();
        if (html) {
          return new Response(html, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-cache',
              'X-Content-Type-Options': 'nosniff',
              'Referrer-Policy': 'no-referrer',
            },
          });
        }
      }
      if (!config.allowRemote && !local) {
        throw new HttpError(403, 'remote access is disabled (set ALLOW_REMOTE=true)');
      }
      return await proxy(request, url, ip);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error('insights request failed', error);
      return json({ error: 'internal error' }, 500);
    }
  };
}
