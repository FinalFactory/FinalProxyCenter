/**
 * Who sent a request: the client tool and the client API key fingerprint. Shared by the
 * companion (when storing records) and the panel (when matching configured keys to names).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const MAX_CLIENT = 64;

/**
 * The product token of a User-Agent, without its version, so one tool stays one group across
 * updates: `claude-cli/2.4.1 (external, cli)` → `claude-cli`, `OpenAI/Python 1.2` → `OpenAI`.
 */
export function clientName(userAgent: string): string {
  const product = userAgent.trim().split(/[\s/]/, 1)[0] ?? '';
  return product.length > MAX_CLIENT ? product.slice(0, MAX_CLIENT) : product;
}

/**
 * Stable short fingerprint of a client API key, so per-key analytics work without storing the
 * key. The panel computes the same value from the configured keys to show their names.
 */
export function apiKeyFingerprint(key: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(key))).slice(0, 16);
}

/** Session ids are UUIDs (CPA normalizes them); the first block is enough to tell them apart. */
export function shortSessionId(sessionId: string): string {
  return sessionId.length > 8 ? sessionId.slice(0, 8) : sessionId;
}
