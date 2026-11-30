import { describe, expect, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { buildClaudeQuotaWindows } from '@/features/quota/providers/claude/data';
import { buildCodexQuotaWindows } from '@/features/quota/providers/codex/data';
import { CLAUDE_USAGE_URL, CODEX_USAGE_URL } from '@/utils/quota/constants';
import { startFakeCpa } from '../scripts/demo/fakeCpa';
import { DEMO_ACCOUNTS, DemoSimulation } from '../scripts/demo/simulation';
import { toLimitWindows } from '../server/quotaSampler';
import { normalizeUsageRecord, type UsageRow } from '../server/records';
import { UsageFeed } from '../server/usageFeed';

const H = 3_600_000;
const START = Date.UTC(2026, 10, 2, 0, 0, 0); // a Monday
const t = ((key: string) => key) as unknown as TFunction;

/** Plays `hours` of simulated traffic and returns every payload. */
function play(simulation: DemoSimulation, hours: number) {
  const payloads = [];
  for (let from = START; from < START + hours * H; from += 5 * 60_000) {
    payloads.push(...simulation.step(from, from + 5 * 60_000));
  }
  return payloads;
}

async function waitFor(check: () => boolean, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await Bun.sleep(10);
  }
}

describe('demo simulation', () => {
  test('is deterministic for a seed', () => {
    const a = play(new DemoSimulation(7), 24);
    const b = play(new DemoSimulation(7), 24);
    expect(a.length).toBeGreaterThan(100);
    expect(b).toEqual(a);
    expect(play(new DemoSimulation(8), 24)).not.toEqual(a);
  });

  test('every payload normalizes to a usage row the companion stores', () => {
    const payloads = play(new DemoSimulation(), 72);
    const rows = payloads.map((payload) => normalizeUsageRecord(payload, START + 72 * H));
    expect(rows.every((row) => row !== null)).toBe(true);
    const ok = rows.filter((row): row is UsageRow => row !== null && !row.failed);
    expect(ok.length).toBeGreaterThan(payloads.length * 0.9);
    expect(ok.every((row) => row.tokens.total > 0)).toBe(true);
    const providers = new Set(rows.map((row) => row?.provider));
    expect([...providers].sort()).toEqual(['claude', 'codex', 'openrouter']);
    // API keys never leave the simulation unmasked.
    expect(rows.some((row) => JSON.stringify(row).includes('sk-or-v1-demo0000'))).toBe(false);
  });

  test('limit payloads build windows within 0-100 % with a future reset', () => {
    const simulation = new DemoSimulation();
    play(simulation, 5 * 24);
    const now = START + 5 * 24 * H;
    for (const account of DEMO_ACCOUNTS) {
      if (account.provider === 'openrouter') continue;
      const windows =
        account.provider === 'claude'
          ? toLimitWindows(
              'claude',
              buildClaudeQuotaWindows(simulation.claudeUsage(account, now), t),
              now
            )
          : toLimitWindows(
              'codex',
              buildCodexQuotaWindows(simulation.codexUsage(account, now), t),
              now
            );
      expect(windows.length).toBe(2);
      for (const { window } of windows) {
        expect(window.usedPercent).toBeGreaterThanOrEqual(0);
        expect(window.usedPercent).toBeLessThanOrEqual(100);
        if (window.resetsAt !== null) expect(window.resetsAt).toBeGreaterThan(now);
      }
    }
  });
});

describe('demo CPA', () => {
  test('serves the management API and the RESP usage feed on one port', async () => {
    const simulation = new DemoSimulation();
    const cpa = startFakeCpa({ hostname: '127.0.0.1', port: 0, managementKey: 'k', simulation });
    const rows: UsageRow[] = [];
    let feed: UsageFeed | null = null;
    try {
      const base = `http://127.0.0.1:${cpa.port}/v8/management`;
      const headers = { Authorization: 'Bearer k', 'Content-Type': 'application/json' };

      expect((await fetch(`${base}/credentials`)).status).toBe(401);
      const credentials = (await (await fetch(`${base}/credentials`, { headers })).json()) as {
        files: { auth_index: string }[];
      };
      expect(credentials.files.map((file) => file.auth_index)).toEqual(
        DEMO_ACCOUNTS.filter((a) => a.provider !== 'openrouter').map((a) => a.authIndex)
      );

      const claude = DEMO_ACCOUNTS.find((account) => account.provider === 'claude')!;
      const call = async (body: unknown) =>
        (await (
          await fetch(`${base}/requests/api-call`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          })
        ).json()) as { status_code: number; body: string };
      const usage = await call({
        authIndex: claude.authIndex,
        method: 'GET',
        url: CLAUDE_USAGE_URL,
      });
      expect(usage.status_code).toBe(200);
      expect(JSON.parse(usage.body)).toHaveProperty('five_hour');
      expect((await call({ auth_index: claude.authIndex, url: CODEX_USAGE_URL })).status_code).toBe(
        404
      );

      // Published while nobody listens: queued, then drained by the feed on subscribe.
      const [queued, live] = simulation.step(START, START + 24 * H).slice(0, 2);
      cpa.publish(queued);
      feed = new UsageFeed({
        cpaUrl: new URL(`http://127.0.0.1:${cpa.port}`),
        managementKey: 'k',
        onRecord: (row) => rows.push(row),
        onStatus: () => {},
      });
      feed.start();
      await waitFor(() => rows.length === 1);
      cpa.publish(live);
      await waitFor(() => rows.length === 2);
      expect(rows.map((row) => row.ts)).toEqual([
        Date.parse(queued.timestamp as string),
        Date.parse(live.timestamp as string),
      ]);
    } finally {
      feed?.stop();
      cpa.stop();
    }
  });
});
