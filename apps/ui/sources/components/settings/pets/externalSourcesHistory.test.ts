import { describe, expect, it } from 'vitest';

import {
    boundExternalSourceIdentity,
    filterExternalSourceHistory,
    matchesExternalSourceHistoryStatus,
    mergeExternalSourceHistory,
} from './externalSourcesHistory';

const session = (overrides: Record<string, unknown> = {}) => ({
    id: 'codex\0native-1',
    sourceId: 'codex',
    sourceName: 'Codex',
    sourceColor: '#68A879',
    sourceAdapter: 'codex',
    sessionId: 'native-1',
    runId: 'run-1',
    sequence: 2,
    kind: 'completed' as const,
    presentation: 'completed' as const,
    updatedAtMs: 2_000,
    title: 'Task',
    unread: false,
    waiting: false,
    ...overrides,
});

describe('externalSourcesHistory', () => {
    it('matches the canonical status filter semantics from the presentation and unread DTO facts', () => {
        const running = session({ presentation: 'started' });
        const resumed = session({ presentation: 'resumed' });
        const waiting = session({ presentation: 'waiting', kind: 'waiting' });
        const unconfirmed = session({ presentation: 'unconfirmed', kind: 'started' });
        const failed = session({ presentation: 'failed', kind: 'failed' });
        const done = session({ presentation: 'completed', unread: false });
        const unread = session({ presentation: 'completed', unread: true });
        const manual = session({ presentation: 'tracking-ended', presentationReason: 'manual', kind: 'started' });
        expect(matchesExternalSourceHistoryStatus(running, 'all')).toBe(true);
        for (const filter of ['running', 'attention', 'ended', 'unread'] as const) {
            expect(matchesExternalSourceHistoryStatus(running, filter)).toBe(filter === 'running');
            expect(matchesExternalSourceHistoryStatus(resumed, filter)).toBe(filter === 'running');
            expect(matchesExternalSourceHistoryStatus(waiting, filter)).toBe(filter === 'attention');
            expect(matchesExternalSourceHistoryStatus(unconfirmed, filter)).toBe(filter === 'attention');
            expect(matchesExternalSourceHistoryStatus(failed, filter)).toBe(filter === 'attention' || filter === 'ended');
            expect(matchesExternalSourceHistoryStatus(done, filter)).toBe(filter === 'ended');
            expect(matchesExternalSourceHistoryStatus(unread, filter)).toBe(filter === 'ended' || filter === 'unread');
            expect(matchesExternalSourceHistoryStatus(manual, filter)).toBe(filter === 'ended');
        }
    });

    it('filters by source identity including disabled and removed sources', () => {
        const rows = [
            session({ id: 'codex\0a', sessionId: 'a', unread: true }),
            session({ id: 'work\0b', sourceId: 'work', sessionId: 'b' }),
            session({ id: 'removed\0c', sourceId: 'removed', sessionId: 'c', presentation: 'failed', kind: 'failed' }),
        ];
        expect(filterExternalSourceHistory(rows, { sourceId: 'all', status: 'all' })).toHaveLength(3);
        expect(filterExternalSourceHistory(rows, { sourceId: 'work', status: 'all' }).map((item) => item.sessionId)).toEqual(['b']);
        expect(filterExternalSourceHistory(rows, { sourceId: 'removed', status: 'all' }).map((item) => item.sessionId)).toEqual(['c']);
        expect(filterExternalSourceHistory(rows, { sourceId: 'all', status: 'unread' }).map((item) => item.sessionId)).toEqual(['a']);
        expect(filterExternalSourceHistory(rows, { sourceId: 'all', status: 'attention' }).map((item) => item.sessionId)).toEqual(['c']);
    });

    it('uses full history when present and falls back to deduplicated legacy capsule and stopped lists', () => {
        const active = session({ id: 'codex\0a', sessionId: 'a' });
        const stopped = session({ id: 'codex\0b', sessionId: 'b', presentation: 'tracking-ended' });
        const history = [session({ id: 'codex\0c', sessionId: 'c' })];
        expect(mergeExternalSourceHistory({ historySessions: history, sessions: [active], stoppedSessions: [stopped] }))
            .toEqual(history);
        expect(mergeExternalSourceHistory({
            sessions: [active, active],
            stoppedSessions: [stopped, stopped],
        }).map((item) => item.sessionId)).toEqual(['a', 'b']);
        expect(mergeExternalSourceHistory({})).toEqual([]);
    });

    it('bounds displayed session and run identities without mutating the underlying DTO values', () => {
        expect(boundExternalSourceIdentity('short-id', 16)).toBe('short-id');
        expect(boundExternalSourceIdentity('abcdefghijklmnopqrstuvwxyz', 16)).toBe('abcdefghijklmno\u2026');
        expect(boundExternalSourceIdentity('', 16)).toBe('');
    });
});
