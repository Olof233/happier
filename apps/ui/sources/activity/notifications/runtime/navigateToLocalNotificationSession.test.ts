import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol';
import { AppState } from 'react-native';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createDeferred, createOkFetchResponse, createServerFetchWithReachabilityProbe, getServerFetchUrl } from '@/dev/testkit';
import * as profiles from '@/sync/domains/server/serverProfiles';
import { resetServerReachabilitySupervisors, setServerReachabilityNetworkAllowed } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { navigateToLocalNotificationSession } from './navigateToLocalNotificationSession';

const boundary = vi.hoisted(() => ({
    secrets: new Map<string, string>(),
    navigate: vi.fn(),
    push: vi.fn(),
    alert: vi.fn(),
    machineRpc: vi.fn(),
    localRpc: vi.fn(),
    localDesktop: false,
}));

// OS storage, presentation and network are boundaries; notification parsing,
// profile selection, credential admission and session navigation remain real.
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => boundary.secrets.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { boundary.secrets.set(key, value); },
    deleteItemAsync: async (key: string) => { boundary.secrets.delete(key); },
}));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        AppState: { currentState: 'active' },
        Alert: { alert: boundary.alert },
    });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate: boundary.navigate, push: boundary.push } }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: boundary.machineRpc,
}));
vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    isDesktopLocalSourcePetTarget: () => boundary.localDesktop,
    callDesktopLocalSourcePetRpc: boundary.localRpc,
}));
vi.mock('socket.io-client', () => ({ io: () => ({
    connected: false,
    on: () => {}, off: () => {}, connect: () => {}, disconnect: () => {}, emit: () => {},
    emitWithAck: async () => ({ ok: true }), timeout: () => ({ emitWithAck: async () => ({ ok: true }) }),
}) }));

const targetUrl = 'https://local-notification-target.example.test';
const otherUrl = 'https://local-notification-other.example.test';
let targetId: string;
let otherId: string;

function token(accountId: string): string {
    return `e30.${btoa(JSON.stringify({ sub: accountId }))}.signature`;
}

function notificationData() {
    return { sessionId: 'session', serverId: targetId, serverUrl: targetUrl, accountId: 'original-account' };
}

beforeEach(async () => {
    expect(AppState.currentState).toBe('active');
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_NATIVE_SECURE_STORE_DEV_FALLBACK', 'false');
    boundary.secrets.clear();
    boundary.navigate.mockClear(); boundary.push.mockClear(); boundary.alert.mockClear(); boundary.machineRpc.mockReset();
    boundary.localRpc.mockReset(); boundary.localDesktop = false;
    setServerReachabilityNetworkAllowed(true);
    const target = profiles.upsertServerProfile({ serverUrl: targetUrl, name: 'Notification Home' });
    targetId = target.id;
    profiles.setActiveServerId(targetId, { scope: 'device' });
    expect(await TokenStorage.setCredentials({ token: token('original-account') })).toBe(true);
    const other = profiles.upsertServerProfile({ serverUrl: otherUrl, name: 'Current Home' });
    otherId = other.id;
    profiles.setActiveServerId(otherId, { scope: 'device' });
    expect(await TokenStorage.setCredentials({ token: token('other-account') })).toBe(true);
    vi.stubGlobal('fetch', vi.fn(createServerFetchWithReachabilityProbe(async input => {
        const url = getServerFetchUrl(input);
        if (url.pathname === '/v1/account/profile') return createOkFetchResponse(AccountProfileSchema.parse({
            id: url.origin === targetUrl ? 'original-account' : 'other-account',
        }));
        if (url.pathname === '/v1/artifacts') return createOkFetchResponse([]);
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    })));
});

afterEach(async () => {
    await resetServerReachabilitySupervisors();
    vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

describe('local notification session navigation', () => {
    it('keeps the newer click as the final destination while an older Home switch finishes', async () => {
        const profileReadStarted = createDeferred<void>();
        const releaseProfileRead = createDeferred<void>();
        const fetch = globalThis.fetch;
        let holdFirstProfileRead = true;
        vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => {
            const url = getServerFetchUrl(args[0]);
            if (holdFirstProfileRead && url.origin === targetUrl && url.pathname === '/v1/account/profile') {
                holdFirstProfileRead = false;
                profileReadStarted.resolve();
                await releaseProfileRead.promise;
            }
            return fetch(...args);
        }));

        const olderNavigation = navigateToLocalNotificationSession({ ...notificationData(), sessionId: 'session-a' }, () => false);
        await profileReadStarted.promise;
        try {
            expect(profiles.areServerProfileIdentifiersEquivalent(profiles.getActiveServerSnapshot().serverId, targetId)).toBe(true);
            await navigateToLocalNotificationSession({ ...notificationData(), sessionId: 'session-b' }, () => false);
            expect(boundary.navigate.mock.calls.map(([href]) => new URL(String(href), 'https://ui.example.test').pathname))
                .toEqual(['/session/session-b']);
        } finally {
            releaseProfileRead.resolve();
            await olderNavigation;
        }

        expect(boundary.navigate.mock.calls.map(([href]) => new URL(String(href), 'https://ui.example.test').pathname))
            .toEqual(['/session/session-b']);
    });

    it('opens the original saved Home and Account while another Home is active', async () => {
        await navigateToLocalNotificationSession(notificationData(), () => false);

        expect(boundary.navigate).toHaveBeenCalledTimes(1);
        const route = new URL(String(boundary.navigate.mock.calls[0]?.[0]), 'https://ui.example.test');
        expect(route.pathname).toBe('/session/session');
        expect(profiles.areServerProfileIdentifiersEquivalent(route.searchParams.get('serverId') ?? '', targetId)).toBe(true);
        expect(profiles.areServerProfileIdentifiersEquivalent(profiles.getActiveServerSnapshot().serverId, targetId)).toBe(true);
        expect(boundary.alert).not.toHaveBeenCalled();
    });

    it('refuses navigation after the original Home is rebound to another Account', async () => {
        profiles.setActiveServerId(targetId, { scope: 'device' });
        expect(await TokenStorage.setCredentials({ token: token('replacement-account') })).toBe(true);
        profiles.setActiveServerId(otherId, { scope: 'device' });

        await navigateToLocalNotificationSession(notificationData(), () => false);

        expect(boundary.navigate).not.toHaveBeenCalled();
        expect(boundary.push).not.toHaveBeenCalled();
        expect(boundary.alert).toHaveBeenCalledTimes(1);
    });

    it('does not navigate when its owner is disposed while Account admission is pending', async () => {
        let disposed = false;
        const navigation = navigateToLocalNotificationSession(notificationData(), () => disposed);
        disposed = true;
        await navigation;

        expect(boundary.navigate).not.toHaveBeenCalled();
        expect(boundary.push).not.toHaveBeenCalled();
        expect(boundary.alert).not.toHaveBeenCalled();
    });

    it('never launches a third-party application for external notification targets', async () => {
        const { EXTERNAL_SOURCES_RPC_METHODS } = await import('@happier-dev/protocol');
        profiles.setActiveServerId(targetId, { scope: 'device' });
        const externalData = {
            serverUrl: targetUrl,
            externalSourceNotice: {
                key: 'notice-key',
                machineId: 'machine-local',
                serverId: targetId,
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'native-external',
                sessionKey: 'codex\0native-external',
                runId: 'run-external',
                kind: 'completed',
                sequence: 2,
            },
        };
        await navigateToLocalNotificationSession(externalData, () => false);
        expect(boundary.machineRpc).not.toHaveBeenCalledWith(
            expect.objectContaining({ method: expect.anything() }),
        );
        expect(boundary.localRpc).not.toHaveBeenCalled();
        expect(boundary.navigate).not.toHaveBeenCalled();
        expect(boundary.push).not.toHaveBeenCalled();
    });

    it('opens a local chat notification only after the workspace confirms the exact session and then acknowledges read', async () => {
        const { EXTERNAL_SOURCES_RPC_METHODS, LOCAL_CHAT_RPC_METHODS } = await import('@happier-dev/protocol');
        const { desktopLocalChatActions, getDesktopLocalChatSession, resetDesktopLocalChatOwnerForTests } = await import('@/desktop/local/desktopLocalChatStore');
        const { confirmDesktopLocalChatOpenRequest, getPendingDesktopLocalChatOpenRequest, resetDesktopLocalChatNavigationForTests } = await import('@/desktop/local/desktopLocalChatNavigation');
        resetDesktopLocalChatOwnerForTests();
        resetDesktopLocalChatNavigationForTests();
        boundary.localDesktop = true;
        const localSession = {
            id: 'lchat_notice_1',
            title: 'Local notice session',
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
        };
        boundary.localRpc.mockImplementation(async (method: string, payload: any) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [localSession],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                return { ok: true, session: { ...localSession, unread: false, updatedAtMs: 2 } };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) {
                return { ok: true };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) return { ok: true, v: 1, generatedAtMs: 1, sessions: [], providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} } };
            return { ok: false, errorCode: 'invalid_request', error: `unexpected ${method} ${JSON.stringify(payload)}` };
        });
        await desktopLocalChatActions.refresh();
        const data = {
            externalSourceNotice: {
                key: 'notice-key',
                machineId: 'desktop-local',
                serverId: 'desktop-local',
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'codex-thread-1',
                sessionKey: 'lchat_notice_1',
                runId: 'codex-turn-1',
                kind: 'completed',
                sequence: 1,
                desktopLocal: true,
                localChatSessionId: 'lchat_notice_1',
                localChatRunSequence: 1,
            },
        };
        const opening = navigateToLocalNotificationSession(data, () => false);
        let pending = getPendingDesktopLocalChatOpenRequest();
        for (let attempt = 0; attempt < 20 && !pending; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            pending = getPendingDesktopLocalChatOpenRequest();
        }
        expect(pending?.sessionId).toBe('lchat_notice_1');
        expect(pending?.expectedRunSequence).toBe(1);
        expect(boundary.navigate).toHaveBeenCalledWith('/');
        expect(boundary.push).not.toHaveBeenCalledWith('/');
        // No read acknowledgement may happen before the exact session route is confirmed.
        expect(getDesktopLocalChatSession('lchat_notice_1')?.unread).toBe(true);
        expect(boundary.localRpc).not.toHaveBeenCalledWith(LOCAL_CHAT_RPC_METHODS.MARK_READ, { sessionId: 'lchat_notice_1', expectedRunSequence: 1 });
        expect(confirmDesktopLocalChatOpenRequest(pending!.requestId)).toBe(true);
        await opening;
        expect(getDesktopLocalChatSession('lchat_notice_1')?.unread).toBe(false);
        expect(boundary.localRpc).toHaveBeenCalledWith(LOCAL_CHAT_RPC_METHODS.MARK_READ, { sessionId: 'lchat_notice_1', expectedRunSequence: 1 });
        expect(boundary.localRpc).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, {
            sourceId: 'codex',
            sessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
        });
        resetDesktopLocalChatNavigationForTests();
        resetDesktopLocalChatOwnerForTests();
    });

    it('rejects a stale local chat notification round and leaves unread intact when read acknowledgement fails', async () => {
        const { EXTERNAL_SOURCES_RPC_METHODS, LOCAL_CHAT_RPC_METHODS } = await import('@happier-dev/protocol');
        const { desktopLocalChatActions, getDesktopLocalChatSession, resetDesktopLocalChatOwnerForTests } = await import('@/desktop/local/desktopLocalChatStore');
        const { confirmDesktopLocalChatOpenRequest, getPendingDesktopLocalChatOpenRequest, resetDesktopLocalChatNavigationForTests } = await import('@/desktop/local/desktopLocalChatNavigation');
        resetDesktopLocalChatOwnerForTests();
        resetDesktopLocalChatNavigationForTests();
        boundary.localDesktop = true;
        const localSession = {
            id: 'lchat_notice_1',
            title: 'Local notice session',
            titleSource: 'user',
            provider: 'codex',
            cwd: '/synthetic/work',
            createdAtMs: 1,
            updatedAtMs: 2,
            status: 'idle',
            unread: true,
            runSeq: 2,
            lastRun: {
                provider: 'codex',
                nativeSessionId: 'codex-thread-1',
                runId: 'codex-turn-2',
                sequence: 2,
                state: 'completed',
                startedAtMs: 1,
                updatedAtMs: 2,
            },
            nativeSessionId: 'codex-thread-1',
            messages: [],
            pendingPermissions: [],
        };
        let markReadAttempts = 0;
        boundary.localRpc.mockImplementation(async (method: string) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [localSession],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            if (method === LOCAL_CHAT_RPC_METHODS.MARK_READ) {
                markReadAttempts += 1;
                return { ok: false, errorCode: 'persistence_failed', error: 'not saved' };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            return { ok: false, errorCode: 'invalid_request', error: `unexpected ${method}` };
        });
        await desktopLocalChatActions.refresh();
        const staleData = {
            externalSourceNotice: {
                key: 'notice-key',
                machineId: 'desktop-local',
                serverId: 'desktop-local',
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'codex-thread-1',
                sessionKey: 'lchat_notice_1',
                runId: 'codex-turn-1',
                kind: 'completed',
                sequence: 1,
                desktopLocal: true,
                localChatSessionId: 'lchat_notice_1',
                localChatRunSequence: 1,
            },
        };
        await navigateToLocalNotificationSession(staleData, () => false);
        expect(boundary.push).not.toHaveBeenCalled();
        expect(markReadAttempts).toBe(0);
        expect(getDesktopLocalChatSession('lchat_notice_1')?.unread).toBe(true);

        // A payload without an explicit round identity must not adopt the current newer run.
        const missingSequenceData = {
            externalSourceNotice: {
                ...staleData.externalSourceNotice,
                runId: 'codex-turn-2',
                sequence: 2,
                localChatRunSequence: undefined,
            },
        };
        await navigateToLocalNotificationSession(missingSequenceData, () => false);
        expect(boundary.push).not.toHaveBeenCalled();
        expect(markReadAttempts).toBe(0);
        expect(getDesktopLocalChatSession('lchat_notice_1')?.unread).toBe(true);

        const currentData = {
            externalSourceNotice: {
                ...staleData.externalSourceNotice,
                runId: 'codex-turn-2',
                sequence: 2,
                localChatRunSequence: 2,
            },
        };
        const opening = navigateToLocalNotificationSession(currentData, () => false);
        let pending = getPendingDesktopLocalChatOpenRequest();
        for (let attempt = 0; attempt < 20 && !pending; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            pending = getPendingDesktopLocalChatOpenRequest();
        }
        expect(confirmDesktopLocalChatOpenRequest(pending!.requestId)).toBe(true);
        await opening;
        expect(markReadAttempts).toBe(1);
        expect(getDesktopLocalChatSession('lchat_notice_1')?.unread).toBe(true);
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, expect.anything());
        resetDesktopLocalChatNavigationForTests();
        resetDesktopLocalChatOwnerForTests();
    });

    it('does not navigate or acknowledge read when a local chat notification target was removed', async () => {
        const { EXTERNAL_SOURCES_RPC_METHODS, LOCAL_CHAT_RPC_METHODS } = await import('@happier-dev/protocol');
        const { desktopLocalChatActions, resetDesktopLocalChatOwnerForTests } = await import('@/desktop/local/desktopLocalChatStore');
        const { resetDesktopLocalChatNavigationForTests } = await import('@/desktop/local/desktopLocalChatNavigation');
        resetDesktopLocalChatOwnerForTests();
        resetDesktopLocalChatNavigationForTests();
        boundary.localDesktop = true;
        boundary.localRpc.mockImplementation(async (method: string) => {
            if (method === LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT) {
                return {
                    ok: true,
                    v: 1,
                    generatedAtMs: 1,
                    sessions: [],
                    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
                };
            }
            return { ok: false, errorCode: 'not_found', error: 'removed' };
        });
        await desktopLocalChatActions.refresh();
        await navigateToLocalNotificationSession({
            externalSourceNotice: {
                key: 'notice-removed',
                machineId: 'desktop-local',
                serverId: 'desktop-local',
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'codex-thread-removed',
                sessionKey: 'lchat_removed',
                runId: 'run-removed',
                kind: 'completed',
                sequence: 1,
                desktopLocal: true,
                localChatSessionId: 'lchat_removed',
                localChatRunSequence: 1,
            },
        }, () => false);
        expect(boundary.push).not.toHaveBeenCalled();
        expect(boundary.navigate).not.toHaveBeenCalled();
        expect(boundary.localRpc).not.toHaveBeenCalledWith(LOCAL_CHAT_RPC_METHODS.MARK_READ, expect.anything());
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, expect.anything());
        resetDesktopLocalChatNavigationForTests();
        resetDesktopLocalChatOwnerForTests();
    });

    it('locates a desktop-local external notification in local settings and acknowledges only the exact run', async () => {
        const { EXTERNAL_SOURCES_RPC_METHODS } = await import('@happier-dev/protocol');
        const {
            confirmDesktopExternalSourceFocus,
            getPendingDesktopExternalSourceFocus,
            resetDesktopExternalSourceFocusForTests,
        } = await import('@/desktop/externalSources/desktopExternalSourceFocus');
        resetDesktopExternalSourceFocusForTests();
        boundary.localDesktop = true;
        const makeSnapshot = (runId: string, unread = true) => ({
            ok: true,
            v: 1,
            generatedAtMs: 2,
            sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
            sessions: [{
                id: 'codex\0native-external',
                sourceId: 'codex',
                sourceName: 'Codex',
                sourceColor: '#68A879',
                sourceAdapter: 'codex',
                sessionId: 'native-external',
                runId,
                sequence: 2,
                kind: 'completed',
                presentation: 'completed',
                updatedAtMs: 2,
                title: 'Synthetic external session',
                unread,
                waiting: false,
            }],
            notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
            configurationIssues: [],
        });
        const externalData = {
            externalSourceNotice: {
                key: 'notice-key',
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'native-external',
                sessionKey: 'codex\0native-external',
                runId: 'run-external',
                kind: 'completed',
                sequence: 2,
                desktopLocal: true,
            },
        };
        boundary.localRpc.mockImplementation(async (method: string, payload: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return makeSnapshot('run-external');
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            return { ok: false, errorCode: 'invalid_request', error: `unexpected ${method} ${JSON.stringify(payload)}` };
        });
        const opening = navigateToLocalNotificationSession(externalData, () => false);
        let pending = getPendingDesktopExternalSourceFocus();
        for (let attempt = 0; attempt < 20 && !pending; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            pending = getPendingDesktopExternalSourceFocus();
        }
        expect(pending?.target).toEqual({
            sourceId: 'codex',
            sessionId: 'native-external',
            runId: 'run-external',
        });
        expect(boundary.push).toHaveBeenCalledWith('/settings/external-sources?section=sources');
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, expect.anything());
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, expect.anything());
        expect(confirmDesktopExternalSourceFocus(pending!.requestId)).toBe(true);
        await opening;
        expect(boundary.localRpc).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, {
            sourceId: 'codex',
            sessionId: 'native-external',
            runId: 'run-external',
        });
        expect(boundary.machineRpc).not.toHaveBeenCalled();

        boundary.localRpc.mockClear();
        boundary.push.mockClear();
        boundary.localRpc.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return makeSnapshot('run-newer');
            return { ok: false, errorCode: 'not_found', error: 'unexpected' };
        });
        await navigateToLocalNotificationSession(externalData, () => false);
        expect(boundary.push).not.toHaveBeenCalled();
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, expect.anything());
        expect(boundary.localRpc).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, expect.anything());

        boundary.localRpc.mockClear();
        boundary.push.mockClear();
        boundary.localDesktop = false;
        await navigateToLocalNotificationSession(externalData, () => false);
        expect(boundary.localRpc).not.toHaveBeenCalled();
        expect(boundary.machineRpc).not.toHaveBeenCalled();
        resetDesktopExternalSourceFocusForTests();
    });
});
