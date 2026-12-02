/**
 * Samples Claude and Codex subscription limits per account through CPA's management
 * api-call proxy, reusing CPAMC's own payload parsers so both views always agree.
 */
import type { TFunction } from 'i18next';
import { apiCallApi, authFilesApi, getApiCallErrorMessage } from '@/services/api';
import {
  buildClaudeQuotaWindows,
  parseClaudeProfilePayload,
  resolveClaudePlanType,
} from '@/features/quota/providers/claude/data';
import {
  buildCodexQuotaWindows,
  buildCodexRequestHeader,
} from '@/features/quota/providers/codex/data';
import { HOUR_MS } from '@/features/insights/model/calendar';
import type { LimitWindow } from '@/features/insights/model/limitWindow';
import type { LimitProvider } from '@/features/insights/model/tokens';
import type { AuthFileItem } from '@/types';
import { normalizeAuthIndex } from '@/utils/authIndex';
import {
  CLAUDE_PROFILE_URL,
  CLAUDE_REQUEST_HEADERS,
  CLAUDE_USAGE_URL,
  CODEX_USAGE_URL,
  isClaudeFile,
  isCodexFile,
  isDisabledAuthFile,
  normalizePlanType,
  parseClaudeUsagePayload,
  parseCodexUsagePayload,
  resolveCodexPlanType,
} from '@/utils/quota';
import type { InsightsStore } from './store';

/** A plan rarely changes; the Claude profile is fetched at most this often per account. */
const PLAN_REFRESH_MS = 6 * HOUR_MS;

/** Labels stay i18n keys; the SPA translates them. */
const keyOnly = ((key: string) => key) as unknown as TFunction;

export interface QuotaStatus {
  enabled: boolean;
  lastRun: number | null;
  nextRun: number | null;
  accounts: number;
  errors: Array<{ account: string; message: string }>;
}

interface SampledWindow {
  window: LimitWindow;
  labelKey: string | null;
}

interface QuotaWindowLike {
  id: string;
  label: string;
  labelKey?: string;
  labelParams?: Record<string, string | number>;
  usedPercent: number | null;
  resetAtMs?: number | null;
  periodHours?: number | null;
}

function accountName(file: AuthFileItem): string {
  const record = file as Record<string, unknown>;
  for (const key of ['label', 'email', 'name', 'id']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return 'account';
}

function accountEmail(file: AuthFileItem): string | null {
  const value = (file as Record<string, unknown>).email;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function toLimitWindows(
  provider: LimitProvider,
  windows: QuotaWindowLike[],
  sampleTime: number
): SampledWindow[] {
  const result: SampledWindow[] = [];
  for (const window of windows) {
    if (window.usedPercent === null || !Number.isFinite(window.usedPercent)) continue;
    const params = window.labelParams?.name ? ` (${String(window.labelParams.name)})` : '';
    result.push({
      labelKey: window.labelKey ?? null,
      window: {
        provider,
        id: window.id,
        // Additional Codex limits name their model family in parentheses (FinalToken family rule).
        label: `${window.labelKey ?? window.label}${params}`,
        usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
        resetsAt: window.resetAtMs ?? null,
        lengthMs: window.periodHours ? Math.round(window.periodHours * HOUR_MS) : null,
        sampleTime,
      },
    });
  }
  return result;
}

interface AccountSample {
  windows: SampledWindow[];
  /** The plan the usage reply names (Codex), or null. */
  plan: string | null;
}

async function sampleAccount(
  file: AuthFileItem,
  provider: LimitProvider,
  authIndex: string
): Promise<AccountSample> {
  const result = await apiCallApi.request(
    provider === 'claude'
      ? {
          authIndex,
          method: 'GET',
          url: CLAUDE_USAGE_URL,
          header: { ...CLAUDE_REQUEST_HEADERS, Accept: 'application/json' },
        }
      : { authIndex, method: 'GET', url: CODEX_USAGE_URL, header: buildCodexRequestHeader(file) }
  );
  const sampleTime = Date.now();
  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw new Error(getApiCallErrorMessage(result) || `HTTP ${result.statusCode}`);
  }
  const body = result.body ?? result.bodyText;
  if (provider === 'claude') {
    const payload = parseClaudeUsagePayload(body);
    if (!payload) throw new Error('empty usage payload');
    return {
      windows: toLimitWindows('claude', buildClaudeQuotaWindows(payload, keyOnly), sampleTime),
      plan: null,
    };
  }
  const payload = parseCodexUsagePayload(body);
  if (!payload) throw new Error('empty usage payload');
  return {
    windows: toLimitWindows('codex', buildCodexQuotaWindows(payload, keyOnly), sampleTime),
    // Same precedence as the quota page: the usage reply, then the auth file.
    plan: normalizePlanType(payload.plan_type ?? payload.planType) ?? resolveCodexPlanType(file),
  };
}

/** The Claude plan as the quota page resolves it (Max 5x and 20x only differ in the profile). */
async function claudePlan(authIndex: string): Promise<string | null> {
  const result = await apiCallApi.request({
    authIndex,
    method: 'GET',
    url: CLAUDE_PROFILE_URL,
    header: { ...CLAUDE_REQUEST_HEADERS },
  });
  if (result.statusCode < 200 || result.statusCode >= 300) return null;
  return resolveClaudePlanType(parseClaudeProfilePayload(result.body ?? result.bodyText));
}

export class QuotaSampler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private readonly planChecked = new Map<string, number>();
  status: QuotaStatus;

  constructor(
    private readonly store: InsightsStore,
    private readonly intervalMs: number,
    private readonly onSampled: () => void,
    private readonly log: (message: string) => void = () => {}
  ) {
    this.status = { enabled: intervalMs > 0, lastRun: null, nextRun: null, accounts: 0, errors: [] };
  }

  start() {
    if (this.intervalMs <= 0) return;
    this.schedule(2_000);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * A fresh Claude plan, or null when it was read recently or cannot be read; the store then
   * keeps the last known plan. A failed read is retried on the next run.
   */
  private async claudePlanOf(authIndex: string): Promise<string | null> {
    const now = Date.now();
    if (now - (this.planChecked.get(authIndex) ?? Number.NEGATIVE_INFINITY) < PLAN_REFRESH_MS) {
      return null;
    }
    const plan = await claudePlan(authIndex).catch(() => null);
    if (plan !== null) this.planChecked.set(authIndex, now);
    return plan;
  }

  private schedule(delay: number) {
    if (this.timer) clearTimeout(this.timer);
    this.status = { ...this.status, nextRun: Date.now() + delay };
    this.timer = setTimeout(() => void this.run(), delay);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const errors: QuotaStatus['errors'] = [];
    let accounts = 0;
    try {
      const { files } = await authFilesApi.list();
      const targets = files.flatMap((file) => {
        const provider: LimitProvider | null = isClaudeFile(file)
          ? 'claude'
          : isCodexFile(file)
            ? 'codex'
            : null;
        return provider ? [{ file, provider }] : [];
      });
      for (const { file, provider } of targets) {
        const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
        if (!authIndex) continue;
        const disabled = isDisabledAuthFile(file);
        const name = accountName(file);
        let lastSample: number | null = null;
        // Claude plans come only from the profile; the store keeps the last known one.
        let plan = provider === 'codex' ? resolveCodexPlanType(file) : null;
        if (!disabled) {
          accounts += 1;
          try {
            const sample = await sampleAccount(file, provider, authIndex);
            for (const { window, labelKey } of sample.windows) {
              this.store.addLimitSample(authIndex, window, labelKey);
              lastSample = window.sampleTime;
            }
            plan = sample.plan ?? plan;
            if (provider === 'claude') plan = (await this.claudePlanOf(authIndex)) ?? plan;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.push({ account: name, message: message.slice(0, 300) });
          }
        }
        this.store.upsertAccount({
          authIndex,
          provider,
          name,
          email: accountEmail(file),
          plan,
          disabled,
          lastSample,
        });
      }
    } catch (error) {
      errors.push({ account: '*', message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.running = false;
      this.status = { ...this.status, lastRun: Date.now(), accounts, errors };
      if (errors.length > 0) this.log(`quota sampling: ${errors.length} error(s)`);
      this.onSampled();
      if (this.intervalMs > 0) this.schedule(this.intervalMs);
    }
  }
}
