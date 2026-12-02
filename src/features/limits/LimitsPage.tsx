import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { insightsApi, type Connection } from '@/services/api/insights';
import { InsightsGate } from '@/features/insights/components/InsightsGate';
import { browserTimeZone, formatSpan, formatTime } from '@/features/insights/format';
import type { CombinedWindow } from '@/features/insights/model/combinedForecast';
import type { LimitsResponse } from '@/features/insights/model/contracts';
import { CombinedPanel } from './CombinedPanel';
import { planLabel } from './planLabel';
import { WindowPanel } from './WindowPanel';
import styles from '@/features/insights/insights.module.scss';
import limitStyles from './limits.module.scss';

const REFRESH_MS = 60_000;

export function LimitsPage() {
  return <InsightsGate>{(connection) => <LimitsView connection={connection} />}</InsightsGate>;
}

function LimitsView({ connection }: { connection: Connection }) {
  const { t } = useTranslation();
  const zone = useMemo(() => browserTimeZone(), []);
  const [data, setData] = useState<LimitsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sampling, setSampling] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    (signal?: AbortSignal) =>
      insightsApi
        .limits(connection, zone, signal)
        .then((response) => {
          setData(response);
          setError(null);
          setNow(Date.now());
        })
        .catch((reason: unknown) => {
          if (!signal?.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        }),
    [connection, zone]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => void load(controller.signal), REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);

  const refresh = useCallback(() => void load(), [load]);
  useHeaderRefresh(refresh);

  const sampleNow = async () => {
    setSampling(true);
    try {
      setData(await insightsApi.refreshQuota(connection, zone));
      setNow(Date.now());
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSampling(false);
    }
  };

  const quota = data?.quota;
  const combinedByProvider = useMemo(() => {
    const groups = new Map<string, CombinedWindow[]>();
    // An older companion does not send combined windows.
    for (const combined of data?.combined ?? []) {
      groups.set(combined.provider, [...(groups.get(combined.provider) ?? []), combined]);
    }
    return [...groups.entries()];
  }, [data]);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>{t('insights.limits.title')}</h1>
          <p className={styles.subtitle}>{t('insights.limits.subtitle')}</p>
        </div>
        <div className={styles.actions}>
          {quota && (
            <span className={styles.meta}>
              {quota.lastRun
                ? t('insights.limits.last_sample', { span: formatSpan(now - quota.lastRun) })
                : t('insights.limits.never_sampled')}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void sampleNow()}
            loading={sampling}
            disabled={quota ? !quota.enabled : false}
          >
            {t('insights.limits.sample_now')}
          </Button>
        </div>
      </header>

      {error && <p className={styles.errorNote}>{error}</p>}
      {quota && !quota.enabled && <p className={styles.note}>{t('insights.limits.sampling_disabled')}</p>}
      {quota && quota.errors.length > 0 && (
        <div className={styles.errorNote}>
          {t('insights.limits.sampling_errors')}
          <ul className={limitStyles.errorList}>
            {quota.errors.map((item) => (
              <li key={`${item.account}-${item.message}`}>
                <b>{item.account === '*' ? t('insights.limits.all_accounts') : item.account}</b>: {item.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {data && data.accounts.length === 0 && (
        <section className={styles.gate}>
          <h2>{t('insights.limits.empty_title')}</h2>
          <p>{t('insights.limits.empty_description')}</p>
        </section>
      )}

      {combinedByProvider.map(([provider, windows]) => (
        <section key={`combined-${provider}`} className={limitStyles.account}>
          <header className={limitStyles.accountHeader}>
            <div className={styles.titleBlock}>
              <h2 className={limitStyles.accountName}>
                {t('insights.limits.combined_title', { provider })}
              </h2>
              <div className={styles.meta}>
                <span className={styles.pill}>
                  {t('insights.limits.combined_accounts', {
                    count: Math.max(...windows.map((window) => window.accounts.length)),
                  })}
                </span>
              </div>
            </div>
          </header>
          <div className={limitStyles.windows}>
            {windows.map((combined) => (
              <CombinedPanel key={combined.key} combined={combined} now={now} zone={zone} />
            ))}
          </div>
        </section>
      ))}

      {data?.accounts.map(({ account, windows }) => (
        <section key={account.authIndex} className={limitStyles.account}>
          <header className={limitStyles.accountHeader}>
            <div className={styles.titleBlock}>
              <h2 className={limitStyles.accountName}>{account.name}</h2>
              <div className={styles.meta}>
                <span className={styles.pill}>{account.provider}</span>
                {account.plan && (
                  <span className={styles.pill}>{planLabel(t, account.provider, account.plan)}</span>
                )}
                {account.email && account.email !== account.name && <span>{account.email}</span>}
                {account.lastSample && (
                  <span title={formatTime(account.lastSample, zone, 'full')}>
                    {t('insights.limits.sampled_ago', { span: formatSpan(now - account.lastSample) })}
                  </span>
                )}
              </div>
            </div>
          </header>
          <div className={limitStyles.windows}>
            {windows.map((insight) => (
              <WindowPanel key={insight.key} insight={insight} now={now} zone={zone} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
