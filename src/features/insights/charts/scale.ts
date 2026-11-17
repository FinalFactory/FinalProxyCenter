/** Nice axis maximum for `intervals` equal steps (1/2/2.5/5 × 10^n), fractions allowed. */
export function niceAxisMax(peak: number, intervals = 4): number {
  if (!Number.isFinite(peak) || peak <= 0) return intervals;
  const raw = peak / intervals;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * magnitude).find((s) => s >= raw) ?? 10 * magnitude;
  return step * intervals;
}

export function ticks(max: number, intervals = 4): Array<{ ratio: number; value: number }> {
  return Array.from({ length: intervals + 1 }, (_, index) => {
    const ratio = 1 - index / intervals;
    return { ratio, value: max * ratio };
  });
}

/** Up to `count` evenly spread tick indexes, always including both ends. */
export function spreadIndexes(length: number, count = 5): number[] {
  if (length <= 0) return [];
  if (length <= count) return Array.from({ length }, (_, index) => index);
  const result = new Set<number>();
  for (let i = 0; i < count; i++) result.add(Math.round((i * (length - 1)) / (count - 1)));
  return [...result];
}

/** Keeps a hover tooltip inside the plot near the edges. */
export function tooltipShift(fraction: number): string {
  if (fraction < 0.15) return 'translateX(-8%)';
  if (fraction > 0.85) return 'translateX(-92%)';
  return 'translateX(-50%)';
}
