import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  EXTERNAL_SOURCES_RPC_METHODS,
  ExternalSourcesTakeNoticesResponseV1Schema,
} from '@happier-dev/protocol';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ConfigRepository } from './configuration';
import { makeEvent } from './eventStore';
import { registerExternalSourcesRpcHandlers } from './rpcHandlers';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(rootName = 'happier-external-rpc-') {
  const base = await mkdtemp(join(tmpdir(), rootName));
  roots.push(base);
  const root = join(base, 'external-sources');
  const shared = join(base, 'shared');
  await mkdir(join(shared, 'inbox'), { recursive: true });
  const repo = new ConfigRepository(root);
  await repo.initialize();
  await repo.saveSources([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
  await repo.savePreferences({ inboxes: { codex: shared } });
  const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
  const rpcHandlerManager = {
    registerHandler(method: string, handler: (raw: unknown) => Promise<unknown>) {
      handlers.set(method, handler);
    },
  } as unknown as RpcHandlerManager;
  return { base, root, shared, handlers, rpcHandlerManager };
}

async function writeShared(shared: string, name: string, event: unknown) {
  await writeFile(join(shared, 'inbox', name), JSON.stringify(event));
}

describe('external sources RPC notification production wiring', () => {
  it('delivers enabled terminal notices once through TAKE_NOTICES and supports read acknowledgement', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture();
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;
    const markRead = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ)!;

    await writeShared(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-start',
    }));
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    // Enabling notifications establishes a new baseline; the already-started session is not replayed.
    expect(await getSnapshot({})).toMatchObject({ ok: true });

    await writeShared(shared, 'done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-done',
    }));
    const completed = await getSnapshot({});
    expect(completed).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ sessionId: 'native-1', presentation: 'completed', unread: true })],
    });

    const [first, second] = await Promise.all([takeNotices({}), takeNotices({})]);
    const parsedFirst = ExternalSourcesTakeNoticesResponseV1Schema.parse(first);
    const parsedSecond = ExternalSourcesTakeNoticesResponseV1Schema.parse(second);
    expect(parsedFirst.ok && parsedSecond.ok).toBe(true);
    if (!parsedFirst.ok || !parsedSecond.ok) throw new Error('expected notice responses');
    const notices = [...parsedFirst.notices, ...parsedSecond.notices];
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      sourceId: 'codex',
      sourceAdapter: 'codex',
      sessionId: 'native-1',
      sessionKey: 'codex\0native-1',
      runId: 'run-1',
      kind: 'completed',
      sourceName: 'Codex',
    });

    // Polling/replaying the same state does not enqueue a duplicate notice.
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    expect(await markRead({ sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true, sessions: [] });
    expect(await takeNotices({ bad: true })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
  });

  it('applies notification filters, suppresses read sessions and clears queued notices on disable/re-enable', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture('happier-external-rpc-policy-');
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;
    const markRead = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ)!;

    const event = (
      name: string,
      fields: {
        sessionId: string;
        runId: string;
        sequence: number;
        kind: 'started' | 'resumed' | 'waiting' | 'completed' | 'failed' | 'cancelled';
        title?: string;
      },
    ) => writeShared(shared, name, makeEvent({
      sourceId: 'codex',
      occurredAt: nowMs / 1000,
      eventId: `evt-${name}`,
      ...fields,
    }));

    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: false, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });

    await event('waiting-filtered-start.json', {
      sessionId: 'native-wait-filtered', runId: 'run-wait-filtered', sequence: 1, kind: 'started',
    });
    await event('waiting-filtered.json', {
      sessionId: 'native-wait-filtered', runId: 'run-wait-filtered', sequence: 2, kind: 'waiting',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    await event('terminal-visible-start.json', {
      sessionId: 'native-terminal-visible', runId: 'run-terminal-visible', sequence: 1, kind: 'started',
    });
    await event('terminal-visible.json', {
      sessionId: 'native-terminal-visible', runId: 'run-terminal-visible', sequence: 2, kind: 'completed',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    const terminal = ExternalSourcesTakeNoticesResponseV1Schema.parse(await takeNotices({}));
    expect(terminal).toMatchObject({
      ok: true,
      notices: [expect.objectContaining({
        sessionId: 'native-terminal-visible',
        kind: 'completed',
      })],
    });
    if (!terminal.ok) throw new Error('expected terminal notice response');
    expect(terminal.notices[0]).not.toHaveProperty('title');

    await event('read-start.json', {
      sessionId: 'native-read-before-take', runId: 'run-read', sequence: 1, kind: 'started',
    });
    await event('read-done.json', {
      sessionId: 'native-read-before-take', runId: 'run-read', sequence: 2, kind: 'completed',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await markRead({
      sourceId: 'codex', sessionId: 'native-read-before-take', runId: 'run-read',
    })).toEqual({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    await event('queued-before-disable-start.json', {
      sessionId: 'native-queued', runId: 'run-queued', sequence: 1, kind: 'started',
    });
    await event('queued-before-disable.json', {
      sessionId: 'native-queued', runId: 'run-queued', sequence: 2, kind: 'completed',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    await event('title-start.json', {
      sessionId: 'native-title', runId: 'run-title', sequence: 1, kind: 'started',
    });
    await event('title-done.json', {
      sessionId: 'native-title', runId: 'run-title', sequence: 2, kind: 'completed', title: 'Synthetic title',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    const titled = ExternalSourcesTakeNoticesResponseV1Schema.parse(await takeNotices({}));
    expect(titled).toMatchObject({
      ok: true,
      notices: [expect.objectContaining({
        sessionId: 'native-title',
        kind: 'completed',
      })],
    });
    if (!titled.ok) throw new Error('expected titled notice response');
    expect(titled.notices[0]).not.toHaveProperty('title');

    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: false, showTitles: false },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    await event('waiting-visible-start.json', {
      sessionId: 'native-wait-visible', runId: 'run-wait-visible', sequence: 1, kind: 'started',
    });
    await event('waiting-visible.json', {
      sessionId: 'native-wait-visible', runId: 'run-wait-visible', sequence: 2, kind: 'waiting',
    });
    await event('completed-filtered-start.json', {
      sessionId: 'native-completed-filtered', runId: 'run-completed-filtered', sequence: 1, kind: 'started',
    });
    await event('completed-filtered.json', {
      sessionId: 'native-completed-filtered', runId: 'run-completed-filtered', sequence: 2, kind: 'completed',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    const attentionOnly = ExternalSourcesTakeNoticesResponseV1Schema.parse(await takeNotices({}));
    expect(attentionOnly).toMatchObject({
      ok: true,
      notices: [expect.objectContaining({
        sessionId: 'native-wait-visible',
        kind: 'waiting',
      })],
    });
    if (attentionOnly.ok) {
      expect(attentionOnly.notices).toHaveLength(1);
      expect(attentionOnly.notices.some((notice) => notice.sessionId === 'native-completed-filtered')).toBe(false);
    }
  });

  it('never replays stale titled notices after disabling notifications, reading, or changing title privacy', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture('happier-external-rpc-stale-title-');
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;
    const markRead = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ)!;

    const event = (
      name: string,
      fields: {
        sessionId: string;
        runId: string;
        sequence: number;
        kind: 'started' | 'completed';
        title?: string;
      },
    ) => writeShared(shared, name, makeEvent({
      sourceId: 'codex',
      occurredAt: nowMs / 1000,
      eventId: `evt-${name}`,
      ...fields,
    }));

    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });

    await event('stale-start.json', {
      sessionId: 'native-stale-title', runId: 'run-stale-title', sequence: 1, kind: 'started',
    });
    await event('stale-done.json', {
      sessionId: 'native-stale-title', runId: 'run-stale-title', sequence: 2, kind: 'completed',
      title: 'SYNTHETIC_PRIVATE_TITLE_ONE',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    // Source metadata titles never enter the persisted outbox, even while notifications are enabled.
    expect(await readFile(join(root, 'notice-outbox.json'), 'utf8')).not.toContain('SYNTHETIC_PRIVATE_TITLE_ONE');

    expect(await saveNotifications({
      notifications: { enabled: false, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    // Read acknowledgement and title-privacy changes while notifications are disabled must not
    // resurrect the stale titled notice when notifications are enabled again.
    expect(await markRead({
      sourceId: 'codex', sessionId: 'native-stale-title', runId: 'run-stale-title',
    })).toEqual({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    await event('privacy-start.json', {
      sessionId: 'native-privacy-change', runId: 'run-privacy-change', sequence: 1, kind: 'started',
    });
    await event('privacy-done.json', {
      sessionId: 'native-privacy-change', runId: 'run-privacy-change', sequence: 2, kind: 'completed',
      title: 'SYNTHETIC_PRIVATE_TITLE_TWO',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: false, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });

    await event('fresh-start.json', {
      sessionId: 'native-fresh-privacy', runId: 'run-fresh-privacy', sequence: 1, kind: 'started',
    });
    await event('fresh-done.json', {
      sessionId: 'native-fresh-privacy', runId: 'run-fresh-privacy', sequence: 2, kind: 'completed',
      title: 'SYNTHETIC_PRIVATE_TITLE_FRESH',
    });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    const fresh = ExternalSourcesTakeNoticesResponseV1Schema.parse(await takeNotices({}));
    expect(fresh).toMatchObject({
      ok: true,
      notices: [expect.objectContaining({
        sessionId: 'native-fresh-privacy',
        kind: 'completed',
      })],
    });
    if (!fresh.ok) throw new Error('expected fresh notice response');
    expect(fresh.notices[0]).not.toHaveProperty('title');
    expect(JSON.stringify(fresh)).not.toContain('SYNTHETIC_PRIVATE_TITLE');
  });

  it('resolves delivered titles from current sessions and aliases instead of stale queued titles', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture('happier-external-rpc-current-title-');
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;
    const setAlias = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS)!;

    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    await writeShared(shared, 'title-current-start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-current-title', runId: 'run-current-title',
      sequence: 1, kind: 'started', occurredAt: nowMs / 1000, eventId: 'evt-current-start',
    }));
    await writeShared(shared, 'title-current-done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-current-title', runId: 'run-current-title',
      sequence: 2, kind: 'completed', occurredAt: nowMs / 1000, eventId: 'evt-current-done',
      title: 'OLD_QUEUED_TITLE',
    }));
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await setAlias({
      sourceId: 'codex', sessionId: 'native-current-title', runId: 'run-current-title',
      title: 'CURRENT_ALIAS_TITLE',
    })).toEqual({ ok: true });
    const taken = ExternalSourcesTakeNoticesResponseV1Schema.parse(await takeNotices({}));
    expect(taken).toMatchObject({
      ok: true,
      notices: [expect.objectContaining({
        sessionId: 'native-current-title',
        title: 'CURRENT_ALIAS_TITLE',
      })],
    });
    expect(JSON.stringify(taken)).not.toContain('OLD_QUEUED_TITLE');
  });

  it('drops queued notices when a source is disabled before delivery and does not replay them after re-enable', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture('happier-external-rpc-disabled-source-');
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const saveSources = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;

    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    await writeShared(shared, 'source-disable-start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-source-disable', runId: 'run-source-disable',
      sequence: 1, kind: 'started', occurredAt: nowMs / 1000, eventId: 'evt-source-disable-start',
    }));
    await writeShared(shared, 'source-disable-done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-source-disable', runId: 'run-source-disable',
      sequence: 2, kind: 'completed', occurredAt: nowMs / 1000, eventId: 'evt-source-disable-done',
      title: 'DISABLED_SOURCE_PRIVATE_TITLE',
    }));
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveSources({
      sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false }],
    })).toEqual({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });
    expect(await saveSources({
      sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await takeNotices({})).toEqual({ ok: true, v: 1, notices: [] });
  });

  it('reports outbox failures without mutating source state or losing the unread capsule', async () => {
    const { root, shared, handlers, rpcHandlerManager } = await fixture('happier-external-rpc-fail-');
    await mkdir(join(root, 'notice-outbox.json', 'blocked'), { recursive: true });
    const nowMs = 1_700_000_000_000;
    registerExternalSourcesRpcHandlers({
      rpcHandlerManager,
      root,
      deps: { nowMs: () => nowMs },
    });
    const getSnapshot = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)!;
    const saveNotifications = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)!;
    const takeNotices = handlers.get(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)!;

    await writeShared(shared, 'start.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-fail', runId: 'run-fail', sequence: 1, kind: 'started',
      occurredAt: nowMs / 1000, eventId: 'evt-fail-start',
    }));
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    expect(await saveNotifications({
      notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
    })).toEqual({ ok: true });
    expect(await getSnapshot({})).toMatchObject({ ok: true });
    await writeShared(shared, 'done.json', makeEvent({
      sourceId: 'codex', sessionId: 'native-fail', runId: 'run-fail', sequence: 2, kind: 'completed',
      occurredAt: nowMs / 1000, eventId: 'evt-fail-done',
    }));
    expect(await getSnapshot({})).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ sessionId: 'native-fail', presentation: 'completed', unread: true })],
    });
    expect(await takeNotices({})).toMatchObject({ ok: false, errorCode: 'internal_error' });
    expect(await getSnapshot({})).toMatchObject({
      ok: true,
      sessions: [expect.objectContaining({ sessionId: 'native-fail', unread: true })],
    });
  });
});
