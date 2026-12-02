/**
 * A stand-in for CLIProxyAPI that is just real enough for the demo: one port that speaks RESP
 * (AUTH, SUBSCRIBE usage, PING) and the management HTTP API the panel and the companion use
 * (config, credentials, usage queue, api-call for the Claude and Codex usage endpoints).
 * Response shapes follow CLIProxyAPI 8.0.77. Everything else answers 404 with a demo notice.
 */
import type { Socket } from 'bun';
import { CLAUDE_PROFILE_URL, CLAUDE_USAGE_URL, CODEX_USAGE_URL } from '@/utils/quota/constants';
import { bulkText, encodeCommand, RespParser } from '../../server/resp';
import {
  DEMO_ACCOUNTS,
  type DemoAccount,
  type DemoSimulation,
  type UsagePayload,
} from './simulation';

export interface FakeCpaOptions {
  hostname: string;
  port: number;
  managementKey: string;
  simulation: DemoSimulation;
  log?: (message: string) => void;
}

export interface FakeCpa {
  /** Delivers a usage record to subscribers, or queues it while none is connected (like CPA). */
  publish(payload: UsagePayload): void;
  /** The port actually bound (useful with `port: 0`). */
  readonly port: number;
  stop(): void;
}

const MANAGEMENT = '/v8/management';
const QUEUE_LIMIT = 5_000;
const VERSION_HEADERS = {
  'X-CPA-VERSION': '8.0.77-demo',
  'X-CPA-COMMIT': 'demo',
  'X-CPA-BUILD-DATE': '2026-11-17T00:00:00Z',
  'X-CPA-SUPPORT-PLUGIN': '0',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...VERSION_HEADERS },
  });
}

function demoConfig(port: number) {
  return {
    'config-version': 8,
    server: { host: '127.0.0.1', port },
    management: { 'allow-remote': false, 'disable-control-panel': true, 'secret-key': '(hashed)' },
    access: {
      'api-keys': [
        'demo-laptop-alex-7f3k',
        'demo-laptop-sam-q82m',
        'demo-workstation-jo-c4n1',
        'demo-ci-runner-x9t2',
      ],
    },
    oauth: { 'auth-dir': '~/.cli-proxy-api' },
    observability: {
      usage: { 'usage-statistics-enabled': true, 'redis-usage-queue-retention-seconds': 600 },
    },
  };
}

function demoConfigYaml(port: number): string {
  return [
    '# FinalProxyCenter demo: this CLIProxyAPI is simulated.',
    'config-version: 8',
    'server:',
    '  host: "127.0.0.1"',
    `  port: ${port}`,
    'management:',
    '  allow-remote: false',
    '  disable-control-panel: true',
    'access:',
    '  api-keys:',
    '    - "demo-laptop-alex-7f3k"',
    '    - "demo-laptop-sam-q82m"',
    '    - "demo-workstation-jo-c4n1"',
    '    - "demo-ci-runner-x9t2"',
    'observability:',
    '  usage:',
    '    usage-statistics-enabled: true',
    '    redis-usage-queue-retention-seconds: 600',
    '',
  ].join('\n');
}

function credential(account: DemoAccount, now: number) {
  const created = new Date(now - 40 * 24 * 3_600_000).toISOString();
  const name = `${account.provider}-${account.name}.json`;
  return {
    auth_index: account.authIndex,
    id: name,
    name,
    provider: account.provider,
    type: account.provider,
    account: account.name,
    account_type: 'oauth',
    email: account.name,
    label: account.name,
    plan_type: account.plan,
    disabled: false,
    status: 'active',
    status_message: '',
    unavailable: false,
    quota_blocked: false,
    requires_sign_in: false,
    runtime_only: false,
    source: 'file',
    cooldowns: [],
    success: 0,
    failed: 0,
    recent_requests: [],
    created_at: created,
    modtime: created,
    updated_at: new Date(now).toISOString(),
    access_token_expires_at: new Date(now + 6 * 3_600_000).toISOString(),
  };
}

/** The profile fields the quota page reads the Claude plan from. */
function claudeProfile(account: DemoAccount) {
  const maxTier =
    account.plan === 'plan_max20'
      ? 'default_claude_max_20x'
      : account.plan === 'plan_max5'
        ? 'default_claude_max_5x'
        : null;
  return {
    account: { has_claude_max: maxTier !== null, has_claude_pro: account.plan === 'plan_pro' },
    organization: { rate_limit_tier: maxTier ?? 'default_claude_ai' },
  };
}

function apiCall(body: unknown, simulation: DemoSimulation): Response {
  // The panel sends `authIndex`; CPA also accepts `auth_index`.
  const request = (body ?? {}) as { authIndex?: unknown; auth_index?: unknown; url?: unknown };
  const authIndex = request.authIndex ?? request.auth_index;
  const account = DEMO_ACCOUNTS.find((candidate) => candidate.authIndex === authIndex);
  const url = typeof request.url === 'string' ? request.url : '';
  const now = Date.now();
  let payload: unknown = null;
  if (account?.provider === 'claude' && url === CLAUDE_USAGE_URL) {
    payload = simulation.claudeUsage(account, now);
  } else if (account?.provider === 'claude' && url === CLAUDE_PROFILE_URL) {
    payload = claudeProfile(account);
  } else if (account?.provider === 'codex' && url === CODEX_USAGE_URL) {
    payload = simulation.codexUsage(account, now);
  }
  if (payload === null) {
    return json({ status_code: 404, header: {}, body: '{"error":"not available in the demo"}' });
  }
  return json({
    status_code: 200,
    header: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(payload),
  });
}

export function startFakeCpa(options: FakeCpaOptions): FakeCpa {
  const { simulation, managementKey } = options;
  const queue: string[] = [];
  const subscribers = new Set<Socket<ConnectionState>>();

  const http = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/v1/models') {
        return json({ object: 'list', data: [] });
      }
      if (!url.pathname.startsWith(MANAGEMENT)) {
        return json({ error: 'not available in the demo' }, 404);
      }
      if (request.headers.get('authorization') !== `Bearer ${managementKey}`) {
        return json({ error: 'invalid management key' }, 401);
      }
      const path = url.pathname.slice(MANAGEMENT.length);
      if (request.method === 'GET' && path === '/config') return json(demoConfig(options.port));
      if (request.method === 'GET' && path === '/config.yaml') {
        return new Response(demoConfigYaml(options.port), {
          headers: { 'Content-Type': 'application/yaml; charset=utf-8', ...VERSION_HEADERS },
        });
      }
      if (request.method === 'GET' && path === '/credentials') {
        const now = Date.now();
        return json({
          files: DEMO_ACCOUNTS.filter((account) => account.provider !== 'openrouter').map(
            (account) => credential(account, now)
          ),
        });
      }
      if (request.method === 'GET' && path === '/observability/usage/queue') {
        const count = Math.min(Number(url.searchParams.get('count')) || 100, 1_000);
        return json(queue.splice(0, count));
      }
      if (request.method === 'GET' && path === '/observability/usage/api-keys') return json({});
      if (request.method === 'GET' && path === '/plugins') {
        return json({ plugins_enabled: false, plugins_dir: 'plugins', plugins: [] });
      }
      if (request.method === 'POST' && path === '/requests/api-call') {
        return apiCall(await request.json().catch(() => null), simulation);
      }
      return json({ error: 'not available in the demo' }, 404);
    },
  });

  // CPA serves HTTP and RESP on one port; a RESP client's first byte is '*' (an array).
  interface ConnectionState {
    mode: 'pending' | 'resp' | 'http';
    parser: RespParser;
    authed: boolean;
    upstream: Socket<Backlog> | null;
    pending: Uint8Array[];
    backlog: Uint8Array[];
  }
  interface Backlog {
    backlog: Uint8Array[];
  }

  const encoder = new TextEncoder();
  /** socket.write may take only part of the data; keep the rest until the socket drains. */
  const send = (socket: Socket<Backlog>, data: Uint8Array | string) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    if (socket.data.backlog.length > 0) {
      socket.data.backlog.push(bytes);
      return;
    }
    const written = socket.write(bytes);
    if (written < bytes.length) socket.data.backlog.push(bytes.subarray(Math.max(0, written)));
  };
  const flush = (socket: Socket<Backlog>) => {
    const { backlog } = socket.data;
    while (backlog.length > 0) {
      const next = backlog[0];
      const written = socket.write(next);
      if (written < next.length) {
        backlog[0] = next.subarray(Math.max(0, written));
        return;
      }
      backlog.shift();
    }
  };

  const onResp = (socket: Socket<ConnectionState>, chunk: Uint8Array) => {
    const state = socket.data;
    for (const value of state.parser.push(chunk)) {
      if (value.kind !== 'array' || !value.value) continue;
      const [command, argument] = value.value.map((part) => bulkText(part) ?? '');
      switch (command.toUpperCase()) {
        case 'AUTH':
          state.authed = argument === managementKey;
          send(socket, state.authed ? '+OK\r\n' : '-ERR invalid management key\r\n');
          break;
        case 'SUBSCRIBE':
          if (!state.authed) {
            send(socket, '-NOAUTH Authentication required.\r\n');
            break;
          }
          subscribers.add(socket);
          send(socket, '*3\r\n$9\r\nsubscribe\r\n$5\r\nusage\r\n:1\r\n');
          break;
        case 'PING':
          send(socket, '+PONG\r\n');
          break;
        default:
          send(socket, `-ERR unknown command '${command}'\r\n`);
      }
    }
  };

  const proxyToHttp = (socket: Socket<ConnectionState>) => {
    const state = socket.data;
    void Bun.connect<Backlog>({
      hostname: '127.0.0.1',
      port: http.port as number,
      data: { backlog: [] },
      socket: {
        data: (_upstream, reply) => send(socket, reply),
        drain: (upstream) => flush(upstream),
        close: () => {
          socket.end();
        },
        error: () => {
          socket.end();
        },
      },
    }).then(
      (upstream) => {
        state.upstream = upstream;
        for (const part of state.pending) send(upstream, part);
        state.pending = [];
      },
      () => socket.end()
    );
  };

  const tcp = Bun.listen<ConnectionState>({
    hostname: options.hostname,
    port: options.port,
    socket: {
      open(socket) {
        socket.data = {
          mode: 'pending',
          parser: new RespParser(),
          authed: false,
          upstream: null,
          pending: [],
          backlog: [],
        };
      },
      data(socket, chunk) {
        const state = socket.data;
        if (state.mode === 'pending') {
          state.mode = chunk[0] === 0x2a ? 'resp' : 'http';
          if (state.mode === 'http') {
            state.pending.push(chunk);
            proxyToHttp(socket);
            return;
          }
        }
        if (state.mode === 'resp') {
          try {
            onResp(socket, chunk);
          } catch {
            socket.end();
          }
        } else if (state.upstream) {
          send(state.upstream, chunk);
        } else {
          state.pending.push(chunk);
        }
      },
      drain(socket) {
        flush(socket);
      },
      close(socket) {
        subscribers.delete(socket);
        socket.data.upstream?.end();
      },
      error(socket) {
        subscribers.delete(socket);
      },
    },
  });

  options.log?.(`simulated CLIProxyAPI on http://${options.hostname}:${tcp.port}`);

  return {
    port: tcp.port,
    publish(payload) {
      const text = JSON.stringify(payload);
      if (subscribers.size === 0) {
        queue.push(text);
        if (queue.length > QUEUE_LIMIT) queue.splice(0, queue.length - QUEUE_LIMIT);
        return;
      }
      const message = encodeCommand(['message', 'usage', text]);
      for (const subscriber of subscribers) send(subscriber, message);
    },
    stop() {
      tcp.stop(true);
      void http.stop(true);
    },
  };
}
