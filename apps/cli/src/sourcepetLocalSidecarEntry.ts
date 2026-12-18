#!/usr/bin/env node
// Dedicated entrypoint for the compiled desktop-local SourcePet helper.
// The mode bootstrap is evaluated before any dynamic import so the general CLI configuration
// module (reachable through pet/provider modules) never enters the legacy account lifecycle.
import './utils/sourcepet/sourcepetLocalProcessModeBootstrap';
import { markSourcePetLocalExplicitEntrypoint } from './utils/sourcepet/sourcepetLocalProcessMode';

async function main(): Promise<void> {
  markSourcePetLocalExplicitEntrypoint();
  const argv = process.argv.slice(2);
  const { runExternalSourcesBridgeFromArgv } = await import('@/externalSources/bridgeEntry');
  if (await runExternalSourcesBridgeFromArgv(argv)) {
    return;
  }
  const { runSourcePetLocalSidecarProcess } = await import('@/sourcepetLocalSidecar');
  await runSourcePetLocalSidecarProcess();
}

void main().catch(() => {
  process.exitCode = 1;
});
