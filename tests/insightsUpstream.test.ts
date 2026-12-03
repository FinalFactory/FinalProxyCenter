import { describe, expect, test } from 'bun:test';
import { CPAMC_VERSION } from '@/features/insights/upstream';

const read = (path: string) => Bun.file(path).text();

describe('CPAMC base version', () => {
  test('CPAMC_VERSION names one CPAMC release', async () => {
    expect((await read('CPAMC_VERSION')).trim()).toMatch(/^v\d+\.\d+\.\d+$/);
  });

  test('the README names the same CPAMC version', async () => {
    const version = (await read('CPAMC_VERSION')).trim();
    expect(await read('README.md')).toContain(`Based on CPAMC **${version}**`);
  });

  test('the build, the System page and the release notes read it from CPAMC_VERSION', async () => {
    expect(await read('vite.config.ts')).toMatch(
      /__CPAMC_VERSION__: JSON\.stringify\(\s*fs\.readFileSync\(path\.resolve\(__dirname, 'CPAMC_VERSION'\)/
    );
    expect(await read('src/pages/SystemPage.tsx')).toContain(
      "t('insights.upstream.based_on', { version: CPAMC_VERSION })"
    );
    expect(await read('.github/workflows/release.yml')).toContain('< CPAMC_VERSION');
  });

  test('without the build define the panel shows no CPAMC line', () => {
    expect(CPAMC_VERSION).toBe('');
  });
});
