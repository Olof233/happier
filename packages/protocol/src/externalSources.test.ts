import { describe, expect, it } from 'vitest';

import {
    ExternalSourcesSnapshotResponseV1Schema,
} from './externalSources';

const session = {
    id: 'codex\0native-1',
    sourceId: 'codex',
    sourceName: 'Codex',
    sourceColor: '#68A879',
    sourceAdapter: 'codex',
    sessionId: 'native-1',
    runId: 'run-1',
    sequence: 2,
    kind: 'completed',
    presentation: 'completed',
    updatedAtMs: 2_000,
    title: 'Fix the parser',
    unread: false,
    waiting: false,
};

const baseSnapshot = {
    ok: true as const,
    v: 1 as const,
    generatedAtMs: 1_000,
    sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
    sessions: [],
    notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    configurationIssues: [],
};

describe('external sources snapshot protocol', () => {
    it('keeps accepting snapshots without additive history sessions', () => {
        expect(ExternalSourcesSnapshotResponseV1Schema.safeParse(baseSnapshot).success).toBe(true);
    });

    it('accepts additive non-archived history sessions while keeping existing capsule fields intact', () => {
        const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse({
            ...baseSnapshot,
            stoppedSessions: [{ ...session, presentation: 'tracking-ended', presentationReason: 'manual' }],
            historySessions: [
                session,
                { ...session, id: 'codex\0native-stopped', sessionId: 'native-stopped', presentation: 'tracking-ended', presentationReason: 'manual' },
            ],
        });
        expect(parsed.success).toBe(true);
        if (!parsed.success || !parsed.data.ok) return;
        expect(parsed.data.sessions).toEqual([]);
        expect(parsed.data.historySessions?.map((item) => item.sessionId)).toEqual(['native-1', 'native-stopped']);
    });

    it('rejects body-like fields on history session DTOs', () => {
        const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse({
            ...baseSnapshot,
            historySessions: [{ ...session, body: 'PRIVATE_BODY' }],
        });
        expect(parsed.success).toBe(false);
    });
});
