import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ensureTauriWatcherIgnoreFile,
  resolveBunTargetForTauriBuildEnv,
  resolveTauriWatcherIgnoreContent,
} from './prepareTauriSidecar.mjs';

test('prefers the Tauri target triple when resolving the bundled sidecar build target', () => {
  assert.equal(
    resolveBunTargetForTauriBuildEnv({
      TAURI_ENV_TARGET_TRIPLE: 'aarch64-apple-darwin',
    }),
    'bun-darwin-arm64',
  );
});

test('falls back to TARGET when the Tauri env target triple is not present', () => {
  assert.equal(
    resolveBunTargetForTauriBuildEnv({
      TARGET: 'x86_64-pc-windows-msvc',
    }),
    'bun-windows-x64',
  );
});

test('returns null for unsupported target triples so the local sidecar build can fall back to host resolution', () => {
  assert.equal(
    resolveBunTargetForTauriBuildEnv({
      TAURI_ENV_TARGET_TRIPLE: 'armv7-linux-androideabi',
    }),
    null,
  );
});

test('prepareTauriSidecar builds only the local source sidecar and never the legacy hsetup binary', async () => {
  const calls = [];
  const ensureWorkspacePackagesBuiltForComponent = async (componentDir, options) => {
    calls.push(['ensure', componentDir, options]);
  };
  const spawnSyncImpl = (command, args, options) => {
    calls.push(['spawn', command, args, options]);
    return { status: 0 };
  };

  const { prepareTauriSidecar } = await import('./prepareTauriSidecar.mjs');

  const result = await prepareTauriSidecar({
    env: { TAURI_ENV_TARGET_TRIPLE: 'aarch64-apple-darwin' },
    ensureWorkspacePackagesBuiltForComponent,
    spawnSyncImpl,
  });

  assert.equal(result, 0);
  assert.equal(calls.length, 3);
  assert.match(String(calls[0][1]), /apps\/ui$/);
  assert.match(String(calls[1][1]), /apps\/cli$/);
  assert.equal(calls[2][0], 'spawn');
  assert.equal(calls[2][1], 'yarn');
  assert.deepEqual(calls[2][2], ['-s', 'workspace', '@happier-dev/cli', 'build:sourcepet-local-sidecar']);
  assert.equal(calls[2][3].env.HAPPIER_BUN_TARGET, 'bun-darwin-arm64');
  assert.equal(JSON.stringify(calls).includes('bootstrap'), false);
  assert.equal(JSON.stringify(calls).includes('hsetup'), false);
});

test('prepareTauriSidecar invokes Yarn via a Windows-safe shell so yarn.cmd can be resolved', async () => {
  const calls = [];
  const spawnSyncImpl = (command, args, options) => {
    calls.push(['spawn', command, args, options]);
    return { status: 0 };
  };

  const { prepareTauriSidecar } = await import('./prepareTauriSidecar.mjs');

  await prepareTauriSidecar({
    env: {},
    platform: 'win32',
    ensureWorkspacePackagesBuiltForComponent: async () => {},
    spawnSyncImpl,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'yarn');
  assert.deepEqual(calls[0][2], ['-s', 'workspace', '@happier-dev/cli', 'build:sourcepet-local-sidecar']);
  assert.equal(calls[0][3].shell, true);
});

test('prepareTauriSidecar propagates spawn errors', async () => {
  const boom = new Error('spawn failed');
  const { prepareTauriSidecar } = await import('./prepareTauriSidecar.mjs');

  await assert.rejects(() => prepareTauriSidecar({
    env: {},
    ensureWorkspacePackagesBuiltForComponent: async () => {},
    spawnSyncImpl: () => ({ error: boom }),
  }), /spawn failed/);
});

test('prepareTauriSidecar stops when the local sidecar build fails', async () => {
  const { prepareTauriSidecar } = await import('./prepareTauriSidecar.mjs');
  const status = await prepareTauriSidecar({
    env: {},
    ensureWorkspacePackagesBuiltForComponent: async () => {},
    spawnSyncImpl: () => ({ status: 7 }),
  });
  assert.equal(status, 7);
});

test('ensureTauriWatcherIgnoreFile adds the Tauri sidecar binaries directory to the ignore file', async () => {
  const srcTauriDir = await mkdtemp(join(tmpdir(), 'happier-tauri-ignore-'));

  await ensureTauriWatcherIgnoreFile({ srcTauriDir });

  const ignoreFile = await readFile(join(srcTauriDir, '.taurignore'), 'utf8');
  assert.match(ignoreFile, /(?:^|\n)binaries\/(?:\n|$)/);
});

test('resolveTauriWatcherIgnoreContent stays idempotent once the sidecar dir is already ignored', () => {
  assert.equal(resolveTauriWatcherIgnoreContent('binaries/\n'), null);
  assert.equal(resolveTauriWatcherIgnoreContent('# comment\nbinaries/\n'), null);
});
