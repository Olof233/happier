import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { componentArtifacts } from '@happier-dev/cli-common';
import { resolveBuildBinaryTarget } from '../../bootstrap/scripts/buildBinaryTarget.mjs';
import { publishSidecar } from './sidecarOutput.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const outDir = join(repoRoot, 'apps', 'cli', 'dist-bin');
const target = resolveBuildBinaryTarget({
  bunTargetOverride: process.env.HAPPIER_BUN_TARGET,
});
const exeName = componentArtifacts.resolveExecutableName({
  baseName: 'sourcepet-local-sidecar',
  target,
});

await publishSidecar(outDir, exeName, ({ cwd, outfile }) =>
  componentArtifacts.compileBunBinary({
    entrypoint: join(repoRoot, 'apps', 'cli', 'src', 'sourcepetLocalSidecarEntry.ts'),
    bunTarget: process.env.HAPPIER_BUN_TARGET ?? target.bunTarget,
    cwd,
    outfile,
    autoloadDotenv: false,
    autoloadBunfig: false,
  }),
);

// Maintenance is optional and must never fail a build.
if (process.platform === 'darwin' && !process.env.CI) {
  const script = fileURLToPath(new URL('./cleanupDesktopBuild.py', import.meta.url));
  const result = spawnSync('/usr/bin/python3', ['-I', script], { stdio: 'inherit' });
  if (result.status !== 0) console.warn('[desktop cleanup] skipped', result.error?.message ?? result.status);
}
