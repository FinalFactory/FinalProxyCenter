import { describe, expect, it } from 'bun:test';
import { BRAND_LOGO, BRAND_LOGO_SVG, BRAND_NAME } from '../src/assets/brand';

describe('brand', () => {
  it('keeps the published logo file identical to the in-app logo', async () => {
    const file = await Bun.file(new URL('../docs/assets/logo.svg', import.meta.url)).text();
    expect(file.trim()).toBe(BRAND_LOGO_SVG);
  });

  it('serves the logo as a self-contained SVG data URI', () => {
    expect(BRAND_LOGO.startsWith('data:image/svg+xml,')).toBe(true);
    expect(decodeURIComponent(BRAND_LOGO.slice('data:image/svg+xml,'.length))).toBe(BRAND_LOGO_SVG);
  });

  it('uses the product name in the page title', async () => {
    const html = await Bun.file(new URL('../index.html', import.meta.url)).text();
    expect(html).toContain(`<title>${BRAND_NAME}</title>`);
  });
});
