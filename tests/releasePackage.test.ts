import { describe, expect, it } from 'bun:test';
import { packageName, releaseVersion, RELEASE_TARGETS } from '../scripts/packageRelease';

describe('release packaging', () => {
  it('accepts tags with or without the v prefix', () => {
    expect(releaseVersion('v1.2.3')).toBe('1.2.3');
    expect(releaseVersion('1.2.3')).toBe('1.2.3');
    expect(releaseVersion(' v0.10.0-rc.1 ')).toBe('0.10.0-rc.1');
  });

  it('rejects anything that is not a release version', () => {
    for (const input of [undefined, '', 'latest', 'v1.2', 'v1.2.3/../x', 'v1.2.3 extra', '1.2.3-']) {
      expect(() => releaseVersion(input)).toThrow(/release version/);
    }
  });

  it('names packages the way the installer downloads them', () => {
    // deploy/install.sh: finalproxycenter-$version-linux-$arch.tar.gz with arch x64 or arm64.
    expect(RELEASE_TARGETS.map((target) => packageName('1.2.3', target.arch))).toEqual([
      'finalproxycenter-1.2.3-linux-x64',
      'finalproxycenter-1.2.3-linux-arm64',
    ]);
  });
});
