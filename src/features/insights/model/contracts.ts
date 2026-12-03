/**
 * Wire contracts of the insights companion API (`/insights/api/*`), shared by the Bun server
 * and the SPA. All instants are epoch milliseconds; token buckets never overlap (see tokens.ts).
 */
import type {
  LimitDay,
  LimitInstance,
  PercentRate,
  RateForecast,
  ResetValue,
  WindowDays,
} from './limitAnalysis';
import type { CombinedWindow } from './combinedForecast';
import type { LimitWindow, PaceResult } from './limitWindow';
import type { TokenCounts } from './tokens';

export const INSIGHTS_API_PREFIX = '/insights/api';
export const INSIGHTS_SERVICE_ID = 'finalproxycenter-insights';

export interface UsageTotals extends TokenCounts {
  requests: number;
  failed: number;
  /** API-equivalent USD of priced models only. */
  cost: number;
  /** Tokens of models without a known price (never counted as free). */
  unpricedTokens: number;
}

export interface InsightsHealth {
  service: typeof INSIGHTS_SERVICE_ID;
  version: string;
}

export interface FeedStatus {
  connected: boolean;
  connectedSince: number | null;
  lastRecordAt: number | null;
  lastError: string | null;
  /** Records stored since the server started. */
  ingested: number;
  /** Records stored in total. */
  stored: number;
  firstRecordAt: number | null;
  quota: {
    enabled: boolean;
    lastRun: number | null;
    nextRun: number | null;
    accounts: number;
    errors: Array<{ account: string; message: string }>;
  };
}

export interface RequestRow {
  id: string;
  ts: number;
  provider: string;
  model: string;
  alias: string;
  authIndex: string;
  account: string | null;
  authType: string;
  source: string;
  apiKeyHash: string | null;
  apiKeyLabel: string | null;
  clientIp: string;
  userAgent: string;
  /** Client tool from the User-Agent (see clients.ts). */
  client: string;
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
  cost: number | null;
}

/** One second of live traffic: [start, requests, failed, total tokens, output tokens, cost]. */
export type LiveSecond = [number, number, number, number, number, number];

export interface LiveSnapshot {
  serverTime: number;
  todayStart: number;
  today: UsageTotals;
  /** The last 15 minutes in one-second buckets (only seconds with traffic). */
  seconds: LiveSecond[];
  recent: RequestRow[];
  feed: FeedStatus;
}

export type LiveEvent =
  | { type: 'snapshot'; data: LiveSnapshot }
  | { type: 'request'; data: RequestRow }
  | { type: 'status'; data: FeedStatus };

export type AnalyticsBucket = 'minute' | 'hour' | 'day';
/** Every way to group or filter usage; the order is the UI order. */
export const ANALYTICS_DIMENSIONS = [
  'model',
  'provider',
  'account',
  'apiKey',
  'clientIp',
  'client',
  'session',
  'endpoint',
] as const;
export type AnalyticsDimension = (typeof ANALYTICS_DIMENSIONS)[number];
export type AnalyticsGroupBy = AnalyticsDimension | 'none';

export type AnalyticsFilters = Partial<Record<AnalyticsDimension, string>> & { failed?: boolean };

export interface SeriesPoint {
  start: number;
  end: number;
  totals: UsageTotals;
  /** Totals per group key (top groups plus "__other__"). */
  groups: Record<string, UsageTotals>;
}

export interface BreakdownRow {
  key: string;
  label: string;
  totals: UsageTotals;
  latencyAvgMs: number | null;
}

export interface Percentiles {
  count: number;
  avg: number | null;
  p50: number | null;
  p90: number | null;
  p99: number | null;
}

export interface FailureRow {
  statusCode: number | null;
  count: number;
  lastAt: number;
  lastMessage: string | null;
}

export interface AnalyticsResponse {
  from: number;
  to: number;
  tz: string;
  bucket: AnalyticsBucket;
  groupBy: AnalyticsGroupBy;
  totals: UsageTotals;
  /** The same-length period immediately before `from`. */
  previous: UsageTotals;
  groups: Array<{ key: string; label: string }>;
  series: SeriesPoint[];
  breakdowns: Record<AnalyticsDimension, BreakdownRow[]>;
  /** Requests per Monday-based weekday (rows) and local hour (columns). */
  heatmap: number[][];
  latency: Percentiles;
  ttft: Percentiles;
  failures: FailureRow[];
  unpricedModels: string[];
}

export interface RequestsPage {
  rows: RequestRow[];
  /** Pass as `before` to load older rows, or null at the end. */
  next: { ts: number; id: string } | null;
}

export interface LimitAccount {
  authIndex: string;
  provider: string;
  name: string;
  email: string | null;
  plan: string | null;
  lastSample: number | null;
}

export interface ResetRow {
  start: number;
  reset: number;
  end: number;
  durationMs: number;
  running: boolean;
  early: boolean;
  skippedMs: number;
  final: number;
  finalOrigin: 'measured' | 'estimated';
  peak: number | null;
  reachedLimit: number | null;
  timeAtLimitMs: number;
  tokens: TokenCounts;
  apiValue: number | null;
  unpricedTokens: number;
  valuePerPercent: PercentRate | null;
  unused: ResetValue | null;
  gift: ResetValue | null;
}

export interface ResetSummary {
  rows: ResetRow[];
  totals: {
    instances: number;
    finished: number;
    early: number;
    tokens: TokenCounts;
    apiValue: number | null;
    unused: ResetValue;
    gift: ResetValue;
    skippedMs: number;
    reachedLimit: number;
    timeAtLimitMs: number;
  };
  earlyByHour: number[];
  earlyByWeekday: number[];
  medianDurationMs: number | null;
  firstSample: number;
}

export interface WindowInsight {
  key: string;
  window: LimitWindow;
  labelKey: string | null;
  family: string | null;
  pace: PaceResult;
  average: number | null;
  recent: RateForecast | null;
  current: LimitInstance | null;
  previous: LimitInstance | null;
  past: Array<Pick<LimitInstance, 'start' | 'end' | 'peak' | 'reachedLimit' | 'scale'>>;
  days: WindowDays | null;
  resets: ResetSummary | null;
  /** Requests and tokens that hit this window's account since the window started. */
  usage: UsageTotals | null;
}

export interface AccountLimits {
  account: LimitAccount;
  windows: WindowInsight[];
}

export interface LimitsResponse {
  generatedAt: number;
  tz: string;
  accounts: AccountLimits[];
  /** Long windows shared by two or more accounts of one provider, forecast together. */
  combined: CombinedWindow[];
  quota: FeedStatus['quota'];
}

export type { LimitDay };
