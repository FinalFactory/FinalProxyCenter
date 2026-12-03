import { useEffect, useMemo } from 'react';
import { apiKeyNameFingerprint, readApiKeyNames } from '@/features/config/apiKeyNames';
import { useAuthStore, useConfigStore } from '@/stores';
import { apiKeyFingerprint } from './model/clients';

/**
 * Names given to client API keys on the config page, keyed by the companion's key
 * fingerprint. The keys never leave the browser: the panel already holds them, and the
 * companion only ever sees fingerprints.
 */
export function apiKeyNamesByFingerprint(
  apiBase: string,
  apiKeys: readonly string[],
  stored: Record<string, string>
): Map<string, string> {
  const names = new Map<string, string>();
  for (const key of apiKeys) {
    const name = stored[apiKeyNameFingerprint(apiBase, key)];
    if (name) names.set(apiKeyFingerprint(key), name);
  }
  return names;
}

/** Key fingerprint → name for the current connection; empty while the config loads. */
export function useApiKeyNames(): Map<string, string> {
  const apiBase = useAuthStore((state) => state.apiBase);
  const config = useConfigStore((state) => state.config);
  const fetchConfig = useConfigStore((state) => state.fetchConfig);

  useEffect(() => {
    // Names are a nicety: without the config the panel shows the masked keys.
    if (!config) fetchConfig().catch(() => undefined);
  }, [config, fetchConfig]);

  return useMemo(
    () => apiKeyNamesByFingerprint(apiBase, config?.apiKeys ?? [], readApiKeyNames(apiBase)),
    [apiBase, config]
  );
}
