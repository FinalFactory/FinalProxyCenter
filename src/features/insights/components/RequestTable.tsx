import { useTranslation } from 'react-i18next';
import { useApiKeyNames } from '../apiKeyNames';
import type { RequestRow } from '../model/contracts';
import { formatCost, formatCount, formatMs, formatTime } from '../format';
import styles from '../insights.module.scss';

/** Who sent the request: client tool and IP, with the full User-Agent and session on hover. */
function ClientCell({ row, sessionLabel }: { row: RequestRow; sessionLabel: string }) {
  const text = [row.client, row.clientIp].filter(Boolean).join(' · ') || '—';
  const title = [row.userAgent, row.clientIp, row.sessionId ? `${sessionLabel}: ${row.sessionId}` : '']
    .filter(Boolean)
    .join('\n');
  return (
    <td className={`${styles.left} ${styles.truncate}`} title={title || undefined}>
      {text}
    </td>
  );
}

interface RequestTableProps {
  rows: RequestRow[];
  zone: string;
  fresh?: Set<string>;
  compact?: boolean;
}

/** Per-request log; failed rows carry a status dot plus code (never color alone). */
export function RequestTable({ rows, zone, fresh, compact = false }: RequestTableProps) {
  const { t } = useTranslation();
  const apiKeyNames = useApiKeyNames();
  if (rows.length === 0) {
    return <p className={styles.muted}>{t('insights.common.no_requests')}</p>;
  }
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.left}>{t('insights.common.time')}</th>
            <th className={styles.left}>{t('insights.common.model')}</th>
            <th className={styles.left}>{t('insights.common.account')}</th>
            {!compact && <th className={styles.left}>{t('insights.common.api_key')}</th>}
            {!compact && <th className={styles.left}>{t('insights.dimension.client')}</th>}
            <th>{t('insights.common.input')}</th>
            <th>{t('insights.common.cache_read')}</th>
            <th>{t('insights.common.output')}</th>
            <th>{t('insights.common.latency')}</th>
            {!compact && <th>{t('insights.common.ttft')}</th>}
            <th>{t('insights.common.metric_cost')}</th>
            <th className={styles.left}>{t('insights.common.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={fresh?.has(row.id) ? styles.rowFresh : undefined}>
              <td className={styles.left} title={formatTime(row.ts, zone, 'full')}>
                {formatTime(row.ts, zone, compact ? 'seconds' : 'dayTime')}
              </td>
              <td
                className={`${styles.left} ${styles.strong} ${styles.truncate}`}
                title={row.alias && row.alias !== row.model ? `${row.alias} → ${row.model}` : row.model}
              >
                {row.model}
              </td>
              <td className={`${styles.left} ${styles.truncate}`} title={row.authIndex}>
                {row.account ?? row.authType ?? row.authIndex}
              </td>
              {!compact && (
                <td className={`${styles.left} ${styles.truncate}`} title={row.apiKeyLabel ?? undefined}>
                  {(row.apiKeyHash && apiKeyNames.get(row.apiKeyHash)) ?? row.apiKeyLabel ?? '—'}
                </td>
              )}
              {!compact && <ClientCell row={row} sessionLabel={t('insights.dimension.session')} />}
              <td>{formatCount(row.tokens.input + row.tokens.cacheWrite)}</td>
              <td>{formatCount(row.tokens.cacheRead)}</td>
              <td>{formatCount(row.tokens.output)}</td>
              <td>{formatMs(row.latencyMs)}</td>
              {!compact && <td>{formatMs(row.ttftMs)}</td>}
              <td>{formatCost(row.cost)}</td>
              <td className={styles.left} title={row.failMessage ?? undefined}>
                {row.failed ? (
                  <span className={styles.statusFail}>{row.statusCode ?? t('insights.common.failed')}</span>
                ) : (
                  <span className={styles.statusOk}>{row.stream ? t('insights.common.stream') : 'OK'}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
