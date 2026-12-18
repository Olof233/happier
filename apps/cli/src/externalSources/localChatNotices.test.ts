import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ExternalSourcesTakeNoticesResponseV1Schema,
  type LocalChatSessionV1,
} from '@happier-dev/protocol';

import { ExternalSourcesService } from './service';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'happier-local-chat-notices-'));
  roots.push(base);
  let service!: ExternalSourcesService;
  service = new ExternalSourcesService(join(base, 'external-sources'), {
    nowMs: () => 10,
    deliverNotice: (notice) => service.enqueueNotice(notice),
  });
  return { service };
}

function localSession(overrides: Partial<LocalChatSessionV1> = {}): LocalChatSessionV1 {
  return {
    id: 'lchat_1',
    title: 'Prompt generated title that must stay private',
    titleSource: 'prompt',
    provider: 'codex',
    cwd: '/synthetic/work',
    createdAtMs: 1,
    updatedAtMs: 10,
    status: 'waiting_permission',
    unread: true,
    runSeq: 1,
    lastRun: {
      provider: 'codex',
      nativeSessionId: 'codex-thread-1',
      runId: 'codex-turn-1',
      sequence: 1,
      state: 'waiting_permission',
      startedAtMs: 1,
      updatedAtMs: 5,
    },
    nativeSessionId: 'codex-thread-1',
    messages: [{ id: 'u1', role: 'user', text: 'private prompt body', createdAtMs: 1, state: 'complete', seq: 1, deliveryState: 'accepted' }],
    pendingPermissions: [{ id: 'perm-1', toolName: 'Bash', summary: 'private permission summary', createdAtMs: 10 }],
    ...overrides,
  };
}

function noticeList(response: unknown) {
  const parsed = ExternalSourcesTakeNoticesResponseV1Schema.parse(response);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.notices;
}

describe('device-local local chat notices', () => {
  it('stays silent by default and delivers waiting/completed once through the shared ledger when enabled', async () => {
    const { service } = await fixture();
    try {
      service.observeLocalChatSession(localSession());
      expect(noticeList(await service.takeNotices())).toEqual([]);

      await service.saveNotifications({
        notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
      });
      // Enabling establishes a baseline for state that already existed.
      expect(noticeList(await service.takeNotices())).toEqual([]);

      const waiting = localSession({
        id: 'lchat_2',
        status: 'waiting_permission',
        unread: true,
        lastRun: {
          provider: 'codex',
          nativeSessionId: 'codex-thread-1',
          runId: 'codex-turn-2',
          sequence: 2,
          state: 'waiting_permission',
          startedAtMs: 11,
          updatedAtMs: 12,
        },
        runSeq: 2,
      });
      service.observeLocalChatSession(waiting);
      const waitingNotices = noticeList(await service.takeNotices());
      expect(waitingNotices).toHaveLength(1);
      expect(waitingNotices[0]).toMatchObject({
        sourceId: 'codex',
        sourceAdapter: 'codex',
        sessionId: 'codex-thread-1',
        sessionKey: 'lchat_2',
        runId: 'codex-turn-2',
        kind: 'waiting',
        sourceName: 'Codex',
        localChatSessionId: 'lchat_2',
      });
      expect(waitingNotices[0]?.title).toBeUndefined();
      expect(JSON.stringify(waitingNotices)).not.toContain('private');

      service.observeLocalChatSession(localSession({
        id: 'lchat_2',
        status: 'idle',
        unread: true,
        pendingPermissions: [],
        updatedAtMs: 20,
        lastRun: {
          provider: 'codex',
          nativeSessionId: 'codex-thread-1',
          runId: 'codex-turn-2',
          sequence: 2,
          state: 'completed',
          startedAtMs: 11,
          updatedAtMs: 20,
        },
        messages: [
          { id: 'u1', role: 'user', text: 'private prompt body', createdAtMs: 1, state: 'complete', seq: 1, deliveryState: 'accepted' },
          { id: 'a1', role: 'assistant', text: 'private assistant body', createdAtMs: 20, state: 'complete', seq: 2 },
        ],
      }));
      const completed = noticeList(await service.takeNotices());
      expect(completed).toHaveLength(1);
      expect(completed[0]).toMatchObject({
        sourceId: 'codex',
        sessionId: 'codex-thread-1',
        runId: 'codex-turn-2',
        kind: 'completed',
        localChatSessionId: 'lchat_2',
      });
      expect(completed[0]?.title).toBeUndefined();
      expect(JSON.stringify(completed)).not.toContain('private');
      // Polling again does not duplicate or replay the already delivered local notice.
      expect(noticeList(await service.takeNotices())).toEqual([]);
    } finally {
      service.dispose();
    }
  });

  it('delivers a local completion that happens after enabling even before the first baseline poll', async () => {
    const { service } = await fixture();
    try {
      await service.saveNotifications({
        notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
      });
      service.observeLocalChatSession(localSession({
        id: 'lchat_after_enable',
        status: 'idle',
        unread: true,
        updatedAtMs: 20,
        pendingPermissions: [],
        lastRun: {
          provider: 'codex',
          nativeSessionId: 'codex-thread-after',
          runId: 'codex-turn-after',
          sequence: 1,
          state: 'completed',
          startedAtMs: 11,
          updatedAtMs: 20,
        },
        nativeSessionId: 'codex-thread-after',
        messages: [
          { id: 'u1', role: 'user', text: 'after enable', createdAtMs: 11, state: 'complete', seq: 1, deliveryState: 'accepted' },
          { id: 'a1', role: 'assistant', text: 'done', createdAtMs: 20, state: 'complete', seq: 2 },
        ],
      }));
      // The first poll establishes the baseline without replaying pre-existing sessions; the
      // completion that occurred after the enable timestamp survives and is delivered next poll.
      expect(noticeList(await service.takeNotices())).toEqual([]);
      const delivered = noticeList(await service.takeNotices());
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toMatchObject({
        localChatSessionId: 'lchat_after_enable',
        kind: 'completed',
        runId: 'codex-turn-after',
      });
    } finally {
      service.dispose();
    }
  });

  it('discloses only explicit user titles when showTitles is enabled and suppresses read sessions', async () => {
    const { service } = await fixture();
    try {
      await service.saveNotifications({
        notifications: { enabled: true, attention: true, terminal: true, showTitles: true },
      });
      expect(noticeList(await service.takeNotices())).toEqual([]);

      service.observeLocalChatSession(localSession({
        id: 'lchat_explicit',
        title: 'My chosen title',
        titleSource: 'user',
        status: 'idle',
        unread: true,
        updatedAtMs: 20,
        pendingPermissions: [],
        messages: [
          { id: 'u1', role: 'user', text: 'private prompt body', createdAtMs: 1, state: 'complete', seq: 1, deliveryState: 'accepted' },
          { id: 'a1', role: 'assistant', text: 'done', createdAtMs: 20, state: 'complete', seq: 2 },
        ],
      }));
      const withTitle = noticeList(await service.takeNotices());
      expect(withTitle).toHaveLength(1);
      expect(withTitle[0]).toMatchObject({
        localChatSessionId: 'lchat_explicit',
        kind: 'completed',
        title: 'My chosen title',
      });

      // A read session does not enqueue a new notice even if a stale state was observed.
      service.observeLocalChatSession(localSession({
        id: 'lchat_read',
        title: 'Read session',
        titleSource: 'user',
        status: 'idle',
        unread: false,
        pendingPermissions: [],
        updatedAtMs: 30,
        lastRun: {
          provider: 'codex',
          nativeSessionId: 'codex-thread-read',
          runId: 'codex-turn-read',
          sequence: 2,
          state: 'completed',
          startedAtMs: 20,
          updatedAtMs: 30,
        },
        nativeSessionId: 'codex-thread-read',
      }));
      expect(noticeList(await service.takeNotices())).toEqual([]);
    } finally {
      service.dispose();
    }
  });
});
