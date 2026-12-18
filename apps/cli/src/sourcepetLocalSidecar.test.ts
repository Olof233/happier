import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  EXTERNAL_SOURCES_RPC_METHODS,
  PET_DAEMON_RPC_METHODS,
} from '@happier-dev/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { ConfigRepository } from '@/externalSources/configuration';
import { makeEvent } from '@/externalSources/eventStore';
import type { ExternalSourcesServiceDeps } from '@/externalSources/service';
import { createTransparentPetSpritesheetPng } from './pets/testkit/petPngFixture.testkit';
import {
  createSourcePetLocalSidecarHandlers,
  createSourcePetLocalSidecarRequestHandler,
  isSourcePetHiddenAutomation,
  runSourcePetLocalSidecar,
} from './sourcepetLocalSidecar';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function createSyntheticPetDirectory(root: string): Promise<{ folder: string; petBytes: Buffer; sheetBytes: Buffer }> {
  const folder = join(root, 'selected-pet');
  await mkdir(folder, { recursive: true });
  const petBytes = Buffer.from(JSON.stringify({
    id: 'synthetic-blink',
    displayName: 'Synthetic Blink',
    description: 'Synthetic pet fixture',
    spritesheetPath: 'spritesheet.png',
  }));
  const sheetBytes = createTransparentPetSpritesheetPng();
  await writeFile(join(folder, 'pet.json'), petBytes);
  await writeFile(join(folder, 'spritesheet.png'), sheetBytes);
  return { folder, petBytes, sheetBytes };
}

describe('sourcepet local sidecar', () => {
  it('selects, validates, previews, imports, restores and forgets a synthetic pet without deleting the original', async () => {
    const base = await tempRoot('happier-sourcepet-local-sidecar-pets-');
    const home = join(base, 'home');
    const managedRoot = join(home, 'pets', 'imports');
    const activeServerDir = join(home, 'servers', 'active');
    await mkdir(activeServerDir, { recursive: true });
    const selected = await createSyntheticPetDirectory(base);
    const beforePetHash = createHash('sha256').update(selected.petBytes).digest('hex');
    const beforeSheetHash = createHash('sha256').update(selected.sheetBytes).digest('hex');
    const options = {
      pet: {
        // Fresh limiter per handler keeps rapid isolated assertions deterministic.
        rateLimiter: { tryConsume: () => true },
        happyHomeDir: home,
        managedRoot,
        activeServerDir,
        env: { HOME: home, HAPPIER_HOME_DIR: home, CODEX_HOME: join(home, '.codex') },
      },
      externalSources: {
        root: join(base, 'external-sources'),
        deps: { nowMs: () => 1_700_000_000_000 },
      },
    };
    const handle = createSourcePetLocalSidecarRequestHandler(options);
    const call = async (id: number, method: string, payload: unknown) => {
      const response = await handle({ id, method, payload });
      expect(response.ok).toBe(true);
      if (!response.ok) throw new Error('expected local response to succeed');
      return response.result as Record<string, unknown>;
    };

    const inspected = await call(1, PET_DAEMON_RPC_METHODS.INSPECT_LOCAL_DIRECTORY, { packagePath: selected.folder });
    expect(inspected).toMatchObject({
      ok: true,
      package: {
        kind: 'localDirectory',
        petId: 'synthetic-blink',
        displayName: 'Synthetic Blink',
        mediaType: 'image/png',
      },
    });
    expect(JSON.stringify(inspected)).not.toContain(selected.folder);
    const inspectedPackage = inspected.package as { sourceKey: string };

    const validated = await call(2, PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE, {
      packagePath: selected.folder,
      strict: true,
    });
    expect(validated).toMatchObject({
      ok: true,
      validation: { ok: true, packageFormat: 'codex-compatible-atlas-v1', width: 1536, height: 1872 },
    });

    const preview = await call(3, PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET, {
      sourceKey: inspectedPackage.sourceKey,
    });
    expect(preview).toMatchObject({
      sourceKey: inspectedPackage.sourceKey,
      mediaType: 'image/png',
      sizeBytes: selected.sheetBytes.byteLength,
    });
    expect(Buffer.from(String(preview.dataBase64), 'base64')).toEqual(selected.sheetBytes);

    const preparedAccount = await call(4, 'pets.prepareAccountImport', {
      sourceKey: inspectedPackage.sourceKey,
    });
    expect(preparedAccount).toMatchObject({
      ok: true,
      request: {
        manifest: { id: 'synthetic-blink', displayName: 'Synthetic Blink' },
        spritesheet: {
          mediaType: 'image/png',
          encoding: 'base64',
          sizeBytes: selected.sheetBytes.byteLength,
        },
        origin: { kind: 'manualImport' },
      },
    });

    const imported = await call(5, PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE, {
      sourceKey: inspectedPackage.sourceKey,
    });
    expect(imported).toMatchObject({
      importedPet: {
        kind: 'happierManagedLocal',
        petId: 'synthetic-blink',
        displayName: 'Synthetic Blink',
        mediaType: 'image/png',
      },
    });
    const managedSourceKey = (imported.importedPet as { sourceKey: string }).sourceKey;
    const managedPackagePath = join(managedRoot, 'synthetic-blink-' + (
      (imported.importedPet as { digest?: string }).digest?.replace(/^sha256:/, '').slice(0, 16) ?? ''
    ));
    expect((await stat(managedPackagePath)).isDirectory()).toBe(true);

    // Simulated restart: a new handler with fresh caches still resolves the persisted managed pet.
    const restartedHandle = createSourcePetLocalSidecarRequestHandler(options);
    const restartedPreview = await restartedHandle({
      id: 6,
      method: PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET,
      payload: { sourceKey: managedSourceKey },
    });
    expect(restartedPreview.ok).toBe(true);
    if (restartedPreview.ok) {
      expect(restartedPreview.result).toMatchObject({
        sourceKey: managedSourceKey,
        mediaType: 'image/png',
      });
    }
    const discoveredResponse = await restartedHandle({
      id: 7,
      method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
      payload: { includeDetectedCodexHomes: false, includeManagedLocal: true },
    });
    expect(discoveredResponse.ok).toBe(true);
    if (discoveredResponse.ok) {
      expect(discoveredResponse.result).toMatchObject({
        ok: true,
        pets: [expect.objectContaining({ kind: 'happierManagedLocal', petId: 'synthetic-blink' })],
      });
    }

    const forgotten = await restartedHandle({
      id: 8,
      method: PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE,
      payload: { sourceKey: managedSourceKey },
    });
    expect(forgotten).toMatchObject({ ok: true, result: { ok: true, sourceKey: managedSourceKey } });
    await expect(stat(managedPackagePath)).rejects.toMatchObject({ code: 'ENOENT' });
    // The user's original selected directory is never deleted or modified.
    expect(createHash('sha256').update(await readFile(join(selected.folder, 'pet.json'))).digest('hex'))
      .toBe(beforePetHash);
    expect(createHash('sha256').update(await readFile(join(selected.folder, 'spritesheet.png'))).digest('hex'))
      .toBe(beforeSheetHash);
  });

  it('serves synthetic external Codex snapshots, notices, atomic take, failed-open retention and success clear', async () => {
    const base = await tempRoot('happier-sourcepet-local-sidecar-external-');
    const root = join(base, 'external-sources');
    const sharedRoot = join(base, 'shared');
    await mkdir(join(sharedRoot, 'inbox'), { recursive: true });
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Claude Code', color: '#D97757', adapter: 'claude-code', enabled: true },
    ]);
    await repo.savePreferences({ inboxes: { codex: sharedRoot, 'claude-code': sharedRoot } });

    const nowMs = 1_700_000_000_000;
    let openSucceeds = false;
    const deps: ExternalSourcesServiceDeps = {
      nowMs: () => nowMs,
      inspectApplication: async (adapter, appPath) => ({
        key: 'a'.repeat(64),
        appPath,
        adapter,
        platform: 'darwin',
        bundleIdentifier: adapter === 'codex' ? 'com.openai.codex' : undefined,
      }),
      resolveInstalledApplication: async (adapter) => ({
        key: 'a'.repeat(64),
        appPath: adapter === 'codex' ? '/Applications/Codex.app' : '/Applications/Claude.app',
        adapter,
        platform: 'darwin',
        ...(adapter === 'codex' ? { bundleIdentifier: 'com.openai.codex' } : {}),
      }),
      openExternal: async () => openSucceeds,
    };
    const handlers = createSourcePetLocalSidecarHandlers({
      externalSources: { root, deps },
      pet: { rateLimiter: { tryConsume: () => true } },
    });
    const invoke = async (method: string, payload: unknown = {}) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(`missing handler ${method}`);
      return await handler(payload) as Record<string, unknown>;
    };
    const writeEvent = async (name: string, event: unknown) => {
      await writeFile(join(sharedRoot, 'inbox', name), JSON.stringify(event));
    };
    const sessionId = '11111111-2222-3333-4444-555555555555';

    await writeEvent('start.json', makeEvent({
      sourceId: 'codex',
      sessionId,
      runId: 'provider-turn-1',
      sequence: 1,
      kind: 'started',
      occurredAt: nowMs / 1000,
      eventId: 'evt-start',
    }));
    const started = await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    expect(started).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({
        sourceId: 'codex',
        sessionId,
        runId: 'provider-turn-1',
        presentation: 'started',
        unread: false,
      })],
    });
    expect(await invoke(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)).toEqual({ ok: true, v: 1, notices: [] });
    expect(await invoke(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
      notifications: { enabled: true, attention: false, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    // Enabling notifications establishes a fresh baseline; the started session is not replayed.
    await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);

    await writeEvent('waiting.json', makeEvent({
      sourceId: 'codex',
      sessionId,
      runId: 'provider-turn-1',
      sequence: 2,
      kind: 'waiting',
      occurredAt: nowMs / 1000 + 1,
      eventId: 'evt-waiting',
    }));
    const waiting = await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    expect(waiting).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ presentation: 'waiting', waiting: true, unread: false })],
    });

    await writeEvent('done.json', makeEvent({
      sourceId: 'codex',
      sessionId,
      runId: 'provider-turn-1',
      sequence: 3,
      kind: 'completed',
      occurredAt: nowMs / 1000 + 2,
      eventId: 'evt-done',
    }));
    const completed = await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    expect(completed).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ presentation: 'completed', unread: true })],
    });

    const [firstTake, secondTake] = await Promise.all([
      invoke(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES),
      invoke(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES),
    ]);
    const notices = [
      ...(firstTake.notices as unknown[]),
      ...(secondTake.notices as unknown[]),
    ];
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      sourceId: 'codex',
      sourceAdapter: 'codex',
      sessionId,
      runId: 'provider-turn-1',
      kind: 'completed',
      sourceName: 'Codex',
    });

    // Failed launch keeps the unread marker and does not acknowledge read state.
    const failedOpen = await invoke(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
      sourceId: 'codex',
      sessionId,
      runId: 'provider-turn-1',
    });
    expect(failedOpen).toMatchObject({ ok: false, errorCode: 'launch_failed' });
    const afterFailedOpen = await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    expect(afterFailedOpen).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ sessionId, unread: true })],
    });

    openSucceeds = true;
    const opened = await invoke(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
      sourceId: 'codex',
      sessionId,
      runId: 'provider-turn-1',
    });
    expect(opened).toEqual({ ok: true, opened: 'application' });
    const afterOpen = await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    expect(afterOpen).toMatchObject({ ok: true });
    const sessionsAfterOpen = Array.isArray(afterOpen.sessions) ? afterOpen.sessions : [];
    expect(sessionsAfterOpen.some((session) => (
      session && typeof session === 'object' && (session as { unread?: unknown }).unread === true
    ))).toBe(false);
  });

  it('runs the JSON-lines protocol and rejects unsupported or malformed operations', async () => {
    const base = await tempRoot('happier-sourcepet-local-sidecar-protocol-');
    const lines = [
      JSON.stringify({ id: 1, method: 'system.exec', payload: { command: 'echo no' } }),
      JSON.stringify({ id: 2, method: EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, payload: {} }),
      '{not-json',
    ].join('\n') + '\n';
    let output = '';
    await runSourcePetLocalSidecar({
      input: Readable.from([lines]),
      output: {
        write(chunk: string | Uint8Array) {
          output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          return true;
        },
      } as unknown as Pick<NodeJS.WritableStream, 'write'>,
      options: {
        externalSources: {
          root: join(base, 'external-sources'),
          deps: { nowMs: () => 1_700_000_000_000 },
        },
        pet: { rateLimiter: { tryConsume: () => true } },
      },
    });
    const responses = output.trim().split('\n').map((line) => JSON.parse(line));
    expect(responses).toHaveLength(3);
    expect(responses[0]).toMatchObject({
      id: 1,
      ok: false,
      error: { code: 'unsupported_method' },
    });
    expect(responses[1]).toMatchObject({
      id: 2,
      ok: true,
      result: {
        ok: true,
        sessions: [],
        sources: [
          expect.objectContaining({ id: 'codex', adapter: 'codex', enabled: false }),
          expect.objectContaining({ id: 'claude-code', adapter: 'claude-code', enabled: false }),
          expect.objectContaining({ id: 'claude-cowork', adapter: 'claude-cowork', enabled: false }),
          expect.objectContaining({ id: 'opencode', adapter: 'opencode', enabled: false }),
        ],
      },
    });
    expect(responses[2]).toMatchObject({
      ok: false,
      error: { code: 'invalid_request' },
    });
  });

  it('does not scan host inboxes, provider metadata, application probes or focus when all four external sources are disabled', async () => {
    const base = await tempRoot('happier-sourcepet-disabled-sources-');
    const root = join(base, 'external-sources');
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false },
      { id: 'claude-code', name: 'Claude Code', color: '#D97757', adapter: 'claude-code', enabled: false },
      { id: 'claude-cowork', name: 'Claude Cowork', color: '#B07CFF', adapter: 'claude-cowork', enabled: false },
      { id: 'opencode', name: 'OpenCode', color: '#55B8FF', adapter: 'opencode', enabled: false },
    ]);
    const inboxes: Record<string, string> = {};
    for (const sourceId of ['codex', 'claude-code', 'claude-cowork', 'opencode']) {
      const inbox = join(base, 'host-inboxes', sourceId);
      await mkdir(join(inbox, 'inbox'), { recursive: true });
      const marker = join(inbox, 'inbox', 'marker.json');
      await writeFile(marker, JSON.stringify({ marker: sourceId }));
      inboxes[sourceId] = inbox;
    }
    await repo.savePreferences({ inboxes });
    const hostCodex = join(base, 'host-codex');
    const hostClaude = join(base, 'host-claude');
    await mkdir(join(hostCodex, 'sessions'), { recursive: true });
    await mkdir(join(hostClaude, '.claude'), { recursive: true });
    const calls: string[] = [];
    const handlers = createSourcePetLocalSidecarHandlers({
      externalSources: {
        root,
        deps: {
          nowMs: () => 1_700_000_000_000,
          importInbox: async () => {
            calls.push('importInbox');
            return { imported: 0, rejected: 0 };
          },
          inspectApplication: async () => {
            calls.push('inspectApplication');
            throw new Error('must not inspect host apps');
          },
          resolveInstalledApplication: async () => {
            calls.push('resolveInstalledApplication');
            throw new Error('must not discover host apps');
          },
          openExternal: async () => {
            calls.push('openExternal');
            return false;
          },
          sourceObservation: {
            codexHome: hostCodex,
            claudeHome: hostClaude,
            claudeDesktopSessionsRoot: join(base, 'host-claude-desktop'),
            claudeCoworkSessionsRoot: join(base, 'host-claude-cowork'),
            readCodexMetadata: async () => {
              calls.push('readCodexMetadata');
              return { archives: {}, titles: {} };
            },
            createClaudeReader: () => {
              calls.push('createClaudeReader');
              throw new Error('must not start Claude reader');
            },
            createOpenCodeReader: () => {
              calls.push('createOpenCodeReader');
              throw new Error('must not start OpenCode reader');
            },
            focus: {
              enabled: true,
              frontmostApplicationPath: async () => {
                calls.push('frontmostApplicationPath');
                return undefined;
              },
              resolveApplicationPath: async () => {
                calls.push('resolveApplicationPath');
                return undefined;
              },
            },
          },
        },
      },
      pet: { rateLimiter: { tryConsume: () => true } },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const snapshot = await getSnapshot({}) as { ok: boolean; sources?: Array<{ enabled: boolean }> };
    expect(snapshot.ok).toBe(true);
    expect(snapshot.sources?.every((source) => source.enabled === false)).toBe(true);
    expect(calls).toEqual([]);
    for (const inbox of Object.values(inboxes)) {
      expect(await readFile(join(inbox, 'inbox', 'marker.json'), 'utf8')).toContain('marker');
    }
  });

  it('blocks host application probes, auth processes and launches for every hidden automation mode', async () => {
    for (const [key, value] of [
      ['SOURCEPET_DATA_ROOT', 'root'],
      ['HAPPIER_TAURI_HIDDEN_AUDIT_FILE', 'audit'],
      ['SOURCEPET_HIDDEN_AUTOMATION', 'marker'],
    ] as const) {
      const base = await tempRoot(`happier-sourcepet-hidden-${value}-`);
      const root = join(base, 'external-sources');
      const shared = join(base, 'shared');
      await mkdir(join(shared, 'inbox'), { recursive: true });
      const marker = join(base, 'cli-ran');
      const fakeCli = join(base, 'codex');
      await writeFile(fakeCli, `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\necho 'Not logged in'\nexit 1\n`, { mode: 0o755 });
      const outsideCodexHome = join(base, 'outside-codex-home');
      const outsidePet = join(outsideCodexHome, 'pets', 'outside-hidden');
      await mkdir(outsidePet, { recursive: true });
      await writeFile(join(outsidePet, 'pet.json'), JSON.stringify({
        id: 'outside-hidden',
        displayName: 'Outside Hidden Pet',
        description: 'Must not be discovered in hidden automation',
        spritesheetPath: 'spritesheet.png',
      }));
      await writeFile(join(outsidePet, 'spritesheet.png'), createTransparentPetSpritesheetPng());
      const repo = new ConfigRepository(root);
      await repo.initialize();
      await repo.saveSources([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
      await repo.savePreferences({
        inboxes: { codex: shared },
        monitoring: {
          staleAfterSeconds: 120,
          profiles: { codex: { entrypoint: 'cli', cliPath: fakeCli } },
          manualEnds: {},
        },
      });
      const sessionId = '11111111-2222-3333-4444-555555555555';
      await writeFile(join(shared, 'inbox', 'start.json'), JSON.stringify(makeEvent({
        sourceId: 'codex', sessionId, runId: 'run-hidden', sequence: 1, kind: 'started',
        occurredAt: 1_700_000_000, eventId: 'evt-hidden-start',
      })));
      let hostInspectionCalls = 0;
      let hostOpenCalls = 0;
      const previous = process.env[key];
      const previousCodexHome = process.env.CODEX_HOME;
      process.env.CODEX_HOME = outsideCodexHome;
      process.env[key] = key === 'SOURCEPET_DATA_ROOT' ? base : key === 'HAPPIER_TAURI_HIDDEN_AUDIT_FILE'
        ? join(base, 'hidden-audit.jsonl')
        : '1';
      try {
        expect(isSourcePetHiddenAutomation(process.env)).toBe(true);
        const handlers = createSourcePetLocalSidecarHandlers({
          externalSources: {
            root,
            deps: {
              nowMs: () => 1_700_000_000_000,
              inspectApplication: async (adapter, appPath) => {
                hostInspectionCalls += 1;
                return {
                  key: 'a'.repeat(64), appPath, adapter, platform: 'darwin',
                  ...(adapter === 'codex' ? { bundleIdentifier: 'com.openai.codex' } : {}),
                };
              },
              resolveInstalledApplication: async (adapter) => {
                hostInspectionCalls += 1;
                return {
                  key: 'a'.repeat(64), appPath: '/Applications/Codex.app', adapter, platform: 'darwin',
                  bundleIdentifier: 'com.openai.codex',
                };
              },
              openExternal: async () => {
                hostOpenCalls += 1;
                return true;
              },
            },
          },
          pet: { rateLimiter: { tryConsume: () => true } },
        });
        const invoke = async (method: string, payload: unknown = {}) => {
          const handler = handlers.get(method);
          if (!handler) throw new Error(`missing handler ${method}`);
          return await handler(payload) as Record<string, unknown>;
        };
        await invoke(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
        const discovered = await invoke(PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES, {
          includeUserCodexHome: true,
          includeDetectedCodexHomes: true,
          includeManagedLocal: false,
        });
        expect(discovered).toMatchObject({ ok: true });
        expect((discovered.pets as Array<{ petId?: unknown }>).some((pet) => pet.petId === 'outside-hidden')).toBe(false);
        const checked = await invoke(EXTERNAL_SOURCES_RPC_METHODS.CHECK_SOURCE, { sourceId: 'codex' });
        expect(checked).toMatchObject({
          ok: true,
          report: { auth: { state: 'error', code: 'spawn-error' }, launch: { level: 'unsupported' } },
        });
        const opened = await invoke(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
          sourceId: 'codex', sessionId, runId: 'run-hidden',
        });
        expect(opened).toMatchObject({ ok: false, errorCode: 'unsupported' });
        expect(hostInspectionCalls).toBe(0);
        expect(hostOpenCalls).toBe(0);
        await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
        if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = previousCodexHome;
      }
    }
  });
});
