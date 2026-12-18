import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import * as profiles from '@/sync/domains/server/serverProfiles';
import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';

const machineRpcMock = vi.hoisted(() => vi.fn());
const localRpcMock = vi.hoisted(() => vi.fn());
const sendTauriLocalNotification = vi.hoisted(() => vi.fn(async (_params: { title: string; body: string; data?: Record<string, unknown> }) => true));
const nativeRuntime = vi.hoisted(() => ({ isTauri: true }));
const authState = vi.hoisted(() => ({
    current: null as null | {
        isAuthenticated: boolean;
        credentials?: { token: string; secret: string } | null;
    },
}));
const accountScopeState = vi.hoisted(() => ({ current: { serverId: '', accountId: 'account-1' } }));
const inspectionState = vi.hoisted(() => ({
    current: {
        status: 'resolved',
        facts: {
            auth: {
                credentialState: 'valid',
                validatedAccountId: 'account-1',
                accountId: 'account-1',
                accountLabel: null,
                machineId: 'machine-1',
            },
            server: {
                serverUrl: 'https://stack.example.test',
                publicServerUrl: null,
                localServerUrl: null,
                comparableKey: null,
            },
            service: { installed: true, running: true, autostart: 'at-login', targetMode: 'default-following' },
            runtimeConvergence: {
                controlReachable: true,
                serviceOwnsRunningDaemon: true,
                machineIdMatches: true,
                cliVersionMatches: true,
            },
        },
        serviceRows: [{
            relayUrl: 'https://stack.example.test',
            state: 'connected',
            appManaged: true,
            serving: 'default-following',
            actions: ['restart', 'stop'],
        }],
    },
}));

const initialState = storage.getState();

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
        },
    });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const labels: Record<string, string> = {
        'notifications.activity.defaultSessionTitle': 'Session',
        'notifications.activity.readyFallbackBody': 'Turn finished. Open the session to continue.',
        'notifications.activity.externalSourceCompleted': 'Task completed.',
        'notifications.activity.externalSourceFailed': 'Task failed.',
        'notifications.activity.externalSourceCancelled': 'Task cancelled.',
        'notifications.activity.externalSourceWaiting': 'Waiting for approval or action.',
        'notifications.activity.externalSourceUnconfirmed': 'Status needs confirmation.',
    };
    return createTextModuleMock({ translate: (key) => labels[key] ?? key });
});
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => {
        const snapshot = profiles.getActiveServerSnapshot();
        return { serverId: snapshot.serverId, serverUrl: snapshot.serverUrl, generation: snapshot.generation ?? 1 };
    },
}));
vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => nativeRuntime.isTauri,
    invokeTauri: async () => false,
    listenTauriEvent: async () => () => undefined,
}));
vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    isDesktopLocalSourcePetTarget: () => nativeRuntime.isTauri,
    callDesktopLocalSourcePetRpc: localRpcMock,
    DESKTOP_LOCAL_SCOPE_MACHINE_ID: 'desktop-local',
    DESKTOP_LOCAL_SCOPE_SERVER_ID: 'desktop-local',
}));
vi.mock('@/activity/notifications/channels/sendTauriLocalNotification', () => ({
    sendTauriLocalNotification,
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: vi.fn() } }).module;
});
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    const serverProfiles = await import('@/sync/domains/server/serverProfiles');
    return {
        ...actual,
        useAllMachines: () => [{ id: 'machine-1', active: true }],
        useActiveServerAccountScope: () => ({
            serverId: serverProfiles.getActiveServerSnapshot().serverId,
            accountId: accountScopeState.current.accountId,
        }),
    };
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcMock,
}));
vi.mock('@/setup/useDesktopLocalInspection', () => ({
    useDesktopLocalInspection: () => ({ inspection: inspectionState.current, refresh: () => undefined }),
}));

vi.mock('@/auth/context/AuthContext', () => ({
    useOptionalAuth: () => authState.current,
    getCurrentAuth: () => authState.current,
}));

import { ActivityLocalNotificationRuntime } from './ActivityLocalNotificationRuntime';
import { ExternalSourcesNotificationRuntime, shouldPreferManagedExternalNotice } from './ExternalSourcesNotificationRuntime';
import { notifyActivityAgentRequest, notifyActivityReady, resetActivityLocalNotificationRuntimeForTests } from './activityLocalNotificationBus';
import { rememberManagedNotificationDelivered, resetActivityNotificationDeliveryDedupForTests } from './activityNotificationDedup';

function notice(partial: Record<string, unknown> = {}) {
    return {
        key: '["codex","native-external","run-external","completed"]',
        sourceId: 'codex',
        sourceAdapter: 'codex',
        sessionId: 'native-external',
        sessionKey: 'codex\0native-external',
        runId: 'run-external',
        kind: 'completed' as const,
        sequence: 2,
        sourceName: 'Codex',
        ...partial,
    };
}

function managedSessionFixture(input: {
    id: string;
    machineId: string;
    nativeSessionId: string;
    providerTurnId: string;
}) {
    return {
        id: input.id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 2_000,
        active: true,
        activeAt: 2_000,
        metadata: {
            path: '/repo',
            flavor: 'codex',
            machineId: input.machineId,
            codexSessionId: input.nativeSessionId,
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 2_000,
        presence: 'online',
        latestTurnId: input.providerTurnId,
        sessionTurns: {
            v: 1,
            sessionId: input.id,
            latestTurnId: input.providerTurnId,
            updatedAt: 2_000,
            turns: [{
                turnId: input.providerTurnId,
                providerTurnId: input.providerTurnId,
                status: 'completed',
                startedAt: 2_000,
                updatedAt: 2_000,
            }],
        },
    } as unknown as Session;
}

describe('ExternalSourcesNotificationRuntime', () => {
    beforeEach(() => {
        machineRpcMock.mockReset();
        localRpcMock.mockReset();
        sendTauriLocalNotification.mockClear();
        nativeRuntime.isTauri = true;
        authState.current = { isAuthenticated: true };
        accountScopeState.current = { serverId: '', accountId: 'account-1' };
        resetActivityLocalNotificationRuntimeForTests();
        resetActivityNotificationDeliveryDedupForTests();
        storage.setState(initialState, true);
        const profile = profiles.upsertServerProfile({ serverUrl: 'https://stack.example.test', name: 'Test' });
        profiles.setActiveServerId(profile.id, { scope: 'device' });
        accountScopeState.current = { serverId: profile.id, accountId: 'account-1' };
        storage.setState({
            profileScope: { serverId: profile.id, accountId: 'account-1' },
            settings: { ...settingsDefaults },
            localSettings: { ...localSettingsDefaults, desktopLocalNotificationsEnabled: true },
            isDataReady: true,
            sessions: {},
            sessionListRenderables: {},
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await act(async () => {
            storage.setState(initialState, true);
        });
        resetActivityLocalNotificationRuntimeForTests();
        resetActivityNotificationDeliveryDedupForTests();
        authState.current = null;
        machineRpcMock.mockReset();
        localRpcMock.mockReset();
        sendTauriLocalNotification.mockClear();
        nativeRuntime.isTauri = true;
    });

    it('consumes desktop-local notices once, skips the managed task identity, and survives polling failure/replay', async () => {
        const managedSession = {
            id: 'managed-codex-1',
            seq: 1,
            createdAt: 1_000,
            updatedAt: 2_000,
            active: true,
            activeAt: 2_000,
            metadata: {
                path: '/repo',
                flavor: 'codex',
                machineId: 'machine-1',
                codexSessionId: 'native-managed',
            },
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: true,
            thinkingAt: 2_000,
            presence: 'online',
            latestTurnId: 'turn-managed',
            sessionTurns: {
                v: 1,
                sessionId: 'managed-codex-1',
                latestTurnId: 'turn-managed',
                updatedAt: 2_000,
                turns: [{
                    turnId: 'turn-managed',
                    providerTurnId: 'run-managed',
                    status: 'in_progress',
                    startedAt: 2_000,
                    updatedAt: 2_000,
                }],
            },
        } as unknown as Session;
        const renderable = buildSessionListRenderableFromSession(managedSession);
        storage.setState((state) => ({
            ...state,
            sessionListRenderables: { [renderable.id]: renderable },
        }));
        const managedNotice = notice({
            key: '["codex","native-managed","run-managed","completed"]',
            sessionId: 'native-managed',
            sessionKey: 'codex\0native-managed',
            runId: 'run-managed',
        });
        expect(shouldPreferManagedExternalNotice({
            ...managedNotice,
            machineId: 'machine-1',
            desktopLocal: true,
        })).toBe(true);
        expect(shouldPreferManagedExternalNotice({
            ...managedNotice,
            machineId: 'desktop-local',
            desktopLocal: true,
        })).toBe(false);
        expect(shouldPreferManagedExternalNotice({
            ...managedNotice,
            machineId: 'machine-2',
            desktopLocal: true,
        })).toBe(false);
        expect(shouldPreferManagedExternalNotice({
            ...notice(),
            machineId: 'machine-1',
            desktopLocal: true,
        })).toBe(false);

        const externalNotice = notice();
        const pollResponses: Array<() => Promise<unknown>> = [
            () => Promise.resolve({ ok: true, v: 1, notices: [managedNotice, externalNotice] }),
            () => Promise.resolve({ ok: true, v: 1, notices: [externalNotice] }),
            () => Promise.reject(new Error('temporary rpc failure')),
            () => Promise.resolve({ ok: true, v: 1, notices: [notice({
                key: '["codex","native-new","run-new","waiting",3]',
                sessionId: 'native-new',
                sessionKey: 'codex\0native-new',
                runId: 'run-new',
                kind: 'waiting',
                sequence: 3,
            })] }),
        ];
        localRpcMock.mockImplementation(() => {
            const next = pollResponses.shift();
            return next ? next() : Promise.resolve({ ok: true, v: 1, notices: [] });
        });

        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);

        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES, {});
            expect(machineRpcMock).not.toHaveBeenCalled();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'Codex',
                body: 'Task completed.',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sourceId: 'codex',
                        sourceAdapter: 'codex',
                        sessionId: 'native-external',
                        runId: 'run-external',
                        kind: 'completed',
                        machineId: 'machine-1',
                        serverId: 'desktop-local',
                        desktopLocal: true,
                    }),
                }),
            }));
            expect(sendTauriLocalNotification.mock.calls[0]?.[0]?.data).not.toHaveProperty('serverUrl');
            expect(sendTauriLocalNotification.mock.calls[0]?.[0]?.data).not.toHaveProperty('accountId');

            await act(async () => { intervals[0]?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);

            await act(async () => { intervals[0]?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);

            await act(async () => { intervals[0]?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification.mock.calls[1]?.[0]).toMatchObject({
                body: 'Waiting for approval or action.',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sessionId: 'native-new',
                        runId: 'run-new',
                        kind: 'waiting',
                        desktopLocal: true,
                    }),
                }),
            });
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
        }
    });

    it('keeps local desktop notifications off until the dedicated local desktop switch is enabled', async () => {
        storage.getState().applyLocalSettings({ desktopLocalNotificationsEnabled: false });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [notice()] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('discards queued notices without delivery while device notifications are disabled and never replays old titles after re-enable', async () => {
        storage.getState().applyLocalSettings({ desktopLocalNotificationsEnabled: false });
        const oldNotice = notice({ key: 'old-device-disabled', sessionId: 'old-session', runId: 'old-run', title: 'OLD_TITLE' });
        const freshNotice = notice({ key: 'fresh-device-enabled', sessionId: 'fresh-session', runId: 'fresh-run', title: 'FRESH_TITLE' });
        localRpcMock
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [oldNotice] })
            .mockResolvedValue({ ok: true, v: 1, notices: [freshNotice] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES, {});
            expect(machineRpcMock).not.toHaveBeenCalled();
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();

            await act(async () => {
                storage.getState().applyLocalSettings({ desktopLocalNotificationsEnabled: true });
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'FRESH_TITLE',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({ key: 'fresh-device-enabled' }),
                }),
            }));
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('OLD_TITLE');
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('old-device-disabled');
        } finally {
            await screen.unmount();
        }
    });

    it('discards queued notices after logout but still delivers new local events while signed out', async () => {
        authState.current = { isAuthenticated: true };
        const oldNotice = notice({ key: 'old-logout', sessionId: 'old-logout-session', runId: 'old-logout-run', title: 'LOGOUT_OLD_TITLE' });
        const freshNotice = notice({ key: 'fresh-offline', sessionId: 'fresh-offline-session', runId: 'fresh-offline-run', kind: 'waiting', title: 'OFFLINE_FRESH_TITLE' });
        localRpcMock
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [] })
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [oldNotice] })
            .mockResolvedValue({ ok: true, v: 1, notices: [freshNotice] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();
            authState.current = { isAuthenticated: false };
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();
            expect(intervals.length).toBeGreaterThan(0);

            await act(async () => { intervals.at(-1)?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'OFFLINE_FRESH_TITLE',
                body: 'Codex · Waiting for approval or action.',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        machineId: 'desktop-local',
                        kind: 'waiting',
                    }),
                }),
            }));
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('LOGOUT_OLD_TITLE');
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
        }
    });

    it('merges a local chat session notice only for this exact machine or its associated machine identity', async () => {
        const { desktopLocalChatActions, resetDesktopLocalChatOwnerForTests } = await import('@/desktop/local/desktopLocalChatStore');
        resetDesktopLocalChatOwnerForTests();
        const localSession = {
            id: 'lchat_local_1',
            title: 'Local title',
            titleSource: 'prompt',
            provider: 'codex',
            cwd: '/synthetic/work',
            createdAtMs: 1,
            updatedAtMs: 20,
            status: 'idle',
            unread: true,
            runSeq: 2,
            nativeSessionId: 'codex-thread-local',
            lastRun: {
                provider: 'codex',
                nativeSessionId: 'codex-thread-local',
                runId: 'codex-turn-local',
                sequence: 2,
                state: 'completed',
                startedAtMs: 1,
                updatedAtMs: 20,
            },
            messages: [],
            pendingPermissions: [],
        };
        localRpcMock.mockResolvedValueOnce({
            ok: true,
            v: 1,
            generatedAtMs: 21,
            sessions: [localSession],
            providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
        });
        await desktopLocalChatActions.refresh();
        try {
            const matching = {
                ...notice({
                    sessionId: 'codex-thread-local',
                    sessionKey: 'lchat_local_1',
                    runId: 'codex-turn-local',
                }),
                machineId: 'desktop-local',
                desktopLocal: true,
            };
            expect(shouldPreferManagedExternalNotice(matching)).toBe(true);
            expect(shouldPreferManagedExternalNotice({ ...matching, machineId: 'machine-2' })).toBe(false);
            expect(shouldPreferManagedExternalNotice(
                { ...matching, machineId: 'machine-1' },
                undefined,
                { localMachineId: 'machine-1' },
            )).toBe(true);
            expect(shouldPreferManagedExternalNotice(
                { ...matching, machineId: 'machine-2' },
                undefined,
                { localMachineId: 'machine-1' },
            )).toBe(false);
            expect(shouldPreferManagedExternalNotice({
                ...matching,
                runId: 'codex-turn-other',
            })).toBe(false);
        } finally {
            resetDesktopLocalChatOwnerForTests();
        }
    });

    it('delivers a local chat notice with its run round once around an already delivered same-run Hook notice', async () => {
        const hookNotice = notice({
            key: '["codex","codex-thread-1","codex-turn-1","completed"]',
            sessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
        });
        const localNotice = notice({
            key: '["codex","codex-thread-1","codex-turn-1","completed"]',
            sessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            localChatSessionId: 'lchat_1',
            localChatRunSequence: 1,
        });
        localRpcMock
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [hookNotice] })
            .mockResolvedValue({ ok: true, v: 1, notices: [localNotice] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            await act(async () => { intervals[0]?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('localChatRunSequence');
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('private');
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
        }
    });

    it('delivers a local chat notice with its run round once before a matching later Hook notice', async () => {
        const localNotice = notice({
            key: '["codex","codex-thread-1","codex-turn-1","completed"]',
            sessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            localChatSessionId: 'lchat_1',
            localChatRunSequence: 2,
        });
        const hookNotice = notice({
            key: '["codex","codex-thread-1","codex-turn-1","completed"]',
            sessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
        });
        localRpcMock
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [localNotice] })
            .mockResolvedValue({ ok: true, v: 1, notices: [hookNotice] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        localChatSessionId: 'lchat_1',
                        localChatRunSequence: 2,
                    }),
                }),
            }));
            await act(async () => { intervals[0]?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
        }
    });

    it('delivers waiting and completed local reminders for a never-signed-in user without faking authentication', async () => {
        authState.current = { isAuthenticated: false };
        const completed = notice();
        const waiting = notice({
            key: '["codex","native-offline-wait","run-offline-wait","waiting",1]',
            sessionId: 'native-offline-wait',
            sessionKey: 'codex\0native-offline-wait',
            runId: 'run-offline-wait',
            kind: 'waiting',
            sequence: 1,
        });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [completed, waiting] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                body: 'Task completed.',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        machineId: 'desktop-local',
                        kind: 'completed',
                    }),
                }),
            }));
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                body: 'Waiting for approval or action.',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        machineId: 'desktop-local',
                        kind: 'waiting',
                    }),
                }),
            }));
        } finally {
            await screen.unmount();
        }
    });

    it('does not merge unauthenticated local notices with a managed account session even without auth context', async () => {
        authState.current = null;
        const managed = managedSessionFixture({
            id: 'managed-unauthenticated',
            machineId: 'machine-1',
            nativeSessionId: 'native-unauthenticated',
            providerTurnId: 'run-unauthenticated',
        });
        storage.setState((state) => ({
            ...state,
            sessions: { [managed.id]: managed },
            sessionListRenderables: { [managed.id]: buildSessionListRenderableFromSession(managed) },
        }));
        const externalNotice = notice({
            key: '["codex","native-unauthenticated","run-unauthenticated","completed"]',
            sessionId: 'native-unauthenticated',
            sessionKey: 'codex\0native-unauthenticated',
            runId: 'run-unauthenticated',
        });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [externalNotice] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        machineId: 'desktop-local',
                        sessionId: 'native-unauthenticated',
                    }),
                }),
            }));
        } finally {
            await screen.unmount();
        }
    });

    it('rejects late account-A responses and drains old-scope queued notices during an A to B switch', async () => {
        authState.current = { isAuthenticated: true };
        let releaseAccountAPoll: ((value: unknown) => void) | null = null;
        const oldAccountANotice = notice({
            key: ['["codex","account-a-late","run-a-late","completed"]'].join(''),
            sessionId: 'account-a-late',
            sessionKey: 'codex\0account-a-late',
            runId: 'run-a-late',
            title: 'ACCOUNT_A_LATE_TITLE',
        });
        const oldQueued = notice({
            key: ['["codex","account-a-queued","run-a-queued","completed"]'].join(''),
            sessionId: 'account-a-queued',
            sessionKey: 'codex\0account-a-queued',
            runId: 'run-a-queued',
            title: 'ACCOUNT_A_QUEUED_TITLE',
        });
        const freshB = notice({
            key: ['["codex","account-b-fresh","run-b-fresh","completed"]'].join(''),
            sessionId: 'account-b-fresh',
            sessionKey: 'codex\0account-b-fresh',
            runId: 'run-b-fresh',
            title: 'ACCOUNT_B_FRESH_TITLE',
        });
        localRpcMock
            .mockImplementationOnce(() => new Promise((resolve) => { releaseAccountAPoll = resolve; }))
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [oldQueued] })
            .mockResolvedValue({ ok: true, v: 1, notices: [freshB] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const originalInspection = inspectionState.current;
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(1);

            accountScopeState.current = {
                serverId: accountScopeState.current.serverId,
                accountId: 'account-2',
            };
            inspectionState.current = {
                ...inspectionState.current,
                facts: {
                    ...inspectionState.current.facts,
                    auth: {
                        ...inspectionState.current.facts.auth,
                        validatedAccountId: 'account-2',
                        accountId: 'account-2',
                        machineId: 'machine-2',
                    },
                },
            };
            authState.current = { isAuthenticated: true };
            storage.setState((state) => ({
                ...state,
                profileScope: { serverId: accountScopeState.current.serverId, accountId: 'account-2' },
            }));
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();

            await act(async () => {
                releaseAccountAPoll?.({ ok: true, v: 1, notices: [oldAccountANotice] });
                await Promise.resolve();
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('ACCOUNT_A_LATE_TITLE');
            expect(JSON.stringify(sendTauriLocalNotification.mock.calls)).not.toContain('ACCOUNT_A_QUEUED_TITLE');

            await act(async () => { intervals.at(-1)?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'ACCOUNT_B_FRESH_TITLE',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        machineId: 'machine-2',
                    }),
                }),
            }));
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
            inspectionState.current = originalInspection;
            accountScopeState.current = { serverId: accountScopeState.current.serverId, accountId: 'account-1' };
        }
    });

    it('does not read credentials tokens and keeps in-flight delivery across same-account token refreshes', async () => {
        let tokenReads = 0;
        const credentials = { secret: 'synthetic-secret' } as { token: string; secret: string };
        Object.defineProperty(credentials, 'token', {
            enumerable: true,
            get() {
                tokenReads += 1;
                throw new Error('notification runtime must not read account credentials');
            },
        });
        authState.current = { isAuthenticated: true, credentials };
        let releasePoll: ((value: unknown) => void) | null = null;
        localRpcMock.mockImplementationOnce(() => new Promise((resolve) => {
            releasePoll = resolve;
        }));
        const delivered = notice({
            key: '["codex","same-account-refresh","run-same-account-refresh","completed"]',
            sessionId: 'same-account-refresh',
            sessionKey: 'codex\0same-account-refresh',
            runId: 'run-same-account-refresh',
            title: 'SAME_ACCOUNT_REFRESH_TITLE',
        });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(1);

            const refreshedCredentials = { secret: 'synthetic-secret-2' } as { token: string; secret: string };
            Object.defineProperty(refreshedCredentials, 'token', {
                enumerable: true,
                get() {
                    tokenReads += 1;
                    throw new Error('notification runtime must not read refreshed credentials');
                },
            });
            authState.current = { isAuthenticated: true, credentials: refreshedCredentials };
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(1);

            await act(async () => {
                releasePoll?.({ ok: true, v: 1, notices: [delivered] });
                await Promise.resolve();
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'SAME_ACCOUNT_REFRESH_TITLE',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sessionId: 'same-account-refresh',
                        machineId: 'machine-1',
                    }),
                }),
            }));
            expect(tokenReads).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps delivering same-account notices while machine association arrives late and refreshes', async () => {
        const originalInspection = inspectionState.current;
        inspectionState.current = { ...originalInspection, status: 'pending' };
        let releaseFirstPoll: ((value: unknown) => void) | null = null;
        const firstNotice = notice({
            key: '["codex","same-account-machine-late","run-machine-late","completed"]',
            sessionId: 'same-account-machine-late',
            sessionKey: 'codex\0same-account-machine-late',
            runId: 'run-machine-late',
            title: 'MACHINE_LATE_TITLE',
        });
        const refreshedNotice = notice({
            key: '["codex","same-account-machine-refresh","run-machine-refresh","completed"]',
            sessionId: 'same-account-machine-refresh',
            sessionKey: 'codex\0same-account-machine-refresh',
            runId: 'run-machine-refresh',
            title: 'MACHINE_REFRESH_TITLE',
        });
        localRpcMock
            .mockImplementationOnce(() => new Promise((resolve) => { releaseFirstPoll = resolve; }))
            .mockResolvedValue({ ok: true, v: 1, notices: [refreshedNotice] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();

            inspectionState.current = {
                ...originalInspection,
                facts: {
                    ...originalInspection.facts,
                    auth: {
                        ...originalInspection.facts.auth,
                        validatedAccountId: 'account-1',
                        accountId: 'account-1',
                        machineId: 'machine-1',
                    },
                },
            };
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            expect(localRpcMock).toHaveBeenCalledTimes(1);

            await act(async () => {
                releaseFirstPoll?.({ ok: true, v: 1, notices: [firstNotice] });
                await Promise.resolve();
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
                title: 'MACHINE_LATE_TITLE',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sessionId: 'same-account-machine-late',
                        machineId: 'machine-1',
                    }),
                }),
            }));

            inspectionState.current = {
                ...originalInspection,
                facts: {
                    ...originalInspection.facts,
                    auth: {
                        ...originalInspection.facts.auth,
                        validatedAccountId: 'account-1',
                        accountId: 'account-1',
                        machineId: 'machine-refreshed',
                    },
                },
            };
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            await act(async () => { intervals.at(-1)?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification).toHaveBeenLastCalledWith(expect.objectContaining({
                title: 'MACHINE_REFRESH_TITLE',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sessionId: 'same-account-machine-refresh',
                        machineId: 'machine-refreshed',
                    }),
                }),
            }));
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
            inspectionState.current = originalInspection;
        }
    });

    it('clears cross-account observed and managed dedup state on A to B while delivering B notices', async () => {
        const sharedNotice = notice({
            key: '["codex","shared-account-session","shared-account-run","completed"]',
            sessionId: 'shared-account-session',
            sessionKey: 'codex\0shared-account-session',
            runId: 'shared-account-run',
            title: 'SHARED_ACCOUNT_TITLE_A',
        });
        const oldQueued = notice({
            key: '["codex","account-a-queued","run-a-queued","completed"]',
            sessionId: 'account-a-queued',
            sessionKey: 'codex\0account-a-queued',
            runId: 'run-a-queued',
            title: 'OLD_QUEUED_ACCOUNT_A',
        });
        const freshB = notice({
            ...sharedNotice,
            title: 'SHARED_ACCOUNT_TITLE_B',
        });
        localRpcMock
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [sharedNotice] })
            .mockResolvedValueOnce({ ok: true, v: 1, notices: [oldQueued] })
            .mockResolvedValue({ ok: true, v: 1, notices: [freshB] });
        const intervals: Array<() => void> = [];
        const realSetInterval = globalThis.setInterval;
        const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
            if (delay === 2000 && typeof callback === 'function') {
                intervals.push(() => callback(...(args as [])));
                return 1 as unknown as ReturnType<typeof setInterval>;
            }
            return realSetInterval(callback, delay, ...args);
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((() => undefined) as typeof clearInterval);
        const originalInspection = inspectionState.current;
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'SHARED_ACCOUNT_TITLE_A' }));
            rememberManagedNotificationDelivered({
                machineId: 'machine-1',
                sourceAdapter: 'codex',
                sessionId: 'shared-account-session',
                runId: 'shared-account-run',
            }, 'terminal');

            accountScopeState.current = {
                serverId: accountScopeState.current.serverId,
                accountId: 'account-2',
            };
            inspectionState.current = {
                ...originalInspection,
                facts: {
                    ...originalInspection.facts,
                    auth: {
                        ...originalInspection.facts.auth,
                        validatedAccountId: 'account-2',
                        accountId: 'account-2',
                        machineId: 'machine-1',
                    },
                },
            };
            storage.setState((state) => ({
                ...state,
                profileScope: { serverId: accountScopeState.current.serverId, accountId: 'account-2' },
            }));
            await act(async () => {
                await screen.update(
                    <>
                        <ActivityLocalNotificationRuntime />
                        <ExternalSourcesNotificationRuntime />
                    </>,
                );
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);

            await act(async () => { intervals.at(-1)?.(); await Promise.resolve(); });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification).toHaveBeenLastCalledWith(expect.objectContaining({
                title: 'SHARED_ACCOUNT_TITLE_B',
                data: expect.objectContaining({
                    externalSourceNotice: expect.objectContaining({
                        sessionId: 'shared-account-session',
                        runId: 'shared-account-run',
                        machineId: 'machine-1',
                    }),
                }),
            }));
        } finally {
            await screen.unmount();
            intervalSpy.mockRestore();
            clearSpy.mockRestore();
            inspectionState.current = originalInspection;
            accountScopeState.current = { serverId: accountScopeState.current.serverId, accountId: 'account-1' };
        }
    });

    it('suppresses a managed ready notification when the matching Hook notice was delivered earlier', async () => {
        const managed = managedSessionFixture({
            id: 'managed-hook-first',
            machineId: 'machine-1',
            nativeSessionId: 'native-hook-first',
            providerTurnId: 'run-hook-first',
        });
        const externalNotice = notice({
            key: '["codex","native-hook-first","run-hook-first","completed"]',
            sessionId: 'native-hook-first',
            sessionKey: 'codex\0native-hook-first',
            runId: 'run-hook-first',
        });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [externalNotice] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification.mock.calls[0]?.[0]?.title).toBe('Codex');

            storage.setState((state) => ({
                ...state,
                sessions: { [managed.id]: managed },
                sessionListRenderables: { [managed.id]: buildSessionListRenderableFromSession(managed) },
            }));
            await act(async () => {
                notifyActivityReady(managed.id, [], 4);
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('suppresses a late Hook notice when managed notification was delivered before a refresh dropped the session', async () => {
        const managed = managedSessionFixture({
            id: 'managed-notify-first',
            machineId: 'machine-1',
            nativeSessionId: 'native-notify-first',
            providerTurnId: 'run-notify-first',
        });
        storage.setState((state) => ({
            ...state,
            sessions: { [managed.id]: managed },
            sessionListRenderables: { [managed.id]: buildSessionListRenderableFromSession(managed) },
        }));
        let releasePoll: ((value: unknown) => void) | null = null;
        localRpcMock.mockImplementationOnce(() => new Promise((resolve) => {
            releasePoll = resolve;
        }));
        const externalNotice = notice({
            key: '["codex","native-notify-first","run-notify-first","completed"]',
            sessionId: 'native-notify-first',
            sessionKey: 'codex\0native-notify-first',
            runId: 'run-notify-first',
        });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            await act(async () => {
                notifyActivityReady(managed.id, [], 5);
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);

            // A refresh removes the transient session row before TAKE_NOTICES returns.
            storage.setState((state) => ({ ...state, sessions: {}, sessionListRenderables: {} }));
            await act(async () => {
                releasePoll?.({ ok: true, v: 1, notices: [externalNotice] });
                await Promise.resolve();
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('suppresses a managed permission request when the matching Hook waiting notice was delivered earlier', async () => {
        const managed = managedSessionFixture({
            id: 'managed-wait-first',
            machineId: 'machine-1',
            nativeSessionId: 'native-wait-first',
            providerTurnId: 'run-wait-first',
        });
        const externalNotice = notice({
            key: '["codex","native-wait-first","run-wait-first","waiting",2]',
            sessionId: 'native-wait-first',
            sessionKey: 'codex\0native-wait-first',
            runId: 'run-wait-first',
            kind: 'waiting',
            sequence: 2,
        });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [externalNotice] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            expect(sendTauriLocalNotification.mock.calls[0]?.[0]?.body).toContain('Waiting');
            storage.setState((state) => ({
                ...state,
                sessions: { [managed.id]: managed },
                sessionListRenderables: { [managed.id]: buildSessionListRenderableFromSession(managed) },
            }));
            await act(async () => {
                notifyActivityAgentRequest({
                    sessionId: managed.id,
                    requestId: 'permission-hook-first',
                    requestKind: 'permission',
                    toolName: 'bash',
                    toolArgs: { command: 'echo synthetic' },
                });
            });
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('does not deduplicate unknown or mismatched machine identities', async () => {
        const managed = managedSessionFixture({
            id: 'managed-other-machine',
            machineId: 'machine-other',
            nativeSessionId: 'native-other-machine',
            providerTurnId: 'run-other-machine',
        });
        storage.setState((state) => ({
            ...state,
            sessions: { [managed.id]: managed },
            sessionListRenderables: { [managed.id]: buildSessionListRenderableFromSession(managed) },
        }));
        const externalNotice = notice({
            key: '["codex","native-other-machine","run-other-machine","completed"]',
            sessionId: 'native-other-machine',
            sessionKey: 'codex\0native-other-machine',
            runId: 'run-other-machine',
        });
        localRpcMock.mockResolvedValue({ ok: true, v: 1, notices: [externalNotice] });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(1);
            await act(async () => {
                notifyActivityReady(managed.id, [], 6);
            });
            await flushHookEffects();
            // Managed task on another machine is unrelated; both notifications may be delivered.
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
        }
    });

    it('uses an explicitly supplied title only when the notice includes one and keeps source labels in the body', async () => {
        localRpcMock.mockResolvedValueOnce({
            ok: true,
            v: 1,
            notices: [
                notice({
                    key: '["codex","native-titled","run-titled","completed"]',
                    sessionId: 'native-titled',
                    sessionKey: 'codex\0native-titled',
                    runId: 'run-titled',
                    title: 'Synthetic task title',
                }),
                notice({
                    key: '["codex","native-untitled","run-untitled","failed"]',
                    sessionId: 'native-untitled',
                    sessionKey: 'codex\0native-untitled',
                    runId: 'run-untitled',
                    kind: 'failed',
                }),
            ],
        });
        const screen = await renderScreen(
            <>
                <ActivityLocalNotificationRuntime />
                <ExternalSourcesNotificationRuntime />
            </>,
        );
        try {
            await flushHookEffects();
            expect(sendTauriLocalNotification).toHaveBeenCalledTimes(2);
            expect(sendTauriLocalNotification.mock.calls[0]?.[0]).toMatchObject({
                title: 'Synthetic task title',
                body: 'Codex · Task completed.',
            });
            expect(sendTauriLocalNotification.mock.calls[1]?.[0]).toMatchObject({
                title: 'Codex',
                body: 'Task failed.',
            });
        } finally {
            await screen.unmount();
        }
    });

    it('never lets web or mobile clients drain the device-local outbox', async () => {
        nativeRuntime.isTauri = false;
        const screen = await renderScreen(<ExternalSourcesNotificationRuntime />);
        try {
            await flushHookEffects();
            expect(localRpcMock).not.toHaveBeenCalled();
            expect(machineRpcMock).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });
});
