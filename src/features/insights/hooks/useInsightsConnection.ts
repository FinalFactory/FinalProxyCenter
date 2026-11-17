import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '@/stores';
import {
  discoverInsights,
  probeInsights,
  storeInsightsBase,
  type Connection,
} from '@/services/api/insights';

export type InsightsConnectionState =
  | { status: 'probing'; connection: null }
  | { status: 'missing'; connection: null }
  | { status: 'ready'; connection: Connection };

/** Discovered companion base per CPA api base, shared by all insight pages. */
const discovered = new Map<string, string | null>();

export function useInsightsConnection() {
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);
  const [base, setBase] = useState<string | null | undefined>(() => discovered.get(apiBase));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const cached = discovered.get(apiBase);
    if (cached !== undefined && attempt === 0) {
      setBase(cached);
      return;
    }
    setBase(undefined);
    void discoverInsights(apiBase).then((found) => {
      discovered.set(apiBase, found);
      if (!cancelled) setBase(found);
    });
    return () => {
      cancelled = true;
    };
  }, [apiBase, attempt]);

  const retry = useCallback(() => {
    discovered.delete(apiBase);
    setAttempt((value) => value + 1);
  }, [apiBase]);

  /** Validates and stores an explicit companion URL; resolves false when it does not answer. */
  const setCustomBase = useCallback(
    async (candidate: string) => {
      const trimmed = candidate.trim().replace(/\/+$/, '');
      if (!trimmed) {
        storeInsightsBase(null);
        retry();
        return true;
      }
      if (!(await probeInsights(trimmed))) return false;
      storeInsightsBase(trimmed);
      discovered.set(apiBase, trimmed);
      setBase(trimmed);
      return true;
    },
    [apiBase, retry]
  );

  const state = useMemo<InsightsConnectionState>(() => {
    if (base === undefined) return { status: 'probing', connection: null };
    if (base === null || !managementKey) return { status: 'missing', connection: null };
    return { status: 'ready', connection: { base, key: managementKey } };
  }, [base, managementKey]);

  return { state, retry, setCustomBase };
}
