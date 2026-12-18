import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { componentArtifacts } from '@happier-dev/cli-common';
import { resolveBuildBinaryTarget } from '../../bootstrap/scripts/buildBinaryTarget.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const outDir = join(repoRoot, 'apps', 'cli', 'dist-bin');
const target = resolveBuildBinaryTarget({
  bunTargetOverride: process.env.HAPPIER_BUN_TARGET,
});
const exeName = componentArtifacts.resolveExecutableName({
  baseName: 'sourcepet-local-sidecar',
  target,
});

await mkdir(outDir, { recursive: true });
await rm(join(outDir, 'sourcepet-local-sidecar'), { force: true });
await rm(join(outDir, exeName), { force: true });
await componentArtifacts.compileBunBinary({
  entrypoint: join(repoRoot, 'apps', 'cli', 'src', 'sourcepetLocalSidecarEntry.ts'),
  bunTarget: process.env.HAPPIER_BUN_TARGET ?? target.bunTarget,
  outfile: join(outDir, exeName),
  // Keep Bun's temporary compile executable beside the ignored build output.
  cwd: outDir,
  autoloadDotenv: false,
  autoloadBunfig: false,
});
