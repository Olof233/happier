import { describe, expect, it, vi } from 'vitest';

import type { LocalChatSessionV1 } from '@happier-dev/protocol';
import {
    mergeUnifiedPetCompanionActivityModel,
} from '@/components/pets/activity';
import { buildLocalChatTrayItems } from './useLocalChatActivityItems';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

function localSession(overrides: Partial<LocalChatSessionV1> = {}): LocalChatSessionV1 {
    return {
        id: 'lchat_1',
        title: 'Prompt generated private title',
        titleSource: 'prompt',
        provider: 'codex',
        cwd: '/synthetic/private/path',
        createdAtMs: 1,
        updatedAtMs: 50,
        status: 'idle',
        unread: true,
        runSeq: 1,
        nativeSessionId: 'codex-thread-1',
        lastRun: {
            provider: 'codex',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            sequence: 1,
            state: 'completed',
            startedAtMs: 10,
            updatedAtMs: 50,
        },
        messages: [
            { id: 'u1', role: 'user', text: 'secret prompt body', createdAtMs: 10, state: 'complete', seq: 1, deliveryState: 'accepted' },
            { id: 'a1', role: 'assistant', text: 'secret assistant body', createdAtMs: 50, state: 'complete', seq: 2 },
        ],
        pendingPermissions: [],
        ...overrides,
    };
}

describe('local chat activity model', () => {
    it('maps local sessions to privacy-safe tray items with full machine/source/native/run identity', () => {
        const [item] = buildLocalChatTrayItems([localSession()], 'desktop-local');
        expect(item).toMatchObject({
            sessionId: 'lchat_1',
            status: 'review',
            origin: 'local',
            machineId: 'desktop-local',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            unread: true,
            subtitle: null,
            actions: { open: true, dismiss: true, quickReply: false },
        });
        expect(item?.title).toBe('desktopLocalChat.providerCodex');
        expect(JSON.stringify(item)).not.toContain('private');
        expect(JSON.stringify(item)).not.toContain('secret');
    });

    it('shows an explicitly chosen user title and maps waiting/failed states', () => {
        const items = buildLocalChatTrayItems([
            localSession({
                id: 'lchat_named',
                title: 'Explicit title',
                titleSource: 'user',
                status: 'waiting_permission',
                unread: true,
                pendingPermissions: [{ id: 'perm-1', toolName: 'Bash', summary: 'secret', createdAtMs: 20 }],
                lastRun: {
                    provider: 'codex',
                    nativeSessionId: 'codex-thread-1',
                    runId: 'codex-turn-2',
                    sequence: 2,
                    state: 'waiting_permission',
                    startedAtMs: 20,
                    updatedAtMs: 20,
                },
            }),
            localSession({
                id: 'lchat_failed',
                status: 'error',
                errorCode: 'backend_error',
                lastRun: {
                    provider: 'codex',
                    nativeSessionId: 'codex-thread-2',
                    runId: 'codex-turn-3',
                    sequence: 3,
                    state: 'failed',
                    startedAtMs: 20,
                    updatedAtMs: 60,
                },
            }),
        ], 'desktop-local');
        expect(items.map((item) => item.status)).toEqual(['waiting', 'failed']);
        expect(items[0]).toMatchObject({ title: 'Explicit title', waiting: true });
    });

    it('clears failed capsules once read or manually dismissed for error and interrupted sessions', () => {
        for (const status of ['error', 'interrupted'] as const) {
            const unreadFailed = buildLocalChatTrayItems([
                localSession({
                    status,
                    errorCode: status,
                    unread: true,
                    lastRun: {
                        provider: 'codex',
                        nativeSessionId: 'codex-thread-1',
                        runId: `run-${status}`,
                        sequence: 3,
                        state: 'failed',
                        startedAtMs: 20,
                        updatedAtMs: 60,
                    },
                }),
            ], 'desktop-local');
            expect(unreadFailed).toHaveLength(1);
            expect(unreadFailed[0]?.status).toBe('failed');

            // Opening/reading the exact run removes the failed capsule.
            const read = buildLocalChatTrayItems([
                localSession({
                    status,
                    errorCode: status,
                    unread: false,
                    lastRun: {
                        provider: 'codex',
                        nativeSessionId: 'codex-thread-1',
                        runId: `run-${status}`,
                        sequence: 3,
                        state: 'failed',
                        startedAtMs: 20,
                        updatedAtMs: 60,
                    },
                }),
            ], 'desktop-local');
            expect(read).toHaveLength(0);

            // Manual dismiss hides the failed capsule for the same identity/round.
            const dismissed = mergeUnifiedPetCompanionActivityModel({
                managedItems: unreadFailed,
                externalItems: [],
                dismissedTrayItemKeys: [unreadFailed[0]!.dismissKey],
            });
            expect(dismissed.trayItems).toHaveLength(0);

            // A newer run round produces a new identity and is not permanently hidden.
            const newer = buildLocalChatTrayItems([
                localSession({
                    status,
                    errorCode: status,
                    unread: true,
                    runSeq: 4,
                    lastRun: {
                        provider: 'codex',
                        nativeSessionId: 'codex-thread-1',
                        runId: `run-${status}-next`,
                        sequence: 4,
                        state: 'failed',
                        startedAtMs: 70,
                        updatedAtMs: 70,
                    },
                }),
            ], 'desktop-local');
            expect(newer).toHaveLength(1);
            expect(unreadFailed[0]!.dismissKey).not.toBe(newer[0]!.dismissKey);
        }
    });

    it('deduplicates against same-identity external hook items, carries read targets, and never merges by title or unknown identity', () => {
        const local = buildLocalChatTrayItems([localSession()], 'desktop-local');
        const externalSame = {
            id: 'external-same',
            dismissKey: 'external-same',
            sessionId: 'codex-thread-1',
            status: 'review' as const,
            priority: 2,
            title: 'Hook title',
            subtitle: null,
            activityAtMs: 50,
            expiresAtMs: null,
            actions: { open: true, dismiss: true, quickReply: false },
            origin: 'external' as const,
            machineId: 'desktop-local',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
        };
        const merged = mergeUnifiedPetCompanionActivityModel({
            managedItems: local,
            externalItems: [externalSame],
        });
        expect(merged.trayItems).toHaveLength(1);
        expect(merged.trayItems[0]).toMatchObject({
            origin: 'local',
            sessionId: 'lchat_1',
            mergedExternalReadTargets: [{
                sourceId: 'codex',
                sessionId: 'codex-thread-1',
                runId: 'codex-turn-1',
            }],
        });

        const differentRun = mergeUnifiedPetCompanionActivityModel({
            managedItems: local,
            externalItems: [{ ...externalSame, id: 'external-2', dismissKey: 'external-2', runId: 'codex-turn-2' }],
        });
        expect(differentRun.trayItems).toHaveLength(2);

        const unknownRunLocal = buildLocalChatTrayItems([localSession({
            status: 'running',
            lastRun: {
                provider: 'codex',
                nativeSessionId: 'codex-thread-1',
                sequence: 4,
                state: 'running',
                startedAtMs: 20,
                updatedAtMs: 20,
            },
            runSeq: 4,
        })], 'desktop-local');
        const sameTitleExternal = { ...externalSame, title: unknownRunLocal[0]?.title ?? '', runId: 'other-run' };
        const unknownMerged = mergeUnifiedPetCompanionActivityModel({
            managedItems: unknownRunLocal,
            externalItems: [sameTitleExternal],
        });
        expect(unknownMerged.trayItems).toHaveLength(2);
    });
});
