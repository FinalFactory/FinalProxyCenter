/**
 * Client for the FinalProxyCenter insights companion (/insights/api).
 *
 * The companion usually serves this SPA itself (same origin). When CPA serves the panel
 * instead, the companion is probed on the CPA origin; an explicit base can be stored too.
 */
import {
  INSIGHTS_API_PREFIX,
  INSIGHTS_SERVICE_ID,
  type AnalyticsResponse,
  type InsightsHealth,
  type LimitsResponse,
  type LiveEvent,
  type RequestsPage,
} from '@/features/insights/model/contracts';

export const INSIGHTS_BASE_STORAGE_KEY = 'finalproxycenter.insightsBase';
const PROBE_TIMEOUT_MS = 4000;

export class InsightsError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const trimBase = (value: string) => value.trim().replace(/\/+$/, '');

export function storedInsightsBase(): string | null {
  try {
    const value = localStorage.getItem(INSIGHTS_BASE_STORAGE_KEY);
    return value ? trimBase(value) : null;
  } catch {
    return null;
  }
}

export function storeInsightsBase(base: string | null): void {
  try {
    if (base) localStorage.setItem(INSIGHTS_BASE_STORAGE_KEY, trimBase(base));
    else localStorage.removeItem(INSIGHTS_BASE_STORAGE_KEY);
  } catch {
    // storage unavailable (private mode): discovery still works per session
  }
}

/** Ordered, de-duplicated candidate origins for the companion. */
export function insightsCandidates(apiBase: string, override: string | null): string[] {
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    if (!value) return;
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      const base = trimBase(`${url.origin}${url.pathname === '/' ? '' : url.pathname}`);
      if (!candidates.includes(base)) candidates.push(base);
    } catch {
      // ignore malformed values
    }
  };
  push(override);
  if (typeof window !== 'undefined') push(window.location.origin);
  try {
    push(apiBase ? new URL(apiBase).origin : null);
  } catch {
    // ignore
  }
  return candidates;
}

export async function probeInsights(base: string): Promise<InsightsHealth | null> {
  try {
    const response = await fetch(`${base}${INSIGHTS_API_PREFIX}/health`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<InsightsHealth>;
    return body?.service === INSIGHTS_SERVICE_ID ? (body as InsightsHealth) : null;
  } catch {
    return null;
  }
}

export async function discoverInsights(apiBase: string): Promise<string | null> {
  for (const base of insightsCandidates(apiBase, storedInsightsBase())) {
    if (await probeInsights(base)) return base;
  }
  return null;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function insightsUrl(base: string, path: string, query: Query = {}): string {
  const url = new URL(`${base}${INSIGHTS_API_PREFIX}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function request<T>(
  base: string,
  key: string,
  path: string,
  query: Query = {},
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(insightsUrl(base, path, query), {
    ...init,
    headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
    cache: 'no-store',
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // keep status text
    }
    throw new InsightsError(response.status, message);
  }
  return (await response.json()) as T;
}

export interface Connection {
  base: string;
  key: string;
}

export const insightsApi = {
  analytics: (c: Connection, query: Query, signal?: AbortSignal) =>
    request<AnalyticsResponse>(c.base, c.key, '/analytics', query, { signal }),
  requests: (c: Connection, query: Query, signal?: AbortSignal) =>
    request<RequestsPage>(c.base, c.key, '/requests', query, { signal }),
  limits: (c: Connection, tz: string, signal?: AbortSignal) =>
    request<LimitsResponse>(c.base, c.key, '/limits', { tz }, { signal }),
  refreshQuota: (c: Connection, tz: string) =>
    request<LimitsResponse>(c.base, c.key, '/quota/refresh', { tz }, { method: 'POST' }),

  /** Downloads the CSV through fetch so the key stays in a header, never in a URL. */
  async exportCsv(c: Connection, query: Query): Promise<void> {
    const response = await fetch(insightsUrl(c.base, '/export.csv', query), {
      headers: { Authorization: `Bearer ${c.key}` },
      cache: 'no-store',
    });
    if (!response.ok) throw new InsightsError(response.status, `HTTP ${response.status}`);
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') ?? '';
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'usage.csv';
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  },

  /**
   * Reads the live SSE stream with fetch (EventSource cannot send Authorization).
   * Resolves when the stream ends; rejects on HTTP or network errors.
   */
  async stream(
    c: Connection,
    tz: string,
    onEvent: (event: LiveEvent) => void,
    signal: AbortSignal
  ): Promise<void> {
    const response = await fetch(insightsUrl(c.base, '/live/stream', { tz }), {
      headers: { Authorization: `Bearer ${c.key}`, Accept: 'text/event-stream' },
      cache: 'no-store',
      signal,
    });
    if (!response.ok || !response.body) {
      throw new InsightsError(response.status, `HTTP ${response.status}`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = parseSseBlock(block);
        if (event) onEvent(event);
        boundary = buffer.indexOf('\n\n');
      }
    }
  },
};

export function parseSseBlock(block: string): LiveEvent | null {
  let type = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (data.length === 0) return null;
  try {
    const payload = JSON.parse(data.join('\n'));
    if (type === 'snapshot' || type === 'request' || type === 'status') {
      return { type, data: payload } as LiveEvent;
    }
  } catch {
    // ignore malformed events
  }
  return null;
}
