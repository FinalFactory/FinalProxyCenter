/**
 * Synthetic CLIProxyAPI traffic for the demo: a small team using three Claude Max 20x and two
 * Codex Pro subscriptions plus one API-key provider, with a working-hours rhythm. The busiest
 * Claude accounts run into their weekly limit while the three together last the week, which is
 * what the combined forecast on the Limits page shows.
 *
 * The simulation emits the same usage payloads CPA publishes on its `usage` channel and keeps a
 * ledger per subscription account, so the Claude and Codex usage payloads it answers for the
 * limit sampler always agree with the traffic. Everything is derived from a seeded random source:
 * the same seed and start time give the same history.
 */
import { DEFAULT_PRICES, costOf } from '@/features/insights/model/pricing';
import { tokens } from '@/features/insights/model/tokens';
import type { ClaudeUsagePayload, CodexUsagePayload } from '@/types';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const FIVE_HOURS_MS = 5 * HOUR_MS;

export type DemoProvider = 'claude' | 'codex' | 'openrouter';

export interface DemoAccount {
  authIndex: string;
  provider: DemoProvider;
  /** Account e-mail for OAuth accounts, a label for the API-key provider. */
  name: string;
  /** Plan as the companion stores it: `plan_max20` for Claude, the Codex plan type. */
  plan: string | null;
  /** Share of its provider's traffic. */
  weight: number;
  /** API-equivalent USD that fills the 5-hour and the weekly window. */
  budget5h: number;
  budgetWeek: number;
  /** Offset of the weekly reset from the Unix epoch (Thursday 00:00 UTC) within a week. */
  weeklyOffsetMs: number;
}

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  {
    authIndex: 'demo-claude-1',
    provider: 'claude',
    name: 'alex@example.com',
    plan: 'plan_max20',
    weight: 0.46,
    budget5h: 4.9,
    budgetWeek: 54,
    weeklyOffsetMs: 2 * HOUR_MS,
  },
  {
    authIndex: 'demo-claude-2',
    provider: 'claude',
    name: 'studio@example.com',
    plan: 'plan_max20',
    weight: 0.36,
    budget5h: 4.9,
    budgetWeek: 54,
    weeklyOffsetMs: 3 * DAY_MS + 19 * HOUR_MS,
  },
  {
    authIndex: 'demo-claude-3',
    provider: 'claude',
    name: 'review@example.com',
    plan: 'plan_max20',
    weight: 0.18,
    budget5h: 4.9,
    budgetWeek: 54,
    weeklyOffsetMs: 5 * DAY_MS + 12 * HOUR_MS,
  },
  {
    authIndex: 'demo-codex-1',
    provider: 'codex',
    name: 'sam@example.com',
    plan: 'pro',
    weight: 0.7,
    budget5h: 5,
    budgetWeek: 50,
    weeklyOffsetMs: 6 * DAY_MS + 7 * HOUR_MS,
  },
  {
    authIndex: 'demo-codex-2',
    provider: 'codex',
    name: 'ci@example.com',
    plan: 'pro',
    weight: 0.3,
    budget5h: 5,
    budgetWeek: 50,
    weeklyOffsetMs: 3 * DAY_MS + 20 * HOUR_MS,
  },
  {
    authIndex: 'demo-openrouter',
    provider: 'openrouter',
    name: 'openrouter',
    plan: null,
    weight: 1,
    budget5h: Infinity,
    budgetWeek: Infinity,
    weeklyOffsetMs: 0,
  },
];

interface DemoClient {
  /** Client API key as configured in CPA; the companion stores only a fingerprint and a mask. */
  apiKey: string;
  userAgent: string;
  ip: string;
  weight: number;
  /** Provider mix of this client. */
  providers: Partial<Record<DemoProvider, number>>;
}

const CLIENTS: readonly DemoClient[] = [
  {
    apiKey: 'demo-laptop-alex-7f3k',
    userAgent: 'claude-cli/2.4.1 (external, cli)',
    ip: '192.168.10.21',
    weight: 0.36,
    providers: { claude: 0.9, openrouter: 0.1 },
  },
  {
    apiKey: 'demo-laptop-sam-q82m',
    userAgent: 'codex_cli_rs/0.98.0',
    ip: '192.168.10.34',
    weight: 0.3,
    providers: { codex: 0.85, claude: 0.15 },
  },
  {
    apiKey: 'demo-workstation-jo-c4n1',
    userAgent: 'opencode/1.3.2',
    ip: '192.168.10.47',
    weight: 0.2,
    providers: { claude: 0.55, codex: 0.3, openrouter: 0.15 },
  },
  {
    apiKey: 'demo-ci-runner-x9t2',
    userAgent: 'github-actions/review-bot 1.8',
    ip: '10.20.0.12',
    weight: 0.14,
    providers: { codex: 0.6, claude: 0.4 },
  },
];

interface ModelProfile {
  model: string;
  weight: number;
  /** Uncached prompt tokens, cached prompt tokens, output tokens (log-uniform ranges). */
  input: [number, number];
  cacheRead: [number, number];
  output: [number, number];
  /** Share of output spent reasoning. */
  reasoning: number;
  ttftMs: [number, number];
  tokensPerSecond: number;
  reasoningEffort?: string[];
}

const MODELS: Record<DemoProvider, readonly ModelProfile[]> = {
  claude: [
    {
      model: 'claude-sonnet-5-5',
      weight: 0.55,
      input: [800, 9_000],
      cacheRead: [12_000, 160_000],
      output: [250, 4_500],
      reasoning: 0.25,
      ttftMs: [550, 1_700],
      tokensPerSecond: 85,
    },
    {
      model: 'claude-opus-5-5',
      weight: 0.27,
      input: [1_200, 12_000],
      cacheRead: [20_000, 190_000],
      output: [400, 6_000],
      reasoning: 0.35,
      ttftMs: [900, 2_600],
      tokensPerSecond: 55,
    },
    {
      model: 'claude-haiku-5-5',
      weight: 0.18,
      input: [300, 4_000],
      cacheRead: [2_000, 40_000],
      output: [80, 1_200],
      reasoning: 0,
      ttftMs: [220, 650],
      tokensPerSecond: 160,
    },
  ],
  codex: [
    {
      model: 'gpt-6.1-sol',
      weight: 0.6,
      input: [1_000, 14_000],
      cacheRead: [8_000, 120_000],
      output: [300, 7_000],
      reasoning: 0.55,
      ttftMs: [1_200, 4_500],
      tokensPerSecond: 70,
      reasoningEffort: ['medium', 'medium', 'high', 'xhigh'],
    },
    {
      model: 'gpt-5.6-terra',
      weight: 0.25,
      input: [600, 8_000],
      cacheRead: [4_000, 60_000],
      output: [200, 3_500],
      reasoning: 0.4,
      ttftMs: [700, 2_400],
      tokensPerSecond: 95,
      reasoningEffort: ['low', 'medium'],
    },
    {
      model: 'gpt-6-luna',
      weight: 0.15,
      input: [200, 3_000],
      cacheRead: [0, 20_000],
      output: [60, 900],
      reasoning: 0.2,
      ttftMs: [250, 800],
      tokensPerSecond: 180,
      reasoningEffort: ['minimal', 'low'],
    },
  ],
  openrouter: [
    {
      model: 'gpt-6-luna',
      weight: 0.7,
      input: [300, 5_000],
      cacheRead: [0, 10_000],
      output: [100, 1_500],
      reasoning: 0.1,
      ttftMs: [300, 900],
      tokensPerSecond: 170,
    },
    {
      model: 'claude-haiku-5-5',
      weight: 0.3,
      input: [300, 5_000],
      cacheRead: [0, 15_000],
      output: [100, 1_400],
      reasoning: 0,
      ttftMs: [250, 700],
      tokensPerSecond: 150,
    },
  ],
};

const ENDPOINTS: Record<DemoProvider, string> = {
  claude: '/v1/messages',
  codex: '/v1/responses',
  openrouter: '/v1/chat/completions',
};

const FAILURES = [
  {
    status: 529,
    body: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  },
  {
    status: 500,
    body: '{"error":{"message":"upstream returned an internal error","type":"server_error"}}',
  },
  { status: 502, body: 'upstream connection reset by peer' },
  {
    status: 400,
    body: '{"error":{"message":"prompt is too long: 212480 tokens > 200000 maximum"}}',
  },
];

const LIMIT_FAILURE = {
  status: 429,
  body: '{"type":"error","error":{"type":"rate_limit_error","message":"usage limit reached for this account"}}',
};

/** Relative request rate by local hour (1 = a busy working hour). */
const HOURLY = [
  0.03, 0.02, 0.02, 0.02, 0.02, 0.04, 0.08, 0.22, 0.62, 0.95, 1, 0.92, 0.55, 0.8, 1, 0.97, 0.9,
  0.72, 0.45, 0.32, 0.28, 0.22, 0.12, 0.06,
];
/** Requests per minute at a weight of 1. */
const PEAK_RATE = 2.4;

/** mulberry32: small, fast, seedable. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function hashString(value: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < value.length; i += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16_777_619);
  }
  return hash >>> 0;
}

/** A stable UUID-shaped id, like the session ids CPA normalizes client sessions to. */
function demoUuid(seed: string): string {
  const hex = [0, 1, 2, 3]
    .map((part) => hashString(`${seed}#${part}`).toString(16).padStart(8, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Busier days and quieter days, stable per calendar day. */
function dayFactor(ts: number): number {
  const date = new Date(ts);
  const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  return 0.75 + seededRandom(hashString(key))() * 0.5;
}

/** Expected requests per minute at a local time (working-hours rhythm, quiet weekends). */
export function requestRate(ts: number): number {
  const date = new Date(ts);
  const weekday = date.getDay();
  const weekend = weekday === 0 || weekday === 6 ? 0.22 : 1;
  const hour = date.getHours();
  const next = HOURLY[(hour + 1) % 24];
  const fraction = date.getMinutes() / 60;
  const hourly = HOURLY[hour] * (1 - fraction) + next * fraction;
  return PEAK_RATE * hourly * weekend * dayFactor(ts);
}

interface LedgerEntry {
  ts: number;
  value: number;
}

interface AccountState {
  entries: LedgerEntry[];
  /** Start of the current 5-hour window; it opens with the first request after the last one ended. */
  windowStart: number | null;
}

/** A CPA usage-queue record (the JSON CPA publishes on the `usage` channel). */
export type UsagePayload = Record<string, unknown>;

export class DemoSimulation {
  private readonly random: () => number;
  private readonly states = new Map<string, AccountState>();
  private sequence = 0;

  constructor(seed = 20_261_130) {
    this.random = seededRandom(seed);
    for (const account of DEMO_ACCOUNTS) {
      this.states.set(account.authIndex, { entries: [], windowStart: null });
    }
  }

  private between(min: number, max: number): number {
    return min + (max - min) * this.random();
  }

  /** Log-uniform: most values small, a long tail of large ones (like real prompts). */
  private logBetween([min, max]: [number, number]): number {
    if (max <= 0) return 0;
    const low = Math.max(1, min);
    return Math.round(Math.exp(this.between(Math.log(low), Math.log(max))));
  }

  private pick<T extends { weight: number }>(items: readonly T[]): T {
    const total = items.reduce((sum, item) => sum + item.weight, 0);
    let roll = this.random() * total;
    for (const item of items) {
      roll -= item.weight;
      if (roll <= 0) return item;
    }
    return items[items.length - 1];
  }

  private poisson(mean: number): number {
    // Knuth; means here stay small (a few requests per step).
    const limit = Math.exp(-mean);
    let count = 0;
    let product = this.random();
    while (product > limit) {
      count += 1;
      product *= this.random();
    }
    return count;
  }

  private id(): string {
    this.sequence += 1;
    const part = () =>
      Math.floor(this.random() * 0x1_0000_0000)
        .toString(16)
        .padStart(8, '0');
    return `${part()}-${part().slice(0, 4)}-4${part().slice(0, 3)}-${part().slice(0, 4)}-${part()}${part().slice(0, 4)}`;
  }

  private state(authIndex: string): AccountState {
    const state = this.states.get(authIndex);
    if (!state) throw new Error(`unknown demo account ${authIndex}`);
    return state;
  }

  private fiveHourStart(account: DemoAccount, now: number): number | null {
    const { windowStart } = this.state(account.authIndex);
    return windowStart !== null && now < windowStart + FIVE_HOURS_MS ? windowStart : null;
  }

  private weekStart(account: DemoAccount, now: number): number {
    return Math.floor((now - account.weeklyOffsetMs) / WEEK_MS) * WEEK_MS + account.weeklyOffsetMs;
  }

  private spent(account: DemoAccount, from: number, to: number): number {
    let sum = 0;
    for (const entry of this.state(account.authIndex).entries) {
      if (entry.ts >= from && entry.ts <= to) sum += entry.value;
    }
    return sum;
  }

  /** Used share (0-100) of the 5-hour and weekly window at `now`. */
  usage(account: DemoAccount, now: number): { fiveHour: number; week: number } {
    const start = this.fiveHourStart(account, now);
    const fiveHour =
      start === null ? 0 : (this.spent(account, start, now) / account.budget5h) * 100;
    const week =
      (this.spent(account, this.weekStart(account, now), now) / account.budgetWeek) * 100;
    return { fiveHour: Math.min(100, fiveHour), week: Math.min(100, week) };
  }

  private exhausted(account: DemoAccount, now: number): boolean {
    const { fiveHour, week } = this.usage(account, now);
    return fiveHour >= 100 || week >= 100;
  }

  private record(account: DemoAccount, ts: number, value: number) {
    const state = this.state(account.authIndex);
    if (this.fiveHourStart(account, ts) === null) state.windowStart = ts;
    state.entries.push({ ts, value });
    // Nothing older than the longest window is ever read again.
    const horizon = ts - WEEK_MS - DAY_MS;
    if (state.entries.length > 0 && state.entries[0].ts < horizon) {
      state.entries = state.entries.filter((entry) => entry.ts >= horizon);
    }
  }

  /** One request at `ts`, routed like CPA: the next account of the provider that has room left. */
  request(ts: number): UsagePayload {
    const client = this.pick(CLIENTS);
    const provider = this.pick(
      Object.entries(client.providers).map(([name, weight]) => ({
        name: name as DemoProvider,
        weight: weight ?? 0,
      }))
    ).name;
    const candidates = DEMO_ACCOUNTS.filter((account) => account.provider === provider);
    const preferred = this.pick(candidates);
    const account =
      [preferred, ...candidates.filter((candidate) => candidate !== preferred)].find(
        (candidate) => !this.exhausted(candidate, ts)
      ) ?? null;
    const routed = account ?? preferred;
    const profile = this.pick(MODELS[provider]);

    const output = this.logBetween(profile.output);
    const counts = tokens({
      input: this.logBetween(profile.input),
      cacheRead: this.random() < 0.85 ? this.logBetween(profile.cacheRead) : 0,
      cacheWrite: this.random() < 0.3 ? this.logBetween([500, 14_000]) : 0,
      output,
      reasoning: Math.round(output * profile.reasoning * this.between(0.5, 1.2)),
    });
    const ttft = Math.round(this.between(...profile.ttftMs));
    const latency =
      ttft + Math.round((output / profile.tokensPerSecond) * 1000 * this.between(0.8, 1.3));

    let failure: { status: number; body: string } | null = null;
    if (!account) failure = LIMIT_FAILURE;
    else if (this.random() < 0.022) failure = FAILURES[Math.floor(this.random() * FAILURES.length)];

    if (!failure && routed.provider !== 'openrouter') {
      this.record(routed, ts, costOf(DEFAULT_PRICES, profile.model, counts) ?? 0);
    }
    const sessionSlot = Math.floor(ts / (40 * MINUTE_MS));
    const stream = this.random() < 0.85;
    const effort = profile.reasoningEffort
      ? profile.reasoningEffort[Math.floor(this.random() * profile.reasoningEffort.length)]
      : null;

    return {
      execution_id: this.id(),
      timestamp: new Date(ts).toISOString(),
      provider: routed.provider,
      executor_type: routed.provider === 'openrouter' ? 'openai-compatibility' : routed.provider,
      model: profile.model,
      alias: profile.model,
      auth_index: routed.authIndex,
      auth_type: routed.provider === 'openrouter' ? 'apikey' : 'oauth',
      // CPA reports the account for OAuth credentials and the provider key for API keys.
      source: routed.provider === 'openrouter' ? 'sk-or-v1-demo0000000000000000' : routed.name,
      api_key: client.apiKey,
      client_ip: client.ip,
      user_agent: client.userAgent,
      endpoint: ENDPOINTS[provider],
      session_id: demoUuid(`${client.apiKey}:${sessionSlot}`),
      latency_ms: failure ? Math.round(this.between(80, 900)) : latency,
      ttft_ms: failure ? 0 : ttft,
      stream,
      failed: failure !== null,
      ...(failure ? { fail: { status_code: failure.status, body: failure.body } } : {}),
      ...(effort ? { reasoning_effort: effort } : {}),
      token_breakdown: failure
        ? { schema_version: 2, input: {}, output: {}, total_tokens: 0 }
        : {
            schema_version: 2,
            input: {
              uncached_tokens: counts.input,
              cache_read_tokens: counts.cacheRead,
              cache_write_tokens: counts.cacheWrite,
            },
            output: { total_tokens: counts.output, reasoning_tokens: counts.reasoning },
            total_tokens: counts.total,
          },
    };
  }

  /** All requests in [from, to), in time order. `rateFactor` scales the working-hours rhythm. */
  step(from: number, to: number, rateFactor = 1): UsagePayload[] {
    const payloads: UsagePayload[] = [];
    const span = to - from;
    if (span <= 0) return payloads;
    const mean = requestRate(from + span / 2) * rateFactor * (span / MINUTE_MS);
    const count = this.poisson(mean);
    const times = Array.from({ length: count }, () => from + Math.floor(this.random() * span)).sort(
      (a, b) => a - b
    );
    for (const ts of times) payloads.push(this.request(ts));
    return payloads;
  }

  /** What Anthropic's OAuth usage endpoint would report for a Claude account at `now`. */
  claudeUsage(account: DemoAccount, now: number): ClaudeUsagePayload {
    const { fiveHour, week } = this.usage(account, now);
    const start = this.fiveHourStart(account, now);
    return {
      five_hour: {
        utilization: Math.round(fiveHour),
        resets_at: start === null ? null : new Date(start + FIVE_HOURS_MS).toISOString(),
      },
      seven_day: {
        utilization: Math.round(week),
        resets_at: new Date(this.weekStart(account, now) + WEEK_MS).toISOString(),
      },
    };
  }

  /** What ChatGPT's usage endpoint would report for a Codex account at `now`. */
  codexUsage(account: DemoAccount, now: number): CodexUsagePayload {
    const { fiveHour, week } = this.usage(account, now);
    const start = this.fiveHourStart(account, now) ?? now;
    return {
      plan_type: account.plan ?? undefined,
      rate_limit: {
        allowed: fiveHour < 100 && week < 100,
        limit_reached: fiveHour >= 100 || week >= 100,
        primary_window: {
          used_percent: Math.round(fiveHour),
          limit_window_seconds: FIVE_HOURS_MS / 1000,
          reset_at: Math.floor((start + FIVE_HOURS_MS) / 1000),
        },
        secondary_window: {
          used_percent: Math.round(week),
          limit_window_seconds: WEEK_MS / 1000,
          reset_at: Math.floor((this.weekStart(account, now) + WEEK_MS) / 1000),
        },
      },
    };
  }
}
