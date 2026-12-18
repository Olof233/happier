import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const routerNavigate = vi.hoisted(() => vi.fn());
const rpcMock = vi.hoisted(() => vi.fn());
const association = vi.hoisted(() => ({
    current: {
        localDesktop: true,
        rpcMachineId: 'desktop-local',
        rpcServerId: 'desktop-local',
        itemMachineId: 'desktop-local',
        associatedMachineId: null as string | null,
        scopeKey: 'scope',
    },
}));

vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    DESKTOP_LOCAL_SCOPE_MACHINE_ID: 'desktop-local',
    DESKTOP_LOCAL_SCOPE_SERVER_ID: 'desktop-local',
    isDesktopLocalSourcePetTarget: () => true,
    callDesktopLocalSourcePetRpc: rpcMock,
}));
vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => true,
    invokeTauri: async () => null,
    listenTauriEvent: async () => () => undefined,
}));
vi.mock('@/components/pets/external/desktopLocalSourcePetAssociation', () => ({
    useDesktopLocalSourcePetAssociation: () => association.current,
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate: routerNavigate } }).module;
});

import { LOCAL_CHAT_RPC_METHODS } from '@happier-dev/protocol';
import {
    confirmDesktopLocalChatOpenRequest,
    getPendingDesktopLocalChatOpenRequest,
    resetDesktopLocalChatNavigationForTests,
} from './desktopLocalChatNavigation';
import {
    desktopLocalChatActions,
    getDesktopLocalChatSession,
    resetDesktopLocalChatOwnerForTests,
} from './desktopLocalChatStore';
import { useOpenLocalChatTrayItem } from './useOpenLocalChatTrayItem';

const session = (overrides: Record<string, unknown> = {}) => ({
    id: 'lchat_1',
    title: 'Local session',
    titleSource: 'user',
    provider: 'codex',
    cwd: '/synthetic/work',
    createdAtMs: 1,
    updatedAtMs: 10,
    status: 'idle',
    unread: true,
    runSeq: 2,
    nativeSessionId: 'codex-thread-1',
    lastRun: {
        provider: 'codex',
        nativeSessionId: 'codex-thread-1',
        runId: 'codex-turn-2',
        sequence: 2,
        state: 'completed',
        startedAtMs: 5,
        updatedAtMs: 10,
    },
    messages: [],
    pendingPermissions: [],
    ...overrides,
});

function trayItem(overrides: Record<string, unknown> = {}) {
    return {
        id: 'local:lchat_1',
        dismissKey: 'local:lchat_1',
        sessionId: 'lchat_1',
        status: 'review' as const,
        priority: 2,
        title: 'Codex',
        subtitle: null,
        activityAtMs: 10,
        expiresAtMs: null,
        actions: { open: true, dismiss: true, quickReply: false },
        origin: 'local' as const,
        machineId: 'desktop-local',
        sourceId: 'codex',
        sourceAdapter: 'codex',
        sourceName: 'Codex',
        nativeSessionId: 'codex-thread-1',
        runId: 'codex-turn-2',
        runSequence: 2,
        unread: true,
        ...overrides,
    };
}

function Probe(props: Readonly<{ onReady: (open: ReturnType<typeof useOpenLocalChatTrayItem>) => void }>): null {
    const open = useOpenLocalChatTrayItem();
    props.onReady(open);
    return null;
}

describe('useOpenLocalChatTrayItem', () => {
    beforeEach(() => {
        resetDesktopLocalChatOwnerForTests();
        resetDesktopLocalChatNavigationForTests();
        routerNavigate.mockReset();
        rpcMock.mockReset();
        association.current = {
            ...association.current,
            itemMachineId: 'desktop-local',
            associatedMachineId: null,
        };
    });

    afterEach(() => {
        standardCleanup();
        resetDesktopLocalChatNavigationForTests();
        resetDesktopLocalChatOwnerForTests();
    });

    it('opens with the tray item run round and acknowledges the exact presented round', async () => {
        const current = session();
        let markReadPayload: unknown = null;
        rpcMock.mockImplementation(async (method: string, payload: unknown) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [current],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                markReadPayload = payload;
                return { ok: true, session: { ...current, unread: false, updatedAtMs: 11 } };
            }
            throw new Error(`unexpected ${method}`);
        });
        routerNavigate.mockImplementation(() => {
            const pending = getPendingDesktopLocalChatOpenRequest();
            if (pending) expect(confirmDesktopLocalChatOpenRequest(pending.requestId)).toBe(true);
        });
        await desktopLocalChatActions.refresh();
        let open: ReturnType<typeof useOpenLocalChatTrayItem> | null = null;
        const screen = await renderScreen(<Probe onReady={(value) => { open = value; }} />);
        try {
            const result = await open!(trayItem());
            expect(result).toEqual({ ok: true, result: { opened: 'session' } });
            expect(routerNavigate).toHaveBeenCalledWith('/');
            expect(markReadPayload).toEqual({ sessionId: 'lchat_1', expectedRunSequence: 2 });
            expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it('rejects a stale tray item without marking a newer round read and keeps unread on read failure', async () => {
        const current = session();
        rpcMock.mockImplementation(async (method: string) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [current],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                return { ok: false, errorCode: 'stale_read', error: 'stale' };
            }
            throw new Error(`unexpected ${method}`);
        });
        routerNavigate.mockImplementation(() => {
            const pending = getPendingDesktopLocalChatOpenRequest();
            if (pending) confirmDesktopLocalChatOpenRequest(pending.requestId);
        });
        await desktopLocalChatActions.refresh();
        let open: ReturnType<typeof useOpenLocalChatTrayItem> | null = null;
        const screen = await renderScreen(<Probe onReady={(value) => { open = value; }} />);
        try {
            const stale = await open!(trayItem({ runSequence: 1, runId: 'codex-turn-1' }));
            expect(stale).toMatchObject({ ok: false, errorCode: 'stale_target' });
            expect(routerNavigate).not.toHaveBeenCalled();
            expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(true);

            const missingRound = await open!(trayItem({ runSequence: undefined }));
            expect(missingRound).toMatchObject({ ok: false, errorCode: 'stale_target' });
            expect(routerNavigate).not.toHaveBeenCalled();
            expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(true);

            const failedRead = await open!(trayItem());
            expect(failedRead).toMatchObject({ ok: false, errorCode: 'read_failed' });
            expect(getDesktopLocalChatSession('lchat_1')?.unread).toBe(true);
        } finally {
            await screen.unmount();
        }
    });
});
