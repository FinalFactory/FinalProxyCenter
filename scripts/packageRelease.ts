/**
 * Builds the release assets into `release/`:
 * - `management.html`: the panel on its own (drop-in for CPA's built-in panel),
 * - `finalproxycenter-<version>-linux-<arch>.tar.gz`: compiled companion, panel, systemd unit,
 *   settings template and installer (see deploy/install.sh),
 * - `install.sh` and `SHA256SUMS`.
 *
 * Usage: bun run package v1.2.3   (or set VERSION)
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Linux targets. x64 uses the baseline build so CPUs without AVX2 (older or virtual) still run it. */
export const RELEASE_TARGETS = [
  { arch: 'x64', bunTarget: 'bun-linux-x64-baseline' },
  { arch: 'arm64', bunTarget: 'bun-linux-arm64' },
] as const;

/** `v1.2.3` or `1.2.3` (optionally `-rc.1`) → `1.2.3`; anything else is rejected. */
export function releaseVersion(input: string | undefined): string {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/.exec(input?.trim() ?? '');
  if (!match) throw new Error(`release version must look like v1.2.3, got "${input ?? ''}"`);
  return match[1];
}

export function packageName(version: string, arch: string): string {
  return `finalproxycenter-${version}-linux-${arch}`;
}

function run(command: string[], cwd: string, env: Record<string, string> = {}) {
  const result = Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) throw new Error(`${command.join(' ')} failed (exit ${result.exitCode})`);
}

function packageRelease(version: string) {
  const root = resolve(import.meta.dir, '..');
  const out = join(root, 'release');
  const stageRoot = join(out, '.stage');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(stageRoot, { recursive: true });

  run(['bun', 'run', 'build'], root, { VERSION: `v${version}` });
  const panel = join(root, 'dist', 'index.html');
  copyFileSync(panel, join(out, 'management.html'));
  copyFileSync(join(root, 'deploy', 'install.sh'), join(out, 'install.sh'));

  for (const target of RELEASE_TARGETS) {
    const name = packageName(version, target.arch);
    const stage = join(stageRoot, name);
    mkdirSync(join(stage, 'public'), { recursive: true });
    run(
      [
        'bun',
        'build',
        'server/main.ts',
        '--compile',
        '--minify',
        `--target=${target.bunTarget}`,
        '--define',
        `__FPC_VERSION__=${JSON.stringify(version)}`,
        '--outfile',
        join(stage, 'finalproxycenter-insights'),
      ],
      root
    );
    copyFileSync(panel, join(stage, 'public', 'index.html'));
    for (const file of ['install.sh', 'finalproxycenter-insights.service', 'insights.env.example']) {
      copyFileSync(join(root, 'deploy', file), join(stage, file));
    }
    writeFileSync(join(stage, 'VERSION'), `${version}\n`);
    // Relative paths: GNU tar reads "D:\..." as a remote host. File modes are not kept on
    // Windows builds; the installer sets them on unpack.
    run(['tar', '-czf', `../${name}.tar.gz`, name], stageRoot);
  }
  rmSync(stageRoot, { recursive: true, force: true });

  const sums = readdirSync(out)
    .filter((file) => file !== 'SHA256SUMS')
    .sort()
    .map((file) => `${createHash('sha256').update(readFileSync(join(out, file))).digest('hex')}  ${file}`);
  writeFileSync(join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  console.log(`release ${version}:\n${sums.join('\n')}`);
}

if (import.meta.main) {
  packageRelease(releaseVersion(process.argv[2] ?? process.env.VERSION));
}
