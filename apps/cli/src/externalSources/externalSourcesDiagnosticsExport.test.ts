import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ConfigRepository } from './configuration';
import { registerExternalSourcesRpcHandlers } from './rpcHandlers';
import { ExternalSourcesService } from './service';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'happier-diagnostics-export-service-'));
  roots.push(base);
  const root = join(base, 'external-sources');
  const repo = new ConfigRepository(root);
  await repo.initialize();
  await repo.saveSources([
    { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
  ]);
  await repo.savePreferences({});
  return { base, root };
}

describe('external sources diagnostics export', () => {
  it('reports launch/auth metadata and exports only the current previewed report without overwriting', async () => {
    const { base, root } = await fixture();
    const directory = join(base, 'exports');
    await mkdir(directory, { recursive: true });
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      version: '1.2.3',
      platform: 'darwin',
      arch: 'arm64',
      inspectApplication: async (adapter: string, appPath: string) => ({
        key: 'a'.repeat(64),
        appPath,
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      inspectAuthentication: async (adapter: string, profile: { entrypoint: 'desktop' | 'cli' }) => ({
        adapter,
        entrypoint: profile.entrypoint,
        state: 'error' as const,
        code: 'timeout' as const,
        checkedAt: 1_700_000_000,
      }),
      openExternal: async () => true,
    });
    await expect(service.setLaunchApp({
      sourceId: 'codex',
      appPath: '/Applications/SECRET_CODEX.app',
    })).resolves.toEqual({ ok: true });
    await expect(service.verifyLaunchApp({ sourceId: 'codex' })).resolves.toEqual({ ok: true });
    await expect(service.checkSource({ sourceId: 'codex' })).resolves.toMatchObject({
      ok: true,
      report: { launch: { level: 'application' } },
    });

    const first = await service.getDiagnostics();
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected diagnostics');
    expect(first.exportToken).toEqual(expect.any(String));
    expect(first.report.sources[0]).toMatchObject({
      adapter: 'codex',
      enabled: true,
      launch: 'application',
      errors: ['auth-timeout'],
    });
    const serialized = JSON.stringify(first.report);
    expect(serialized).not.toContain('/Applications');
    expect(serialized).not.toContain('SECRET_CODEX');

    await expect(service.exportDiagnostics({
      token: 'wrong-token',
      directory,
    })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });

    const saved = await service.exportDiagnostics({
      token: first.exportToken,
      directory,
    });
    expect(saved).toMatchObject({ ok: true });
    if (!saved.ok) throw new Error('expected saved diagnostics');
    const written = await readFile(join(directory, saved.fileName), 'utf8');
    expect(JSON.parse(written)).toEqual(first.report);
    expect(written).not.toContain('/Applications');
    expect(written).not.toContain('SECRET_CODEX');

    // Successful export consumes the preview token: the same preview cannot overwrite or
    // duplicate arbitrarily.
    await expect(service.exportDiagnostics({
      token: first.exportToken,
      directory,
    })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });

    const second = await service.getDiagnostics();
    if (!second.ok) throw new Error('expected second diagnostics');
    expect(second.exportToken).not.toBe(first.exportToken);
    await expect(service.exportDiagnostics({
      token: first.exportToken,
      directory,
    })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
    await expect(service.exportDiagnostics({
      token: second.exportToken,
      directory: join(base, 'missing'),
    })).resolves.toMatchObject({ ok: false, errorCode: 'output_unavailable' });
  });

  it('registers the export RPC through the production handler table', async () => {
    const { base, root } = await fixture();
    const directory = join(base, 'rpc-exports');
    await mkdir(directory, { recursive: true });
    const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler(method: string, handler: (raw: unknown) => Promise<unknown>) {
        handlers.set(method, handler);
      },
    } as unknown as RpcHandlerManager;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => 1_700_000_000_000, version: '1.2.3', platform: 'darwin', arch: 'arm64' },
    });
    const getDiagnostics = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS);
    const exportDiagnostics = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS);
    expect(getDiagnostics).toBeDefined();
    expect(exportDiagnostics).toBeDefined();
    const preview = await getDiagnostics!({});
    expect(preview).toMatchObject({ ok: true, exportToken: expect.any(String) });
    const token = (preview as { exportToken: string }).exportToken;
    const saved = await exportDiagnostics!({ token, directory });
    expect(saved).toMatchObject({ ok: true, fileName: expect.stringMatching(/^happier-diagnostics-.*\.json$/) });
  });
});
