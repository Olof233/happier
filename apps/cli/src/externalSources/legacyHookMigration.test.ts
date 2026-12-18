import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ConfigRepository } from './configuration';
import { ExternalSourcesService } from './service';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('legacy hook config migration service', () => {
  it('previews migrate/merge/rollback, preserves unrelated config, and exports locally without touching host config', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-legacy-hooks-'));
    roots.push(base);
    const root = join(base, 'external-sources');
    const output = join(base, 'hook export 中文');
    await mkdir(output, { recursive: true });
    const bridgePath = join(base, 'sourcepet-local-sidecar');
    await writeFile(bridgePath, '#!/bin/sh\nexit 0\n');
    await chmod(bridgePath, 0o755);
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
      { id: 'custom', name: 'Custom', color: '#445566', adapter: 'custom', enabled: true },
    ]);
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      bridgeExecutablePath: bridgePath,
      platform: 'darwin',
    });
    const privateMarker = 'SYNTHETIC_HOST_PRIVATE_TOKEN_9f2c';
    const existing = {
      theme: 'dark',
      privateHostToken: privateMarker,
      hooks: {
        UserPromptSubmit: [{
          hooks: [
            { type: 'command', command: '/usr/local/bin/my-hook', timeout: 5 },
            {
              type: 'command',
              command: '/Old/SourcePet Desktop',
              args: ['--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex', '--root', '/Old/root'],
              timeout: 3,
            },
          ],
        }],
        Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/user-stop', timeout: 5 }] }],
      },
    };
    const existingText = JSON.stringify(existing);
    const migrated = await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: existingText,
      mode: 'migrate',
      directory: output,
    });
    expect(migrated).toMatchObject({
      ok: true,
      mode: 'migrate',
      removedCount: 1,
      changed: true,
      saved: true,
    });
    if (!migrated.ok) throw new Error('expected migration result');
    const migratedText = JSON.stringify(migrated.config);
    expect(migratedText).toContain('/usr/local/bin/my-hook');
    expect(migratedText).toContain('/usr/local/bin/user-stop');
    expect(migratedText).not.toContain('/Old/SourcePet Desktop');
    expect(migratedText).toContain(bridgePath);
    expect(migratedText).not.toContain(privateMarker);
    expect(Object.keys(migrated.config)).toEqual(['hooks']);
    expect(migrated.rollbackConfig).toEqual({ hooks: existing.hooks });
    expect(migrated.fileName).toMatch(/^sourcepet-codex-hooks-migrate-[0-9a-f]{10}\.json$/);
    const savedPath = join(output, migrated.fileName!);
    const savedJson = JSON.parse(await readFile(savedPath, 'utf8'));
    expect(savedJson).toEqual(migrated.config);
    expect(JSON.stringify(savedJson)).not.toContain(privateMarker);
    if (process.platform !== 'win32') expect((await stat(savedPath)).mode & 0o777).toBe(0o600);
    await writeFile(savedPath, 'USER_OWNED_HOOK_EXPORT', { mode: 0o644 });
    await expect(service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: existingText,
      mode: 'migrate',
      directory: output,
    })).resolves.toMatchObject({ ok: false, errorCode: 'output_unavailable' });
    expect(await readFile(savedPath, 'utf8')).toBe('USER_OWNED_HOOK_EXPORT');
    expect(await readFile(join(root, 'sources.json'), 'utf8')).not.toContain('/Old/SourcePet Desktop');

    const mergedAgain = await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: JSON.stringify(migrated.config),
      mode: 'merge',
    });
    expect(mergedAgain).toMatchObject({ ok: true, addedCount: 0, changed: false });

    const rolledBack = await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: JSON.stringify(migrated.config),
      previousConfig: existingText,
      mode: 'rollback',
    });
    expect(rolledBack).toMatchObject({ ok: true, mode: 'rollback', config: { hooks: existing.hooks } });
    expect(JSON.stringify(rolledBack)).not.toContain(privateMarker);
    const removedGenerated = await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: JSON.stringify(migrated.config),
      mode: 'rollback',
    });
    if (!removedGenerated.ok) throw new Error('expected rollback preview');
    expect(JSON.stringify(removedGenerated.config)).toContain('/usr/local/bin/my-hook');
    expect(JSON.stringify(removedGenerated.config)).not.toContain(bridgePath);

    expect(await service.migrateLegacyHookConfig({
      sourceId: 'opencode',
      existingConfig: existingText,
    })).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(await service.migrateLegacyHookConfig({
      sourceId: 'custom',
      existingConfig: existingText,
    })).toMatchObject({ ok: false, errorCode: 'unsupported' });
    expect(await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: '{bad',
    })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(await service.migrateLegacyHookConfig({
      sourceId: 'codex',
      existingConfig: existingText,
      directory: join(base, 'missing'),
    })).toMatchObject({ ok: false, errorCode: 'output_unavailable' });
    service.dispose();
  });
});
