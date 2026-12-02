import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ColumnChart, type ColumnPoint } from '@/features/insights/charts/ColumnChart';
import { LineChart, type LineSeries } from '@/features/insights/charts/LineChart';
import {
  DASH,
  formatCost,
  formatCount,
  formatPct,
  formatSpan,
  formatTime,
} from '@/features/insights/format';
import { DAY_MS } from '@/features/insights/model/calendar';
import type { LimitDay, WindowInsight } from '@/features/insights/model/contracts';
import { recentForecastPath } from '@/features/insights/model/limitAnalysis';
import styles from '@/features/insights/insights.module.scss';
import { windowTitle } from './windowTitle';
import limitStyles from './limits.module.scss';

const PACE_TONE = {
  onTrack: 'dotLive',
  behind: 'dotLive',
  ahead: 'dotWarn',
  unknown: '',
} as const;

interface WindowPanelProps {
  insight: WindowInsight;
  now: number;
  zone: string;
}

export function WindowPanel({ insight, now, zone }: WindowPanelProps) {
  const { t } = useTranslation();
  const { window, pace, recent, average, current, previous, days, resets, usage } = insight;
  const title = windowTitle(t, insight);
  const long = (window.lengthMs ?? 0) > DAY_MS;
  const used = window.usedPercent;
  const tone = used >= 90 ? 'critical' : used >= 70 ? 'warning' : 'good';
  const resetIn = window.resetsAt !== null ? window.resetsAt - now : null;

  const burnUp = useMemo(() => {
    if (!current) return null;
    const color = 'var(--viz-cat-1)';
    const series: LineSeries[] = [
      {
        id: 'current',
        label: t('insights.limits.this_window'),
        color,
        step: false,
        points: current.points.map((point) => ({
          x: point.time,
          y: point.used,
          estimated: point.origin === 'estimated',
        })),
      },
    ];
    if (previous) {
      const shift = current.start - previous.start;
      series.push({
        id: 'previous',
        label: t('insights.limits.previous_window'),
        color: 'var(--viz-cat-2)',
        muted: true,
        points: previous.points.map((point) => ({
          x: point.time + shift,
          y: point.used,
          estimated: point.origin === 'estimated',
        })),
      });
    }
    series.push({
      id: 'pace',
      label: t('insights.limits.even_pace'),
      color: 'var(--text-tertiary)',
      guide: true,
      points: [
        { x: current.start, y: 0 },
        { x: current.reset, y: 100 },
      ],
    });
    if (recent && current.reset > now) {
      series.push({
        id: 'forecast',
        label: t('insights.limits.recent_forecast'),
        color,
        dashed: true,
        points: recentForecastPath(recent, used, now, current.reset).map((point) => ({
          x: point.time,
          y: point.used,
        })),
      });
    }
    const span = current.reset - current.start;
    // Clock labels are wider than dates, so short windows get fewer ticks to stay legible on phones.
    const fractions = span > DAY_MS ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1];
    const ticks = fractions.map((fraction) => current.start + fraction * span);
    return { series, ticks, style: span > DAY_MS ? ('weekday' as const) : ('time' as const) };
  }, [current, previous, recent, now, used, t]);

  const dayChart = days && long ? buildDayChart(days.current, zone) : null;

  const paceLabel =
    pace.state === 'unknown'
      ? t('insights.limits.pace_unknown')
      : t(`insights.limits.pace_${pace.state}`, {
          delta: formatPct(Math.abs(pace.delta ?? 0)),
        });

  return (
    <article className={`${styles.panel} ${limitStyles.window}`}>
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>{title}</h3>
        <span className={styles.pill}>
          {PACE_TONE[pace.state] && (
            <span className={`${styles.dot} ${styles[PACE_TONE[pace.state]]}`} aria-hidden="true" />
          )}
          {paceLabel}
        </span>
      </div>

      <div className={limitStyles.headline}>
        <span className={limitStyles.used}>{formatPct(used)}</span>
        <span className={limitStyles.resets}>
          {resetIn !== null
            ? t('insights.limits.resets_in', {
                span: formatSpan(resetIn),
                time: formatTime(window.resetsAt!, zone, long ? 'weekday' : 'time'),
              })
            : t('insights.limits.no_reset')}
        </span>
      </div>
      <div
        className={limitStyles.meter}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
        aria-label={title}
      >
        <span className={`${limitStyles.meterFill} ${limitStyles[tone]}`} style={{ width: `${Math.min(100, used)}%` }} />
        {pace.elapsedFraction !== undefined && (
          <span
            className={limitStyles.meterPace}
            style={{ left: `${Math.min(100, pace.elapsedFraction * 100)}%` }}
            title={t('insights.limits.even_pace')}
          />
        )}
      </div>

      <dl className={limitStyles.facts}>
        <div>
          <dt>{t('insights.limits.at_current_pace')}</dt>
          <dd>
            {pace.projection !== undefined
              ? t('insights.limits.limit_in', { span: formatSpan(pace.projection - now) })
              : pace.state === 'unknown'
                ? DASH
                : t('insights.limits.lasts_until_reset')}
          </dd>
        </div>
        <div>
          <dt>{t('insights.limits.recent_forecast')}</dt>
          <dd>
            {recent ? formatPct(recent.useAtReset) : DASH}
            {recent?.reachesLimit && (
              <small>
                {t('insights.limits.hits_limit', { span: formatSpan(recent.reachesLimit - now) })}
              </small>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('insights.limits.average_at_reset')}</dt>
          <dd>{formatPct(average)}</dd>
        </div>
        {days && long && (
          <div>
            <dt>{t('insights.limits.today_budget')}</dt>
            <dd>
              {formatPct(days.todayBudget, 1)}
              <small>
                {t('insights.limits.today_used', { value: formatPct(days.today, 1) })}
              </small>
            </dd>
          </div>
        )}
        {days && long && (
          <div>
            <dt>{t('insights.limits.later_budget')}</dt>
            <dd>
              {formatPct(days.laterBudget, 1)}
              <small>{t('insights.limits.even_pace_day', { value: formatPct(days.evenPace, 1) })}</small>
            </dd>
          </div>
        )}
        <div>
          <dt>{t('insights.limits.window_usage')}</dt>
          <dd>
            {usage ? formatCost(usage.cost) : DASH}
            {usage && (
              <small>
                {t('insights.limits.window_tokens', {
                  tokens: formatCount(usage.total),
                  requests: formatCount(usage.requests),
                })}
              </small>
            )}
          </dd>
        </div>
      </dl>

      {burnUp && current && (
        <LineChart
          series={burnUp.series}
          xMin={current.start}
          xMax={current.reset}
          yMax={100}
          limit={100}
          now={now}
          formatX={(x) => formatTime(x, zone, burnUp.style === 'weekday' ? 'dayTime' : 'time')}
          formatTick={(x) => formatTime(x, zone, burnUp.style === 'weekday' ? 'day' : 'time')}
          formatY={(y) => formatPct(y)}
          xTicks={burnUp.ticks}
          ariaLabel={t('insights.limits.burn_up', { window: title })}
          tableLabel={t('insights.common.table_view')}
          xLabel={t('insights.common.time')}
          height={180}
        />
      )}

      {dayChart && (
        <div className={limitStyles.section}>
          <h4 className={limitStyles.sectionTitle}>{t('insights.limits.daily_use')}</h4>
          <ColumnChart
            series={[{ id: 'used', label: t('insights.limits.used_per_day'), color: 'var(--viz-cat-1)' }]}
            points={dayChart.points}
            format={(value) => formatPct(value, 1)}
            ariaLabel={t('insights.limits.daily_use')}
            xTicks={dayChart.ticks}
            tableLabel={t('insights.common.table_view')}
            tableTimeLabel={t('insights.common.day')}
            totalLabel={t('insights.common.total')}
            height={120}
            footer={(point) => {
              const day = days!.current.find((candidate) => candidate.start === point.key);
              return day?.budget !== null && day?.budget !== undefined
                ? t('insights.limits.day_budget', { value: formatPct(day.budget, 1) })
                : t('insights.limits.even_pace_day', { value: formatPct(day?.evenPace ?? null, 1) });
            }}
          />
        </div>
      )}

      {resets && resets.rows.length > 0 && (
        <div className={limitStyles.section}>
          <h4 className={limitStyles.sectionTitle}>{t('insights.limits.reset_history')}</h4>
          <p className={styles.panelHint}>
            {t('insights.limits.reset_summary', {
              count: resets.totals.finished,
              value: formatCost(resets.totals.apiValue),
              early: resets.totals.early,
              median: formatSpan(resets.medianDurationMs),
            })}
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.left}>{t('insights.limits.period')}</th>
                  <th>{t('insights.limits.final_use')}</th>
                  <th>{t('insights.analytics.api_value')}</th>
                  <th>{t('insights.limits.value_per_percent')}</th>
                  <th>{t('insights.common.metric_tokens')}</th>
                  <th>{t('insights.limits.unused')}</th>
                  <th className={styles.left}>{t('insights.limits.notes')}</th>
                </tr>
              </thead>
              <tbody>
                {[...resets.rows].reverse().map((row) => (
                  <tr key={row.start}>
                    <td className={styles.left}>
                      {formatTime(row.start, zone, 'day')} – {formatTime(row.end, zone, 'day')}
                    </td>
                    <td className={styles.strong}>
                      {formatPct(row.final)}
                      {row.finalOrigin === 'estimated' ? '*' : ''}
                    </td>
                    <td>{formatCost(row.apiValue)}</td>
                    <td>{row.valuePerPercent ? formatCost(row.valuePerPercent.apiValue) : DASH}</td>
                    <td>{formatCount(row.tokens.total)}</td>
                    <td>{row.unused ? formatPct(row.unused.percent) : DASH}</td>
                    <td className={styles.left}>
                      {[
                        row.running ? t('insights.limits.running') : null,
                        row.early ? t('insights.limits.early_reset') : null,
                        row.reachedLimit !== null ? t('insights.limits.hit_limit') : null,
                        row.gift ? t('insights.limits.gift', { value: formatPct(row.gift.percent) }) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || DASH}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.panelHint}>{t('insights.limits.estimated_note')}</p>
        </div>
      )}
    </article>
  );
}

function buildDayChart(days: LimitDay[], zone: string) {
  const points: ColumnPoint[] = days.map((day) => ({
    key: day.start,
    title: formatTime(day.start, zone, 'weekday'),
    values: { used: day.used ?? 0 },
    dimmed: day.isFuture || day.isToday,
  }));
  const ticks = days.map((day, index) => ({
    index,
    label: formatTime(day.start, zone, 'shortWeekday'),
  }));
  return { points, ticks };
}
