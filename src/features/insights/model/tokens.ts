/**
 * Token accounting shared by the insights server and UI.
 *
 * CLIProxyAPI token accounting v2 reports mutually exclusive buckets, so the
 * fields below never overlap: input = uncached prompt tokens, cacheRead and
 * cacheWrite are the cached prompt buckets, output includes reasoning
 * (reasoning is the subset of output spent thinking).
 */

export interface TokenCounts {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
}

export const ZERO_TOKENS: Readonly<TokenCounts> = Object.freeze({
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  total: 0,
});

export function tokens(partial: Partial<TokenCounts> = {}): TokenCounts {
  const value = { ...ZERO_TOKENS, ...partial };
  if (partial.total === undefined) {
    value.total = value.input + value.cacheRead + value.cacheWrite + value.output;
  }
  return value;
}

export function addTokens(a: TokenCounts, b: TokenCounts): TokenCounts {
  return {
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    total: a.total + b.total,
  };
}

/** Prompt tokens served from cache, as a share of all prompt tokens (0–1), or null. */
export function cacheHitRatio(counts: TokenCounts): number | null {
  const prompt = counts.input + counts.cacheRead + counts.cacheWrite;
  return prompt > 0 ? counts.cacheRead / prompt : null;
}

/** Providers whose subscription limits FinalToken's weekly analysis understands. */
export type LimitProvider = 'claude' | 'codex';

export function limitProviderOf(provider: string | null | undefined): LimitProvider | null {
  const normalized = (provider ?? '').trim().toLowerCase();
  if (normalized === 'claude' || normalized === 'anthropic') return 'claude';
  if (normalized === 'codex' || normalized === 'openai-codex') return 'codex';
  return null;
}

/**
 * D7 price ratios (FinalToken): relative weight of each bucket against one input token.
 * They calibrate how much of a percentage limit one hour of tokens consumed.
 */
export const TOKEN_WEIGHTS = {
  input: 1,
  claudeOutput: 5,
  claudeCacheWrite: 1.25,
  cacheRead: 0.1,
  codexOutput: 8,
} as const;

export function weightedTokens(provider: LimitProvider, counts: TokenCounts): number {
  const input = Math.max(0, counts.input) * TOKEN_WEIGHTS.input;
  const cacheRead = Math.max(0, counts.cacheRead) * TOKEN_WEIGHTS.cacheRead;
  if (provider === 'claude') {
    return (
      input +
      cacheRead +
      Math.max(0, counts.cacheWrite) * TOKEN_WEIGHTS.claudeCacheWrite +
      Math.max(0, counts.output) * TOKEN_WEIGHTS.claudeOutput
    );
  }
  return input + cacheRead + Math.max(0, counts.output) * TOKEN_WEIGHTS.codexOutput;
}
