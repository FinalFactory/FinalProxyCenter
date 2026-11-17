/** Shared fixtures for the FinalToken limit-analysis ports (instants are epoch ms). */
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../src/features/insights/model/calendar';
import type { ModelTokenPoint } from '../src/features/insights/model/limitAnalysis';
import type { LimitWindow } from '../src/features/insights/model/limitWindow';
import { tokens } from '../src/features/insights/model/tokens';

export const H = HOUR_MS;
export const D = DAY_MS;
export const M = MINUTE_MS;
export const W = 7 * DAY_MS;

/** Fixed-offset zones standing in for FinalToken's custom fixture zones. */
export const PLUS_02 = 'Etc/GMT-2';
export const PLUS_03 = 'Etc/GMT-3';
export const PLUS_0530 = 'Asia/Kolkata';
export const UTC = 'UTC';

export const at = (iso: string) => Date.parse(iso);

export function windowOf(values: LimitWindow): LimitWindow {
  return { ...values };
}

export const token = (time: number, input: number, model: string | null): ModelTokenPoint => ({
  time,
  model,
  counts: tokens({ input }),
});
