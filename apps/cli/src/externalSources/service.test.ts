import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigRepository } from './configuration';
import { makeEvent } from './eventStore';
import { ExternalSourcesService } from './service';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(): Promise<{
  root: string;
  shared: string;
  source: { id: string; name: string; color: string; adapter: string; enabled: boolean };
}> {
  const root = await mkdtemp(join(tmpdir(), 'happier-external-service-'));
  roots.push(root);
  const dataRoot = join(root, 'external-sources');
  const shared = join(root, 'shared');
  await mkdir(join(shared, 'inbox'), { recursive: true });
  const source = { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true };
  const repo = new ConfigRepository(dataRoot);
  await repo.initialize();
  await repo.saveSources([source]);
  await repo.savePreferences({ inboxes: { codex: shared } });
  return { root: dataRoot, shared, source };
}

async function writeSharedEvent(shared: string, name: string, event: unknown): Promise<void> {
  await writeFile(join(shared, 'inbox', name), JSON.stringify(event));
}

describe('ExternalSourcesService', () => {
  it('imports configured inbox events, shows capsules, and marks unread completion read only after success', async () => {
    const { root, shared } = await fixture();
    let nowMs = 1_700_000_000_000;
    const service = new ExternalSourcesService(root, { nowMs: () => nowMs });
    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-start',
    }));

    const started = await service.getSnapshot();
    expect(started).toMatchObject({
      ok: true,
      sources: [expect.objectContaining({ id: 'codex', color: '#68A879' })],
    });
    if (!started.ok) throw new Error('expected snapshot');
    expect(started.sessions).toEqual([
      expect.objectContaining({
        sourceId: 'codex',
        sourceName: 'Codex',
        sourceColor: '#68A879',
        sessionId: 'native-1',
        runId: 'run-1',
        presentation: 'started',
        waiting: false,
        unread: false,
      }),
    ]);
    expect(await readdir(join(shared, 'inbox'))).toEqual([]);

    await writeSharedEvent(shared, 'wait.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', sequence: 2, kind: 'waiting',
      occurredAt: nowMs / 1000, eventId: 'evt-wait',
    }));
    const waiting = await service.getSnapshot();
    if (!waiting.ok) throw new Error('expected snapshot');
    expect(waiting.sessions[0]).toMatchObject({ presentation: 'waiting', waiting: true, unread: false });

    await writeSharedEvent(shared, 'done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', sequence: 3, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-done',
    }));
    const completed = await service.getSnapshot();
    if (!completed.ok) throw new Error('expected snapshot');
    expect(completed.sessions[0]).toMatchObject({
      presentation: 'completed',
      unread: true,
      waiting: false,
    });

    // A failed read request does not clear the unread capsule; the successful one does.
    await expect(service.markRead({ sourceId: 'codex', sessionId: 'other' })).resolves.toMatchObject({
      ok: false,
      errorCode: 'not_found',
    });
    await expect(service.markRead({ sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' }))
      .resolves.toEqual({ ok: true });
    const read = await service.getSnapshot();
    if (!read.ok) throw new Error('expected snapshot');
    expect(read.sessions).toEqual([]);
    const prefs = await readFile(join(root, 'desktop-preferences.json'), 'utf8');
    expect(prefs).toContain('"baselineEstablished":true');
    expect(prefs).toContain('"terminalRead"');
  });

  it('keeps a session out of capsules while manually ended and returns it after clearing tracking', async () => {
    const { root, shared } = await fixture();
    const service = new ExternalSourcesService(root, { nowMs: () => 1_700_000_000_000 });
    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-2', runId: 'run-2', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-2',
    }));
    expect((await service.getSnapshot()).ok).toBe(true);

    await expect(service.manualEnd({ sourceId: 'codex', sessionId: 'native-2' })).resolves.toEqual({ ok: true });
    const ended = await service.getSnapshot();
    if (!ended.ok) throw new Error('expected snapshot');
    expect(ended.sessions).toEqual([]);

    await expect(service.clearManualEnd({ sourceId: 'codex', sessionId: 'native-2' })).resolves.toEqual({ ok: true });
    const resumed = await service.getSnapshot();
    if (!resumed.ok) throw new Error('expected snapshot');
    expect(resumed.sessions.map((session) => session.sessionId)).toEqual(['native-2']);
    expect((await service.getSnapshot()).ok).toBe(true);
  });

  it('keeps external notifications disabled by default and delivers a terminal notice at most once when explicitly enabled', async () => {
    const { root, shared } = await fixture();
    let nowMs = 1_700_000_000_000;
    const notices: unknown[] = [];
    const service = new ExternalSourcesService(root, {
      nowMs: () => nowMs,
      deliverNotice: async (notice) => {
        notices.push(notice);
        return true;
      },
    });

    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-3', runId: 'run-3', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-3-start',
    }));
    await service.getSnapshot();
    await writeSharedEvent(shared, 'done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-3', runId: 'run-3', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-3-done',
    }));
    const disabled = await service.getSnapshot();
    expect(disabled.ok).toBe(true);
    expect(notices).toEqual([]);
    expect(await readdir(root)).not.toContain('notifications.json');

    // Enable notifications explicitly in the persisted preferences.
    const repo = new ConfigRepository(root);
    const loaded = await repo.initialize();
    await repo.savePreferences({
      ...loaded.preferences,
      experience: {
        ...(loaded.preferences.experience as Record<string, unknown>),
        notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
      },
    });
    const enabledService = new ExternalSourcesService(root, {
      nowMs: () => nowMs,
      deliverNotice: async (notice) => {
        notices.push(notice);
        return true;
      },
    });
    // Baseline/recovering ledger: the already-terminal session is not newly notified.
    await enabledService.getSnapshot();
    expect(notices).toEqual([]);

    await writeSharedEvent(shared, 'start2.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-4', runId: 'run-4', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-4-start',
    }));
    await enabledService.getSnapshot();
    await writeSharedEvent(shared, 'done2.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-4', runId: 'run-4', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-4-done',
    }));
    const first = await enabledService.getSnapshot();
    const second = await enabledService.getSnapshot();
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      sourceId: 'codex',
      sessionId: 'native-4',
      runId: 'run-4',
      kind: 'completed',
    });
    expect(await readFile(join(root, 'notifications.json'), 'utf8')).toContain('native-4');
  });

  it('marks directory failures as unconfirmed instead of inventing success or cancelling the task', async () => {
    const { root, shared } = await fixture();
    const service = new ExternalSourcesService(root, { nowMs: () => 1_700_000_000_000 });
    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-5', runId: 'run-5', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-5',
    }));
    await service.getSnapshot();

    // Replace the configured shared inbox with an unreadable path.
    const repo = new ConfigRepository(root);
    const loaded = await repo.initialize();
    await repo.savePreferences({
      ...loaded.preferences,
      inboxes: { codex: join(root, 'missing-inbox') },
    });
    const fresh = new ExternalSourcesService(root, { nowMs: () => 1_700_000_200_000 });
    const snapshot = await fresh.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sessions[0]).toMatchObject({
      presentation: 'unconfirmed',
      presentationReason: 'unavailable',
      waiting: true,
    });
    expect(snapshot.sessions[0]?.kind).toBe('started');
  });

  it('opens a verified external application or exact session, clearing unread only on successful launch', async () => {
    const { root, shared } = await fixture();
    const launched: Array<Readonly<{ url?: string; appPath?: string }>> = [];
    let shouldOpen = false;
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      inspectApplication: async (adapter: string, appPath: string) => ({
        key: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        appPath,
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      openExternal: async (target) => {
        launched.push(target);
        return shouldOpen;
      },
    });
    const sessionId = '11111111-2222-3333-4444-555555555555';
    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId, runId: 'run-open', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-open-start',
    }));
    await service.getSnapshot();
    await writeSharedEvent(shared, 'done.json', makeEvent({
      sourceId: 'codex', sessionId, runId: 'run-open', sequence: 2, kind: 'completed',
      occurredAt: 1_700_000_000, eventId: 'evt-open-done',
    }));
    const before = await service.getSnapshot();
    if (!before.ok) throw new Error('expected snapshot');
    expect(before.sessions).toHaveLength(1);

    // No configured launch profile: verified installed app is opened as an
    // application-level fallback, not as a precise session URL.
    const fallbackService = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      resolveInstalledApplication: async (adapter: string) => ({
        key: 'installed-key',
        appPath: '/Applications/Codex.app',
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      openExternal: async (target) => {
        launched.push(target);
        return shouldOpen;
      },
    });
    await expect(fallbackService.openSession({ sourceId: 'codex', sessionId })).resolves.toEqual({
      ok: false,
      errorCode: 'launch_failed',
      error: 'Unable to open the external application.',
    });
    expect(launched.at(-1)).toEqual({ appPath: '/Applications/Codex.app' });
    const stillUnread = await fallbackService.getSnapshot();
    if (!stillUnread.ok) throw new Error('expected snapshot');
    expect(stillUnread.sessions[0]?.unread).toBe(true);

    // Configure a verified profile for an exact Codex session jump.
    const repo = new ConfigRepository(root);
    const loaded = await repo.initialize();
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'codex', sessionId]))
      .digest('hex');
    await repo.savePreferences({
      ...loaded.preferences,
      launches: {
        codex: {
          appPath: '/Applications/Codex.app',
          appKey: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          sessionKeys: { [sessionId]: fingerprint },
        },
      },
    });
    shouldOpen = true;
    const exact = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      inspectApplication: async (adapter: string, appPath: string) => ({
        key: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        appPath,
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      openExternal: async (target) => {
        launched.push(target);
        return shouldOpen;
      },
    });
    await exact.getSnapshot();
    await expect(exact.openSession({ sourceId: 'codex', sessionId })).resolves.toEqual({
      ok: true,
      opened: 'session',
    });
    expect(launched.at(-1)).toEqual({ url: `codex://threads/${sessionId}` });
    const cleared = await exact.getSnapshot();
    if (!cleared.ok) throw new Error('expected snapshot');
    expect(cleared.sessions).toEqual([]);
  });

  it('saves external reminder preferences with default-off validation and lists/restores configuration backups', async () => {
    const { root, shared } = await fixture();
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      version: '1.2.3',
      platform: 'darwin',
      arch: 'arm64',
    });
    await writeSharedEvent(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'PRIVATE_SESSION', runId: 'PRIVATE_RUN', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'evt-private',
    }));
    const snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.notifications).toEqual({
      enabled: false, attention: true, terminal: true, showTitles: false,
    });

    const diagnostics = await service.getDiagnostics();
    expect(diagnostics.ok).toBe(true);
    if (!diagnostics.ok) throw new Error('expected diagnostics');
    const serialized = JSON.stringify(diagnostics.report);
    expect(diagnostics.report).toMatchObject({
      schemaVersion: 1, version: '1.2.3', platform: 'darwin', arch: 'arm64',
    });
    expect(serialized).not.toContain('PRIVATE_SESSION');
    expect(serialized).not.toContain('PRIVATE_RUN');
    expect(serialized).not.toContain('Codex');

    await expect(service.saveNotifications({
      notifications: { enabled: true, attention: false, terminal: true, showTitles: false },
    })).resolves.toEqual({ ok: true });
    await expect(service.saveNotifications({
      notifications: { enabled: 'yes', attention: true, terminal: true, showTitles: false },
    })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    const saved = await service.getSnapshot();
    if (!saved.ok) throw new Error('expected snapshot');
    expect(saved.notifications).toEqual({
      enabled: true, attention: false, terminal: true, showTitles: false,
    });

    // Legacy sources file is migrated with a backup copy of its original bytes.
    const legacyRoot = join(root, '..', 'legacy-external-config');
    await mkdir(legacyRoot, { recursive: true });
    const legacySources = JSON.stringify([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
    await writeFile(join(legacyRoot, 'sources.json'), legacySources);
    const backupService = new ExternalSourcesService(legacyRoot);
    const listed = await backupService.listBackups();
    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error('expected backups');
    expect(listed.sources).toHaveLength(1);
    await expect(backupService.restoreBackup({
      file: 'sources', id: listed.sources[0]!.id,
    })).resolves.toEqual({ ok: true });
    await expect(backupService.restoreBackup({
      file: 'sources', id: 'not-a-backup',
    })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
  });

  it('exposes full non-archived history while preserving capsule and manual-end semantics and dropping raw bodies', async () => {
    const { root } = await fixture();
    const sources = [
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
      { id: 'work-codex', name: 'Work Codex', color: '#123456', adapter: 'codex', enabled: true },
      { id: 'removed-source', name: 'Removed Source', color: '#445566', adapter: 'codex', enabled: true },
    ];
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources(sources);
    await repo.savePreferences({});
    let nowMs = 1_700_000_000_000;
    const archived = new Set(['native-archived', 'work-archived']);
    const metadataIds = new Set<string>();
    const service = new ExternalSourcesService(root, {
      nowMs: () => nowMs,
      sourceObservation: {
        codexHome: join(root, 'synthetic-codex-home'),
        codexMetadataIntervalMs: 0,
        readCodexMetadata: async (_home, ids) => {
          for (const id of ids) metadataIds.add(id);
          return {
            archives: Object.fromEntries([...ids].map((id) => [id, archived.has(id)])),
            titles: {},
          };
        },
      },
    });
    const occurredAt = nowMs / 1000;
    const emit = async (name: string, event: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      const built = makeEvent({
        sourceId: String(event.sourceId),
        sessionId: String(event.sessionId),
        runId: String(event.runId),
        sequence: Number(event.sequence),
        kind: event.kind as 'started',
        occurredAt,
        eventId: `evt-${name}`,
      });
      await writeFile(
        join(root, 'inbox', `${name}.json`),
        JSON.stringify({ ...built, ...extra }),
      );
    };
    await mkdir(join(root, 'inbox'), { recursive: true });

    for (const spec of [
      { key: 'done', sourceId: 'codex', sessionId: 'native-done', runId: 'run-done', terminal: 'completed' },
      { key: 'failed', sourceId: 'codex', sessionId: 'native-failed', runId: 'run-failed', terminal: 'failed' },
      { key: 'cancelled', sourceId: 'codex', sessionId: 'native-cancelled', runId: 'run-cancelled', terminal: 'cancelled' },
      { key: 'archived', sourceId: 'codex', sessionId: 'native-archived', runId: 'run-archived', terminal: 'completed' },
      { key: 'work', sourceId: 'work-codex', sessionId: 'native-work', runId: 'run-work', terminal: 'completed' },
      { key: 'work-archived', sourceId: 'work-codex', sessionId: 'work-archived', runId: 'run-work-archived', terminal: 'completed' },
      { key: 'removed', sourceId: 'removed-source', sessionId: 'native-removed', runId: 'run-removed', terminal: 'completed' },
    ]) {
      await emit(`${spec.key}-start`, {
        sourceId: spec.sourceId, sessionId: spec.sessionId, runId: spec.runId, sequence: 1, kind: 'started',
      });
      await emit(`${spec.key}-terminal`, {
        sourceId: spec.sourceId, sessionId: spec.sessionId, runId: spec.runId, sequence: 2, kind: spec.terminal,
      }, {
        body: 'PRIVATE_CHAT_BODY_SECRET',
        input: 'PRIVATE_TOOL_INPUT_SECRET',
        chat: 'PRIVATE_CHAT_TRANSCRIPT_SECRET',
      });
    }
    await emit('manual-start', {
      sourceId: 'codex', sessionId: 'native-manual', runId: 'run-manual', sequence: 1, kind: 'started',
    });
    await emit('unread-start', {
      sourceId: 'codex', sessionId: 'native-unread', runId: 'run-unread', sequence: 1, kind: 'started',
    });

    // First snapshot establishes the read baseline for the already-finished sessions.
    const baseline = await service.getSnapshot();
    if (!baseline.ok) throw new Error('expected snapshot');
    expect(baseline.sessions.map((session) => session.sessionId)).toEqual(expect.arrayContaining(['native-manual', 'native-unread']));
    expect(baseline.historySessions?.map((session) => session.sessionId)).toEqual(expect.arrayContaining([
      'native-done', 'native-failed', 'native-cancelled', 'native-manual', 'native-unread',
      'native-work', 'native-removed',
    ]));
    expect(baseline.historySessions?.some((session) => session.sessionId === 'native-archived')).toBe(false);
    expect(baseline.historySessions?.some((session) => session.sessionId === 'work-archived')).toBe(false);
    expect(JSON.stringify(baseline)).not.toContain('PRIVATE_CHAT_BODY_SECRET');
    expect(JSON.stringify(baseline)).not.toContain('PRIVATE_TOOL_INPUT_SECRET');
    expect(JSON.stringify(baseline)).not.toContain('PRIVATE_CHAT_TRANSCRIPT_SECRET');
    const doneRead = baseline.historySessions?.find((session) => session.sessionId === 'native-done');
    expect(doneRead).toMatchObject({ presentation: 'completed', unread: false });
    expect(baseline.sessions.some((session) => session.sessionId === 'native-done')).toBe(false);

    // A new completion after the baseline is an unread capsule, appears once in full history,
    // and reading it clears unread without removing it from history.
    await emit('unread-done', {
      sourceId: 'codex', sessionId: 'native-unread', runId: 'run-unread', sequence: 2, kind: 'completed',
    });
    nowMs += 1000;
    const unread = await service.getSnapshot();
    if (!unread.ok) throw new Error('expected snapshot');
    expect(unread.sessions.find((session) => session.sessionId === 'native-unread')).toMatchObject({ unread: true });
    expect(unread.historySessions?.filter((session) => session.sessionId === 'native-unread')).toHaveLength(1);
    expect(unread.historySessions?.find((session) => session.sessionId === 'native-unread')).toMatchObject({
      presentation: 'completed',
      unread: true,
    });
    await expect(service.markRead({ sourceId: 'codex', sessionId: 'native-unread', runId: 'run-unread' })).resolves.toEqual({ ok: true });
    const afterRead = await service.getSnapshot();
    if (!afterRead.ok) throw new Error('expected snapshot');
    expect(afterRead.sessions.some((session) => session.sessionId === 'native-unread')).toBe(false);
    expect(afterRead.historySessions?.find((session) => session.sessionId === 'native-unread')).toMatchObject({
      presentation: 'completed',
      unread: false,
    });

    // Manual end removes the capsule and remains visible in stoppedSessions/history as tracking-ended.
    await expect(service.manualEnd({ sourceId: 'codex', sessionId: 'native-manual', runId: 'run-manual' })).resolves.toEqual({ ok: true });
    const stopped = await service.getSnapshot();
    if (!stopped.ok) throw new Error('expected snapshot');
    expect(stopped.sessions.some((session) => session.sessionId === 'native-manual')).toBe(false);
    expect(stopped.stoppedSessions?.find((session) => session.sessionId === 'native-manual')).toMatchObject({
      presentation: 'tracking-ended',
      presentationReason: 'manual',
      unread: false,
    });
    expect(stopped.historySessions?.find((session) => session.sessionId === 'native-manual')).toMatchObject({
      presentation: 'tracking-ended',
      presentationReason: 'manual',
      unread: false,
    });

    // Disabling a source hides its capsules but keeps its non-archived history, while the
    // last-known archived exclusion still applies. Removing a source keeps history with bounded
    // fallback source metadata and no secret body fields.
    await expect(service.saveSources({
      sources: [
        { ...sources[0], enabled: true },
        { ...sources[1], enabled: false },
        { ...sources[2], enabled: true },
      ],
    })).resolves.toEqual({ ok: true });
    const disabled = await service.getSnapshot();
    if (!disabled.ok) throw new Error('expected snapshot');
    expect(disabled.sessions.some((session) => session.sourceId === 'work-codex')).toBe(false);
    expect(disabled.historySessions?.find((session) => session.sessionId === 'native-work')).toMatchObject({
      sourceId: 'work-codex',
      sourceName: 'Work Codex',
      sourceColor: '#123456',
      sourceAdapter: 'codex',
      presentation: 'completed',
      unread: false,
    });
    expect(disabled.historySessions?.some((session) => session.sessionId === 'work-archived')).toBe(false);
    expect(metadataIds.has('work-archived'));

    await expect(service.saveSources({
      sources: [
        { ...sources[0], enabled: true },
        { ...sources[1], enabled: false },
      ],
    })).resolves.toEqual({ ok: true });
    const removed = await service.getSnapshot();
    if (!removed.ok) throw new Error('expected snapshot');
    const removedDto = removed.historySessions?.find((session) => session.sessionId === 'native-removed');
    expect(removedDto).toMatchObject({
      sourceId: 'removed-source',
      sourceName: 'removed-source',
      sourceAdapter: 'unknown',
      presentation: 'completed',
      unread: false,
    });
    expect(removedDto?.sourceColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(removedDto?.sourceName.length).toBeLessThanOrEqual(200);
    expect(removedDto?.sourceAdapter.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(removed)).not.toContain('PRIVATE_CHAT_BODY_SECRET');
  });
});
