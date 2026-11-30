/**
 * `bun run demo`: the panel and the insights companion on simulated data, without a real
 * CLIProxyAPI. Seeds a fresh database with weeks of history and limit samples, starts a simulated
 * CPA (scripts/demo/fakeCpa.ts) that keeps producing live traffic, and runs the real companion
 * (server/main.ts, unchanged) against it.
 *
 *   bun run demo [--port 18318] [--cpa-port 18317] [--host 127.0.0.1] [--days 35] [--data <dir>]
 */
import '../../server/browserShim';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TFunction } from 'i18next';
import { buildClaudeQuotaWindows } from '@/features/quota/providers/claude/data';
import { buildCodexQuotaWindows } from '@/features/quota/providers/codex/data';
import { toLimitWindows } from '../../server/quotaSampler';
import { normalizeUsageRecord } from '../../server/records';
import { InsightsStore } from '../../server/store';
import { startFakeCpa } from './fakeCpa';
import { DEMO_ACCOUNTS, DemoSimulation, requestRate, type DemoAccount } from './simulation';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MANAGEMENT_KEY = 'demo';
/** Marks a directory this script created, so a fresh run only ever deletes its own data. */
const MARKER = '.finalproxycenter-demo';
const ROOT = resolve(import.meta.dir, '../..');

const log = (message: string) => console.log(`[demo] ${message}`);

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  return value;
}

function integerOption(name: string, fallback: number, min: number, max: number): number {
  const value = Number(option(name, String(fallback)));
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`--${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Labels stay i18n keys, exactly as the companion's quota sampler stores them. */
const keyOnly = ((key: string) => key) as unknown as TFunction;

function limitWindows(simulation: DemoSimulation, account: DemoAccount, now: number) {
  if (account.provider === 'claude') {
    return toLimitWindows(
      'claude',
      buildClaudeQuotaWindows(simulation.claudeUsage(account, now), keyOnly),
      now
    );
  }
  return toLimitWindows(
    'codex',
    buildCodexQuotaWindows(simulation.codexUsage(account, now), keyOnly),
    now
  );
}

function prepareDataDir(dir: string) {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    if (!existsSync(join(dir, MARKER))) {
      throw new Error(`${dir} is not empty and was not created by the demo; pass another --data`);
    }
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MARKER), 'FinalProxyCenter demo data; deleted on the next demo run.\n');
}

/** Plays the simulation from `days` ago until now, the way the companion would have recorded it. */
function seed(dataDir: string, simulation: DemoSimulation, days: number, now: number) {
  const store = new InsightsStore(dataDir);
  const step = 5 * MINUTE_MS;
  const subscriptions = DEMO_ACCOUNTS.filter((account) => account.provider !== 'openrouter');
  let requests = 0;
  for (let from = now - days * DAY_MS; from < now; from += step) {
    const to = Math.min(from + step, now);
    for (const payload of simulation.step(from, to)) {
      const row = normalizeUsageRecord(payload, to);
      if (row && store.insertRequest(row)) requests += 1;
    }
    for (const account of subscriptions) {
      for (const { window, labelKey } of limitWindows(simulation, account, to)) {
        store.addLimitSample(account.authIndex, window, labelKey);
      }
    }
  }
  for (const account of subscriptions) {
    store.upsertAccount({
      authIndex: account.authIndex,
      provider: account.provider,
      name: account.name,
      email: account.name,
      plan: account.plan,
      disabled: false,
      lastSample: now,
    });
  }
  store.close();
  return requests;
}

async function main() {
  const host = option('host', '127.0.0.1');
  const port = integerOption('port', 18318, 1, 65_535);
  const cpaPort = integerOption('cpa-port', 18317, 1, 65_535);
  const days = integerOption('days', 35, 1, 400);
  const dataDir = resolve(option('data', join(tmpdir(), 'finalproxycenter-demo')));
  const staticDir = join(ROOT, 'dist');

  if (!existsSync(join(staticDir, 'index.html'))) {
    log('building the panel (dist/ is missing)…');
    const build = Bun.spawnSync([process.execPath, 'run', 'build'], {
      cwd: ROOT,
      stdout: 'inherit',
      stderr: 'inherit',
    });
    if (build.exitCode !== 0) throw new Error('bun run build failed');
  }

  prepareDataDir(dataDir);
  const simulation = new DemoSimulation();
  const started = performance.now();
  const now = Date.now();
  const requests = seed(dataDir, simulation, days, now);
  log(
    `seeded ${requests.toLocaleString('en')} requests over ${days} days in ${Math.round(performance.now() - started)} ms (${dataDir})`
  );

  const cpa = startFakeCpa({
    hostname: '127.0.0.1',
    port: cpaPort,
    managementKey: MANAGEMENT_KEY,
    simulation,
    log,
  });

  // Live traffic continues the same simulation, a bit busier so the Live page always has something to show.
  let last = now;
  const traffic = setInterval(() => {
    const current = Date.now();
    const factor = Math.max(3, 2 / Math.max(requestRate(current), 0.05));
    for (const payload of simulation.step(last, current, factor)) cpa.publish(payload);
    last = current;
  }, 1_000);

  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const companion = Bun.spawn([process.execPath, 'server/main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      CPA_URL: `http://127.0.0.1:${cpaPort}`,
      CPA_MANAGEMENT_KEY: MANAGEMENT_KEY,
      HOST: host,
      PORT: String(port),
      ALLOW_REMOTE: loopback ? 'false' : 'true',
      DATA_DIR: dataDir,
      STATIC_DIR: staticDir,
      QUOTA_INTERVAL_SECONDS: '60',
      PRICES_FILE: '',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });

  const shutdown = () => {
    clearInterval(traffic);
    companion.kill();
    cpa.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  void companion.exited.then((code) => {
    log(`companion exited with code ${code}`);
    clearInterval(traffic);
    cpa.stop();
    process.exit(code ?? 1);
  });

  const shown = loopback ? '127.0.0.1' : host === '0.0.0.0' || host === '::' ? '<this-host>' : host;
  console.log(
    [
      '',
      '  FinalProxyCenter demo: simulated data, no real CLIProxyAPI or accounts involved.',
      `  Panel:           http://${shown}:${port}/`,
      `  Management key:  ${MANAGEMENT_KEY}`,
      '  Stop with Ctrl+C. Every start begins with fresh data.',
      '',
    ].join('\n')
  );
}

main().catch((error: unknown) => {
  console.error(`[demo] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
