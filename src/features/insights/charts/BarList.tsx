import styles from './charts.module.scss';

export interface BarListItem {
  key: string;
  label: string;
  value: number;
  color: string;
  detail?: string;
}

interface BarListProps {
  items: BarListItem[];
  format: (value: number) => string;
  onSelect?: (key: string) => void;
  selectLabel?: (label: string) => string;
  emptyLabel: string;
}

/** Ranked horizontal bars with value and share; rows filter the page when clickable. */
export function BarList({ items, format, onSelect, selectLabel, emptyLabel }: BarListProps) {
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const max = items.reduce((peak, item) => Math.max(peak, item.value), 0);
  if (items.length === 0 || max <= 0) {
    return <p className={styles.empty} style={{ position: 'static', padding: 24 }}>{emptyLabel}</p>;
  }
  return (
    <ul className={styles.barList}>
      {items.map((item) => {
        const content = (
          <>
            <span
              className={styles.barFill}
              style={{ width: `${(item.value / max) * 100}%`, background: item.color }}
              aria-hidden="true"
            />
            <span className={styles.barLabel}>
              <span className={styles.swatch} style={{ background: item.color }} aria-hidden="true" />
              <span title={item.detail ?? item.label}>{item.label}</span>
            </span>
            <span className={styles.barValue}>
              {format(item.value)}
              <span className={styles.barShare}>
                {total > 0 ? `${((item.value / total) * 100).toFixed(1)}%` : ''}
              </span>
            </span>
          </>
        );
        return (
          <li key={item.key}>
            {onSelect ? (
              <button
                type="button"
                className={styles.barRow}
                onClick={() => onSelect(item.key)}
                aria-label={selectLabel ? selectLabel(item.label) : item.label}
              >
                {content}
              </button>
            ) : (
              <div className={styles.barRow}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
