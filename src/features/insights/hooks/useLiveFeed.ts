import { useEffect, useRef, useState } from 'react';
import { insightsApi, InsightsError, type Connection } from '@/services/api/insights';
import { nextDayStart } from '../model/calendar';
import type {
  FeedStatus,
  LiveEvent,
  LiveSecond,
  RequestRow,
  UsageTotals,
} from '../model/contracts';

export const LIVE_RECENT_LIMIT = 200;
const FLUSH_MS = 250;

export type StreamState = 'connecting' | 'open' | 'retrying' | 'unauthorized';

export interface LiveState {
  stream: StreamState;
  /** serverTime - Date.now() at the last snapshot, to align the rolling chart. */
  skewMs: number;
  todayStart: number;
  today: UsageTotals | null;
  /** Per-second traffic keyed by second start (ms). */
  seconds: Map<number, LiveSecond>;
  recent: RequestRow[];
  feed: FeedStatus | null;
  /** Ids that arrived after the snapshot (for the arrival highlight). */
  fresh: Set<string>;
}

const initialState: LiveState = {
  stream: 'connecting',
  skewMs: 0,
  todayStart: 0,
  today: null,
  seconds: new Map(),
  recent: [],
  feed: null,
  fresh: new Set(),
};

export function applyEvents(state: LiveState, events: LiveEvent[], now: number): LiveState {
  let next = state;
  /** Second buckets owned by this call (cloned once, never shared with a previous state). */
  let owned: Map<number, LiveSecond> | null = null;
  for (const event of events) {
    if (event.type === 'snapshot') {
      const snapshot = event.data;
      next = {
        stream: 'open',
        skewMs: snapshot.serverTime - now,
        todayStart: snapshot.todayStart,
        today: snapshot.today,
        seconds: new Map(snapshot.seconds.map((second) => [second[0], [...second] as LiveSecond])),
        recent: snapshot.recent.slice(0, LIVE_RECENT_LIMIT),
        feed: snapshot.feed,
        fresh: new Set(),
      };
      owned = next.seconds;
    } else if (event.type === 'status') {
      next = { ...next, feed: event.data };
    } else {
      const row = event.data;
      if (next.recent.some((existing) => existing.id === row.id)) continue;
      if (owned !== next.seconds) owned = new Map(next.seconds);
      const seconds: Map<number, LiveSecond> = owned;
      const start = Math.floor(row.ts / 1000) * 1000;
      const existing = seconds.get(start);
      const second: LiveSecond = existing ? [...existing] : [start, 0, 0, 0, 0, 0];
      second[1] += 1;
      second[2] += row.failed ? 1 : 0;
      second[3] += row.tokens.total;
      second[4] += row.tokens.output;
      second[5] += row.cost ?? 0;
      seconds.set(start, second);
      const today =
        next.today && row.ts >= next.todayStart
          ? {
              ...next.today,
              requests: next.today.requests + 1,
              failed: next.today.failed + (row.failed ? 1 : 0),
              input: next.today.input + row.tokens.input,
              cacheRead: next.today.cacheRead + row.tokens.cacheRead,
              cacheWrite: next.today.cacheWrite + row.tokens.cacheWrite,
              output: next.today.output + row.tokens.output,
              reasoning: next.today.reasoning + row.tokens.reasoning,
              total: next.today.total + row.tokens.total,
              cost: next.today.cost + (row.cost ?? 0),
              unpricedTokens: next.today.unpricedTokens + (row.cost === null ? row.tokens.total : 0),
            }
          : next.today;
      const recent = [row, ...next.recent]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, LIVE_RECENT_LIMIT);
      const fresh = new Set(next.fresh);
      fresh.add(row.id);
      next = { ...next, seconds, today, recent, fresh };
    }
  }
  // Keep 16 minutes of seconds for the rolling chart.
  const cutoff = now + next.skewMs - 16 * 60_000;
  if ([...next.seconds.keys()].some((start) => start < cutoff)) {
    const seconds = new Map([...next.seconds].filter(([start]) => start >= cutoff));
    next = { ...next, seconds };
  }
  if (next.fresh.size > LIVE_RECENT_LIMIT) {
    const ids = new Set(next.recent.map((row) => row.id));
    next = { ...next, fresh: new Set([...next.fresh].filter((id) => ids.has(id))) };
  }
  return next;
}

/** Subscribes to the companion's SSE stream with reconnect and local-day rollover. */
export function useLiveFeed(connection: Connection | null, zone: string) {
  const [state, setState] = useState<LiveState>(initialState);
  const pending = useRef<LiveEvent[]>([]);

  useEffect(() => {
    if (!connection) return;
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let backoff = 1000;
    let session: AbortController | null = null;
    let rolloverAt = Number.POSITIVE_INFINITY;

    const flush = setInterval(() => {
      if (pending.current.length === 0) return;
      const events = pending.current;
      pending.current = [];
      setState((current) => applyEvents(current, events, Date.now()));
    }, FLUSH_MS);

    const connect = () => {
      if (controller.signal.aborted) return;
      session = new AbortController();
      const abort = () => session?.abort();
      controller.signal.addEventListener('abort', abort, { once: true });
      setState((current) => ({ ...current, stream: current.today ? 'retrying' : 'connecting' }));
      insightsApi
        .stream(
          connection,
          zone,
          (event) => {
            if (event.type === 'snapshot') {
              backoff = 1000;
              rolloverAt = nextDayStart(event.data.todayStart, zone);
              pending.current = [];
            }
            pending.current.push(event);
          },
          session.signal
        )
        .then(() => schedule())
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof InsightsError && (error.status === 401 || error.status === 403)) {
            setState((current) => ({ ...current, stream: 'unauthorized' }));
            return;
          }
          schedule();
        });
    };

    const schedule = () => {
      if (controller.signal.aborted) return;
      setState((current) => ({ ...current, stream: 'retrying' }));
      retryTimer = setTimeout(connect, backoff);
      backoff = Math.min(15_000, backoff * 2);
    };

    // A new local day needs a fresh "today" snapshot.
    const rollover = setInterval(() => {
      if (Date.now() >= rolloverAt) {
        rolloverAt = Number.POSITIVE_INFINITY;
        session?.abort();
      }
    }, 5_000);

    connect();
    return () => {
      controller.abort();
      clearInterval(flush);
      clearInterval(rollover);
      if (retryTimer) clearTimeout(retryTimer);
      pending.current = [];
      setState(initialState);
    };
  }, [connection, zone]);

  return state;
}
