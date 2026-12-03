import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { IconX } from '@/components/ui/icons';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { insightsApi, type Connection } from '@/services/api/insights';
import { BarList } from '@/features/insights/charts/BarList';
import { ColumnChart, type ColumnPoint, type ColumnSeries } from '@/features/insights/charts/ColumnChart';
import { Heatmap } from '@/features/insights/charts/Heatmap';
import { spreadIndexes } from '@/features/insights/charts/scale';
import { InsightsGate } from '@/features/insights/components/InsightsGate';
import { Segmented, Tile } from '@/features/insights/components/Controls';
import {
  assignSlots,
  browserTimeZone,
  changeRatio,
  errorRate,
  formatCost,
  formatCount,
  formatMetric,
  formatMs,
  formatPct,
  formatTime,
  metricValue,
  seriesColor,
  type Metric,
} from '@/features/insights/format';
import { DAY_MS, HOUR_MS, startOfDay } from '@/features/insights/model/calendar';
import { useApiKeyNames } from '@/features/insights/apiKeyNames';
import {
  ANALYTICS_DIMENSIONS,
  type AnalyticsBucket,
  type AnalyticsDimension,
  type AnalyticsFilters,
  type AnalyticsGroupBy,
  type AnalyticsResponse,
} from '@/features/insights/model/contracts';
import { cacheHitRatio } from '@/features/insights/model/tokens';
import { RequestsExplorer } from './RequestsExplorer';
import styles from '@/features/insights/insights.module.scss';

type RangeKey = '1h' | '6h' | '24h' | '7d' | '30d' | '90d' | '365d';

const RANGES: Record<RangeKey, { span: number; bucket: AnalyticsBucket; days?: number }> = {
  '1h': { span: HOUR_MS, bucket: 'minute' },
  '6h': { span: 6 * HOUR_MS, bucket: 'minute' },
  '24h': { span: DAY_MS, bucket: 'hour' },
  '7d': { span: 7 * DAY_MS, bucket: 'hour' },
  '30d': { span: 30 * DAY_MS, bucket: 'day', days: 30 },
  '90d': { span: 90 * DAY_MS, bucket: 'day', days: 90 },
  '365d': { span: 365 * DAY_MS, bucket: 'day', days: 365 },
};

const OTHER = '__other__';
/** Nominal bucket length; local days are 23–25 h, so the day threshold sits below 23 h. */
const BUCKET_MS: Record<AnalyticsBucket, number> = { minute: 60_000, hour: HOUR_MS, day: 23 * HOUR_MS };
const AUTO_REFRESH_MS = 60_000;
/** Any Monday (UTC noon); the heatmap rows are Monday-first weekday labels. */
const MONDAY_UTC = Date.UTC(2024, 0, 1, 12);

function rangeBounds(key: RangeKey, now: number, zone: string) {
  const range = RANGES[key];
  if (range.days) {
    return { from: startOfDay(now - (range.days - 1) * DAY_MS, zone), to: now, bucket: range.bucket };
  }
  return { from: now - range.span, to: now, bucket: range.bucket };
}

export function AnalyticsPage() {
  return <InsightsGate>{(connection) => <AnalyticsView connection={connection} />}</InsightsGate>;
}

function AnalyticsView({ connection }: { connection: Connection }) {
  const { t } = useTranslation();
  const zone = useMemo(() => browserTimeZone(), []);
  const [rangeKey, setRangeKey] = useState<RangeKey>('24h');
  const [metric, setMetric] = useState<Metric>('tokens');
  const [groupBy, setGroupBy] = useState<AnalyticsGroupBy>('model');
  const [breakdown, setBreakdown] = useState<AnalyticsDimension>('model');
  const [filters, setFilters] = useState<AnalyticsFilters>({});
  const apiKeyNames = useApiKeyNames();
  /** Server labels, with API keys shown by the name given on the config page. */
  const displayLabel = useCallback(
    (dimension: AnalyticsGroupBy, key: string, label: string) =>
      (dimension === 'apiKey' && apiKeyNames.get(key)) || label,
    [apiKeyNames]
  );
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** "Now" of the current query; re-anchored on refresh and range changes. */
  const [anchor, setAnchor] = useState(() => Date.now());
  /** Colour slot per group key; survivors keep their colour across reloads. */
  const [groupColors, setGroupColors] = useState(() => new Map<string, number>());

  const bounds = useMemo(() => rangeBounds(rangeKey, anchor, zone), [rangeKey, anchor, zone]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    insightsApi
      .analytics(
        connection,
        { ...bounds, groupBy, tz: zone, ...filters, failed: filters.failed === undefined ? null : filters.failed },
        controller.signal
      )
      .then((response) => {
        const keys = response.groups.map((group) => group.key).filter((key) => key !== OTHER);
        setGroupColors((current) => assignSlots(current, keys));
        setData(response);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [connection, bounds, groupBy, filters, zone]);

  const refresh = useCallback(() => setAnchor(Date.now()), []);
  const changeRange = (key: RangeKey) => {
    setRangeKey(key);
    setAnchor(Date.now());
  };
  useHeaderRefresh(refresh);

  // Short ranges follow the clock.
  useEffect(() => {
    if (RANGES[rangeKey].span > DAY_MS) return;
    const timer = setInterval(refresh, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [rangeKey, refresh]);

  const chart = useMemo(() => {
    if (!data) return null;
    const format = (value: number) => formatMetric(value, metric);
    const series: ColumnSeries[] =
      data.groupBy === 'none'
        ? [{ id: 'all', label: t(`insights.common.metric_${metric}`), color: 'var(--viz-cat-1)' }]
        : data.groups.map((group) => ({
            id: group.key,
            label:
              group.key === OTHER
                ? t('insights.common.other')
                : displayLabel(data.groupBy, group.key, group.label) || t('insights.common.unknown'),
            color: group.key === OTHER ? 'var(--viz-other)' : seriesColor(groupColors.get(group.key) ?? null),
          }));
    const sums: Record<string, number> = {};
    const points: ColumnPoint[] = data.series.map((point) => {
      const values: Record<string, number> = {};
      if (data.groupBy === 'none') values.all = metricValue(point.totals, metric);
      else {
        for (const s of series) values[s.id] = point.groups[s.id] ? metricValue(point.groups[s.id], metric) : 0;
      }
      for (const [key, value] of Object.entries(values)) sums[key] = (sums[key] ?? 0) + value;
      return {
        key: point.start,
        title:
          data.bucket === 'day'
            ? formatTime(point.start, zone, 'weekday')
            : data.bucket === 'hour'
              ? formatTime(point.start, zone, 'dayTime')
              : formatTime(point.start, zone, 'time'),
        values,
        // A bucket cut short by "now" is still filling up.
        dimmed: point.end - point.start < BUCKET_MS[data.bucket] * 0.98,
      };
    });
    const legendValues = Object.fromEntries(Object.entries(sums).map(([key, value]) => [key, format(value)]));
    const tickStyle = data.bucket === 'day' ? 'day' : data.bucket === 'hour' && rangeKey !== '24h' ? 'day' : 'time';
    const ticks = spreadIndexes(points.length, 6).map((index) => ({
      index,
      label: formatTime(data.series[index].start, zone, tickStyle),
    }));
    return { series, points, legendValues, ticks, format };
  }, [data, metric, groupColors, rangeKey, zone, displayLabel, t]);

  const breakdownItems = useMemo(() => {
    if (!data) return [];
    const rows = data.breakdowns[breakdown].slice(0, 12);
    const keyed = breakdown === data.groupBy ? groupColors : assignSlots(new Map(), rows.slice(0, 8).map((row) => row.key));
    return rows.map((row) => {
      const label = displayLabel(breakdown, row.key, row.label);
      return {
        key: row.key,
        label: label || t('insights.common.unknown'),
        detail: label === row.key ? row.key : `${label} (${label === row.label ? row.key : row.label})`,
        value: metricValue(row.totals, metric),
        color: seriesColor(keyed.get(row.key) ?? null),
      };
    });
  }, [data, breakdown, metric, groupColors, displayLabel, t]);

  const tokenMix = useMemo(() => {
    if (!data) return [];
    const totals = data.totals;
    return [
      { key: 'input', label: t('insights.common.input'), value: totals.input, color: 'var(--viz-cat-1)' },
      { key: 'cacheRead', label: t('insights.common.cache_read'), value: totals.cacheRead, color: 'var(--viz-cat-2)' },
      { key: 'cacheWrite', label: t('insights.common.cache_write'), value: totals.cacheWrite, color: 'var(--viz-cat-3)' },
      { key: 'output', label: t('insights.common.output'), value: totals.output, color: 'var(--viz-cat-4)' },
    ];
  }, [data, t]);

  const weekdays = Array.from({ length: 7 }, (_, index) =>
    formatTime(MONDAY_UTC + index * DAY_MS, 'UTC', 'shortWeekday')
  );

  const addFilter = (dimension: AnalyticsDimension, key: string) =>
    setFilters((current) => ({ ...current, [dimension]: key }));
  const removeFilter = (dimension: keyof AnalyticsFilters) =>
    setFilters((current) => {
      const next = { ...current };
      delete next[dimension];
      return next;
    });

  const labelFor = (dimension: AnalyticsDimension, key: string) =>
    displayLabel(dimension, key, data?.breakdowns[dimension].find((row) => row.key === key)?.label ?? key) ||
    t('insights.common.unknown');

  const exportCsv = async () => {
    setExporting(true);
    try {
      await insightsApi.exportCsv(connection, { from: bounds.from, to: bounds.to, ...filters });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setExporting(false);
    }
  };

  const totals = data?.totals;
  const previous = data?.previous;
  const delta = (current: number, before: number) => {
    const ratio = changeRatio(current, before);
    return ratio === null
      ? t('insights.analytics.no_previous')
      : t('insights.analytics.vs_previous', { value: `${ratio >= 0 ? '+' : ''}${ratio.toFixed(0)}%` });
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>{t('insights.analytics.title')}</h1>
          <p className={styles.subtitle}>{t('insights.analytics.subtitle')}</p>
        </div>
        <div className={styles.actions}>
          <Button variant="secondary" size="sm" onClick={refresh} loading={loading}>
            {t('insights.common.refresh')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void exportCsv()} loading={exporting}>
            {t('insights.analytics.export_csv')}
          </Button>
        </div>
      </header>

      <div className={styles.toolbar}>
        <Segmented
          value={rangeKey}
          onChange={changeRange}
          label={t('insights.analytics.range')}
          options={(Object.keys(RANGES) as RangeKey[]).map((key) => ({
            value: key,
            label: t(`insights.analytics.range_${key}`),
          }))}
        />
        <Segmented
          value={metric}
          onChange={setMetric}
          label={t('insights.common.metric')}
          options={(['tokens', 'cost', 'requests', 'output'] as Metric[]).map((key) => ({
            value: key,
            label: t(`insights.common.metric_${key}`),
          }))}
        />
        <div style={{ minWidth: 180 }}>
          <Select
            size="sm"
            value={groupBy}
            onChange={(value) => setGroupBy(value as AnalyticsGroupBy)}
            ariaLabel={t('insights.analytics.group_by')}
            options={[...ANALYTICS_DIMENSIONS, 'none' as const].map((dimension) => ({
              value: dimension,
              label: t('insights.analytics.group_by_value', { value: t(`insights.dimension.${dimension}`) }),
            }))}
          />
        </div>
      </div>

      {Object.keys(filters).length > 0 && (
        <div className={styles.chips}>
          {(Object.entries(filters) as Array<[keyof AnalyticsFilters, string | boolean]>).map(([dimension, value]) => (
            <button
              key={dimension}
              type="button"
              className={styles.chip}
              onClick={() => removeFilter(dimension)}
              aria-label={t('insights.analytics.remove_filter')}
            >
              <span>
                {t(`insights.dimension.${dimension}`)}:{' '}
                {dimension === 'failed'
                  ? t(value ? 'insights.common.failed' : 'insights.common.succeeded')
                  : labelFor(dimension as AnalyticsDimension, String(value))}
              </span>
              <IconX size={12} />
            </button>
          ))}
        </div>
      )}

      {error && <p className={styles.errorNote}>{error}</p>}

      <section className={styles.tiles}>
        <Tile
          label={t('insights.common.metric_requests')}
          value={totals ? formatCount(totals.requests) : '—'}
          hint={totals && previous ? delta(totals.requests, previous.requests) : undefined}
        />
        <Tile
          label={t('insights.common.metric_tokens')}
          value={totals ? formatCount(totals.total) : '—'}
          hint={totals && previous ? delta(totals.total, previous.total) : undefined}
        />
        <Tile
          label={t('insights.analytics.api_value')}
          value={totals ? formatCost(totals.cost) : '—'}
          hint={totals && previous ? delta(totals.cost, previous.cost) : undefined}
        />
        <Tile
          label={t('insights.analytics.cache_hit')}
          value={totals ? formatPct((cacheHitRatio(totals) ?? NaN) * 100, 1) : '—'}
          hint={totals ? t('insights.analytics.cache_hit_hint', { value: formatCount(totals.cacheRead) }) : undefined}
        />
        <Tile
          label={t('insights.common.error_rate')}
          value={totals ? formatPct(errorRate(totals), 1) : '—'}
          hint={totals ? t('insights.analytics.failed_count', { count: totals.failed }) : undefined}
        />
        <Tile
          label={t('insights.analytics.latency_p50')}
          value={data ? formatMs(data.latency.p50) : '—'}
          hint={data ? t('insights.analytics.latency_p90', { value: formatMs(data.latency.p90) }) : undefined}
        />
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <h2 className={styles.panelTitle}>
            {t('insights.analytics.over_time', { metric: t(`insights.common.metric_${metric}`) })}
          </h2>
          <p className={styles.panelHint}>{t(`insights.analytics.bucket_${bounds.bucket}`)}</p>
        </div>
        {chart && (
          <ColumnChart
            series={chart.series}
            points={chart.points}
            format={chart.format}
            ariaLabel={t('insights.analytics.over_time', { metric: t(`insights.common.metric_${metric}`) })}
            xTicks={chart.ticks}
            legendValues={chart.legendValues}
            tableLabel={t('insights.common.table_view')}
            tableTimeLabel={t('insights.common.time')}
            totalLabel={t('insights.common.total')}
            emptyLabel={t('insights.common.no_requests')}
            height={260}
            animate={chart.points.length <= 120}
          />
        )}
        {data && data.unpricedModels.length > 0 && (
          <p className={styles.note}>
            {t('insights.analytics.unpriced_models', { models: data.unpricedModels.join(', ') })}
          </p>
        )}
      </section>

      <div className={styles.grid2}>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.analytics.breakdown')}</h2>
            <div style={{ minWidth: 160 }}>
              <Select
                size="sm"
                value={breakdown}
                onChange={(value) => setBreakdown(value as AnalyticsDimension)}
                ariaLabel={t('insights.analytics.breakdown')}
                options={ANALYTICS_DIMENSIONS.map((dimension) => ({
                  value: dimension,
                  label: t(`insights.dimension.${dimension}`),
                }))}
              />
            </div>
          </div>
          {breakdown === 'apiKey' && <p className={styles.note}>{t('insights.analytics.api_key_hint')}</p>}
          <BarList
            items={breakdownItems}
            format={(value) => formatMetric(value, metric)}
            onSelect={(key) => addFilter(breakdown, key)}
            selectLabel={(label) => t('insights.analytics.filter_to', { value: label })}
            emptyLabel={t('insights.common.no_requests')}
          />
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.analytics.activity')}</h2>
            <p className={styles.panelHint}>{t('insights.analytics.activity_hint', { zone })}</p>
          </div>
          {data && (
            <Heatmap
              values={data.heatmap}
              weekdayLabels={weekdays}
              format={formatCount}
              cellLabel={(weekday, hour, value) =>
                t('insights.analytics.activity_cell', { weekday, hour: String(hour).padStart(2, '0'), value })
              }
              lowLabel={t('insights.analytics.less')}
              highLabel={t('insights.analytics.more')}
              tableLabel={t('insights.common.table_view')}
              hourLabel={t('insights.analytics.hour')}
            />
          )}
        </section>
      </div>

      <div className={styles.grid2}>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.analytics.token_mix')}</h2>
            <p className={styles.panelHint}>
              {totals ? t('insights.analytics.reasoning_hint', { value: formatCount(totals.reasoning) }) : ''}
            </p>
          </div>
          <BarList items={tokenMix} format={formatCount} emptyLabel={t('insights.common.no_requests')} />
          {data && (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.left}>{t('insights.analytics.latency')}</th>
                    <th>{t('insights.analytics.avg')}</th>
                    <th>p50</th>
                    <th>p90</th>
                    <th>p99</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['latency', data.latency],
                      ['ttft', data.ttft],
                    ] as const
                  ).map(([key, value]) => (
                    <tr key={key}>
                      <td className={`${styles.left} ${styles.strong}`}>{t(`insights.common.${key}`)}</td>
                      <td>{formatMs(value.avg)}</td>
                      <td>{formatMs(value.p50)}</td>
                      <td>{formatMs(value.p90)}</td>
                      <td>{formatMs(value.p99)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>{t('insights.analytics.failures')}</h2>
            {totals && totals.failed > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setFilters((current) => ({ ...current, failed: true }))}>
                {t('insights.analytics.show_failed')}
              </Button>
            )}
          </div>
          {data && data.failures.length > 0 ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.left}>{t('insights.common.status')}</th>
                    <th>{t('insights.analytics.count')}</th>
                    <th>{t('insights.analytics.last_seen')}</th>
                    <th className={styles.left}>{t('insights.analytics.last_message')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.failures.map((row) => (
                    <tr key={String(row.statusCode)}>
                      <td className={styles.left}>
                        <span className={styles.statusFail}>{row.statusCode ?? '—'}</span>
                      </td>
                      <td>{formatCount(row.count)}</td>
                      <td>{formatTime(row.lastAt, zone, 'dayTime')}</td>
                      <td className={`${styles.left} ${styles.truncate}`} title={row.lastMessage ?? undefined}>
                        {row.lastMessage ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.muted}>{t('insights.analytics.no_failures')}</p>
          )}
        </section>
      </div>

      <RequestsExplorer connection={connection} from={bounds.from} to={bounds.to} filters={filters} zone={zone} />
    </div>
  );
}
