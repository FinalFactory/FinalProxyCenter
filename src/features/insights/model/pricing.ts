/**
 * API-equivalent prices in USD per million tokens.
 *
 * Defaults come from FinalToken D13 (checked 2026-10-18, standard short-context
 * prices; Claude cache writes use the 5-minute price). Operators can override or
 * extend them with the server's prices file. A model without a price stays
 * "unpriced" — it is never counted as free.
 */
import type { TokenCounts } from './tokens';

export interface ModelPrice {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export type PriceTable = Record<string, ModelPrice>;

const price = (input: number, cacheWrite: number, cacheRead: number, output: number) => ({
  input,
  cacheWrite,
  cacheRead,
  output,
});

export const PRICES_CHECKED_ON = '2026-10-18';

export const DEFAULT_PRICES: PriceTable = {
  'claude-fable-5-1': price(10, 12.5, 0.25, 50),
  'claude-fable-5': price(10, 12.5, 1, 50),
  'claude-opus-5-5': price(4, 5, 0.2, 20),
  'claude-opus-5': price(5, 6.25, 0.5, 25),
  'claude-opus-4-8': price(5, 6.25, 0.5, 25),
  'claude-opus-4-7': price(5, 6.25, 0.5, 25),
  'claude-opus-4-6': price(5, 6.25, 0.5, 25),
  'claude-opus-4-5': price(5, 6.25, 0.5, 25),
  'claude-opus-4-1': price(15, 18.75, 1.5, 75),
  'claude-opus-4': price(15, 18.75, 1.5, 75),
  'claude-sonnet-5-5': price(2, 2.5, 0.1, 10),
  'claude-sonnet-5': price(2, 2.5, 0.2, 10),
  'claude-sonnet-4-6': price(3, 3.75, 0.3, 15),
  'claude-sonnet-4-5': price(3, 3.75, 0.3, 15),
  'claude-sonnet-4': price(3, 3.75, 0.3, 15),
  'claude-haiku-5-5': price(0.1, 0.125, 0.01, 0.5),
  'claude-haiku-4-5': price(1, 1.25, 0.1, 5),
  'gpt-6-astra': price(10, 0, 1, 50),
  'gpt-6.1-sol': price(2, 0, 0.1, 10),
  'gpt-6-sol': price(2, 0, 0.2, 10),
  'gpt-6-luna': price(0.1, 0, 0.01, 0.5),
  'gpt-5.6-sol': price(4, 0, 0.4, 20),
  'gpt-5.6-terra': price(2, 0, 0.2, 12),
  'gpt-5.6-luna': price(0.2, 0, 0.02, 1.2),
  'gpt-5.5': price(5, 0, 0.5, 30),
  'gpt-5.4': price(2.5, 0, 0.25, 15),
  'gpt-5.4-mini': price(0.75, 0, 0.075, 4.5),
  'gpt-5.3-codex': price(1.75, 0, 0.175, 14),
  'gpt-5.2': price(1.75, 0, 0.175, 14),
  'gpt-5.1': price(1.25, 0, 0.125, 10),
  'gpt-5': price(1.25, 0, 0.125, 10),
};

const DATE_SUFFIX = /-(\d{4})(\d{2})(\d{2})$/;
/** CLIProxyAPI thinking suffixes: "model(high)", "model(8192)", plus "[1m]" context variants. */
const VARIANT_SUFFIX = /(\([^()]*\)|\[1m\]|-thinking)$/;

function withoutDate(model: string): string | null {
  const match = DATE_SUFFIX.exec(model);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return valid ? model.slice(0, -9) : null;
}

/**
 * Finds a price by exact model, then without a valid yyyyMMdd date suffix (FinalToken D13),
 * then without a CLIProxyAPI thinking/context variant suffix.
 */
export function findPrice(table: PriceTable, model: string | null | undefined): ModelPrice | null {
  if (!model) return null;
  const normalized = model.trim().toLowerCase();
  const base = normalized.replace(VARIANT_SUFFIX, '');
  const candidates = [normalized, withoutDate(normalized), base, withoutDate(base)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = Object.prototype.hasOwnProperty.call(table, candidate) ? table[candidate] : undefined;
    if (hit) return hit;
  }
  return null;
}

/** API-equivalent cost of non-overlapping token buckets, or null when the model is unpriced. */
export function costOf(table: PriceTable, model: string | null | undefined, counts: TokenCounts) {
  const p = findPrice(table, model);
  if (!p) return null;
  return (
    (Math.max(0, counts.input) * p.input +
      Math.max(0, counts.cacheRead) * p.cacheRead +
      Math.max(0, counts.cacheWrite) * p.cacheWrite +
      Math.max(0, counts.output) * p.output) /
    1_000_000
  );
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Validates an untrusted prices document ({ "model": { input, output, cacheRead?, cacheWrite? } }). */
export function parsePriceTable(value: unknown): PriceTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('prices must be an object keyed by model');
  }
  const table: PriceTable = {};
  for (const [model, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') throw new Error(`price for ${model} must be an object`);
    const entry = raw as Record<string, unknown>;
    const input = entry.input;
    const output = entry.output;
    const cacheRead = entry.cacheRead ?? 0;
    const cacheWrite = entry.cacheWrite ?? 0;
    if (![input, output, cacheRead, cacheWrite].every(isFiniteNonNegative)) {
      throw new Error(`price for ${model} needs non-negative numbers`);
    }
    table[model.trim().toLowerCase()] = price(
      input as number,
      cacheWrite as number,
      cacheRead as number,
      output as number
    );
  }
  return table;
}
