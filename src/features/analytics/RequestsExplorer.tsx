import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { insightsApi, type Connection } from '@/services/api/insights';
import { RequestTable } from '@/features/insights/components/RequestTable';
import type { AnalyticsFilters, RequestRow, RequestsPage } from '@/features/insights/model/contracts';
import styles from '@/features/insights/insights.module.scss';

const PAGE_SIZE = 50;

interface RequestsExplorerProps {
  connection: Connection;
  from: number;
  to: number;
  filters: AnalyticsFilters;
  zone: string;
}

/** Keyset-paginated request log for the current range and filters. */
export function RequestsExplorer({ connection, from, to, filters, zone }: RequestsExplorerProps) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [next, setNext] = useState<RequestsPage['next']>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = (before: RequestsPage['next']) => ({
    from,
    to,
    limit: PAGE_SIZE,
    ...filters,
    failed: filters.failed === undefined ? null : filters.failed,
    beforeTs: before?.ts ?? null,
    beforeId: before?.id ?? null,
  });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    insightsApi
      .requests(connection, query(null), controller.signal)
      .then((page) => {
        setRows(page.rows);
        setNext(page.next);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // query is derived from these inputs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, from, to, filters]);

  const loadMore = () => {
    if (!next) return;
    setLoading(true);
    insightsApi
      .requests(connection, query(next))
      .then((page) => {
        setRows((current) => [...current, ...page.rows]);
        setNext(page.next);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  };

  return (
    <section className={styles.panel}>
      <div className={styles.panelHeader}>
        <h2 className={styles.panelTitle}>{t('insights.analytics.requests')}</h2>
        <p className={styles.panelHint}>{t('insights.analytics.requests_hint', { count: rows.length })}</p>
      </div>
      {error && <p className={styles.errorNote}>{error}</p>}
      <RequestTable rows={rows} zone={zone} />
      {next && (
        <div>
          <Button variant="secondary" size="sm" onClick={loadMore} loading={loading}>
            {t('insights.analytics.load_more')}
          </Button>
        </div>
      )}
    </section>
  );
}
