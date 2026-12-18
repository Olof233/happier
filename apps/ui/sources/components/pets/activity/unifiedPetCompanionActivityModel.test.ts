import { describe, expect, it } from 'vitest';

import {
    buildExternalPetTrayItem,
    buildExternalPetTrayItems,
    mapExternalPresentationToTrayStatus,
    mergeUnifiedPetCompanionActivityModel,
    normalizePetSourceColor,
} from './unifiedPetCompanionActivityModel';
import { buildPetCompanionActivityModel } from './buildPetCompanionActivityModel';
import type { PetCompanionActivitySession, PetCompanionTrayItem } from './petCompanionActivityTypes';

function managedSession(partial: Partial<PetCompanionActivitySession>): PetCompanionActivitySession {
    return {
        id: 'session-1',
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...partial,
    } as PetCompanionActivitySession;
}

function managedItem(partial: Partial<PetCompanionTrayItem> = {}): PetCompanionTrayItem {
    return {
        id: 'running:managed-1:live',
        dismissKey: 'running:managed-1:live',
        sessionId: 'managed-1',
        status: 'running',
        priority: 3,
        title: 'A task',
        subtitle: null,
        activityAtMs: null,
        expiresAtMs: null,
        actions: { open: true, dismiss: true, quickReply: true },
        ...partial,
    };
}

const externalBase = {
    machineId: 'machine-a',
    sourceId: 'codex',
    sourceName: 'Codex',
    sourceColor: '#68a879',
    sessionId: 'native-1',
    runId: 'run-1',
    sequence: 1,
    updatedAtMs: 1_000,
    presentation: 'waiting' as const,
    title: 'External task',
};

describe('unifiedPetCompanionActivityModel', () => {
    it('maps external presentation kinds and drops ended/archived sessions', () => {
        expect(mapExternalPresentationToTrayStatus('started')).toBe('running');
        expect(mapExternalPresentationToTrayStatus('resumed')).toBe('running');
        expect(mapExternalPresentationToTrayStatus('waiting')).toBe('waiting');
        expect(mapExternalPresentationToTrayStatus('unconfirmed')).toBe('waiting');
        expect(mapExternalPresentationToTrayStatus('completed')).toBe('review');
        expect(mapExternalPresentationToTrayStatus('failed')).toBe('failed');
        expect(mapExternalPresentationToTrayStatus('cancelled')).toBe('failed');
        expect(mapExternalPresentationToTrayStatus('tracking-ended')).toBeNull();

        const waiting = buildExternalPetTrayItem({
            ...externalBase,
            unread: true,
        });
        expect(waiting).toMatchObject({
            sessionId: 'native-1',
            status: 'waiting',
            origin: 'external',
            sourceId: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68a879',
            unread: true,
            waiting: true,
            actions: { open: true, dismiss: true, quickReply: false },
        });
        expect(buildExternalPetTrayItem({ ...externalBase, archived: true })).toBeNull();
        expect(buildExternalPetTrayItem({ ...externalBase, presentation: 'tracking-ended' })).toBeNull();
        expect(buildExternalPetTrayItems([
            externalBase,
            { ...externalBase, sessionId: 'native-2', sourceColor: '#123456', presentation: 'completed' as const },
        ]).map((item) => item.status)).toEqual(['waiting', 'review']);
    });

    it('validates source colors and rejects malformed values', () => {
        expect(normalizePetSourceColor('#A1B2C3')).toBe('#A1B2C3');
        expect(normalizePetSourceColor('red')).toBeNull();
        expect(normalizePetSourceColor('#12345')).toBeNull();
        expect(normalizePetSourceColor(null)).toBeNull();
    });

    it('deduplicates hook and client reports for the same source adapter session and run, preferring managed execution', () => {
        const external = buildExternalPetTrayItem({
            ...externalBase,
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
        })!;
        const managed = managedItem({
            sessionId: 'managed-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [external],
        });
        expect(model.trayItems).toHaveLength(1);
        expect(model.trayItems[0]).toMatchObject({
            origin: 'managed',
            sessionId: 'managed-1',
            mergedExternalReadTargets: [{
                sourceId: 'work-codex',
                sessionId: 'native-1',
                runId: 'run-1',
            }],
        });
        expect(model.state).toBe('running');
    });

    it('does not deduplicate items that only share a source adapter when native session or run differs', () => {
        const managed = managedItem({
            sessionId: 'managed-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const differentSession = buildExternalPetTrayItem({
            ...externalBase,
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-2',
            runId: 'run-1',
        })!;
        const differentRun = buildExternalPetTrayItem({
            ...externalBase,
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-2',
        })!;
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [differentSession, differentRun],
        });
        expect(model.trayItems).toHaveLength(3);
        expect(model.trayItems.find((item) => item.origin === 'managed')?.mergedExternalReadTargets).toBeUndefined();
    });

    it('does not merge different sessions by title, and keeps different runs separate', () => {
        const a = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-a', runId: 'run-1', title: 'Same title' })!;
        const b = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-b', runId: 'run-1', title: 'Same title' })!;
        const c = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-a', runId: 'run-2', title: 'Same title' })!;
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [a, b, c],
        });
        expect(model.trayItems).toHaveLength(3);
        expect(new Set(model.trayItems.map((item) => item.runId))).toEqual(new Set(['run-1', 'run-2']));
    });

    it('keeps managed and external items from different machines separate while preserving source colors and filters', () => {
        const machineA = buildExternalPetTrayItem({ ...externalBase, machineId: 'machine-a', sourceColor: '#112233' })!;
        const machineB = buildExternalPetTrayItem({ ...externalBase, machineId: 'machine-b', sourceColor: '#445566' })!;
        const managed = managedItem({ origin: 'managed', sessionId: 'managed-1' });
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [machineA, machineB],
            dismissedTrayItemKeys: [managed.dismissKey],
            fallbackSessionId: 'fallback',
        });
        expect(model.trayItems).toHaveLength(2);
        expect(model.trayItems.map((item) => item.sourceColor).sort()).toEqual(['#112233', '#445566']);
        expect(model.trayItems.every((item) => item.origin === 'external')).toBe(true);
        expect(mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [],
            dismissedTrayItemKeys: [managed.dismissKey],
            fallbackSessionId: 'fallback',
        })).toEqual({
            state: 'idle',
            reason: 'idle',
            sessionId: 'fallback',
            trayItems: [],
        });
    });

    it('deduplicates a real managed Codex projection against its hook capsule by provider identity', () => {
        const managedSessionItem = managedSession({
            id: 'managed-codex-1',
            metadata: {
                flavor: 'codex',
                machineId: 'machine-a',
                codexSessionId: 'native-1',
            } as never,
            thinking: true,
            thinkingAt: 2_000,
            latestTurnId: 'turn-canonical-1',
            sessionTurns: {
                v: 1,
                sessionId: 'managed-codex-1',
                latestTurnId: 'turn-canonical-1',
                updatedAt: 2_000,
                turns: [{
                    turnId: 'turn-canonical-1',
                    providerTurnId: 'run-1',
                    status: 'in_progress',
                    startedAt: 2_000,
                    updatedAt: 2_000,
                }],
            },
        } as never);
        const managedModel = buildPetCompanionActivityModel({
            sessions: [managedSessionItem],
            nowMs: 3_000,
            signalsBySessionId: {
                'managed-codex-1': {
                    hasFailure: false,
                    hasUnreadMessages: false,
                    latestThinkingActivityAtMs: 2_000,
                    latestMeaningfulActivityAtMs: 2_000,
                    pendingMessageCount: 0,
                },
            },
        });
        const external = buildExternalPetTrayItem({
            ...externalBase,
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
            presentation: 'waiting',
        })!;

        const merged = mergeUnifiedPetCompanionActivityModel({
            managedItems: managedModel.trayItems,
            externalItems: [external],
        });

        expect(merged.trayItems).toHaveLength(1);
        expect(merged.trayItems[0]).toMatchObject({
            origin: 'managed',
            sessionId: 'managed-codex-1',
            mergedExternalReadTargets: [{
                sourceId: 'work-codex',
                sessionId: 'native-1',
                runId: 'run-1',
            }],
        });
    });

    it('does not swallow different machines with the same native session and run, and keeps missing identities separate', () => {
        const managed = managedItem({
            sessionId: 'managed-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const otherMachine = buildExternalPetTrayItem({
            ...externalBase,
            machineId: 'machine-b',
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        })!;
        const otherMachineModel = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [otherMachine],
        });
        expect(otherMachineModel.trayItems).toHaveLength(2);
        expect(otherMachineModel.trayItems.find((item) => item.origin === 'managed')?.mergedExternalReadTargets).toBeUndefined();

        const missingRun = buildExternalPetTrayItem({
            ...externalBase,
            machineId: 'machine-a',
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: '',
        })!;
        const missingSource = { ...buildExternalPetTrayItem({
            ...externalBase,
            machineId: 'machine-a',
            sourceId: '',
            sourceAdapter: null,
            sessionId: 'native-1',
            runId: 'run-1',
        })! };
        const missingMachine = buildExternalPetTrayItem({
            ...externalBase,
            machineId: '',
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        })!;
        const missingIdentityModel = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [missingRun, missingSource, missingMachine],
        });
        expect(missingIdentityModel.trayItems).toHaveLength(4);
        expect(missingIdentityModel.trayItems.filter((item) => item.origin === 'external')).toHaveLength(3);
        expect(missingIdentityModel.trayItems.find((item) => item.origin === 'managed')?.mergedExternalReadTargets).toBeUndefined();
    });

    it('prefers a valid pinned external session among same-priority external items and keeps idle selection without faking activity', () => {
        const pinned = buildExternalPetTrayItem({
            ...externalBase,
            sessionId: 'native-pinned',
            runId: 'run-pinned-1',
            presentation: 'completed',
            updatedAtMs: 1_000,
        })!;
        const newer = buildExternalPetTrayItem({
            ...externalBase,
            sessionId: 'native-newer',
            runId: 'run-newer',
            presentation: 'completed',
            updatedAtMs: 5_000,
        })!;
        const availableExternalSessions = [
            { sourceId: 'codex', sessionId: 'native-pinned' },
            { sourceId: 'codex', sessionId: 'native-newer' },
        ];
        const unpinned = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [pinned, newer],
        });
        expect(unpinned.sessionId).toBe('native-newer');
        const withPin = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [pinned, newer],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'native-pinned' },
            availableExternalSessions,
        });
        expect(withPin.sessionId).toBe('native-pinned');
        expect(withPin.trayItems.map((item) => item.sessionId)).toEqual(['native-pinned', 'native-newer']);
        expect(withPin.state).toBe('review');

        // A pinned identity known in non-archived history but with no live capsule is selected
        // while the projection stays truthfully idle and never fabricates a tray item.
        const idlePinned = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'native-pinned' },
            availableExternalSessions,
            fallbackSessionId: 'managed-fallback',
        });
        expect(idlePinned).toEqual({
            state: 'idle',
            reason: 'idle',
            sessionId: 'native-pinned',
            trayItems: [],
        });

        // The pin follows the source/session identity across run updates.
        const updatedRun = buildExternalPetTrayItem({
            ...externalBase,
            sessionId: 'native-pinned',
            runId: 'run-pinned-2',
            presentation: 'waiting',
            updatedAtMs: 6_000,
        })!;
        const updatedRunModel = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [newer, updatedRun],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'native-pinned' },
            availableExternalSessions: [{ sourceId: 'codex', sessionId: 'native-pinned' }],
        });
        expect(updatedRunModel.sessionId).toBe('native-pinned');
        expect(updatedRunModel.state).toBe('waiting');
    });

    it('ignores missing or expired external pins and never lets an external pin override managed/local chat safety', () => {
        const stalePin = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'archived-or-expired' },
            availableExternalSessions: [{ sourceId: 'codex', sessionId: 'another-session' }],
            fallbackSessionId: 'managed-fallback',
        });
        expect(stalePin).toEqual({
            state: 'idle',
            reason: 'idle',
            sessionId: 'managed-fallback',
            trayItems: [],
        });

        // Same-identity managed execution remains authoritative and carries the shadowed read target.
        const managed = managedItem({
            sessionId: 'managed-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'native-pinned',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const pinnedExternal = buildExternalPetTrayItem({
            ...externalBase,
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            sessionId: 'native-pinned',
            runId: 'run-1',
            presentation: 'waiting',
            title: 'Hook title',
        })!;
        const safe = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [pinnedExternal],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'native-pinned' },
            availableExternalSessions: [{ sourceId: 'codex', sessionId: 'native-pinned' }],
        });
        expect(safe.trayItems).toHaveLength(1);
        expect(safe.trayItems[0]).toMatchObject({
            origin: 'managed',
            sessionId: 'managed-1',
            mergedExternalReadTargets: [{ sourceId: 'codex', sessionId: 'native-pinned', runId: 'run-1' }],
        });
        expect(safe.sessionId).toBe('managed-1');

        // A same-priority managed/local item is not displaced by a pinned external item.
        const managedReview = managedItem({
            sessionId: 'managed-review',
            origin: 'managed',
            status: 'review',
            priority: 2,
            activityAtMs: 9_000,
            actions: { open: true, dismiss: true, quickReply: true },
        });
        const externalReview = buildExternalPetTrayItem({
            ...externalBase,
            sessionId: 'native-other',
            runId: 'run-other',
            presentation: 'completed',
            updatedAtMs: 1_000,
        })!;
        const pinnedOther = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managedReview],
            externalItems: [externalReview],
            pinnedExternalSession: { sourceId: 'codex', sessionId: 'native-other' },
            availableExternalSessions: [{ sourceId: 'codex', sessionId: 'native-other' }],
        });
        expect(pinnedOther.sessionId).toBe('managed-review');
        expect(pinnedOther.trayItems.map((item) => item.origin)).toEqual(['managed', 'external']);
    });

    it('deduplicates the same machine/session/run exactly once per window while separate windows compute the same model', () => {
        const managed = managedItem({
            sessionId: 'managed-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const external = buildExternalPetTrayItem({
            ...externalBase,
            machineId: 'machine-a',
            sourceId: 'work-codex',
            sourceAdapter: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
            presentation: 'waiting',
        })!;
        const firstWindow = mergeUnifiedPetCompanionActivityModel({ managedItems: [managed], externalItems: [external] });
        const secondWindow = mergeUnifiedPetCompanionActivityModel({ managedItems: [managed], externalItems: [external] });
        expect(firstWindow.trayItems).toHaveLength(1);
        expect(secondWindow.trayItems).toHaveLength(1);
        expect(firstWindow.trayItems[0]).toMatchObject({
            origin: 'managed',
            mergedExternalReadTargets: [{ sourceId: 'work-codex', sessionId: 'native-1', runId: 'run-1' }],
        });
        expect(secondWindow.trayItems[0]).toEqual(firstWindow.trayItems[0]);
    });
});
