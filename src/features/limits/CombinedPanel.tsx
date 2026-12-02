import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { LineChart, type LineSeries } from '@/features/insights/charts/LineChart';
import { DASH, formatPct, formatSpan, formatTime } from '@/features/insights/format';
import { DAY_MS } from '@/features/insights/model/calendar';
import type {
  CombinedAccount,
  CombinedScenario,
  CombinedWindow,
} from '@/features/insights/model/combinedForecast';
import styles from '@/features/insights/insights.module.scss';
import { windowTitle } from './windowTitle';
import limitStyles from './limits.module.scss';

interface CombinedPanelProps {
  combined: CombinedWindow;
  now: number;
  zone: string;
}

const toneOf = (used: number) => (used >= 90 ? 'critical' : used >= 70 ? 'warning' : 'good');

/** The quota page's plan label: `claude_quota.plan_max20`, `codex_quota.plan_pro` and so on. */
const planLabelKey = (provider: CombinedWindow['provider'], plan: string) =>
  provider === 'claude' ? `claude_quota.${plan}` : `codex_quota.plan_${plan}`;

/** One limit forecast over every account of a provider that has it. */
export function CombinedPanel({ combined, now, zone }: CombinedPanelProps) {
  const { t } = useTranslation();
  const { accounts, used, average, recent, history, horizon, lengthMs } = combined;
  const title = windowTitle(t, combined);
  const verdict = average ?? recent;
  const planLabel = (account: CombinedAccount) =>
    account.plan === null
      ? t('insights.limits.plan_unknown')
      : t(planLabelKey(combined.provider, account.plan), { defaultValue: account.plan });
  const nextReset = accounts
    .map((account) => account.resetsAt)
    .filter((reset): reset is number => reset !== null && reset > now)
    .sort((a, b) => a - b)[0];
  const windowDays = lengthMs / DAY_MS;

  const chart = useMemo(() => {
    if (used === null) return null;
    const series: LineSeries[] = [
      {
        id: 'combined',
        label: t('insights.limits.combined_use'),
        color: 'var(--viz-cat-1)',
        step: true,
        points: history.map((point) => ({ x: point.time, y: point.used })),
      },
    ];
    if (average) {
      series.push({
        id: 'average',
        label: t('insights.limits.average_forecast'),
        color: 'var(--viz-cat-2)',
        dashed: true,
        points: average.path.map((point) => ({ x: point.time, y: point.used })),
      });
    }
    if (recent) {
      series.push({
        id: 'recent',
        label: t('insights.limits.recent_forecast'),
        color: 'var(--viz-cat-1)',
        dashed: true,
        points: recent.path.map((point) => ({ x: point.time, y: point.used })),
      });
    }
    const start = now - lengthMs;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => start + fraction * (horizon - start));
    return { series, start, ticks };
  }, [used, history, average, recent, now, lengthMs, horizon, t]);

  const outcome = (scenario: CombinedScenario | null) => {
    if (!scenario) return { value: DASH, note: null };
    if (scenario.runsOutAt !== null) {
      return {
        value: t('insights.limits.runs_out_in', { span: formatSpan(scenario.runsOutAt - now) }),
        note:
          scenario.resumesAt !== null
            ? t('insights.limits.out_until', {
                span: formatSpan(scenario.resumesAt - scenario.runsOutAt),
                time: formatTime(scenario.resumesAt, zone, 'dayTime'),
              })
            : t('insights.limits.out_for', { span: formatSpan(scenario.blockedMs) }),
      };
    }
    return {
      value: t('insights.limits.lasts'),
      note: t('insights.limits.lowest_left', {
        value: formatPct(scenario.lowest),
        time: formatTime(scenario.lowestAt, zone, 'dayTime'),
      }),
    };
  };
  const atAverage = outcome(average);
  const atRecent = outcome(recent);

  return (
    <article className={`${styles.panel} ${limitStyles.window}`}>
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>{title}</h3>
        {verdict && (
          <span className={styles.pill}>
            <span
              className={`${styles.dot} ${styles[verdict.runsOutAt !== null ? 'dotWarn' : 'dotLive']}`}
              aria-hidden="true"
            />
            {verdict.runsOutAt !== null
              ? t('insights.limits.runs_out_in', { span: formatSpan(verdict.runsOutAt - now) })
              : t('insights.limits.lasts_until', { time: formatTime(horizon, zone, 'weekday') })}
          </span>
        )}
      </div>

      <div className={limitStyles.headline}>
        <span className={limitStyles.used}>{formatPct(used)}</span>
        <span className={limitStyles.resets}>
          {nextReset !== undefined
            ? t('insights.limits.combined_next_reset', {
                count: accounts.length,
                span: formatSpan(nextReset - now),
              })
            : t('insights.limits.combined_accounts', { count: accounts.length })}
        </span>
      </div>
      <div className={limitStyles.pool} role="img" aria-label={t('insights.limits.capacity_share')}>
        {accounts
          .filter((account) => account.share !== null)
          .map((account) => (
            <span
              key={account.authIndex}
              className={limitStyles.poolSegment}
              style={{ flexGrow: account.share! }}
              title={`${account.name}: ${formatPct(account.usedPercent)}`}
            >
              <span
                className={`${limitStyles.meterFill} ${limitStyles[toneOf(account.usedPercent)]}`}
                style={{ width: `${Math.min(100, account.usedPercent)}%` }}
              />
            </span>
          ))}
      </div>

      {used === null ? (
        <p className={styles.panelHint}>{t('insights.limits.combined_plans_unknown')}</p>
      ) : (
        <dl className={limitStyles.facts}>
          <div>
            <dt>{t('insights.limits.at_average_use')}</dt>
            <dd>
              {atAverage.value}
              {atAverage.note && <small>{atAverage.note}</small>}
            </dd>
          </div>
          <div>
            <dt>{t('insights.limits.at_recent_rate')}</dt>
            <dd>
              {atRecent.value}
              {atRecent.note && <small>{atRecent.note}</small>}
            </dd>
          </div>
          <div>
            <dt>{t('insights.limits.use_per_window')}</dt>
            <dd>
              {formatPct(average ? average.ratePerDay * windowDays : null)}
              {(average || recent) && (
                <small>
                  {t('insights.limits.use_per_day', {
                    average: formatPct(average?.ratePerDay, 1),
                    recent: formatPct(recent?.ratePerDay, 1),
                  })}
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>{t('insights.limits.expires_unused')}</dt>
            <dd>
              {formatPct(average?.expiresUnused)}
              <small>{t('insights.limits.expires_note')}</small>
            </dd>
          </div>
        </dl>
      )}

      {chart && (
        <LineChart
          series={chart.series}
          xMin={chart.start}
          xMax={horizon}
          yMax={100}
          limit={100}
          now={now}
          formatX={(x) => formatTime(x, zone, 'dayTime')}
          formatTick={(x) => formatTime(x, zone, 'day')}
          formatY={(y) => formatPct(y)}
          xTicks={chart.ticks}
          ariaLabel={t('insights.limits.combined_burn_up', { window: title })}
          tableLabel={t('insights.common.table_view')}
          xLabel={t('insights.common.time')}
          height={180}
        />
      )}

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.left}>{t('insights.limits.account')}</th>
              <th className={styles.left}>{t('insights.limits.plan')}</th>
              <th>{t('insights.limits.capacity_share')}</th>
              <th>{t('insights.limits.used_now')}</th>
              <th>{t('insights.limits.resets')}</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.authIndex}>
                <td className={styles.left}>{account.name}</td>
                <td className={styles.left}>{planLabel(account)}</td>
                <td className={styles.strong}>{formatPct(account.share)}</td>
                <td>{formatPct(account.usedPercent)}</td>
                <td>
                  {account.resetsAt !== null ? formatTime(account.resetsAt, zone, 'dayTime') : DASH}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.panelHint}>{t('insights.limits.combined_hint')}</p>
    </article>
  );
}
