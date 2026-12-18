import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';

import { ConfigRepository } from './configuration';
import { generateHookConfig } from './hookConfig';
import { mergeHookConfig, migrateSourcePetHookConfig, rollbackMigratedHookConfig } from './hookConfigMigration';
import { ExternalSourcesService } from './service';
import { buildSourceAccessExport } from './sourceExport';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

describe('source access export generation', () => {
  it('generates usable hook configs and plugin packages with explicit local bridge and inbox paths', async () => {
    const base = await tempDir('happier-source-export-pure-');
    const bridgePath = join(base, 'Source Pet 中文', 'sourcepet-local-sidecar');
    const root = join(base, 'shared inbox 状态');
    await mkdir(join(base, 'Source Pet 中文'), { recursive: true });
    await writeFile(bridgePath, '#!/bin/sh\nexit 0\n');
    const codex = buildSourceAccessExport({
      sourceId: 'codex-work', adapter: 'codex', bridgePath, root, platform: 'darwin',
    });
    expect(codex).toMatchObject({
      variant: 'codex-hooks', mediaType: 'application/json', encoding: 'utf8', bridgePath, root,
    });
    expect(codex!.preview).toContain('--source-kind');
    expect(codex!.preview).toContain('codex-work');
    expect(codex!.preview).toContain(root);
    const codexConfig = JSON.parse(codex!.content);
    expect(codexConfig.hooks.UserPromptSubmit[0].hooks[0].command).toContain(bridgePath);
    expect(codexConfig.hooks.UserPromptSubmit[0].hooks[0].args ?? codexConfig.hooks.UserPromptSubmit[0].hooks[0].command)
      .toContain(root);

    const claude = buildSourceAccessExport({
      sourceId: 'claude', adapter: 'claude-code', bridgePath, root, platform: 'darwin',
    });
    expect(claude).toMatchObject({ variant: 'claude-code-hooks' });
    const claudeConfig = JSON.parse(claude!.content);
    expect(claudeConfig.hooks.UserPromptSubmit[0].hooks[0].command).toBe(bridgePath);
    expect(claudeConfig.hooks.UserPromptSubmit[0].hooks[0].args).toContain(root);

    const cowork = buildSourceAccessExport({
      sourceId: 'cowork', adapter: 'claude-cowork', bridgePath, root, platform: 'darwin',
    });
    expect(cowork).toMatchObject({ variant: 'claude-cowork-plugin', mediaType: 'application/zip', encoding: 'base64' });
    const coworkFiles = unzipSync(Buffer.from(cowork!.content, 'base64'));
    expect(Object.keys(coworkFiles).sort()).toEqual(['.claude-plugin/plugin.json', 'hooks/hooks.json']);
    expect(cowork!.preview).toContain('.claude-plugin/plugin.json');
    expect(cowork!.preview).toContain(root);

    for (const variant of ['v1', 'v2'] as const) {
      const opencode = buildSourceAccessExport({
        sourceId: 'opencode-work', adapter: 'opencode', bridgePath, root, platform: 'darwin', opencodeVariant: variant,
      });
      expect(opencode).toMatchObject({
        variant: variant === 'v1' ? 'opencode-v1' : 'opencode-v2',
        mediaType: 'application/zip', encoding: 'base64', bridgePath, root,
      });
      const files = unzipSync(Buffer.from(opencode!.content, 'base64'));
      const example = JSON.parse(strFromU8(files['opencode.json.example']!));
      expect(JSON.stringify(example)).toContain(bridgePath);
      expect(JSON.stringify(example)).toContain(root);
      if (variant === 'v1') {
        expect(Object.keys(files).sort()).toEqual(['mapper.mjs', 'opencode.json.example', 'source-pet.mjs']);
        const source = strFromU8(files['source-pet.mjs']!);
        expect(source).toContain(JSON.stringify(bridgePath));
        expect(source).not.toContain('__DEFAULT_OPTIONS__');
        expect(strFromU8(files['mapper.mjs']!)).not.toContain("session.idle') await emit");
      } else {
        expect(Object.keys(files).sort()).toEqual(['opencode.json.example', 'v2-plugin.mjs', 'v2/index.mjs', 'v2/package.json']);
        expect(strFromU8(files['v2-plugin.mjs']!)).toContain(JSON.stringify(bridgePath));
      }
    }

    const windows = buildSourceAccessExport({
      sourceId: "codex's 中文",
      adapter: 'codex',
      bridgePath: "C:\\Program Files\\Source Pet's 中文\\sourcepet-local-sidecar.exe",
      root: "C:\\Users\\Demo's 中文\\AppData\\Roaming\\Happier\\external-sources",
      platform: 'win32',
    });
    expect(windows!.preview).toContain('powershell.exe');
    const windowsJson = JSON.parse(windows!.content);
    const commandWindows = windowsJson.hooks.UserPromptSubmit[0].hooks[0].commandWindows as string;
    expect(commandWindows).toContain('powershell.exe');
    const encoded = commandWindows.split(' ').at(-1)!;
    const decodedScript = Buffer.from(encoded, 'base64').toString('utf16le');
    expect(decodedScript).toContain('--hook-metadata');
    expect(decodedScript).toContain('sourcepet-local-sidecar.exe');
    expect(decodedScript).toContain('AppData');
    expect(windows!.preview).not.toContain('RAW_SECRET');
  });

  it('merges, migrates and rolls back legacy hook configs while preserving user entries', () => {
    const generated = generateHookConfig({
      source: 'codex',
      sourceId: 'codex',
      bridgePath: '/Applications/Happier.app/Contents/MacOS/sourcepet-local-sidecar',
      bridgeArgs: ['--bridge'],
      root: "/Users/demo/Library/Application Support/Happier/external-sources",
      platform: 'darwin',
    });
    const legacy = {
      hooks: {
        UserPromptSubmit: [{
          hooks: [
            { type: 'command' as const, command: '/usr/local/bin/user-hook', timeout: 5 },
            { type: 'command' as const, command: '/Old/SourcePet Desktop', args: ['--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex'], timeout: 3 },
          ],
        }],
        Stop: [{ hooks: [{ type: 'command' as const, command: '/usr/local/bin/user-stop', timeout: 5 }] }],
      },
      theme: 'dark',
    };
    const migration = migrateSourcePetHookConfig({
      existing: legacy,
      generated,
      matchLegacyHandler: (handler) => handler.command === '/Old/SourcePet Desktop',
    });
    expect(migration.removedCount).toBe(1);
    expect(JSON.stringify(migration.config)).toContain('/usr/local/bin/user-hook');
    expect(JSON.stringify(migration.config)).toContain('/usr/local/bin/user-stop');
    expect(JSON.stringify(migration.config)).not.toContain('/Old/SourcePet Desktop');
    expect(migration.config.theme).toBe('dark');
    expect(mergeHookConfig(migration.config, generated).addedCount).toBe(0);
    expect(rollbackMigratedHookConfig(migration, generated)).toEqual(legacy);
  });
});

describe('ExternalSourcesService source access export', () => {
  it('previews and writes private local files, resolves configured inbox/root, and rejects unavailable paths', async () => {
    const base = await tempDir('happier-source-export-service-');
    const root = join(base, 'external-sources');
    const output = join(base, 'export output 中文');
    const shared = join(base, 'shared inbox');
    const bridgeDir = join(base, 'bin with spaces 中文');
    const bridgePath = join(bridgeDir, 'sourcepet-local-sidecar');
    await mkdir(output, { recursive: true });
    await mkdir(join(shared, 'inbox'), { recursive: true });
    await mkdir(bridgeDir, { recursive: true });
    await writeFile(bridgePath, '#!/bin/sh\nexit 0\n');
    await chmod(bridgePath, 0o755);
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
      { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: true },
      { id: 'cowork', name: 'Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: true },
      { id: 'custom', name: 'Custom', color: '#445566', adapter: 'custom', enabled: true },
    ]);
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      bridgeExecutablePath: bridgePath,
      platform: 'darwin',
    });

    const preview = await service.exportSourceConfig({ sourceId: 'codex' });
    expect(preview).toMatchObject({
      ok: true,
      saved: false,
      artifact: {
        variant: 'codex-hooks',
        bridgePath,
        root,
      },
    });
    expect(preview.ok && preview.artifact.preview).toContain(root);

    const saved = await service.exportSourceConfig({ sourceId: 'codex', directory: output });
    expect(saved).toMatchObject({ ok: true, saved: true });
    if (!saved.ok) throw new Error('expected export');
    const exportedFile = join(output, saved.artifact.fileName);
    expect(await readFile(exportedFile, 'utf8')).toBe(saved.artifact.content);
    const mode = (await stat(exportedFile)).mode & 0o777;
    if (process.platform !== 'win32') expect(mode).toBe(0o600);
    // Re-exporting to the same directory must not overwrite the user's existing file.
    await writeFile(exportedFile, 'USER_OWNED_EXPORT', { mode: 0o644 });
    await expect(service.exportSourceConfig({ sourceId: 'codex', directory: output })).resolves.toMatchObject({
      ok: false, errorCode: 'output_unavailable',
    });
    expect(await readFile(exportedFile, 'utf8')).toBe('USER_OWNED_EXPORT');

    await expect(service.exportSourceConfig({ sourceId: 'opencode', variant: 'v1' })).resolves.toMatchObject({
      ok: true, artifact: { variant: 'opencode-v1' },
    });
    await expect(service.exportSourceConfig({ sourceId: 'opencode' })).resolves.toMatchObject({
      ok: true, artifact: { variant: 'opencode-v2' },
    });
    await expect(service.exportSourceConfig({ sourceId: 'cowork' })).resolves.toMatchObject({
      ok: true, artifact: { variant: 'claude-cowork-plugin' },
    });
    await expect(service.exportSourceConfig({ sourceId: 'custom' })).resolves.toMatchObject({
      ok: false, errorCode: 'unsupported',
    });
    await expect(service.exportSourceConfig({ sourceId: 'missing' })).resolves.toMatchObject({
      ok: false, errorCode: 'not_found',
    });
    await expect(service.exportSourceConfig({ sourceId: 'codex', directory: 'relative' })).resolves.toMatchObject({
      ok: false, errorCode: 'invalid_request',
    });
    await expect(service.exportSourceConfig({ sourceId: 'codex', directory: join(base, 'missing-output') })).resolves.toMatchObject({
      ok: false, errorCode: 'output_unavailable',
    });
    const link = join(base, 'output-link');
    await symlink(output, link);
    await expect(service.exportSourceConfig({ sourceId: 'codex', directory: link })).resolves.toMatchObject({
      ok: false, errorCode: 'output_unavailable',
    });
    await expect(service.exportSourceConfig({ sourceId: 'opencode', variant: 'v3' })).resolves.toMatchObject({
      ok: false, errorCode: 'invalid_request',
    });

    await expect(service.saveSourceInbox({ sourceId: 'codex', directory: shared })).resolves.toEqual({ ok: true });
    const sharedPreview = await service.exportSourceConfig({ sourceId: 'codex' });
    expect(sharedPreview).toMatchObject({ ok: true, artifact: { root: shared } });
    await rm(shared, { recursive: true, force: true });
    await expect(service.exportSourceConfig({ sourceId: 'codex' })).resolves.toMatchObject({
      ok: false, errorCode: 'inbox_unavailable',
    });

    const missingBridge = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      bridgeExecutablePath: join(base, 'missing-bridge'),
    });
    await expect(missingBridge.exportSourceConfig({ sourceId: 'codex' })).resolves.toMatchObject({
      ok: false, errorCode: 'bridge_unavailable',
    });
  });
});
