import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { niceAxisMax, ticks as axisTicks, tooltipShift } from './scale';
import { TableView } from './TableView';
import styles from './charts.module.scss';

export interface LinePoint {
  x: number;
  y: number;
  /** Estimated points are drawn dashed. */
  estimated?: boolean;
}

export interface LineSeries {
  id: string;
  label: string;
  color: string;
  points: LinePoint[];
  dashed?: boolean;
  muted?: boolean;
  /** Draw as a step function (cumulative samples). */
  step?: boolean;
  /** Hide from the legend and tooltip (guides such as even pace). */
  guide?: boolean;
}

interface LineChartProps {
  series: LineSeries[];
  xMin: number;
  xMax: number;
  yMax?: number;
  formatX: (x: number) => string;
  /** Short axis labels; tooltips and the table keep formatX. */
  formatTick?: (x: number) => string;
  formatY: (y: number) => string;
  xTicks: number[];
  ariaLabel: string;
  tableLabel: ReactNode;
  xLabel: string;
  height?: number;
  /** A vertical "now" marker. */
  now?: number;
  /** A horizontal limit line (e.g. 100%). */
  limit?: number;
  legendValues?: Record<string, string>;
}

const WIDTH = 1000;
const PAD_TOP = 8;

function pathFor(points: LinePoint[], x: (v: number) => number, y: (v: number) => number, step: boolean) {
  let d = '';
  points.forEach((point, index) => {
    const px = x(point.x).toFixed(1);
    const py = y(point.y).toFixed(1);
    if (index === 0) d += `M${px},${py}`;
    else if (step) d += `H${px}V${py}`;
    else d += `L${px},${py}`;
  });
  return d;
}

/** Nearest y of a series at x (last point at or before x). */
function valueAt(points: LinePoint[], x: number): LinePoint | null {
  let found: LinePoint | null = null;
  for (const point of points) {
    if (point.x <= x) found = point;
    else break;
  }
  return found;
}

/** Time series lines on one y-axis with crosshair tooltip, legend and table view. */
export function LineChart({
  series,
  xMin,
  xMax,
  yMax,
  formatX,
  formatTick = formatX,
  formatY,
  xTicks,
  ariaLabel,
  tableLabel,
  xLabel,
  height = 220,
  now,
  limit,
  legendValues,
}: LineChartProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(
    limit ?? 0,
    ...series.flatMap((s) => s.points.map((p) => p.y)),
    0
  );
  const top = yMax ?? niceAxisMax(peak);
  const grid = axisTicks(top);
  const spanX = Math.max(1, xMax - xMin);
  const plotHeight = height - PAD_TOP;
  const x = (value: number) => ((value - xMin) / spanX) * WIDTH;
  const y = (value: number) => PAD_TOP + (1 - Math.min(value, top) / top) * plotHeight;
  const visible = series.filter((s) => !s.guide);

  const paths = useMemo(
    () =>
      series.flatMap((s) => {
        // Split measured and estimated runs so estimates render dashed.
        const runs: Array<{ dashed: boolean; points: LinePoint[] }> = [];
        for (const point of s.points) {
          const dashed = Boolean(s.dashed || point.estimated);
          const last = runs[runs.length - 1];
          if (last && last.dashed === dashed) last.points.push(point);
          else runs.push({ dashed, points: last ? [last.points[last.points.length - 1], point] : [point] });
        }
        return runs.map((run, index) => ({ key: `${s.id}-${index}`, series: s, ...run }));
      }),
    [series]
  );

  const hoverRows =
    hover === null
      ? []
      : visible
          .map((s) => ({ s, point: valueAt(s.points, hover) }))
          .filter((row): row is { s: LineSeries; point: LinePoint } => row.point !== null);

  return (
    <figure className={styles.chart} style={{ '--chart-height': `${height}px` } as CSSProperties}>
      {visible.length > 1 && (
        <figcaption className={styles.legend}>
          {visible.map((s) => (
            <span key={s.id} className={styles.legendItem}>
              <span
                className={`${styles.swatchLine} ${s.dashed ? styles.swatchDashed : ''}`}
                style={{ borderColor: s.color }}
                aria-hidden="true"
              />
              <span className={styles.legendLabel}>{s.label}</span>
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
            <span
              key={tick.ratio}
              className={styles.yTick}
              style={{ top: `${((PAD_TOP + (1 - tick.ratio) * plotHeight) / height) * 100}%` }}
            >
              {formatY(tick.value)}
            </span>
          ))}
        </div>
        <div
          className={styles.svgWrap}
          ref={wrap}
          onMouseMove={(event) => {
            const box = wrap.current?.getBoundingClientRect();
            if (!box || box.width === 0) return;
            const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
            setHover(xMin + fraction * spanX);
          }}
          onMouseLeave={() => setHover(null)}
        >
          <svg
            className={styles.svg}
            viewBox={`0 0 ${WIDTH} ${height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={ariaLabel}
          >
            {grid.map((tick, index) => (
              <line
                key={tick.ratio}
                className={`${styles.svgGrid} ${index === grid.length - 1 ? styles.svgBase : ''}`}
                x1={0}
                x2={WIDTH}
                y1={y(tick.value)}
                y2={y(tick.value)}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {limit !== undefined && (
              <line
                className={styles.svgLimit}
                x1={0}
                x2={WIDTH}
                y1={y(limit)}
                y2={y(limit)}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {now !== undefined && now > xMin && now < xMax && (
              <line className={styles.svgNow} x1={x(now)} x2={x(now)} y1={PAD_TOP} y2={height} vectorEffect="non-scaling-stroke" />
            )}
            {paths.map((path) => (
              <path
                key={path.key}
                d={pathFor(path.points, x, y, Boolean(path.series.step))}
                fill="none"
                stroke={path.series.color}
                strokeWidth={path.series.guide ? 1 : 2}
                strokeDasharray={path.dashed ? '5 4' : path.series.guide ? '2 4' : undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={path.series.muted ? 0.55 : 1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hover !== null && (
              <line
                className={styles.svgCrosshair}
                x1={x(hover)}
                x2={x(hover)}
                y1={PAD_TOP}
                y2={height}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {hover !== null && hoverRows.length > 0 && (
            <div
              className={styles.tooltip}
              style={{
                left: `${((hover - xMin) / spanX) * 100}%`,
                transform: tooltipShift((hover - xMin) / spanX),
              }}
              role="status"
            >
              <span className={styles.tooltipTitle}>{formatX(hover)}</span>
              {hoverRows.map(({ s, point }) => (
                <span key={s.id} className={styles.tooltipRow}>
                  <span
                    className={`${styles.swatchLine} ${s.dashed || point.estimated ? styles.swatchDashed : ''}`}
                    style={{ borderColor: s.color }}
                    aria-hidden="true"
                  />
                  <span>{s.label}</span>
                  <b>{formatY(point.y)}</b>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className={styles.xAxis} aria-hidden="true">
        {xTicks.map((tick) => (
          <span key={tick} className={styles.xTick} style={{ left: `${((tick - xMin) / spanX) * 100}%` }}>
            {formatTick(tick)}
          </span>
        ))}
      </div>
      <TableView label={tableLabel}>
        {() => (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{xLabel}</th>
                {visible.map((s) => (
                  <th key={s.id} scope="col">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...new Set(visible.flatMap((s) => s.points.map((point) => point.x)))]
                .sort((a, b) => a - b)
                .map((time) => (
                  <tr key={time}>
                    <th scope="row">{formatX(time)}</th>
                    {visible.map((s) => {
                      const point = s.points.find((candidate) => candidate.x === time);
                      return <td key={s.id}>{point ? formatY(point.y) : ''}</td>;
                    })}
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </TableView>
    </figure>
  );
}
