import { useState } from 'react';
import { TableView } from './TableView';
import styles from './charts.module.scss';

interface HeatmapProps {
  /** 7 rows (Monday first) × 24 local hours. */
  values: number[][];
  weekdayLabels: string[];
  format: (value: number) => string;
  cellLabel: (weekday: string, hour: number, value: string) => string;
  lowLabel: string;
  highLabel: string;
  tableLabel: string;
  hourLabel: string;
}

/** Weekday × hour activity, sequential single hue (light → dark), with a table view. */
export function Heatmap({
  values,
  weekdayLabels,
  format,
  cellLabel,
  lowLabel,
  highLabel,
  tableLabel,
  hourLabel,
}: HeatmapProps) {
  const [active, setActive] = useState<string | null>(null);
  const max = values.flat().reduce((peak, value) => Math.max(peak, value), 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className={styles.heatmap} role="img" aria-label={tableLabel} onMouseLeave={() => setActive(null)}>
        <span />
        {Array.from({ length: 24 }, (_, hour) => (
          <span key={hour} className={styles.heatColLabel}>
            {hour % 3 === 0 ? hour : ''}
          </span>
        ))}
        {values.map((row, weekday) => (
          <div key={weekday} style={{ display: 'contents' }}>
            <span className={styles.heatRowLabel}>{weekdayLabels[weekday]}</span>
            {row.map((value, hour) => {
              const intensity = max > 0 ? value / max : 0;
              const label = cellLabel(weekdayLabels[weekday], hour, format(value));
              return (
                <span
                  key={hour}
                  className={styles.heatCell}
                  title={label}
                  onMouseEnter={() => setActive(label)}
                  style={
                    value > 0
                      ? {
                          background: `color-mix(in oklab, var(--viz-cat-1) ${Math.round(
                            12 + intensity * 88
                          )}%, var(--bg-tertiary))`,
                        }
                      : undefined
                  }
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className={styles.heatScale}>
        <span>{lowLabel}</span>
        <span className={styles.heatScaleBar} aria-hidden="true" />
        <span>{highLabel}</span>
        <span style={{ marginLeft: 'auto', color: 'var(--text-secondary)' }} role="status">
          {active ?? ''}
        </span>
      </div>
      <TableView label={tableLabel}>
        {() => (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{hourLabel}</th>
                {weekdayLabels.map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 24 }, (_, hour) => (
                <tr key={hour}>
                  <th scope="row">{`${String(hour).padStart(2, '0')}:00`}</th>
                  {values.map((row, weekday) => (
                    <td key={weekday}>{format(row[hour])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </TableView>
    </div>
  );
}
