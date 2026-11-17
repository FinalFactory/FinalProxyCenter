/** Environment configuration of the insights companion. Invalid values fail fast at startup. */
import { resolve } from 'node:path';

export interface ServerConfig {
  cpaUrl: URL;
  managementKey: string;
  host: string;
  port: number;
  dataDir: string;
  /** 0 disables limit sampling. */
  quotaIntervalMs: number;
  retentionDays: number;
  staticDir: string | null;
  pricesFile: string | null;
  /** Serve the API and the management proxy to non-loopback clients (mirrors CPA allow-remote). */
  allowRemote: boolean;
}

type Env = Record<string, string | undefined>;

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function flag(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`${name} must be true or false`);
}

export function loadConfig(env: Env = process.env): ServerConfig {
  const managementKey = env.CPA_MANAGEMENT_KEY?.trim() ?? '';
  if (!managementKey) throw new Error('CPA_MANAGEMENT_KEY is required');
  let cpaUrl: URL;
  try {
    cpaUrl = new URL(env.CPA_URL?.trim() || 'http://127.0.0.1:8317');
  } catch {
    throw new Error('CPA_URL must be an absolute http(s) URL');
  }
  if (cpaUrl.protocol !== 'http:' && cpaUrl.protocol !== 'https:') {
    throw new Error('CPA_URL must use http or https');
  }
  const quotaSeconds = integer(env, 'QUOTA_INTERVAL_SECONDS', 300, 0, 86_400);
  if (quotaSeconds > 0 && quotaSeconds < 60) {
    throw new Error('QUOTA_INTERVAL_SECONDS must be 0 (off) or at least 60');
  }
  const staticDir = env.STATIC_DIR?.trim();
  const pricesFile = env.PRICES_FILE?.trim();
  return {
    cpaUrl,
    managementKey,
    host: env.HOST?.trim() || '0.0.0.0',
    port: integer(env, 'PORT', 8318, 1, 65_535),
    dataDir: resolve(env.DATA_DIR?.trim() || 'data'),
    quotaIntervalMs: quotaSeconds * 1000,
    retentionDays: integer(env, 'RETENTION_DAYS', 400, 1, 36_500),
    staticDir: staticDir ? resolve(staticDir) : null,
    pricesFile: pricesFile ? resolve(pricesFile) : null,
    allowRemote: flag(env, 'ALLOW_REMOTE', false),
  };
}
