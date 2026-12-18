import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ConfigRepository } from './configuration';
import { makeEvent, writeEvent } from './eventStore';
import { ExternalSourcesService, type ExternalSourcesServiceDeps } from './service';
import type { ClaudeDesktopLiveOptions } from './claudeDesktopLive';
import type { OpenCodeLiveOptions } from './opencodeLive';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const evidence = (adapter: string, appPath: string) => ({
  key: 'a'.repeat(64),
  appPath,
  adapter,
  platform: 'darwin' as const,
  ...(adapter === 'codex' ? { bundleIdentifier: 'com.openai.codex' } : {}),
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function setupSources(
  sources: Array<{ id: string; name: string; color: string; adapter: string; enabled: boolean }>,
  preferences: Record<string, unknown> = {},
) {
  const base = await tempRoot('happier-source-monitor-');
  const root = join(base, 'external-sources');
  const repo = new ConfigRepository(root);
  await repo.initialize();
  await repo.saveSources(sources);
  await repo.savePreferences(preferences);
  return { base, root };
}

function codexFixture(file: string) {
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER, title TEXT, synthetic_body TEXT)');
    db.exec('CREATE TABLE thread_read_receipts (thread_id TEXT PRIMARY KEY NOT NULL, first_unread_turn TEXT, revision TEXT NOT NULL, last_published_turn TEXT)');
    const insertThread = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
    insertThread.run('11111111-2222-3333-4444-555555555555', 0, 'Initial SQLite title', 'SYNTHETIC_CODEX_BODY_SECRET');
    insertThread.run('archived-thread', 1, 'Archived source title', 'SYNTHETIC_CODEX_BODY_SECRET');
    const insertReceipt = db.prepare('INSERT INTO thread_read_receipts VALUES (?, ?, ?, ?)');
    insertReceipt.run('11111111-2222-3333-4444-555555555555', 'turn-unread', 'r1', 'turn-unread');
  } finally {
    db.close();
  }
}

describe('ExternalSourcesService read-only source monitoring', () => {
  it('stays opt-in on a fresh install: no providers, directories, or readers start until a source or reminder is enabled', async () => {
    const base = await tempRoot('happier-source-monitor-fresh-');
    const root = join(base, 'external-sources');
    const codexHome = join(base, 'synthetic-codex-home');
    const claudeHome = join(base, 'synthetic-claude-home');
    const claudeSessions = join(claudeHome, '.claude', 'sessions');
    await mkdir(join(codexHome, '.codex'), { recursive: true });
    await mkdir(claudeSessions, { recursive: true });
    await writeFile(join(claudeSessions, '4242.json'), JSON.stringify({ synthetic: 'sentinel' }));
    let claudeReaders = 0;
    let claudePolls = 0;
    let openCodeReaders = 0;
    let codexReads = 0;
    let frontmostReads = 0;
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      sourceObservation: {
        codexHome,
        claudeHome,
        claudeDesktopSessionsRoot: join(base, 'claude-desktop'),
        claudeCoworkSessionsRoot: join(base, 'claude-cowork'),
        createClaudeReader: () => {
          claudeReaders += 1;
          return {
            poll: () => { claudePolls += 1; },
            pause: () => undefined,
            resume: () => undefined,
            dispose: () => undefined,
          };
        },
        createOpenCodeReader: () => {
          openCodeReaders += 1;
          return {
            poll: () => undefined,
            pause: () => undefined,
            resume: () => undefined,
            dispose: () => undefined,
          };
        },
        readCodexMetadata: async () => {
          codexReads += 1;
          return { archives: {}, titles: {} };
        },
        focus: {
          enabled: true,
          frontmostApplicationPath: async () => {
            frontmostReads += 1;
            return undefined;
          },
          resolveApplicationPath: async () => undefined,
        },
      },
    });

    // The default external notification poll must not initialize defaults or scan third-party paths.
    await expect(service.takeNotices()).resolves.toEqual({ ok: true, v: 1, notices: [] });
    expect({ claudeReaders, claudePolls, openCodeReaders, codexReads, frontmostReads }).toEqual({
      claudeReaders: 0, claudePolls: 0, openCodeReaders: 0, codexReads: 0, frontmostReads: 0,
    });
    await expect(readFile(join(root, 'sources.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    // Opening the clean-install snapshot lists presets but leaves them disabled and starts nothing.
    const fresh = await service.getSnapshot();
    if (!fresh.ok) throw new Error('expected fresh snapshot');
    expect(fresh.sources).toHaveLength(4);
    expect(fresh.sources.every((source) => source.enabled === false)).toBe(true);
    expect(fresh.notifications.enabled).toBe(false);
    expect({ claudeReaders, claudePolls, openCodeReaders, codexReads, frontmostReads }).toEqual({
      claudeReaders: 0, claudePolls: 0, openCodeReaders: 0, codexReads: 0, frontmostReads: 0,
    });
    expect(await readFile(join(claudeSessions, '4242.json'), 'utf8')).toContain('sentinel');

    // Once a user explicitly enables a configured source, background polling resumes even while
    // external reminders stay off (e.g. pet hidden, no account login, offline).
    await expect(service.saveSources({
      sources: [{ id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: true }],
    })).resolves.toEqual({ ok: true });
    expect(claudeReaders).toBe(1);
    await expect(service.takeNotices()).resolves.toEqual({ ok: true, v: 1, notices: [] });
    expect(claudePolls).toBeGreaterThan(0);
    service.dispose();
  });

  it('reads Codex titles, archives and read receipts without touching the source database', async () => {
    const { base, root } = await setupSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
    ]);
    const codexHome = join(base, 'codex-home');
    await mkdir(join(codexHome, '.codex'), { recursive: true });
    const dbPath = join(codexHome, '.codex', 'state_5.sqlite');
    codexFixture(dbPath);
    await writeFile(join(codexHome, '.codex', 'session_index.jsonl'), [
      JSON.stringify({ id: '11111111-2222-3333-4444-555555555555', thread_name: 'Native index title', updated_at: '2026-12-16T01:00:00Z' }),
      JSON.stringify({ id: 'archived-thread', thread_name: 'Archived index title', updated_at: '2026-12-16T01:00:00Z' }),
    ].join('\n'));
    const before = createHash('sha256').update(await readFile(dbPath)).digest('hex');
    let nowMs = 1_700_000_000_000;
    const deps: ExternalSourcesServiceDeps = {
      nowMs: () => nowMs,
      sourceObservation: { codexHome, codexMetadataIntervalMs: 0 },
    };
    const service = new ExternalSourcesService(root, deps);
    const sessionId = '11111111-2222-3333-4444-555555555555';
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId, runId: 'run-1', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-codex-start',
    }));
    const started = await service.getSnapshot();
    expect(started).toMatchObject({ ok: true });
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId, runId: 'run-1', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-codex-done',
    }));
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId: 'archived-thread', runId: 'run-archived', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-archived-start',
    }));
    await service.getSnapshot();
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId: 'archived-thread', runId: 'run-archived', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-archived-done',
    }));
    nowMs += 1000;
    const completed = await service.getSnapshot();
    if (!completed.ok) throw new Error('expected snapshot');
    expect(completed.sessions.some((session) => session.sessionId === 'archived-thread')).toBe(false);
    expect(completed.sessions).toEqual([
      expect.objectContaining({
        sessionId,
        title: 'Native index title',
        presentation: 'completed',
        unread: true,
      }),
    ]);
    expect(await readFile(dbPath).then((bytes) => createHash('sha256').update(bytes).digest('hex'))).toBe(before);

    await expect(service.setAlias({ sourceId: 'codex', sessionId, runId: 'run-1', title: 'Local alias' })).resolves.toEqual({ ok: true });
    const aliased = await service.getSnapshot();
    if (!aliased.ok) throw new Error('expected snapshot');
    expect(aliased.sessions[0]?.title).toBe('Local alias');
    await expect(service.setAlias({ sourceId: 'codex', sessionId, runId: 'run-1', title: '' })).resolves.toEqual({ ok: true });
    const unaliased = await service.getSnapshot();
    if (!unaliased.ok) throw new Error('expected snapshot');
    expect(unaliased.sessions[0]?.title).toBe('Native index title');

    // The source receipt changed from unread to read after the baseline snapshot, so local unread clears.
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare('UPDATE thread_read_receipts SET first_unread_turn = NULL WHERE thread_id = ?').run(sessionId);
    } finally {
      db.close();
    }
    nowMs += 3000;
    const read = await service.getSnapshot();
    if (!read.ok) throw new Error('expected snapshot');
    expect(read.sessions.some((session) => session.sessionId === sessionId)).toBe(false);
    service.dispose();
  });

  it('gates live readers by source settings, rejects late responses after disposal and marks focus-watched results read without a notice', async () => {
    const sources = [
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: true },
      { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: true },
    ];
    const { base, root } = await setupSources(sources, {
      monitoring: { staleAfterSeconds: 120, profiles: { opencode: { entrypoint: 'desktop', cliPath: '/synthetic/opencode' } }, manualEnds: {} },
    });
    const claudeFactories: Array<{ options: ClaudeDesktopLiveOptions; reader: { poll: any; pause: any; resume: any; dispose: any } }> = [];
    const openCodeFactories: Array<{ options: OpenCodeLiveOptions; reader: { poll: any; pause: any; resume: any; dispose: any } }> = [];
    let nowMs = 1_700_000_000_000;
    const notices: unknown[] = [];
    const deps: ExternalSourcesServiceDeps = {
      nowMs: () => nowMs,
      deliverNotice: async (notice) => {
        notices.push(notice);
        return true;
      },
      sourceObservation: {
        claudeHome: join(base, 'claude-home'),
        claudeDesktopSessionsRoot: join(base, 'claude-desktop'),
        claudeCoworkSessionsRoot: join(base, 'claude-cowork'),
        createClaudeReader: (options) => {
          const reader = { poll: vi.fn(), pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() };
          claudeFactories.push({ options, reader });
          return reader;
        },
        createOpenCodeReader: (options) => {
          const reader = { poll: vi.fn(), pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() };
          openCodeFactories.push({ options, reader });
          return reader;
        },
        focus: {
          enabled: true,
          frontmostApplicationPath: async () => '/Applications/Codex.app',
          resolveApplicationPath: async (source) => source.adapter === 'codex' ? '/Applications/Codex.app' : '/Applications/OpenCode.app',
        },
      },
    };
    const service = new ExternalSourcesService(root, deps);
    await service.saveNotifications({ notifications: { enabled: true, attention: true, terminal: true, showTitles: false } });
    await expect(service.getSnapshot()).resolves.toMatchObject({ ok: true });
    expect(claudeFactories).toHaveLength(1);
    expect(openCodeFactories).toHaveLength(1);

    const claude = claudeFactories[0]!;
    claude.options.onSessions?.([{
      sessionId: 'claude-live-1', pid: 1234, procStart: 'proc-start', status: 'waiting',
      statusUpdatedAt: nowMs / 1000, title: 'Claude live title',
    }]);
    await claude.options.onEvents([{
      protocolVersion: 1, eventId: 'claude-event', sourceId: 'claude-code', sessionId: 'claude-live-1',
      runId: 'claude-run', sequence: 1, kind: 'started', occurredAt: nowMs / 1000,
    }]);
    claude.options.onTitles?.({ 'claude-live-1': 'Claude live title' });
    claude.options.onHealth?.({ state: 'connected', checkedAt: nowMs / 1000, activeSessionIds: [], waitingSessionIds: ['claude-live-1'] });
    await service.getSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const live = await service.getSnapshot();
    if (!live.ok) throw new Error('expected snapshot');
    expect(live.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: 'claude-code', sessionId: 'claude-live-1', presentation: 'waiting', title: 'Claude live title' }),
    ]));

    const openCode = openCodeFactories[0]!;
    openCode.options.onTitles?.({ ses_parent: 'OpenCode source title' });
    openCode.options.onHealth?.({ state: 'connected', checkedAt: nowMs / 1000, activeSessionIds: ['ses_parent'] });
    const openCodeEvent = {
      protocolVersion: 1 as const, eventId: 'open-start', sourceId: 'opencode', sessionId: 'ses_parent',
      runId: 'api-busy-1', sequence: 1, kind: 'started' as const, occurredAt: nowMs / 1000,
    };
    await openCode.options.onEvents([openCodeEvent], false);
    await service.getSnapshot();
    await openCode.options.onEvents([{
      ...openCodeEvent, eventId: 'open-done', sequence: 2, kind: 'completed',
    }], false);
    const completed = await service.getSnapshot();
    if (!completed.ok) throw new Error('expected snapshot');
    expect(completed.sessions.find((session) => session.sessionId === 'ses_parent')).toMatchObject({
      presentation: 'completed',
      title: 'OpenCode source title',
      unread: true,
    });
    openCode.options.onViewed?.({ ses_parent: nowMs / 1000 });
    const viewed = await service.getSnapshot();
    if (!viewed.ok) throw new Error('expected snapshot');
    expect(viewed.sessions.some((session) => session.sessionId === 'ses_parent')).toBe(false);

    await openCode.options.onEvents([{
      ...openCodeEvent, sessionId: 'ses_archived', runId: 'api-busy-2', eventId: 'archived-done', sequence: 2, kind: 'completed',
    }], false);
    await service.getSnapshot();
    openCode.options.onArchives?.({ ses_archived: true });
    const archived = await service.getSnapshot();
    if (!archived.ok) throw new Error('expected snapshot');
    expect(archived.sessions.some((session) => session.sessionId === 'ses_archived')).toBe(false);

    service.pause();
    expect(claude.reader.pause).toHaveBeenCalled();
    expect(openCode.reader.pause).toHaveBeenCalled();
    openCode.options.onTitles?.({ ses_parent: 'Late paused title' });
    const paused = await service.getSnapshot();
    if (!paused.ok) throw new Error('expected snapshot');
    expect(paused.sessions.find((session) => session.sessionId === 'ses_parent')).toBeUndefined();
    service.resume();
    expect(openCode.reader.resume).toHaveBeenCalled();

    // Focus-watched terminal result is marked read and does not produce a terminal notification.
    await service.saveNotifications({ notifications: { enabled: true, attention: true, terminal: true, showTitles: false } });
    await service.getSnapshot();
    const codexSession = '11111111-2222-3333-4444-555555555555';
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId: codexSession, runId: 'run-focus', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'focus-start',
    }));
    await service.getSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    nowMs += 100;
    await service.getSnapshot();
    nowMs += 100;
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId: codexSession, runId: 'run-focus', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'focus-done',
    }));
    const focused = await service.getSnapshot();
    if (!focused.ok) throw new Error('expected snapshot');
    expect(focused.sessions.some((session) => session.sessionId === codexSession)).toBe(false);
    expect((notices as Array<{ sourceId?: string }>).filter((notice) => notice.sourceId === 'codex')).toEqual([]);

    // Disabling a source disposes its reader; late callbacks from that disposed reader are ignored.
    const disabled = sources.map((source) => source.id === 'opencode' ? { ...source, enabled: false } : source);
    await expect(service.saveSources({ sources: disabled })).resolves.toEqual({ ok: true });
    expect(openCode.reader.dispose).toHaveBeenCalled();
    openCode.options.onTitles?.({ ses_parent: 'Late disabled title' });
    const afterDisable = await service.getSnapshot();
    if (!afterDisable.ok) throw new Error('expected snapshot');
    expect(afterDisable.sources.find((source) => source.id === 'opencode')?.enabled).toBe(false);

    service.dispose();
    expect(claude.reader.dispose).toHaveBeenCalled();
    const closed = await service.getSnapshot();
    expect(closed.ok).toBe(true);
  });

  it('uses Claude Desktop Code and Cowork indexes for exact links and falls back to opening the verified application', async () => {
    const base = await tempRoot('happier-source-monitor-claude-');
    const root = join(base, 'external-sources');
    const desktopRoot = join(base, 'claude-code-sessions');
    const coworkRoot = join(base, 'local-agent-mode-sessions');
    const orgDesktop = join(desktopRoot, 'account', 'org');
    const orgCowork = join(coworkRoot, 'account', 'org');
    await mkdir(orgDesktop, { recursive: true });
    await mkdir(orgCowork, { recursive: true });
    await writeFile(join(orgDesktop, 'local_code-1.json'), JSON.stringify({ sessionId: 'local_code-1', cliSessionId: 'cli-code-1' }));
    await writeFile(join(orgCowork, 'local_cowork-1.json'), JSON.stringify({ sessionId: 'local_cowork-1', cliSessionId: 'cli-cowork-1' }));
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: true },
      { id: 'claude-cowork', name: 'Claude Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: true },
    ]);
    const launched: Array<Readonly<{ url?: string; appPath?: string }>> = [];
    let nowMs = 1_700_000_000_000;
    const service = new ExternalSourcesService(root, {
      nowMs: () => nowMs,
      sourceObservation: { claudeDesktopSessionsRoot: desktopRoot, claudeCoworkSessionsRoot: coworkRoot },
      inspectApplication: async (adapter, appPath) => evidence(adapter, appPath),
      resolveInstalledApplication: async (adapter) => evidence(adapter, '/Applications/Claude.app'),
      openExternal: async (target) => {
        launched.push(target);
        return true;
      },
    });
    for (const [sourceId, sessionId, runId] of [
      ['claude-code', 'cli-code-1', 'run-code'],
      ['claude-code', 'cli-unknown', 'run-code-2'],
      ['claude-cowork', 'cli-cowork-1', 'run-cowork'],
    ] as const) {
      await writeEvent(root, makeEvent({
        sourceId, sessionId, runId, sequence: 1, kind: 'started', occurredAt: nowMs / 1000, eventId: `start-${sessionId}`,
      }));
    }
    await service.getSnapshot();
    for (const [sourceId, sessionId, runId] of [
      ['claude-code', 'cli-code-1', 'run-code'],
      ['claude-code', 'cli-unknown', 'run-code-2'],
      ['claude-cowork', 'cli-cowork-1', 'run-cowork'],
    ] as const) {
      await writeEvent(root, makeEvent({
        sourceId, sessionId, runId, sequence: 2, kind: 'completed', occurredAt: nowMs / 1000, eventId: `done-${sessionId}`,
      }));
    }
    nowMs += 1000;
    await service.getSnapshot();
    await expect(service.openSession({ sourceId: 'claude-code', sessionId: 'cli-code-1', runId: 'run-code' })).resolves.toEqual({
      ok: true, opened: 'session',
    });
    expect(launched.at(-1)).toEqual({ url: 'claude://code/continue?session=local_code-1' });
    await expect(service.openSession({ sourceId: 'claude-code', sessionId: 'cli-unknown', runId: 'run-code-2' })).resolves.toEqual({
      ok: true, opened: 'application',
    });
    expect(launched.at(-1)).toEqual({ appPath: '/Applications/Claude.app' });
    await expect(service.openSession({ sourceId: 'claude-cowork', sessionId: 'cli-cowork-1', runId: 'run-cowork' })).resolves.toEqual({
      ok: true, opened: 'session',
    });
    expect(launched.at(-1)).toEqual({ url: 'claude://cowork/agent/session/local_cowork-1' });
    service.dispose();
  });


  it('does not start duplicate live readers for sources that use an explicit shared inbox', async () => {
    const base = await tempRoot('happier-source-monitor-duplicate-');
    const root = join(base, 'external-sources');
    const repo = new ConfigRepository(root);
    await repo.initialize();
    await repo.saveSources([
      { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: true },
      { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: true },
    ]);
    await repo.savePreferences({
      inboxes: { 'claude-code': join(base, 'shared-claude'), opencode: join(base, 'shared-opencode') },
      monitoring: { staleAfterSeconds: 120, profiles: { opencode: { entrypoint: 'desktop', cliPath: '/synthetic/opencode' } }, manualEnds: {} },
    });
    let created = 0;
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      sourceObservation: {
        claudeHome: join(base, 'claude-home'),
        createClaudeReader: () => {
          created += 1;
          return { poll: vi.fn(), pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() };
        },
        createOpenCodeReader: () => {
          created += 1;
          return { poll: vi.fn(), pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() };
        },
      },
    });
    await expect(service.getSnapshot()).resolves.toMatchObject({ ok: true });
    expect(created).toBe(0);
    service.dispose();
  });

  it('ignores Codex metadata that resolves after the monitor is disposed', async () => {
    const { base, root } = await setupSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
    ]);
    let release!: (value: any) => void;
    const pending = new Promise<any>((resolve) => { release = resolve; });
    const service = new ExternalSourcesService(root, {
      nowMs: () => 1_700_000_000_000,
      sourceObservation: {
        codexHome: join(base, 'codex-home'),
        codexMetadataIntervalMs: 0,
        readCodexMetadata: () => pending,
      },
    });
    await writeEvent(root, makeEvent({
      sourceId: 'codex', sessionId: 'late-codex', runId: 'late-run', sequence: 1, kind: 'started',
      occurredAt: 1_700_000_000, eventId: 'late-start',
    }));
    const snapshotPromise = service.getSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    service.dispose();
    release({ archives: { 'late-codex': false }, titles: { 'late-codex': 'Should not apply' } });
    const snapshot = await snapshotPromise;
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sessions.find((session) => session.sessionId === 'late-codex')?.title).not.toBe('Should not apply');
  });
});
