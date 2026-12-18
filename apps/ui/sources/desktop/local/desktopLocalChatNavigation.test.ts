import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    DESKTOP_LOCAL_SCOPE_MACHINE_ID: 'desktop-local',
    DESKTOP_LOCAL_SCOPE_SERVER_ID: 'desktop-local',
    isDesktopLocalSourcePetTarget: () => true,
    callDesktopLocalSourcePetRpc: rpcMock,
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => true,
    listenTauriEvent: async () => () => undefined,
    invokeTauri: async () => null,
}));

import { LOCAL_CHAT_RPC_METHODS } from '@happier-dev/protocol';
import {
    desktopLocalChatActions,
    getDesktopLocalChatSession,
    markDesktopLocalChatRead,
    resetDesktopLocalChatOwnerForTests,
} from './desktopLocalChatStore';
import {
    confirmDesktopLocalChatOpenRequest,
    getPendingDesktopLocalChatOpenRequest,
    openDesktopLocalChatSession,
    resetDesktopLocalChatNavigationForTests,
} from './desktopLocalChatNavigation';

function session(overrides: Record<string, unknown> = {}) {
    return {
        id: 'lchat_1',
        title: 'Local session',
        titleSource: 'user',
        provider: 'codex',
        cwd: '/synthetic/work',
        createdAtMs: 1,
        updatedAtMs: 1,
        status: 'idle',
        unread: true,
        runSeq: 1,
        lastRun: {
            provider: 'codex',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            sequence: 1,
            state: 'completed',
            startedAtMs: 1,
            updatedAtMs: 1,
        },
        nativeSessionId: 'codex-thread-1',
        messages: [],
        pendingPermissions: [],
        ...overrides,
    };
}

describe('desktop local chat owner store and navigation', () => {
    beforeEach(() => {
        resetDesktopLocalChatOwnerForTests();
        resetDesktopLocalChatNavigationForTests();
        rpcMock.mockReset();
    });

    afterEach(() => {
        resetDesktopLocalChatNavigationForTests();
        resetDesktopLocalChatOwnerForTests();
    });

    it('loads the shared snapshot and only acknowledges read after confirmed navigation', async () => {
        rpcMock.mockImplementation(async (method: string) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [session()],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                return { ok: true, session: session({ unread: false, updatedAtMs: 2 }) };
            }
            throw new Error(`unexpected ${method}`);
        });
        await desktopLocalChatActions.refresh();
        expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(true);

        const router = { navigate: vi.fn() };
        await expect(openDesktopLocalChatSession('missing', router)).resolves.toBe(false);
        expect(router.navigate).not.toHaveBeenCalled();

        const opening = openDesktopLocalChatSession('lchat_1', router);
        const pending = getPendingDesktopLocalChatOpenRequest();
        expect(pending?.sessionId).toBe('lchat_1');
        expect(router.navigate).toHaveBeenCalledWith('/');
        expect(confirmDesktopLocalChatOpenRequest(pending!.requestId)).toBe(true);
        await expect(opening).resolves.toBe(true);

        // Unconfirmed/superseded navigation never becomes a successful open.
        const first = openDesktopLocalChatSession('lchat_1', router);
        const firstPending = getPendingDesktopLocalChatOpenRequest();
        const second = openDesktopLocalChatSession('lchat_1', router);
        await expect(first).resolves.toBe(false);
        expect(getPendingDesktopLocalChatOpenRequest()?.requestId).not.toBe(firstPending?.requestId);
        expect(confirmDesktopLocalChatOpenRequest(firstPending!.requestId)).toBe(false);
        const secondPending = getPendingDesktopLocalChatOpenRequest();
        expect(confirmDesktopLocalChatOpenRequest(secondPending!.requestId)).toBe(true);
        await expect(second).resolves.toBe(true);

        await expect(markDesktopLocalChatRead('lchat_1', 1)).resolves.toBe(true);
        expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(false);
    });

    it('rejects a stale confirmation when the session advances to a newer run before navigation settles', async () => {
        const first = session({ unread: true, runSeq: 1 });
        const second = session({
            unread: true,
            runSeq: 2,
            lastRun: {
                provider: 'codex',
                nativeSessionId: 'codex-thread-1',
                runId: 'codex-turn-2',
                sequence: 2,
                state: 'completed',
                startedAtMs: 3,
                updatedAtMs: 4,
            },
        });
        rpcMock.mockImplementation(async (method: string) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [first],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                return { ok: false, errorCode: 'stale_read', error: 'stale' };
            }
            throw new Error(`unexpected ${method}`);
        });
        await desktopLocalChatActions.refresh();
        const router = { navigate: vi.fn() };
        const opening = openDesktopLocalChatSession('lchat_1', router, { expectedRunSequence: 1 });
        const pending = getPendingDesktopLocalChatOpenRequest();
        expect(pending?.expectedRunSequence).toBe(1);

        rpcMock.mockResolvedValueOnce({
            ok: true,
            v: 1,
            generatedAtMs: 2,
            sessions: [second],
            providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
        });
        await desktopLocalChatActions.refresh();
        expect(confirmDesktopLocalChatOpenRequest(pending!.requestId)).toBe(false);
        await expect(opening).resolves.toBe(false);
        await expect(markDesktopLocalChatRead('lchat_1', 1)).resolves.toBe(false);
        expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(true);
    });

    it('does not open a session when router navigation throws', async () => {
        rpcMock.mockResolvedValueOnce({
            ok: true,
            v: 1,
            generatedAtMs: 1,
            sessions: [session()],
            providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
        });
        await desktopLocalChatActions.refresh();
        const router = { navigate: vi.fn(() => { throw new Error('navigation failed'); }) };
        await expect(openDesktopLocalChatSession('lchat_1', router)).resolves.toBe(false);
        expect(getPendingDesktopLocalChatOpenRequest()).toBeNull();
    });
});
