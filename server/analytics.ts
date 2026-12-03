/** Builds analytics, live snapshots and request pages from the store. */
import {
  ANALYTICS_DIMENSIONS,
  type AnalyticsBucket,
  type AnalyticsDimension,
  type AnalyticsFilters,
  type AnalyticsGroupBy,
  type AnalyticsResponse,
  type BreakdownRow,
  type LiveSecond,
  type Percentiles,
  type RequestRow,
  type SeriesPoint,
  type UsageTotals,
} from '@/features/insights/model/contracts';
import {
  localParts,
  localWeekdayHour,
  MINUTE_MS,
  HOUR_MS,
  nextDayStart,
  startOfDay,
} from '@/features/insights/model/calendar';
import { shortSessionId } from '@/features/insights/model/clients';
import { costOf, type PriceTable } from '@/features/insights/model/pricing';
import { ZERO_TOKENS } from '@/features/insights/model/tokens';
import type { UsageRow } from './records';
import { DIMENSION_COLUMNS, whereClause, type AggregateRow, type InsightsStore } from './store';

export const OTHER_GROUP = '__other__';
export const MAX_BUCKETS = 1500;
const TOP_GROUPS = 7;
const SLOT_MS = 15 * MINUTE_MS;

export function emptyTotals(): UsageTotals {
  return { ...ZERO_TOKENS, requests: 0, failed: 0, cost: 0, unpricedTokens: 0 };
}

export function addAggregate(target: UsageTotals, row: AggregateRow, prices: PriceTable): void {
  target.requests += row.requests;
  target.failed += row.failed;
  target.input += row.input;
  target.cacheRead += row.cacheRead;
  target.cacheWrite += row.cacheWrite;
  target.output += row.output;
  target.reasoning += row.reasoning;
  target.total += row.total;
  const cost = costOf(prices, row.model, row);
  if (cost === null) target.unpricedTokens += row.total;
  else target.cost += cost;
}

export function totalsOf(rows: AggregateRow[], prices: PriceTable): UsageTotals {
  const totals = emptyTotals();
  for (const row of rows) addAggregate(totals, row, prices);
  return totals;
}

export function requestRow(
  row: UsageRow,
  prices: PriceTable,
  accounts: Map<string, string>
): RequestRow {
  return {
    id: row.id,
    ts: row.ts,
    provider: row.provider,
    model: row.model,
    alias: row.alias,
    authIndex: row.authIndex,
    account: accounts.get(row.authIndex) ?? null,
    authType: row.authType,
    source: row.source,
    apiKeyHash: row.apiKeyHash,
    apiKeyLabel: row.apiKeyLabel,
    clientIp: row.clientIp,
    userAgent: row.userAgent,
    client: row.client,
    endpoint: row.endpoint,
    sessionId: row.sessionId,
    latencyMs: row.latencyMs,
    ttftMs: row.ttftMs,
    stream: row.stream,
    failed: row.failed,
    statusCode: row.statusCode,
    failMessage: row.failMessage,
    reasoningEffort: row.reasoningEffort,
    serviceTier: row.serviceTier,
    tokens: row.tokens,
    unclassified: row.unclassified,
    cost: costOf(prices, row.model, row.tokens),
  };
}

/** Local bucket boundaries in [from, to); throws when the range needs too many buckets. */
export function bucketStarts(from: number, to: number, bucket: AnalyticsBucket, zone: string) {
  const starts: number[] = [];
  let cursor: number;
  if (bucket === 'day') {
    cursor = startOfDay(from, zone);
  } else if (bucket === 'hour') {
    const p = localParts(from, zone);
    cursor = from - p.minute * MINUTE_MS - p.second * 1000 - (from % 1000);
  } else {
    cursor = from - (((from % MINUTE_MS) + MINUTE_MS) % MINUTE_MS);
  }
  while (cursor < to) {
    starts.push(cursor);
    if (starts.length > MAX_BUCKETS) throw new RangeError('too many buckets for this range');
    cursor =
      bucket === 'day'
        ? nextDayStart(cursor, zone)
        : cursor + (bucket === 'hour' ? HOUR_MS : MINUTE_MS);
  }
  return starts;
}

/** Index of the last start <= time (binary search), or -1. */
function bucketIndex(starts: number[], time: number): number {
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= time) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

function percentiles(
  store: InsightsStore,
  where: ReturnType<typeof whereClause>,
  column: 'latency_ms' | 'ttft_ms',
  sum: number,
  count: number
): Percentiles {
  return {
    count,
    avg: count > 0 ? sum / count : null,
    p50: count > 0 ? store.percentile(where, column, 0.5) : null,
    p90: count > 0 ? store.percentile(where, column, 0.9) : null,
    p99: count > 0 ? store.percentile(where, column, 0.99) : null,
  };
}

function labelFor(
  dimension: AnalyticsDimension,
  key: string,
  accounts: Map<string, string>,
  apiKeys: Map<string, string>
): string {
  if (dimension === 'account') return accounts.get(key) ?? key;
  if (dimension === 'apiKey') return apiKeys.get(key) ?? key;
  if (dimension === 'session') return shortSessionId(key);
  return key;
}

export interface AnalyticsRequest {
  from: number;
  to: number;
  bucket: AnalyticsBucket;
  groupBy: AnalyticsGroupBy;
  tz: string;
  filters: AnalyticsFilters;
}

export function buildAnalytics(
  store: InsightsStore,
  prices: PriceTable,
  request: AnalyticsRequest
): AnalyticsResponse {
  const { from, to, bucket, groupBy, tz, filters } = request;
  const starts = bucketStarts(from, to, bucket, tz);
  const where = whereClause(from, to, filters);
  const accounts = store.accountNames();
  const apiKeys = store.apiKeyLabels();

  const breakdowns = {} as Record<AnalyticsDimension, BreakdownRow[]>;
  for (const dimension of ANALYTICS_DIMENSIONS) {
    const groups = new Map<string, { totals: UsageTotals; latencySum: number; latencyCount: number }>();
    for (const row of store.aggregate(where, DIMENSION_COLUMNS[dimension])) {
      const key = String(row.group ?? '');
      const entry = groups.get(key) ?? { totals: emptyTotals(), latencySum: 0, latencyCount: 0 };
      addAggregate(entry.totals, row, prices);
      entry.latencySum += row.latencySum;
      entry.latencyCount += row.latencyCount;
      groups.set(key, entry);
    }
    breakdowns[dimension] = [...groups.entries()]
      .map(([key, entry]) => ({
        key,
        label: labelFor(dimension, key, accounts, apiKeys),
        totals: entry.totals,
        latencyAvgMs: entry.latencyCount > 0 ? entry.latencySum / entry.latencyCount : null,
      }))
      .sort((a, b) => b.totals.total - a.totals.total || b.totals.requests - a.totals.requests)
      .slice(0, 100);
  }

  const modelRows = store.aggregate(where, null);
  const totals = totalsOf(modelRows, prices);
  const unpricedModels = [
    ...new Set(modelRows.filter((row) => costOf(prices, row.model, row) === null).map((r) => r.model)),
  ].sort();

  const topKeys =
    groupBy === 'none' ? [] : breakdowns[groupBy].slice(0, TOP_GROUPS).map((row) => row.key);
  const top = new Set(topKeys);
  const hasOther = groupBy !== 'none' && breakdowns[groupBy].length > TOP_GROUPS;

  const series: SeriesPoint[] = starts.map((start, index) => ({
    start,
    end: index + 1 < starts.length ? starts[index + 1] : to,
    totals: emptyTotals(),
    groups: {},
  }));
  const slotExpr = `(ts / ${bucket === 'minute' ? MINUTE_MS : SLOT_MS})`;
  const groupExpr = groupBy === 'none' ? "''" : DIMENSION_COLUMNS[groupBy];
  const slotRows = store.db
    .query<AggregateRow & { slot: number }, (string | number)[]>(
      `SELECT ${slotExpr} AS slot, ${groupExpr} AS "group", model, COUNT(*) AS requests,
         SUM(failed) AS failed, SUM(input) AS input, SUM(cache_read) AS cacheRead,
         SUM(cache_write) AS cacheWrite, SUM(output) AS output, SUM(reasoning) AS reasoning,
         SUM(total) AS total, 0 AS latencySum, 0 AS latencyCount, 0 AS ttftSum, 0 AS ttftCount
       FROM requests WHERE ${where.sql} GROUP BY slot, "group", model`
    )
    .all(...(where.params as (string | number)[]));
  const slotMs = bucket === 'minute' ? MINUTE_MS : SLOT_MS;
  for (const row of slotRows) {
    const index = bucketIndex(starts, row.slot * slotMs);
    if (index < 0) continue;
    const point = series[index];
    addAggregate(point.totals, row, prices);
    if (groupBy !== 'none') {
      const key = top.has(String(row.group ?? '')) ? String(row.group ?? '') : OTHER_GROUP;
      point.groups[key] ??= emptyTotals();
      addAggregate(point.groups[key], row, prices);
    }
  }

  const heatmap = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const slot of store.quarterHours(where)) {
    const local = localWeekdayHour(slot.slot * SLOT_MS, tz);
    heatmap[local.weekday][local.hour] += slot.requests;
  }

  const latencySum = modelRows.reduce((sum, row) => sum + row.latencySum, 0);
  const latencyCount = modelRows.reduce((sum, row) => sum + row.latencyCount, 0);
  const ttftSum = modelRows.reduce((sum, row) => sum + row.ttftSum, 0);
  const ttftCount = modelRows.reduce((sum, row) => sum + row.ttftCount, 0);

  return {
    from,
    to,
    tz,
    bucket,
    groupBy,
    totals,
    previous: totalsOf(store.aggregate(whereClause(from - (to - from), from, filters), null), prices),
    groups: [
      ...topKeys.map((key) => ({
        key,
        label: groupBy === 'none' ? key : labelFor(groupBy, key, accounts, apiKeys),
      })),
      ...(hasOther ? [{ key: OTHER_GROUP, label: OTHER_GROUP }] : []),
    ],
    series,
    breakdowns,
    heatmap,
    latency: percentiles(store, where, 'latency_ms', latencySum, latencyCount),
    ttft: percentiles(store, where, 'ttft_ms', ttftSum, ttftCount),
    failures: store.failures(where),
    unpricedModels,
  };
}

/** Per-second traffic of [from, now) for the live chart. */
export function liveSeconds(store: InsightsStore, prices: PriceTable, from: number, to: number) {
  const seconds = new Map<number, LiveSecond>();
  for (const row of store.seconds(whereClause(from, to))) {
    const start = Number(row.group);
    const entry = seconds.get(start) ?? [start, 0, 0, 0, 0, 0];
    entry[1] += row.requests;
    entry[2] += row.failed;
    entry[3] += row.total;
    entry[4] += row.output;
    entry[5] += costOf(prices, row.model, row) ?? 0;
    seconds.set(start, entry);
  }
  return [...seconds.values()].sort((a, b) => a[0] - b[0]);
}
