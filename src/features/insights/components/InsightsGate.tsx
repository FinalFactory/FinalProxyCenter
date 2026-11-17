import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { storedInsightsBase, type Connection } from '@/services/api/insights';
import { useInsightsConnection } from '../hooks/useInsightsConnection';
import styles from '../insights.module.scss';

/** Renders children once the insights companion is reachable, otherwise setup help. */
export function InsightsGate({ children }: { children: (connection: Connection) => ReactNode }) {
  const { t } = useTranslation();
  const { state, retry, setCustomBase } = useInsightsConnection();
  const [draft, setDraft] = useState(() => storedInsightsBase() ?? '');
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);

  if (state.status === 'ready') return <>{children(state.connection)}</>;
  if (state.status === 'probing') {
    return (
      <div className={styles.gate} role="status">
        <LoadingSpinner />
        <p>{t('insights.gate.probing')}</p>
      </div>
    );
  }

  return (
    <section className={styles.gate}>
      <h2>{t('insights.gate.title')}</h2>
      <p>{t('insights.gate.description')}</p>
      <ol>
        <li>{t('insights.gate.step_run')}</li>
        <li>{t('insights.gate.step_usage')}</li>
        <li>{t('insights.gate.step_open')}</li>
      </ol>
      <form
        className={styles.gateForm}
        onSubmit={(event) => {
          event.preventDefault();
          setChecking(true);
          setFailed(false);
          void setCustomBase(draft).then((ok) => {
            setChecking(false);
            setFailed(!ok);
          });
        }}
      >
        <input
          className="input"
          type="url"
          value={draft}
          placeholder="http://127.0.0.1:8318"
          aria-label={t('insights.gate.custom_base')}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" loading={checking}>
          {t('insights.gate.connect')}
        </Button>
        <Button type="button" variant="secondary" onClick={retry}>
          {t('insights.gate.retry')}
        </Button>
      </form>
      {failed && <p className={styles.errorNote}>{t('insights.gate.custom_failed')}</p>}
    </section>
  );
}
