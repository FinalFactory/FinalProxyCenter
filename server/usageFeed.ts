/**
 * Subscribes to CLIProxyAPI's real-time usage feed (RESP on the CPA port) and drains the
 * usage queue after every (re)subscribe. While a subscriber is connected, CPA publishes
 * records to subscribers instead of queueing them, so the drain only recovers the gap
 * between two connections (queue retention: redis-usage-queue-retention-seconds).
 */
import type { Socket } from 'bun';
import { bulkText, encodeCommand, RespParser, type RespValue } from './resp';
import { parseUsagePayload, type UsageRow } from './records';

export interface FeedOptions {
  cpaUrl: URL;
  managementKey: string;
  onRecord: (row: UsageRow) => void;
  onStatus: (status: FeedConnectionStatus) => void;
  log?: (message: string) => void;
}

export interface FeedConnectionStatus {
  connected: boolean;
  connectedSince: number | null;
  lastError: string | null;
}

const MAX_BACKOFF_MS = 30_000;
const DRAIN_BATCH = 500;
const DRAIN_LIMIT = 20_000;
const PING_INTERVAL_MS = 30_000;

type Phase = 'auth' | 'subscribe' | 'streaming';

export class UsageFeed {
  private socket: Socket<undefined> | null = null;
  private parser = new RespParser();
  private phase: Phase = 'auth';
  private stopped = false;
  /** True while the current attempt has not failed yet; makes fail() idempotent. */
  private attemptLive = false;
  private backoff = 1000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private status: FeedConnectionStatus = { connected: false, connectedSince: null, lastError: null };

  constructor(private readonly options: FeedOptions) {}

  start() {
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.socket?.end();
    this.socket = null;
  }

  private setStatus(patch: Partial<FeedConnectionStatus>) {
    this.status = { ...this.status, ...patch };
    this.options.onStatus(this.status);
  }

  private fail(message: string) {
    if (!this.attemptLive) return;
    this.attemptLive = false;
    this.options.log?.(`usage feed: ${message}`);
    this.setStatus({ connected: false, connectedSince: null, lastError: message });
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    const socket = this.socket;
    this.socket = null;
    socket?.end();
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.stopped || this.timer) return;
    const delay = this.backoff;
    this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delay);
  }

  private async connect() {
    if (this.stopped) return;
    const { cpaUrl } = this.options;
    const port = Number(cpaUrl.port) || (cpaUrl.protocol === 'https:' ? 443 : 80);
    this.parser = new RespParser();
    this.phase = 'auth';
    this.attemptLive = true;
    try {
      this.socket = await Bun.connect({
        hostname: cpaUrl.hostname.replace(/^\[|\]$/g, ''),
        port,
        tls: cpaUrl.protocol === 'https:',
        socket: {
          data: (_socket, chunk) => this.onData(chunk),
          close: () => {
            if (this.socket) this.fail('connection closed by CPA');
          },
          error: (_socket, error) => this.fail(error.message),
        },
      });
      this.socket.write(encodeCommand(['AUTH', this.options.managementKey]));
    } catch (error) {
      this.fail(`connect failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private onData(chunk: Uint8Array) {
    let values: RespValue[];
    try {
      values = this.parser.push(chunk);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
      return;
    }
    for (const value of values) this.onValue(value);
  }

  private onValue(value: RespValue) {
    if (value.kind === 'error') {
      // Wrong key, disabled management, home mode or an IP ban: retry slowly.
      this.backoff = MAX_BACKOFF_MS;
      this.fail(value.value);
      return;
    }
    if (this.phase === 'auth') {
      if (value.kind === 'simple' && value.value === 'OK') {
        this.phase = 'subscribe';
        this.socket?.write(encodeCommand(['SUBSCRIBE', 'usage']));
      }
      return;
    }
    if (value.kind !== 'array' || !value.value) return;
    const [kind, , payload] = value.value;
    const type = bulkText(kind)?.toLowerCase();
    if (type === 'subscribe') {
      this.phase = 'streaming';
      this.backoff = 1000;
      this.setStatus({ connected: true, connectedSince: Date.now(), lastError: null });
      this.ping = setInterval(() => this.socket?.write(encodeCommand(['PING'])), PING_INTERVAL_MS);
      void this.drainQueue();
      return;
    }
    if (type === 'message') {
      const text = bulkText(payload);
      const row = text ? parseUsagePayload(text) : null;
      if (row) this.options.onRecord(row);
    }
  }

  /** Recovers records queued while no subscriber was connected (destructive pop). */
  async drainQueue() {
    const url = new URL('/v8/management/observability/usage/queue', this.options.cpaUrl);
    url.searchParams.set('count', String(DRAIN_BATCH));
    let drained = 0;
    while (drained < DRAIN_LIMIT && !this.stopped) {
      let items: unknown;
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${this.options.managementKey}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          this.options.log?.(`usage queue drain: HTTP ${response.status}`);
          return;
        }
        items = await response.json();
      } catch (error) {
        this.options.log?.(`usage queue drain failed: ${String(error)}`);
        return;
      }
      if (!Array.isArray(items) || items.length === 0) return;
      for (const item of items) {
        const row =
          typeof item === 'string' ? parseUsagePayload(item) : parseUsagePayload(JSON.stringify(item));
        if (row) this.options.onRecord(row);
      }
      drained += items.length;
      if (items.length < DRAIN_BATCH) return;
    }
  }
}
