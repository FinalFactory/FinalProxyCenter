/**
 * The CPAMC release this fork is merged up to (`CPAMC_VERSION`, injected at build time).
 * Bug reports about CPAMC pages should name it; see docs/upstream.md.
 */
declare const __CPAMC_VERSION__: string | undefined;

export const CPAMC_VERSION = typeof __CPAMC_VERSION__ === 'string' ? __CPAMC_VERSION__ : '';
