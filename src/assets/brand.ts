/**
 * FinalProxyCenter brand: product name and logo. The logo is FinalToken's block "F" (same stem and
 * arms) whose arms are forward arrows: requests being forwarded. docs/assets/logo.svg must stay
 * identical (tests/brand.test.ts).
 */
export const BRAND_NAME = 'FinalProxyCenter';
export const BRAND_TAGLINE = 'Management, live usage and analytics for CLI Proxy API';
/** Public GitHub mirror (releases, issues). deploy/install.sh has the same DEFAULT_REPO. */
export const BRAND_REPOSITORY = 'https://github.com/FinalFactory/FinalProxyCenter';

export const BRAND_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72">' +
  '<rect width="72" height="72" rx="14" fill="#151a23"/>' +
  '<path d="M18 18h26v-3l11 7-11 7v-3H27v9h8v-3l11 7-11 7v-3h-8v13h-9z" fill="#58d6a0"/>' +
  '</svg>';

export const BRAND_LOGO = `data:image/svg+xml,${encodeURIComponent(BRAND_LOGO_SVG)}`;
