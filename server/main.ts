/**
 * FinalProxyCenter insights companion: persists CLIProxyAPI usage and limit history,
 * serves live/analytics/limit APIs, the dashboard SPA, and proxies the management API.
 */
import './browserShim';
import { readFileSync } from 'node:fs';
import { apiClient } from '@/services/api/client';
import type { FeedStatus } from '@/features/insights/model/contracts';
import { DEFAULT_PRICES, parsePriceTable, type PriceTable } from '@/features/insights/model/pricing';
import { requestRow } from './analytics';
import { loadConfig } from './config';
import { createHandler, LiveHub, VERSION } from './http';
import { QuotaSampler } from './quotaSampler';
import { InsightsStore } from './store';
import { UsageFeed, type FeedConnectionStatus } from './usageFeed';

const log = (message: string) => console.log(`[insights] ${new Date().toISOString()} ${message}`);

function loadPrices(file: string | null): PriceTable {
  if (!file) return DEFAULT_PRICES;
  const custom = parsePriceTable(JSON.parse(readFileSync(file, 'utf8')));
  log(`loaded ${Object.keys(custom).length} price(s) from ${file}`);
  return { ...DEFAULT_PRICES, ...custom };
}

// The installer runs this before switching releases to prove the binary starts on the host.
if (process.argv.includes('--version')) {
  console.log(VERSION);
  process.exit(0);
}

// Container health probe (the runtime image has no curl): exit 0 when the local server answers.
if (process.argv.includes('--healthcheck')) {
  const port = Number(process.env.PORT) || 8318;
  const host = process.env.HOST?.trim();
  const probeHost =
    !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  const healthy = await fetch(`http://${probeHost}:${port}/insights/api/health`, {
    signal: AbortSignal.timeout(4000),
  }).then(
    (response) => response.ok,
    () => false
  );
  process.exit(healthy ? 0 : 1);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  console.error(`[insights] configuration error: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
}
const prices = loadPrices(config.pricesFile);
apiClient.setConfig({ apiBase: config.cpaUrl.origin, managementKey: config.managementKey });

const store = new InsightsStore(config.dataDir);
const stats = store.stats();
let stored = stats.stored;
let firstRecordAt = stats.firstRecordAt;
let ingested = 0;
let lastRecordAt: number | null = null;
let connection: FeedConnectionStatus = { connected: false, connectedSince: null, lastError: null };

const hub = new LiveHub();
const sampler = new QuotaSampler(
  store,
  config.quotaIntervalMs,
  () => hub.broadcast('status', feedStatus()),
  log
);

function feedStatus(): FeedStatus {
  return {
    ...connection,
    lastRecordAt,
    ingested,
    stored,
    firstRecordAt,
    quota: sampler.status,
  };
}

const feed = new UsageFeed({
  cpaUrl: config.cpaUrl,
  managementKey: config.managementKey,
  log,
  onStatus: (status) => {
    connection = status;
    if (status.connected) log('usage feed connected');
    hub.broadcast('status', feedStatus());
  },
  onRecord: (row) => {
    if (!store.insertRequest(row)) return;
    ingested += 1;
    stored += 1;
    lastRecordAt = Date.now();
    firstRecordAt = firstRecordAt === null ? row.ts : Math.min(firstRecordAt, row.ts);
    if (hub.size > 0) hub.broadcast('request', requestRow(row, prices, store.accountNames()));
  },
});

const prune = () => {
  const removed = store.prune(config.retentionDays);
  if (removed > 0) {
    log(`pruned ${removed} row(s) older than ${config.retentionDays} days`);
    const fresh = store.stats();
    stored = fresh.stored;
    firstRecordAt = fresh.firstRecordAt;
  }
};
prune();
const pruneTimer = setInterval(prune, 6 * 60 * 60_000);

const handler = createHandler({ config, store, prices, sampler, feedStatus }, hub);
const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  idleTimeout: 255,
  fetch: handler,
});

feed.start();
sampler.start();
log(
  `v${VERSION} listening on http://${config.host}:${server.port} → CPA ${config.cpaUrl.origin}` +
    ` (remote ${config.allowRemote ? 'allowed' : 'loopback only'}, data ${config.dataDir})`
);

function shutdown() {
  log('shutting down');
  clearInterval(pruneTimer);
  feed.stop();
  sampler.stop();
  hub.close();
  void server.stop();
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
