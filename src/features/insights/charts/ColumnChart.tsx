import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { niceAxisMax, ticks as axisTicks, tooltipShift } from './scale';
import { TableView } from './TableView';
import styles from './charts.module.scss';

export interface ColumnSeries {
  id: string;
  label: string;
  color: string;
}

export interface ColumnPoint {
  key: string | number;
  /** Tooltip and table row title. */
  title: string;
  values: Record<string, number>;
  dimmed?: boolean;
}

interface ColumnChartProps {
  series: ColumnSeries[];
  points: ColumnPoint[];
  format: (value: number) => string;
  ariaLabel: string;
  xTicks: Array<{ index: number; label: string }>;
  /** Legend values per series id (period totals). */
  legendValues?: Record<string, string>;
  tableLabel: ReactNode;
  tableTimeLabel: string;
  totalLabel: string;
  emptyLabel?: string;
  height?: number;
  animate?: boolean;
  footer?: (point: ColumnPoint) => ReactNode;
}

/** Stacked columns over time; first series sits on the baseline. */
export function ColumnChart({
  series,
  points,
  format,
  ariaLabel,
  xTicks,
  legendValues,
  tableLabel,
  tableTimeLabel,
  totalLabel,
  emptyLabel,
  height,
  animate = true,
  footer,
}: ColumnChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const totals = useMemo(
    () => points.map((point) => series.reduce((sum, s) => sum + (point.values[s.id] ?? 0), 0)),
    [points, series]
  );
  const peak = totals.reduce((max, value) => Math.max(max, value), 0);
  const scaleMax = niceAxisMax(peak);
  const grid = axisTicks(scaleMax);
  const dense = points.length > 90;
  const activePoint = active === null ? null : points[active];

  return (
    <figure className={styles.chart} style={height ? ({ '--chart-height': `${height}px` } as CSSProperties) : undefined}>
      {series.length > 1 && (
        <figcaption className={styles.legend}>
          {series.map((s) => (
            <span key={s.id} className={styles.legendItem}>
              <span className={styles.swatch} style={{ background: s.color }} aria-hidden="true" />
              <span className={styles.legendLabel} title={s.label}>
                {s.label}
              </span>
              {legendValues?.[s.id] !== undefined && (
                <b className={styles.legendValue}>{legendValues[s.id]}</b>
              )}
            </span>
          ))}
        </figcaption>
      )}

      <div className={styles.plot}>
        <div className={styles.yAxis} aria-hidden="true">
          {grid.map((tick) => (
            <span key={tick.ratio} className={styles.yTick} style={{ top: `${(1 - tick.ratio) * 100}%` }}>
              {format(tick.value)}
            </span>
          ))}
        </div>
        <div className={styles.canvas}>
          <div className={styles.gridlines} aria-hidden="true">
            {grid.map((tick) => (
              <span key={tick.ratio} className={styles.gridline} style={{ top: `${(1 - tick.ratio) * 100}%` }} />
            ))}
          </div>
          <div
            className={`${styles.columns} ${dense ? styles.columnsDense : ''}`}
            role="img"
            aria-label={ariaLabel}
            onMouseLeave={() => setActive(null)}
          >
            {points.map((point, index) => {
              const visible = series.filter((s) => (point.values[s.id] ?? 0) > 0);
              const delay =
                animate && points.length > 1 ? Math.round((index / (points.length - 1)) * 360) : 0;
              return (
                <div
                  key={point.key}
                  className={[
                    styles.column,
                    active === index ? styles.columnActive : '',
                    point.dimmed ? styles.columnDimmed : '',
                  ].join(' ')}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => setActive((current) => (current === index ? null : index))}
                >
                  <div
                    className={`${styles.stack} ${animate ? styles.stackAnimated : ''}`}
                    style={{ '--bar-delay': `${delay}ms` } as CSSProperties}
                  >
                    {visible.map((s, position) => (
                      <span
                        key={s.id}
                        className={[
                          styles.segment,
                          position === visible.length - 1 ? styles.segmentTop : '',
                          position > 0 ? styles.segmentGap : '',
                        ].join(' ')}
                        style={{
                          height: `${((point.values[s.id] ?? 0) / scaleMax) * 100}%`,
                          background: s.color,
                        }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {peak === 0 && emptyLabel && <p className={styles.empty}>{emptyLabel}</p>}
          {activePoint && (
            <div
              className={styles.tooltip}
              style={{
                left: `${((active! + 0.5) / points.length) * 100}%`,
                transform: tooltipShift((active! + 0.5) / points.length),
              }}
              role="status"
            >
              <span className={styles.tooltipTitle}>{activePoint.title}</span>
              {[...series].reverse().map((s) => (
                <span key={s.id} className={styles.tooltipRow}>
                  <span className={styles.swatch} style={{ background: s.color }} aria-hidden="true" />
                  <span>{s.label}</span>
                  <b>{format(activePoint.values[s.id] ?? 0)}</b>
                </span>
              ))}
              {(series.length > 1 || footer) && (
                <span className={styles.tooltipFoot}>
                  {footer ? footer(activePoint) : `${totalLabel} ${format(totals[active!])}`}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className={styles.xAxis} aria-hidden="true">
        {xTicks.map((tick) => (
          <span
            key={tick.index}
            className={styles.xTick}
            style={{ left: `${((tick.index + 0.5) / Math.max(1, points.length)) * 100}%` }}
          >
            {tick.label}
          </span>
        ))}
      </div>

      <TableView label={tableLabel}>
        {() => (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{tableTimeLabel}</th>
                {series.map((s) => (
                  <th key={s.id} scope="col">
                    {s.label}
                  </th>
                ))}
                {series.length > 1 && <th scope="col">{totalLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {points.map((point, index) => (
                <tr key={point.key}>
                  <th scope="row">{point.title}</th>
                  {series.map((s) => (
                    <td key={s.id}>{format(point.values[s.id] ?? 0)}</td>
                  ))}
                  {series.length > 1 && <td>{format(totals[index])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </TableView>
    </figure>
  );
}
