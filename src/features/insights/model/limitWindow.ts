/**
 * One observation of a subscription limit window, plus FinalToken's pace rules (D7/D8).
 * Port of FinalToken.Core Pace.cs / WindowSeries.cs; instants are epoch ms.
 */
import type { LimitProvider } from './tokens';

export interface LimitWindow {
  provider: LimitProvider;
  /** Stable window id within the account, e.g. "seven-day" or "five-hour". */
  id: string;
  label: string;
  /** 0–100 */
  usedPercent: number;
  resetsAt: number | null;
  lengthMs: number | null;
  sampleTime: number;
}

export type PaceState = 'unknown' | 'onTrack' | 'ahead' | 'behind';

export interface PaceResult {
  state: PaceState;
  elapsedFraction?: number;
  delta?: number;
  projection?: number;
}

export const DEFAULT_PACE_THRESHOLD = 10;
export const INSTANCE_DRIFT_MS = 15 * 60_000;

const CODEX_SLOTS = [':primary', ':secondary'];
const KNOWN_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

/** D7: a limit's name and length identify its series; Codex slots (primary/secondary) may swap. */
export function seriesKey(window: Pick<LimitWindow, 'provider' | 'id' | 'lengthMs'>): string {
  let name = window.id;
  if (window.provider === 'codex') {
    const slot = CODEX_SLOTS.find((suffix) => name.endsWith(suffix));
    if (slot) name = name.slice(0, -slot.length);
  }
  return `${window.provider}|${name}|${window.lengthMs ?? 'none'}`;
}

/**
 * Model family a window is restricted to (e.g. weekly Opus), lower-cased, or null for all
 * models. Labels expose the family in parentheses or after a middle dot ("Week (Opus)",
 * "Week · Cedar"); otherwise a known Claude family in the label or id is used.
 */
export function windowFamily(window: Pick<LimitWindow, 'id' | 'label'>): string | null {
  const label = window.label;
  const open = label.lastIndexOf('(');
  const close = label.lastIndexOf(')');
  const separator = label.lastIndexOf('·');
  const named =
    open >= 0 && close > open
      ? label.slice(open + 1, close).trim()
      : separator >= 0
        ? label.slice(separator + 1).trim()
        : '';
  if (named && !/^(all models|all)$/i.test(named) && !/^\d/.test(named)) return named.toLowerCase();
  const text = `${label} ${window.id}`.toLowerCase();
  return KNOWN_FAMILIES.find((family) => text.includes(family)) ?? null;
}

export function windowMatchesModel(window: LimitWindow, model: string | null | undefined): boolean {
  const family = windowFamily(window);
  return family === null || (model ?? '').toLowerCase().includes(family);
}

function validPercent(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function isUsableSample(window: LimitWindow): boolean {
  return validPercent(window.usedPercent);
}

/** D7: forecasts start once 2 % of the window has elapsed. */
export function forecastStartsAt(window: LimitWindow): number | null {
  if (!window.lengthMs || window.lengthMs <= 0 || window.resetsAt === null) return null;
  return window.resetsAt - (window.lengthMs - Math.floor(window.lengthMs / 50));
}

export function canForecastWith(window: LimitWindow, now: number, pace: PaceResult): boolean {
  const start = forecastStartsAt(window);
  return (
    pace.state !== 'unknown' &&
    (pace.elapsedFraction ?? 0) > 0 &&
    start !== null &&
    (now >= start || pace.state === 'ahead')
  );
}

/** D7: a reset in the past clamps elapsed to one and never has a projection. */
export function calculatePace(
  window: LimitWindow,
  now: number,
  threshold = DEFAULT_PACE_THRESHOLD
): PaceResult {
  if (
    !window.lengthMs ||
    window.lengthMs <= 0 ||
    window.resetsAt === null ||
    !validPercent(window.usedPercent) ||
    !Number.isFinite(threshold) ||
    threshold <= 0
  ) {
    return { state: 'unknown' };
  }
  const elapsed = Math.min(1, Math.max(0, 1 - (window.resetsAt - now) / window.lengthMs));
  const delta = window.usedPercent - 100 * elapsed;
  const state: PaceState =
    delta >= threshold ? 'ahead' : delta <= -threshold && elapsed >= 0.5 ? 'behind' : 'onTrack';
  let projection: number | undefined;
  if (
    delta > 0 &&
    window.usedPercent > 0 &&
    canForecastWith(window, now, { state, elapsedFraction: elapsed, delta })
  ) {
    const ms = ((100 - window.usedPercent) * elapsed * window.lengthMs) / window.usedPercent;
    if (ms >= 0 && ms < window.resetsAt - now) projection = now + ms;
  }
  return { state, elapsedFraction: elapsed, delta, projection };
}

export function canForecast(window: LimitWindow, now: number, threshold = DEFAULT_PACE_THRESHOLD) {
  return canForecastWith(window, now, calculatePace(window, now, threshold));
}

/** D7: minute-rounded resets may drift within 15 minutes in either direction. */
export function sameInstance(first: LimitWindow, second: LimitWindow): boolean {
  return (
    seriesKey(first) === seriesKey(second) &&
    first.resetsAt !== null &&
    second.resetsAt !== null &&
    Math.abs(first.resetsAt - second.resetsAt) <= INSTANCE_DRIFT_MS
  );
}
