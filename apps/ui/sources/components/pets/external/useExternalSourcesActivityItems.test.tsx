import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createDeferred, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { EXTERNAL_SOURCES_RPC_METHODS, type ExternalSourcesSnapshotResponseV1 } from '@happier-dev/protocol';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const machinesState = vi.hoisted(() => ({
    current: [{ id: 'machine-1', active: true }],
}));
const activeServerState = vi.hoisted(() => ({
    current: { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 },
}));
const accountScopeState = vi.hoisted(() => ({
    current: { serverId: 'server-1', accountId: 'account-1' } as { serverId: string; accountId: string } | null,
}));
const desktopLocalState = vi.hoisted(() => ({ current: false }));
const localRpcMock = vi.hoisted(() => vi.fn());
const inspectionState = vi.hoisted(() => ({ current: { status: 'pending' } as any }));
const pinnedSessionState = vi.hoisted(() => ({
    current: null as null | { sourceId: string; sessionId: string },
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useAllMachines: () => machinesState.current,
    useActiveServerAccountScope: () => accountScopeState.current,
    useLocalSetting: (name: string) => (
        name === 'petsExternalSourcePinnedSession' ? pinnedSessionState.current : undefined
    ),
}));
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => activeServerState.current,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));
vi.mock('@/setup/useDesktopLocalInspection', () => ({
    useDesktopLocalInspection: () => ({ inspection: inspectionState.current, refresh: () => undefined }),
}));
vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    isDesktopLocalSourcePetTarget: () => desktopLocalState.current,
    callDesktopLocalSourcePetRpc: localRpcMock,
    DESKTOP_LOCAL_SCOPE_MACHINE_ID: 'desktop-local',
    DESKTOP_LOCAL_SCOPE_SERVER_ID: 'desktop-local',
}));

import { useExternalSourcesActivityItems } from './useExternalSourcesActivityItems';
import { useMergedPetCompanionActivityModel } from './useMergedPetCompanionActivityModel';
import { useMarkShadowedExternalSourcesRead, useOpenExternalSourceTrayItem } from './useOpenExternalSourceTrayItem';

function snapshotWithSession(partial: Partial<ExternalSourcesSnapshotResponseV1 & { ok: true }> = {}) {
    return {
        ok: true as const,
        v: 1 as const,
        generatedAtMs: 1_000,
        sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
        sessions: [{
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
            title: 'Fix the parser',
            unread: true,
            waiting: false,
        }],
        notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
        configurationIssues: [],
        ...partial,
    };
}

describe('useExternalSourcesActivityItems', () => {
    afterEach(() => {
        standardCleanup();
        machineRpcWithServerScopeMock.mockReset();
        localRpcMock.mockReset();
        desktopLocalState.current = false;
        pinnedSessionState.current = null;
        inspectionState.current = { status: 'pending' };
        machinesState.current = [{ id: 'machine-1', active: true }];
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 };
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-1' };
    });

    it('never falls back to a first active account machine on non-desktop clients', async () => {
        const hook = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(localRpcMock).not.toHaveBeenCalled();
        expect(hook.getCurrent().items).toEqual([]);
        await hook.unmount();
    });

    it('uses the desktop-local sidecar for snapshot, open and read without any account machine target', async () => {
        desktopLocalState.current = true;
        machinesState.current = [];
        activeServerState.current = { serverId: '', serverUrl: '', generation: 1 };
        accountScopeState.current = null;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return snapshotWithSession();
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION) return { ok: true, opened: 'application' };
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const activity = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, {});
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        const item = activity.getCurrent().items[0]!;
        expect(item).toMatchObject({
            origin: 'external',
            sessionId: 'native-1',
            machineId: 'desktop-local',
        });

        localRpcMock.mockClear();
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return snapshotWithSession({ sessions: [] });
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        let marked = false;
        await act(async () => {
            marked = await activity.getCurrent().markRead(item);
        });
        await flushHookEffects();
        expect(marked).toBe(true);
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, {
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        });
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();

        const openHook = await renderHook(() => useOpenExternalSourceTrayItem(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        localRpcMock.mockClear();
        localRpcMock.mockResolvedValueOnce({ ok: true, opened: 'application' });
        const opened = await openHook.getCurrent()(item);
        expect(opened).toEqual({ ok: true, result: { opened: 'application' } });
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        });
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();

        await openHook.unmount();
        await activity.unmount();
    });

    it('marks an external session read only through the local sidecar action and refreshes the snapshot', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return snapshotWithSession();
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        const hook = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        const item = hook.getCurrent().items[0]!;

        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return snapshotWithSession({ sessions: [] });
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        localRpcMock.mockClear();
        let result = false;
        await act(async () => {
            result = await hook.getCurrent().markRead(item);
        });
        await flushHookEffects();

        expect(result).toBe(true);
        expect(localRpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            { sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' },
        );
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(hook.getCurrent().items).toEqual([]);
        await hook.unmount();
    });

    it('honors a locally pinned history session without faking activity and falls back gracefully when the pin expires', async () => {
        desktopLocalState.current = true;
        pinnedSessionState.current = { sourceId: 'codex', sessionId: 'native-pinned' };
        const managedModel = {
            state: 'idle' as const,
            reason: 'idle' as const,
            sessionId: 'managed-fallback',
            trayItems: [],
        };
        localRpcMock.mockResolvedValue(snapshotWithSession({
            sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false }],
            sessions: [],
            stoppedSessions: [],
            historySessions: [{
                id: 'codex\0native-pinned',
                sourceId: 'codex',
                sourceName: 'Codex',
                sourceColor: '#68A879',
                sourceAdapter: 'codex',
                sessionId: 'native-pinned',
                runId: 'run-2',
                sequence: 3,
                kind: 'completed' as const,
                presentation: 'completed' as const,
                updatedAtMs: 2_000,
                title: 'Pinned history task',
                unread: false,
                waiting: false,
            }],
        } as any));

        const pinnedHook = await renderHook(() => useMergedPetCompanionActivityModel(managedModel), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        expect(pinnedHook.getCurrent()).toEqual({
            state: 'idle',
            reason: 'idle',
            sessionId: 'native-pinned',
            trayItems: [],
        });
        await pinnedHook.unmount();

        // The pinned identity is no longer in non-archived history (expired/archived): the
        // projection falls back to managed selection without crashing or inventing activity.
        pinnedSessionState.current = { sourceId: 'codex', sessionId: 'expired' };
        localRpcMock.mockResolvedValue(snapshotWithSession({
            sessions: [],
            stoppedSessions: [],
            historySessions: [],
        } as any));
        const expiredHook = await renderHook(() => useMergedPetCompanionActivityModel(managedModel), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        expect(expiredHook.getCurrent()).toEqual(managedModel);
        await expiredHook.unmount();
    });

    it('keeps managed and external sessions separate unless their source identity matches', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockResolvedValue(snapshotWithSession());
        const managedModel = {
            state: 'running' as const,
            reason: 'running' as const,
            sessionId: 'managed-1',
            trayItems: [{
                id: 'running:managed-1:live',
                dismissKey: 'running:managed-1:live',
                sessionId: 'managed-1',
                status: 'running' as const,
                priority: 3,
                title: 'Managed task',
                subtitle: null,
                activityAtMs: null,
                expiresAtMs: null,
                actions: { open: true, dismiss: true, quickReply: true },
            }],
        };
        const hook = await renderHook(() => useMergedPetCompanionActivityModel(managedModel), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();

        expect(hook.getCurrent().trayItems.map((item) => item.origin)).toEqual(['external', 'managed']);
        expect(hook.getCurrent().state).toBe('review');
        expect(hook.getCurrent().trayItems.find((item) => item.origin === 'external')?.sourceColor).toBe('#68A879');
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('routes external capsule opening through the local sidecar and reports launch failures', async () => {
        desktopLocalState.current = true;
        const item = {
            id: 'external:codex:native-1:run-1:review:2',
            dismissKey: 'external:codex:native-1:run-1:review:2',
            sessionId: 'native-1',
            status: 'review' as const,
            priority: 2,
            title: 'Fix the parser',
            subtitle: null,
            activityAtMs: 2_000,
            expiresAtMs: null,
            actions: { open: true, dismiss: true, quickReply: false },
            origin: 'external' as const,
            machineId: 'desktop-local',
            sourceId: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68A879',
            unread: true,
        };
        const hook = await renderHook(() => useOpenExternalSourceTrayItem(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        localRpcMock.mockResolvedValueOnce({ ok: true, opened: 'session' });
        let opened = await hook.getCurrent()(item);
        expect(opened).toEqual({ ok: true, result: { opened: 'session' } });
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        });
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();

        localRpcMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'launch_failed',
            error: 'Unable to open the external application.',
        });
        opened = await hook.getCurrent()(item);
        expect(opened).toEqual({
            ok: false,
            errorCode: 'launch_failed',
            error: 'Unable to open the external application.',
        });
        await hook.unmount();
    });

    it('rejects an in-flight open and shadowed read after trusted target scope changes', async () => {
        desktopLocalState.current = true;
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 };
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-1' };
        const makeInspection = (accountId: string, relayUrl: string, machineId = 'machine-1') => ({
            status: 'resolved',
            facts: {
                auth: { credentialState: 'valid', validatedAccountId: accountId, accountId, accountLabel: null, machineId },
                server: { serverUrl: relayUrl, publicServerUrl: null, localServerUrl: null, comparableKey: null },
                service: { installed: true, running: true, autostart: 'at-login', targetMode: 'default-following' },
                runtimeConvergence: {
                    controlReachable: true,
                    serviceOwnsRunningDaemon: true,
                    machineIdMatches: true,
                    cliVersionMatches: true,
                },
            },
            serviceRows: [{
                relayUrl,
                state: 'connected',
                appManaged: true,
                serving: 'default-following',
                actions: ['restart', 'stop'],
            }],
        });
        inspectionState.current = makeInspection('account-1', 'https://example.test');
        let resolveOpen!: (value: { ok: true; opened: 'application' }) => void;
        const pendingOpen = new Promise<{ ok: true; opened: 'application' }>((resolve) => {
            resolveOpen = resolve;
        });
        localRpcMock.mockImplementation((method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION) return pendingOpen;
            return Promise.resolve({ ok: true });
        });
        const item = {
            id: 'external:codex:native-1:run-1:review:2',
            dismissKey: 'external:codex:native-1:run-1:review:2',
            sessionId: 'native-1',
            status: 'review' as const,
            priority: 2,
            title: 'Fix the parser',
            subtitle: null,
            activityAtMs: 2_000,
            expiresAtMs: null,
            actions: { open: true, dismiss: true, quickReply: false },
            origin: 'external' as const,
            machineId: 'machine-1',
            sourceId: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68A879',
            unread: true,
            mergedExternalReadTargets: [{ sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' }],
        };
        const hook = await renderHook(() => useOpenExternalSourceTrayItem(), {
            flushOptions: { cycles: 1, turns: 1 },
        });
        const shadowedHook = await renderHook(() => useMarkShadowedExternalSourcesRead(), {
            flushOptions: { cycles: 1, turns: 1 },
        });
        let pendingResult: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>>> | null = null;
        const openPromise = hook.getCurrent()(item).then((result) => {
            pendingResult = result;
            return result;
        });
        activeServerState.current = { serverId: 'server-2', serverUrl: 'https://two.example.test', generation: 2 };
        accountScopeState.current = { serverId: 'server-2', accountId: 'account-2' };
        inspectionState.current = makeInspection('account-2', 'https://two.example.test', 'machine-2');
        await hook.rerender();
        await shadowedHook.rerender();
        resolveOpen({ ok: true, opened: 'application' });
        await expect(openPromise).resolves.toMatchObject({ ok: false, errorCode: 'stale_target' });
        expect(pendingResult).toMatchObject({ ok: false, errorCode: 'stale_target' });

        localRpcMock.mockClear();
        await act(async () => {
            await shadowedHook.getCurrent()(item);
        });
        expect(localRpcMock).not.toHaveBeenCalled();
        await shadowedHook.unmount();
        await hook.unmount();
    });

    it('does not fall back to the first active account machine for local identity', async () => {
        desktopLocalState.current = true;
        machinesState.current = [{ id: 'machine-first-active', active: true }];
        activeServerState.current = { serverId: '', serverUrl: '', generation: 1 };
        accountScopeState.current = null;
        localRpcMock.mockResolvedValue(snapshotWithSession());
        const activity = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        await flushHookEffects();
        expect(activity.getCurrent().items[0]?.machineId).toBe('desktop-local');
        expect(activity.getCurrent().items[0]?.machineId).not.toBe('machine-first-active');
        await activity.unmount();
    });

    it('associates trusted desktop-local items with the converged local daemon machine and rejects stale identities', async () => {
        desktopLocalState.current = true;
        machinesState.current = [{ id: 'machine-other', active: true }];
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 };
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-1' };
        const makeInspection = (machineId: string, accountId = 'account-1', relayUrl = 'https://example.test') => ({
            status: 'resolved',
            facts: {
                auth: {
                    credentialState: 'valid',
                    validatedAccountId: accountId,
                    accountId,
                    accountLabel: null,
                    machineId,
                },
                server: { serverUrl: relayUrl, publicServerUrl: null, localServerUrl: null, comparableKey: null },
                service: { installed: true, running: true, autostart: 'at-login', targetMode: 'default-following' },
                runtimeConvergence: {
                    controlReachable: true,
                    serviceOwnsRunningDaemon: true,
                    machineIdMatches: true,
                    cliVersionMatches: true,
                },
            },
            serviceRows: [{
                relayUrl,
                state: 'connected',
                appManaged: true,
                serving: 'default-following',
                actions: ['restart', 'stop'],
            }],
        });
        inspectionState.current = makeInspection('machine-1');
        const deferredA = createDeferred<unknown>();
        const deferredB = createDeferred<unknown>();
        let snapshotCalls = 0;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MARK_READ) return { ok: true };
            snapshotCalls += 1;
            return snapshotCalls === 1 ? deferredA.promise : deferredB.promise;
        });
        const activity = await renderHook(() => useExternalSourcesActivityItems(), {
            flushOptions: { cycles: 1, turns: 1 },
        });
        deferredA.resolve(snapshotWithSession());
        await flushHookEffects();
        const item = activity.getCurrent().items[0]!;
        expect(item.machineId).toBe('machine-1');
        expect(item.machineId).not.toBe('desktop-local');

        const openHook = await renderHook(() => useOpenExternalSourceTrayItem(), {
            flushOptions: { cycles: 1, turns: 1 },
        });
        localRpcMock.mockResolvedValueOnce({ ok: true, opened: 'application' });
        await expect(openHook.getCurrent()(item)).resolves.toEqual({ ok: true, result: { opened: 'application' } });

        // Account switch makes the old daemon facts untrusted and changes the scope; a late A snapshot is dropped.
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-2' };
        inspectionState.current = makeInspection('machine-1', 'account-1');
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 2 };
        await activity.rerender();
        await openHook.rerender();
        expect(activity.getCurrent().items).toEqual([]);
        deferredB.resolve(snapshotWithSession());
        await flushHookEffects();
        localRpcMock.mockClear();
        const staleOpen = await openHook.getCurrent()(item);
        expect(staleOpen).toMatchObject({ ok: false, errorCode: 'stale_target' });
        expect(localRpcMock).not.toHaveBeenCalled();
        let staleRead = true;
        await act(async () => {
            staleRead = await activity.getCurrent().markRead(item);
        });
        expect(staleRead).toBe(false);
        await openHook.unmount();
        await activity.unmount();
    });
});
