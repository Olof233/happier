import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ConfigRepository } from './configuration';
import { makeEvent } from './eventStore';
import {
  DEFAULT_EXTERNAL_SOURCE_PRESETS,
  ExternalSourcesService,
  type ExternalSourcesServiceDeps,
} from './service';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function baseRoot(prefix = 'happier-source-config-'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const evidence = (adapter: string, appPath: string) => ({
  key: 'a'.repeat(64),
  appPath,
  adapter,
  platform: 'darwin' as const,
  ...(adapter === 'codex' ? { bundleIdentifier: 'com.openai.codex' } : {}),
});

describe('ExternalSourcesService source configuration', () => {
  it('lists clean install presets without writing user configuration or overwriting configured, damaged or future files', async () => {
    const clean = join(await baseRoot(), 'external-sources');
    const cleanService = new ExternalSourcesService(clean, { nowMs: () => 1_700_000_000_000 });
    const cleanSnapshot = await cleanService.getSnapshot();
    expect(cleanSnapshot).toMatchObject({
      ok: true,
      sources: DEFAULT_EXTERNAL_SOURCE_PRESETS.map((source) => ({ ...source })),
    });
    await expect(readFile(join(clean, 'sources.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const configured = await baseRoot();
    const repo = new ConfigRepository(configured);
    await repo.initialize();
    await repo.saveSources([]);
    expect(await new ExternalSourcesService(configured).getSnapshot()).toMatchObject({ ok: true, sources: [] });

    const future = await baseRoot();
    const futureSources = JSON.stringify({ configVersion: 2, sources: [] });
    await writeFile(join(future, 'sources.json'), futureSources);
    const futureService = new ExternalSourcesService(future);
    const futureSnapshot = await futureService.getSnapshot();
    expect(futureSnapshot).toMatchObject({
      ok: true,
      sources: [],
      configurationIssues: [expect.objectContaining({ file: 'sources', code: 'future-version' })],
    });
    expect(await futureService.saveSources({
      sources: DEFAULT_EXTERNAL_SOURCE_PRESETS.map((source) => ({ ...source })),
    })).toMatchObject({
      ok: false,
    });
    expect(await readFile(join(future, 'sources.json'), 'utf8')).toBe(futureSources);

    const damaged = await baseRoot();
    const damagedSources = '{not-json';
    await writeFile(join(damaged, 'sources.json'), damagedSources);
    const damagedSnapshot = await new ExternalSourcesService(damaged).getSnapshot();
    expect(damagedSnapshot).toMatchObject({
      ok: true,
      sources: [],
      configurationIssues: [expect.objectContaining({ file: 'sources', code: 'invalid' })],
    });
    expect(await readFile(join(damaged, 'sources.json'), 'utf8')).toBe(damagedSources);
  });

  it('saves renamed/recolored/enabled sources, validates input and clears launch settings for changed sources', async () => {
    const root = join(await baseRoot(), 'external-sources');
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
    await repo.savePreferences({ launches: { codex: { appPath: '/Applications/Codex.app' } } });
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      inspectApplication: async (adapter, appPath) => evidence(adapter, appPath),
    });

    await expect(service.setLaunchApp({ sourceId: 'codex', appPath: '/Applications/Codex.app' })).resolves.toEqual({ ok: true });
    const renamed = [
      { id: 'codex', name: 'Codex Work', color: '#123456', adapter: 'codex', enabled: false },
      { id: 'custom-1', name: 'Custom', color: '#689DC2', adapter: 'custom', enabled: true },
    ];
    await expect(service.saveSources({ sources: renamed })).resolves.toEqual({ ok: true });
    const snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sources).toEqual(renamed);
    // Same id + adapter must keep launch settings (rename/recolor/toggle).
    expect(snapshot.settings?.launches.codex).toMatchObject({ appPath: '/Applications/Codex.app' });

    await expect(service.saveSources({ sources: [
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'custom', enabled: true },
    ] })).resolves.toEqual({ ok: true });
    const afterAdapterChange = await service.getSnapshot();
    if (!afterAdapterChange.ok) throw new Error('expected snapshot');
    expect(afterAdapterChange.settings?.launches.codex).toBeUndefined();

    for (const invalid of [
      { sources: 'no' },
      { sources: [{ id: 'a', name: 'A', color: 'red', adapter: 'custom', enabled: true }] },
      { sources: [
        { id: 'a', name: 'A', color: '#112233', adapter: 'custom', enabled: true },
        { id: 'a', name: 'B', color: '#112233', adapter: 'custom', enabled: true },
      ] },
      { sources: [{ id: 'a', name: 'A', color: '#112233', adapter: 'custom', enabled: true, extra: true }] },
    ]) {
      await expect(service.saveSources(invalid)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    }
  });

  it('validates and persists inbox, stale threshold, profile, alias and source health checks', async () => {
    const base = await baseRoot();
    const root = join(base, 'external-sources');
    const inbox = join(base, 'inbox-root');
    await mkdir(join(inbox, 'inbox'), { recursive: true });
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
    ]);
    let authChecks = 0;
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      inspectAuthentication: async (adapter, profile) => {
        authChecks += 1;
        return { adapter, entrypoint: profile.entrypoint, cliPath: profile.cliPath, state: 'unauthenticated' };
      },
    });

    await expect(service.saveSourceInbox({ sourceId: 'codex', directory: 'relative/path' })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(service.saveSourceInbox({ sourceId: 'missing', directory: inbox })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
    await expect(service.saveSourceInbox({ sourceId: 'codex', directory: join(base, 'missing') })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    const link = join(base, 'inbox-link');
    await symlink(inbox, link);
    await expect(service.saveSourceInbox({ sourceId: 'codex', directory: link })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(service.saveSourceInbox({ sourceId: 'codex', directory: inbox })).resolves.toEqual({ ok: true });

    await expect(service.saveStaleAfter({ seconds: 29 })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(service.saveStaleAfter({ seconds: 45.5 })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(service.saveStaleAfter({ seconds: 300 })).resolves.toEqual({ ok: true });
    await expect(service.saveSourceProfile({
      sourceId: 'codex',
      profile: { entrypoint: 'cli', cliPath: '/synthetic/codex' },
    })).resolves.toEqual({ ok: true });
    await expect(service.saveSourceProfile({
      sourceId: 'codex',
      profile: { entrypoint: 'desktop', unexpected: true },
    })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });

    await writeFile(join(inbox, 'inbox', 'start.json'), JSON.stringify(makeEvent({
      sourceId: 'codex', sessionId: 'native-alias', runId: 'run-alias', sequence: 1, kind: 'started', title: 'Original',
      occurredAt: 1_700_000_000, eventId: 'evt-alias-start',
    })));
    const before = await service.getSnapshot();
    if (!before.ok) throw new Error('expected snapshot');
    expect(before.settings).toMatchObject({
      staleAfterSeconds: 300,
      inboxes: { codex: inbox },
      profiles: { codex: { entrypoint: 'cli', cliPath: '/synthetic/codex' } },
    });
    await expect(service.setAlias({
      sourceId: 'codex', sessionId: 'native-alias', runId: 'run-alias', title: 'Local alias',
    })).resolves.toEqual({ ok: true });
    const aliased = await service.getSnapshot();
    if (!aliased.ok) throw new Error('expected snapshot');
    expect(aliased.sessions[0]).toMatchObject({ title: 'Local alias' });
    expect(aliased.aliases?.['codex\u0000native-alias']).toBe('Local alias');
    await expect(service.setAlias({
      sourceId: 'codex', sessionId: 'native-alias', runId: 'wrong-run', title: 'No',
    })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });

    const checked = await service.checkSource({ sourceId: 'codex' });
    expect(authChecks).toBe(1);
    expect(checked).toMatchObject({
      ok: true,
      report: {
        sourceId: 'codex',
        auth: { adapter: 'codex', entrypoint: 'cli', cliPath: '/synthetic/codex', state: 'unauthenticated' },
        transport: { state: 'recent' },
        launch: { level: 'unsupported' },
      },
    });

    // Restart preserves saved configuration and alias.
    const restarted = new ExternalSourcesService(root, { nowMs: () => 1_700_000_000_000 });
    const restartedSnapshot = await restarted.getSnapshot();
    if (!restartedSnapshot.ok) throw new Error('expected snapshot');
    expect(restartedSnapshot.settings).toMatchObject({ staleAfterSeconds: 300, inboxes: { codex: inbox } });
    expect(restartedSnapshot.aliases?.['codex\u0000native-alias']).toBe('Local alias');

    await expect(restarted.saveSourceInbox({ sourceId: 'codex', directory: null })).resolves.toEqual({ ok: true });
    await expect(restarted.setAlias({
      sourceId: 'codex', sessionId: 'native-alias', runId: 'run-alias', title: '',
    })).resolves.toEqual({ ok: true });
    const cleared = await restarted.getSnapshot();
    if (!cleared.ok) throw new Error('expected snapshot');
    expect(cleared.settings?.inboxes).toEqual({});
    expect(cleared.sessions[0]?.title).toBe('Original');
  });

  it('verifies launch applications and exact Codex session jumps only after explicit confirmation', async () => {
    const base = await baseRoot();
    const root = join(base, 'external-sources');
    const inbox = join(base, 'inbox-root');
    await mkdir(join(inbox, 'inbox'), { recursive: true });
    const sessionId = '11111111-2222-3333-4444-555555555555';
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
    ]);
    await repo.savePreferences({ inboxes: { codex: inbox } });
    await writeFile(join(inbox, 'inbox', 'start.json'), JSON.stringify(makeEvent({
      sourceId: 'codex', sessionId, runId: 'run-1', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-launch-start',
    })));
    const launched: Array<Readonly<{ url?: string; appPath?: string }>> = [];
    let allowOpen = true;
    let changedKey = false;
    const deps: ExternalSourcesServiceDeps = {
      nowMs: () => 1_700_000_000_000,
      inspectApplication: async (adapter, appPath) => ({
        ...evidence(adapter, appPath),
        key: changedKey ? 'b'.repeat(64) : 'a'.repeat(64),
      }),
      openExternal: async (target) => {
        launched.push(target);
        return allowOpen;
      },
    };
    const service = new ExternalSourcesService(root, deps);
    await service.getSnapshot();

    await expect(service.setLaunchApp({ sourceId: 'codex', appPath: 'relative/Codex.app' })).resolves.toMatchObject({ ok: false, errorCode: 'unsupported' });
    await expect(service.setLaunchApp({ sourceId: 'codex', appPath: '/Applications/Codex.app' })).resolves.toEqual({ ok: true });
    let snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.settings?.launches.codex).toMatchObject({ appPath: '/Applications/Codex.app', verified: false });

    allowOpen = false;
    await expect(service.verifyLaunchApp({ sourceId: 'codex' })).resolves.toMatchObject({ ok: false, errorCode: 'launch_failed' });
    let current = await service.getSnapshot();
    if (!current.ok) throw new Error('expected snapshot');
    expect(current.settings?.launches.codex?.verified).toBe(false);

    allowOpen = true;
    await expect(service.verifyLaunchApp({ sourceId: 'codex' })).resolves.toEqual({ ok: true });
    current = await service.getSnapshot();
    if (!current.ok) throw new Error('expected snapshot');
    expect(current.settings?.launches.codex).toMatchObject({ verified: true, verifiedSessionIds: [] });
    expect(launched.at(-1)).toEqual({ appPath: '/Applications/Codex.app' });

    // Unconfirmed exact jump degrades to application open (no session key yet).
    await expect(service.openSession({ sourceId: 'codex', sessionId, runId: 'run-1' })).resolves.toEqual({
      ok: true, opened: 'application',
    });
    expect(launched.at(-1)).toEqual({ appPath: '/Applications/Codex.app' });

    await expect(service.prepareSessionJump({ sourceId: 'codex', sessionId, runId: 'run-1' })).resolves.toMatchObject({ ok: true });
    expect(launched.at(-1)).toEqual({ url: `codex://threads/${sessionId}` });
    const prepared = await service.prepareSessionJump({ sourceId: 'codex', sessionId, runId: 'run-1' });
    if (!prepared.ok) throw new Error('expected token');
    await expect(service.confirmSessionJump({ sourceId: 'codex', token: 'wrong-token' })).resolves.toMatchObject({ ok: false, errorCode: 'stale_target' });
    changedKey = true;
    await expect(service.confirmSessionJump({ sourceId: 'codex', token: prepared.token })).resolves.toMatchObject({ ok: false, errorCode: 'stale_target' });
    changedKey = false;
    const freshPrepared = await service.prepareSessionJump({ sourceId: 'codex', sessionId, runId: 'run-1' });
    if (!freshPrepared.ok) throw new Error('expected token');
    await expect(service.confirmSessionJump({ sourceId: 'codex', token: freshPrepared.token })).resolves.toEqual({ ok: true });
    snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.settings?.launches.codex?.verifiedSessionIds).toEqual([sessionId]);

    await expect(service.openSession({ sourceId: 'codex', sessionId, runId: 'run-1' })).resolves.toEqual({
      ok: true, opened: 'session',
    });
    expect(launched.at(-1)).toEqual({ url: `codex://threads/${sessionId}` });
  });

  it('lists manually ended sessions separately for restore and keeps signatures stable', async () => {
    const base = await baseRoot();
    const root = join(base, 'external-sources');
    const inbox = join(base, 'inbox-root');
    await mkdir(join(inbox, 'inbox'), { recursive: true });
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
    await repo.savePreferences({ inboxes: { codex: inbox } });
    await writeFile(join(inbox, 'inbox', 'start.json'), JSON.stringify(makeEvent({
      sourceId: 'codex', sessionId: 'native-stop', runId: 'run-stop', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-stop-start',
    })));
    const service = new ExternalSourcesService(root, { nowMs: () => 1_700_000_000_000 });
    await service.getSnapshot();
    await expect(service.manualEnd({ sourceId: 'codex', sessionId: 'native-stop', runId: 'run-stop' })).resolves.toEqual({ ok: true });
    const ended = await service.getSnapshot();
    if (!ended.ok) throw new Error('expected snapshot');
    expect(ended.sessions).toEqual([]);
    expect(ended.stoppedSessions).toEqual([
      expect.objectContaining({ sourceId: 'codex', sessionId: 'native-stop', presentation: 'tracking-ended' }),
    ]);
    await expect(service.clearManualEnd({ sourceId: 'codex', sessionId: 'native-stop', runId: 'run-stop' })).resolves.toEqual({ ok: true });
    const restored = await service.getSnapshot();
    if (!restored.ok) throw new Error('expected snapshot');
    expect(restored.sessions.map((session) => session.sessionId)).toEqual(['native-stop']);
    expect(restored.stoppedSessions).toEqual([]);
  });
});
