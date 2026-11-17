import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InsightsGate } from '@/features/insights/components/InsightsGate';
import { ColumnChart, type ColumnPoint, type ColumnSeries } from '@/features/insights/charts/ColumnChart';
import { BarList } from '@/features/insights/charts/BarList';
import { spreadIndexes } from '@/features/insights/charts/scale';
import { useLiveFeed, type LiveState } from '@/features/insights/hooks/useLiveFeed';
import {
  assignSlots,
  browserTimeZone,
  errorRate,
  formatCost,
  formatCount,
  formatMs,
  formatPct,
  formatSpan,
  formatTime,
  seriesColor,
} from '@/features/insights/format';
import type { Connection } from '@/services/api/insights';
import { RequestTable } from '@/features/insights/components/RequestTable';
import { Segmented, Tile } from '@/features/insights/components/Controls';
import styles from '@/features/insights/insights.module.scss';

type LiveWindow = '1m' | '5m' | '15m';
type LiveMetric = 'requests' | 'tokens' | 'cost';

const WINDOWS: Record<LiveWindow, { windowMs: number; bucketMs: number }> = {
  '1m': { windowMs: 60_000, bucketMs: 1_000 },
  '5m': { windowMs: 5 * 60_000, bucketMs: 5_000 },
  '15m': { windowMs: 15 * 60_000, bucketMs: 15_000 },
};

const RATE_WINDOW_MS = 60_000;

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function LivePage() {
  return <InsightsGate>{(connection) => <LiveView connection={connection} />}</InsightsGate>;
}

function LiveView({ connection }: { connection: Connection }) {
  const { t } = useTranslation();
  const zone = useMemo(() => browserTimeZone(), []);
  const live = useLiveFeed(connection, zone);
  const now = useNow();
  const [windowKey, setWindowKey] = useState<LiveWindow>('5m');
  const [metric, setMetric] = useState<LiveMetric>('tokens');
  const serverNow = now + live.skewMs;

  const rates = useMemo(() => {
    let requests = 0;
    let failed = 0;
    let tokens = 0;
    let output = 0;
    let cost = 0;
    for (const [start, n, f, total, out, usd] of live.seconds.values()) {
      if (start < serverNow - RATE_WINDOW_MS) continue;
      requests += n;
      failed += f;
      tokens += total;
      output += out;
      cost += usd;
    }
    const recentLatency = live.recent.slice(0, 50);
    const latency =
      recentLatency.length > 0
        ? recentLatency.reduce((sum, row) => sum + row.latencyMs, 0) / recentLatency.length
        : null;
    return {
      requestsPerMinute: requests,
      failed,
      tokensPerSecond: tokens / 60,
      outputPerSecond: output / 60,
      costPerHour: cost * 60,
      latency,
    };
  }, [live.seconds, live.recent, serverNow]);

  const chart = useMemo(() => buildChart(live, windowKey, metric, serverNow, zone, t), [
    live,
    windowKey,
    metric,
    serverNow,
    zone,
    t,
  ]);

  const modelMix = useMemo(() => {
    const byModel = new Map<string, number>();
    for (const row of live.recent) {
      byModel.set(row.model, (byModel.get(row.model) ?? 0) + row.tokens.total);
    }
    const sorted = [...byModel.entries()].sort((a, b) => b[1] - a[1]);
    const slots = assignSlots(new Map(), sorted.slice(0, 8).map(([model]) => model));
    return sorted.slice(0, 8).map(([model, value]) => ({
      key: model,
      label: model,
      value,
      color: seriesColor(slots.get(model) ?? null),
    }));
  }, [live.recent]);

  const feed = live.feed;
  const streamPill =
    live.stream === 'open'
      ? { dot: styles.dotLive, label: t('insights.live.stream_open') }
      : live.stream === 'unauthorized'
        ? { dot: styles.dotBad, label: t('insights.live.stream_unauthorized') }
        : { dot: styles.dotWarn, label: t('insights.live.stream_connecting') };
  const feedPill = !feed
    ? null
    : feed.connected
      ? { dot: styles.dotLive, label: t('insights.live.feed_connected') }
      : { dot: styles.dotBad, label: t('insights.live.feed_disconnected') };

  const today = live.today;
  const failure = today ? errorRate(today) : null;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>{t('insights.live.title')}</h1>
          <p className={styles.subtitle}>{t('insights.live.subtitle')}</p>
        </div>
        <div className={styles.meta}>
          <span className={styles.pill}>
            <span className={`${styles.dot} ${streamPill.dot}`} aria-hidden="true" />
            {streamPill.label}
          </span>
          {feedPill && (
            <span className={styles.pill} title={feed?.lastError ?? undefined}>
              <span className={`${styles.dot} ${feedPill.dot}`} aria-hidden="true" />
              {feedPill.label}
            </span>
          )}
          {feed?.connectedSince && (
            <span>{t('insights.live.uptime', { span: formatSpan(serverNow - feed.connectedSince) })}</span>
          )}
        </div>
      </header>

      {feed && !feed.connected && feed.lastError && (
        <p className={styles.errorNote}>
          {t('insights.live.feed_error', { error: feed.lastError })} {t('insights.live.feed_help')}
        </p>
      )}

      <section className={styles.tiles} aria-label={t('insights.live.today')}>
        <Tile
          label={t('insights.live.today_requests')}
          value={today ? formatCount(today.requests) : '—'}
          hint={
            today
              ? t('insights.common.error_rate_value', { value: formatPct(failure, 1) })
              : undefined
          }
        />
        <Tile
          label={t('insights.live.today_tokens')}
          value={today ? formatCount(today.total) : '—'}
          hint={
            today
              ? t('insights.common.in_out', {
                  input: formatCount(today.input + today.cacheRead + today.cacheWrite),
                  output: formatCount(today.output),
                })
              : undefined
          }
        />
        <Tile
          label={t('insights.live.today_cost')}
          value={today ? formatCost(today.cost) : '—'}
          hint={
            today && today.unpricedTokens > 0
              ? t('insights.common.unpriced_tokens', { count: formatCount(today.unpricedTokens) })
              : t('insights.common.api_price_hint')
          }
        />
        <Tile
          label={t('insights.live.tokens_per_second')}
          value={formatCount(rates.tokensPerSecond)}
          hint={t('insights.live.output_per_second', { value: formatCount(rates.outputPerSecond) })}
        />
        <Tile
          label={t('insights.live.requests_per_minute')}
          value={formatCount(rates.requestsPerMinute)}
          hint={t('insights.live.cost_per_hour', { value: formatCost(rates.costPerHour) })}
        />
        <Tile
          label={t('insights.live.latency')}
          value={formatMs(rates.latency)}
          hint={t('insights.live.latency_hint')}
        />
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <h2 className={styles.panelTitle}>{t('insights.live.throughput')}</h2>
          <div className={styles.toolbar}>
            <Segmented
              value={metric}
              onChange={setMetric}
              options={[
                { value: 'tokens', label: t('insights.common.metric_tokens') },
                { value: 'requests', label: t('insights.common.metric_requests') },
                { value: 'cost', label: t('insights.common.metric_cost') },
              ]}
              label={t('insights.common.metric')}
            />
            <Segmented
              value={windowKey}
              onChange={setWindowKey}
              options={[
                { value: '1m', label: t('insights.live.window_1m') },
                { value: '5m', label: t('insights.live.window_5m') },
                { value: '15m', label: t('insights.live.window_15m') },
              ]}
              label={t('insights.live.window')}
            />
          </div>
        </div>
        <ColumnChart
          series={chart.series}
          points={chart.points}
          format={metric === 'cost' ? formatCost : formatCount}
          ariaLabel={t('insights.live.throughput')}
          xTicks={chart.ticks}
          legendValues={chart.legend}
          tableLabel={t('insights.common.table_view')}
          tableTimeLabel={t('insights.common.time')}
          totalLabel={t('insights.common.total')}
          emptyLabel={t('insights.live.quiet')}
          animate={false}
          height={240}
        />
      </section>

      <div className={`${styles.grid2} ${styles.grid2Wide}`}>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.live.recent')}</h2>
            <p className={styles.panelHint}>
              {t('insights.live.recent_hint', { count: live.recent.length })}
            </p>
          </div>
          <RequestTable rows={live.recent.slice(0, 60)} zone={zone} fresh={live.fresh} compact />
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.live.model_mix')}</h2>
            <p className={styles.panelHint}>{t('insights.live.model_mix_hint')}</p>
          </div>
          <BarList items={modelMix} format={formatCount} emptyLabel={t('insights.live.quiet')} />
        </section>
      </div>
    </div>
  );
}

function buildChart(
  live: LiveState,
  windowKey: LiveWindow,
  metric: LiveMetric,
  serverNow: number,
  zone: string,
  t: (key: string, options?: Record<string, unknown>) => string
) {
  const { windowMs, bucketMs } = WINDOWS[windowKey];
  const end = Math.floor(serverNow / bucketMs) * bucketMs + bucketMs;
  const start = end - windowMs;
  const count = windowMs / bucketMs;
  const buckets = Array.from({ length: count }, () => [0, 0, 0, 0, 0]);
  for (const [second, n, failed, total, output, cost] of live.seconds.values()) {
    if (second < start || second >= end) continue;
    const bucket = buckets[Math.floor((second - start) / bucketMs)];
    bucket[0] += n;
    bucket[1] += failed;
    bucket[2] += total;
    bucket[3] += output;
    bucket[4] += cost;
  }
  const series: ColumnSeries[] =
    metric === 'requests'
      ? [
          { id: 'ok', label: t('insights.common.succeeded'), color: 'var(--viz-success)' },
          { id: 'failed', label: t('insights.common.failed'), color: 'var(--viz-failure)' },
        ]
      : metric === 'tokens'
        ? [
            { id: 'input', label: t('insights.common.input_and_cache'), color: 'var(--viz-cat-1)' },
            { id: 'output', label: t('insights.common.output'), color: 'var(--viz-cat-2)' },
          ]
        : [{ id: 'cost', label: t('insights.common.metric_cost'), color: 'var(--viz-cat-1)' }];
  const sums: Record<string, number> = {};
  const points: ColumnPoint[] = buckets.map((bucket, index) => {
    const values: Record<string, number> =
      metric === 'requests'
        ? { ok: bucket[0] - bucket[1], failed: bucket[1] }
        : metric === 'tokens'
          ? { input: bucket[2] - bucket[3], output: bucket[3] }
          : { cost: bucket[4] };
    for (const [key, value] of Object.entries(values)) sums[key] = (sums[key] ?? 0) + value;
    const at = start + index * bucketMs;
    return {
      key: at,
      title: formatTime(at, zone, 'seconds'),
      values,
      dimmed: at + bucketMs > serverNow + 1000,
    };
  });
  const format = metric === 'cost' ? formatCost : formatCount;
  const legend = Object.fromEntries(Object.entries(sums).map(([key, value]) => [key, format(value)]));
  const ticks = spreadIndexes(points.length, 4).map((index) => ({
    index,
    label:
      index === points.length - 1
        ? t('insights.live.now')
        : `-${formatSpan(end - (start + index * bucketMs))}`,
  }));
  return { series, points, legend, ticks };
}
