import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';
import { storage } from '@/sync/domains/state/storageStore';

const machineRpcMock = vi.hoisted(() => vi.fn());
const machinesState = vi.hoisted(() => ({ current: [{ id: 'machine-1', active: true }] }));
const activeServerState = vi.hoisted(() => ({
    current: { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 },
}));
const accountScopeState = vi.hoisted(() => ({
    current: { serverId: 'server-1', accountId: 'account-1' } as { serverId: string; accountId: string } | null,
}));
const desktopLocalState = vi.hoisted(() => ({ current: false }));
const localRpcMock = vi.hoisted(() => vi.fn());
const inspectionState = vi.hoisted(() => ({ current: { status: 'pending' } as any }));
const pickDirectoryMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const pickExecutableMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const routerPushMock = vi.hoisted(() => vi.fn());
const searchParamsState = vi.hoisted(() => ({
    current: {} as Record<string, string | string[] | undefined>,
}));
const itemListScrollToMock = vi.hoisted(() => vi.fn());

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        params: () => searchParamsState.current,
        router: { push: routerPushMock },
    }).module;
});

vi.mock('@/components/ui/lists/ItemList', async () => {
    const ReactModule = await import('react');
    const ItemList = ReactModule.forwardRef<{ scrollTo: typeof itemListScrollToMock }, Record<string, unknown>>(
        function MockItemList(props, ref) {
            ReactModule.useImperativeHandle(ref, () => ({ scrollTo: itemListScrollToMock }));
            return ReactModule.createElement('ItemList', props, props.children as React.ReactNode);
        },
    );
    return { ItemList };
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return {
        ...actual,
        useAllMachines: () => machinesState.current,
        useActiveServerAccountScope: () => accountScopeState.current,
    };
});
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => activeServerState.current,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcMock,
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
vi.mock('@/components/settings/pets/pickDesktopPetDirectory', () => ({
    pickDesktopPetDirectory: pickDirectoryMock,
}));
vi.mock('@/desktop/local/pickDesktopProviderExecutable', () => ({
    pickDesktopProviderExecutable: pickExecutableMock,
}));

import { ExternalSourcesSettingsView } from './ExternalSourcesSettingsView';
import {
    requestDesktopExternalSourceFocus,
    resetDesktopExternalSourceFocusForTests,
} from '@/desktop/externalSources/desktopExternalSourceFocus';

function makeSnapshot(partial: Record<string, unknown> = {}) {
    return {
        ok: true as const,
        v: 1 as const,
        generatedAtMs: 1_000,
        sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
        sessions: [{
            id: 'codex\u0000native-1',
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
        stoppedSessions: [],
        notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
        configurationIssues: [],
        settings: {
            staleAfterSeconds: 120,
            inboxes: { codex: '/synthetic/shared' },
            profiles: { codex: { entrypoint: 'desktop' } },
            launches: { codex: { appPath: '/Applications/Codex.app', verified: false, verifiedSessionIds: [] } },
        },
        aliases: {},
        sourceHealth: {
            codex: {
                transport: { state: 'recent' },
                auth: { adapter: 'codex', entrypoint: 'desktop', state: 'unsupported' },
                launch: { level: 'unsupported' },
            },
        },
        ...partial,
    };
}

async function changeText(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string, text: string) {
    await act(async () => {
        screen.findByTestId(testID)?.props.onChangeText?.(text);
    });
}

function makeHistorySession(partial: Record<string, unknown>) {
    const sourceId = String(partial.sourceId ?? 'codex');
    const sessionId = String(partial.sessionId ?? 'native-1');
    return {
        id: `${sourceId}\u0000${sessionId}`,
        sourceId,
        sourceName: 'Codex',
        sourceColor: '#68A879',
        sourceAdapter: 'codex',
        sessionId,
        runId: 'run-1',
        sequence: 2,
        kind: 'completed',
        presentation: 'completed',
        updatedAtMs: 2_000,
        title: 'History task',
        unread: false,
        waiting: false,
        ...partial,
    };
}

describe('ExternalSourcesSettingsView', () => {
    afterEach(() => {
        standardCleanup();
        machineRpcMock.mockReset();
        localRpcMock.mockReset();
        pickDirectoryMock.mockReset();
        pickDirectoryMock.mockResolvedValue(null);
        pickExecutableMock.mockReset();
        pickExecutableMock.mockResolvedValue(null);
        routerPushMock.mockReset();
        resetDesktopExternalSourceFocusForTests();
        searchParamsState.current = {};
        itemListScrollToMock.mockReset();
        desktopLocalState.current = false;
        inspectionState.current = { status: 'pending' };
        machinesState.current = [{ id: 'machine-1', active: true }];
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 };
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-1' };
        storage.setState((state) => ({
            ...state,
            localSettings: {
                ...state.localSettings,
                petsExternalSourcePinnedSession: null,
                desktopLocalNotificationsEnabled: false,
            },
        }));
    });

    it('uses the desktop-local source service and performs session, notification, backup and diagnostics actions', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot();
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return {
                        ok: true,
                        preferences: [{ id: 'preferences-1', createdAt: '2026-01-01T00:00:00.000Z' }],
                        sources: [],
                    };
                case EXTERNAL_SOURCES_RPC_METHODS.MARK_READ:
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS:
                case EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP:
                    return { ok: true };
                case EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS:
                    return {
                        ok: true,
                        report: {
                            schemaVersion: 1,
                            generatedAt: '2026-01-01T00:00:00.000Z',
                            version: '1.2.3',
                            platform: 'darwin',
                            arch: 'arm64',
                            sources: [{ id: 'hashed-source', adapter: 'codex', enabled: true, launch: 'unsupported', errors: [] }],
                            sessions: [],
                            counts: { started: 0 },
                            errors: [],
                        },
                    };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();

        expect(screen.findByTestId('settings-external-sources-screen')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-source-codex')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-1')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-1')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-restore-preferences-0')).not.toBeNull();
        expect(machineRpcMock).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('settings-external-sources-mark-read-codex-native-1');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, {
            sourceId: 'codex', sessionId: 'native-1', runId: 'run-1',
        });

        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-switch')?.props.onValueChange?.(true);
        });
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
            notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
        });

        await screen.pressByTestIdAsync('settings-external-sources-restore-preferences-0');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP, {
            file: 'preferences', id: 'preferences-1',
        });

        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-load');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-diagnostics-preview')).not.toBeNull();
        expect(machineRpcMock).not.toHaveBeenCalled();
    });

    it('saves attention, terminal and title preferences through the local notification RPC', async () => {
        desktopLocalState.current = true;
        let currentSnapshot: any = makeSnapshot();
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return currentSnapshot;
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS:
                    currentSnapshot = { ...currentSnapshot, notifications: payload.notifications };
                    return { ok: true };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-notifications-attention-switch')?.props.disabled).toBe(true);
        expect(screen.findByTestId('settings-external-sources-notifications-terminal-switch')?.props.value).toBe(true);
        expect(screen.findByTestId('settings-external-sources-notifications-show-titles-switch')?.props.value).toBe(false);

        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-switch')?.props.onValueChange?.(true);
        });
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
            notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
        });
        expect(screen.findByTestId('settings-external-sources-notifications-attention-switch')?.props.disabled).toBe(false);

        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-attention-switch')?.props.onValueChange?.(false);
        });
        await flushHookEffects();
        const savePayloads = () => localRpcMock.mock.calls
            .filter(([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS)
            .map(([, payload]) => payload);
        expect(savePayloads().at(-1)).toEqual({
            notifications: { enabled: true, attention: false, terminal: true, showTitles: false },
        });

        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-terminal-switch')?.props.onValueChange?.(false);
        });
        await flushHookEffects();
        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-show-titles-switch')?.props.onValueChange?.(true);
        });
        await flushHookEffects();
        expect(savePayloads().at(-1)).toEqual({
            notifications: { enabled: true, attention: false, terminal: false, showTitles: true },
        });
    });

    it('scrolls to a route-requested section after layout is measured', async () => {
        desktopLocalState.current = true;
        searchParamsState.current = { section: 'backups' };
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot();
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        const section = screen.findByTestId('settings-external-sources-section-backups');
        expect(section).not.toBeNull();
        await act(async () => {
            section?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 420, width: 320, height: 80 } } });
        });
        await flushHookEffects();
        expect(itemListScrollToMock).toHaveBeenCalledWith({
            y: 408,
            animated: true,
        });
    });

    it('does not jump back to the requested section after user scroll or data refresh', async () => {
        desktopLocalState.current = true;
        searchParamsState.current = { section: 'backups' };
        let backupCalls = 0;
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot();
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    backupCalls += 1;
                    return {
                        ok: true,
                        preferences: backupCalls > 1
                            ? [{ id: 'preferences-2', createdAt: '2026-01-02T00:00:00.000Z' }]
                            : [],
                        sources: [],
                    };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        const section = screen.findByTestId('settings-external-sources-section-backups');
        await act(async () => {
            section?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 420, width: 320, height: 80 } } });
        });
        await flushHookEffects();
        expect(itemListScrollToMock).toHaveBeenCalledTimes(1);
        expect(itemListScrollToMock).toHaveBeenLastCalledWith({ y: 408, animated: true });

        // User scroll is respected; subsequent layout/data changes never pull back.
        await act(async () => {
            screen.findByTestId('settings-external-sources-screen')?.props.onScrollBeginDrag?.();
        });
        await screen.pressByTestIdAsync('settings-external-sources-refresh');
        await flushHookEffects();
        expect(backupCalls).toBeGreaterThanOrEqual(2);
        await act(async () => {
            section?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 520, width: 320, height: 80 } } });
        });
        await flushHookEffects();
        expect(itemListScrollToMock).toHaveBeenCalledTimes(1);
    });

    it('waits for the requested section layout and cancels pending positioning after user interaction', async () => {
        desktopLocalState.current = true;
        searchParamsState.current = { section: 'backups' };
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot();
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        // No section has laid out yet, so nothing is forced.
        expect(itemListScrollToMock).not.toHaveBeenCalled();
        await act(async () => {
            screen.findByTestId('settings-external-sources-screen')?.props.onWheel?.({});
        });
        await act(async () => {
            screen.findByTestId('settings-external-sources-section-backups')?.props.onLayout?.({
                nativeEvent: { layout: { x: 0, y: 420, width: 320, height: 80 } },
            });
        });
        await flushHookEffects();
        expect(itemListScrollToMock).not.toHaveBeenCalled();
    });

    it('does not scroll when no section query is requested', async () => {
        desktopLocalState.current = true;
        searchParamsState.current = {};
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot();
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        await act(async () => {
            screen.findByTestId('settings-external-sources-section-notifications')?.props.onLayout?.({
                nativeEvent: { layout: { x: 0, y: 300, width: 320, height: 120 } },
            });
        });
        await flushHookEffects();
        expect(itemListScrollToMock).not.toHaveBeenCalled();
    });

    it('saves source add/rename/recolor/enable/delete, inbox, stale threshold, profile, alias and source checks', async () => {
        desktopLocalState.current = true;
        let currentSnapshot: any = makeSnapshot();
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return currentSnapshot;
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES:
                    currentSnapshot = { ...currentSnapshot, sources: payload.sources };
                    return { ok: true };
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX:
                    currentSnapshot = {
                        ...currentSnapshot,
                        settings: {
                            ...currentSnapshot.settings,
                            inboxes: payload.directory === null ? {} : { codex: payload.directory },
                        },
                    };
                    return { ok: true };
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_STALE_AFTER:
                    currentSnapshot = {
                        ...currentSnapshot,
                        settings: { ...currentSnapshot.settings, staleAfterSeconds: payload.seconds },
                    };
                    return { ok: true };
                case EXTERNAL_SOURCES_RPC_METHODS.CHECK_SOURCE:
                    return {
                        ok: true,
                        report: {
                            sourceId: 'codex',
                            adapter: 'codex',
                            transport: { state: 'recent' },
                            auth: { adapter: 'codex', entrypoint: 'cli', cliPath: '/synthetic/codex', state: 'unauthenticated' },
                            launch: { level: 'unsupported' },
                        },
                    };
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_PROFILE:
                case EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS:
                    return { ok: true };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();

        await changeText(screen, 'settings-external-sources-editor-name', 'Codex Work');
        await changeText(screen, 'settings-external-sources-editor-color', '#123456');
        await act(async () => {
            screen.findByTestId('settings-external-sources-source-enabled-codex')?.props.onValueChange?.(false);
        });
        await flushHookEffects();
        const toggleCall = localRpcMock.mock.calls.find(([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES);
        expect(toggleCall?.[1]).toMatchObject({
            sources: [expect.objectContaining({ id: 'codex', enabled: false })],
        });

        await screen.pressByTestIdAsync('settings-external-sources-editor-save');
        const saveCall = localRpcMock.mock.calls.filter(([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES).at(-1);
        expect(saveCall?.[1]).toMatchObject({
            sources: [expect.objectContaining({ id: 'codex', name: 'Codex Work', color: '#123456' })],
        });

        await screen.pressByTestIdAsync('settings-external-sources-add');
        await changeText(screen, 'settings-external-sources-editor-name', 'New custom');
        await changeText(screen, 'settings-external-sources-editor-color', '#445566');
        await changeText(screen, 'settings-external-sources-editor-adapter', 'custom');
        await screen.pressByTestIdAsync('settings-external-sources-editor-save');
        const addCall = localRpcMock.mock.calls.filter(([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES).at(-1);
        expect(addCall?.[1]).toMatchObject({
            sources: expect.arrayContaining([
                expect.objectContaining({ id: 'codex' }),
                expect.objectContaining({ name: 'New custom', color: '#445566', adapter: 'custom', enabled: true }),
            ]),
        });

        await screen.pressByTestIdAsync('settings-external-sources-editor-delete');
        const deleteCall = localRpcMock.mock.calls.filter(([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES).at(-1);
        expect(deleteCall?.[1]).toMatchObject({ sources: [expect.objectContaining({ id: 'codex' })] });

        // Reselect Codex for its per-source controls.
        await screen.pressByTestIdAsync('settings-external-sources-source-codex');
        await flushHookEffects();
        await changeText(screen, 'settings-external-sources-inbox-input-codex', '/synthetic/next-inbox');
        await screen.pressByTestIdAsync('settings-external-sources-inbox-save-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, {
            sourceId: 'codex', directory: '/synthetic/next-inbox',
        });
        await screen.pressByTestIdAsync('settings-external-sources-inbox-clear-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, {
            sourceId: 'codex', directory: null,
        });

        await changeText(screen, 'settings-external-sources-stale-input', '300');
        await screen.pressByTestIdAsync('settings-external-sources-stale-save');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_STALE_AFTER, { seconds: 300 });

        await screen.pressByTestIdAsync('settings-external-sources-profile-cli-codex');
        await changeText(screen, 'settings-external-sources-profile-cli-path-codex', '/synthetic/codex');
        await screen.pressByTestIdAsync('settings-external-sources-profile-save-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_PROFILE, {
            sourceId: 'codex',
            profile: { entrypoint: 'cli', cliPath: '/synthetic/codex' },
        });
        await screen.pressByTestIdAsync('settings-external-sources-check-source-codex');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.CHECK_SOURCE, { sourceId: 'codex' });
        expect(screen.findByTestId('settings-external-sources-check-result-codex')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-alias-codex-native-1');
        await changeText(screen, 'settings-external-sources-alias-input-codex-native-1', 'Local title');
        await screen.pressByTestIdAsync('settings-external-sources-alias-save-codex-native-1');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS, {
            sourceId: 'codex', sessionId: 'native-1', runId: 'run-1', title: 'Local title',
        });
    });

    it('saves launch settings, verifies the app, prepares/confirms jumps, and restores manually ended sessions', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return makeSnapshot({
                        stoppedSessions: [{
                            id: 'codex\u0000native-stopped',
                            sourceId: 'codex',
                            sourceName: 'Codex',
                            sourceColor: '#68A879',
                            sourceAdapter: 'codex',
                            sessionId: 'native-stopped',
                            runId: 'run-stopped',
                            sequence: 1,
                            kind: 'started',
                            presentation: 'tracking-ended',
                            presentationReason: 'manual',
                            updatedAtMs: 1_000,
                            title: 'Stopped task',
                            unread: false,
                            waiting: false,
                        }],
                    });
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return { ok: true, preferences: [], sources: [] };
                case EXTERNAL_SOURCES_RPC_METHODS.PREPARE_SESSION_JUMP:
                    return { ok: true, token: 'jump-token' };
                case EXTERNAL_SOURCES_RPC_METHODS.SET_LAUNCH_APP:
                case EXTERNAL_SOURCES_RPC_METHODS.VERIFY_LAUNCH_APP:
                case EXTERNAL_SOURCES_RPC_METHODS.CONFIRM_SESSION_JUMP:
                case EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END:
                    return { ok: true };
                default:
                    return Promise.reject(new Error(`Unexpected local method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();

        await changeText(screen, 'settings-external-sources-launch-app-path-codex', '/Applications/Codex.app');
        await screen.pressByTestIdAsync('settings-external-sources-launch-save-app-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SET_LAUNCH_APP, {
            sourceId: 'codex', appPath: '/Applications/Codex.app',
        });
        await screen.pressByTestIdAsync('settings-external-sources-launch-verify-app-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.VERIFY_LAUNCH_APP, { sourceId: 'codex' });

        await screen.pressByTestIdAsync('settings-external-sources-test-jump-codex-native-1');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.PREPARE_SESSION_JUMP, {
            sourceId: 'codex', sessionId: 'native-1', runId: 'run-1',
        });
        await screen.pressByTestIdAsync('settings-external-sources-confirm-jump-codex');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.CONFIRM_SESSION_JUMP, {
            sourceId: 'codex', token: 'jump-token',
        });

        await screen.pressByTestIdAsync('settings-external-sources-restore-tracking-codex-native-stopped');
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END, {
            sourceId: 'codex', sessionId: 'native-stopped', runId: 'run-stopped',
        });
    });

    it('shows an explicit unavailable state without remote RPC on non-desktop clients', async () => {
        desktopLocalState.current = false;
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-unavailable')).not.toBeNull();
        expect(machineRpcMock).not.toHaveBeenCalled();
        expect(localRpcMock).not.toHaveBeenCalled();
    });

    it('shows configuration issues read-only and ignores late responses after scope change', async () => {
        desktopLocalState.current = true;
        const deferredA = new Promise<unknown>(() => undefined);
        let snapshotCalls = 0;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                snapshotCalls += 1;
                if (snapshotCalls === 1) return deferredA;
                return makeSnapshot({
                    configurationIssues: [{ file: 'sources', code: 'future-version', backups: [] }],
                });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) {
                return { ok: true, preferences: [], sources: [] };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        activeServerState.current = { serverId: 'server-2', serverUrl: 'https://two.example.test', generation: 2 };
        accountScopeState.current = { serverId: 'server-2', accountId: 'account-2' };
        await act(async () => {
            screen.tree.update(<ExternalSourcesSettingsView />);
        });
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-config-issue-0')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-1')).not.toBeNull();
    });

    it('previews, chooses an export directory, exports locally, and shows actionable errors', async () => {
        desktopLocalState.current = true;
        const artifact = {
            variant: 'codex-hooks',
            fileName: 'sourcepet-codex-hooks-1234567890.json',
            mediaType: 'application/json',
            encoding: 'utf8',
            content: '{"hooks":{}}',
            preview: '{"hooks":{}}',
            bridgePath: '/synthetic/sourcepet-local-sidecar',
            root: '/synthetic/external-sources',
        };
        let exportCalls = 0;
        localRpcMock.mockImplementation(async (method: string, payload: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                return makeSnapshot({
                    sources: [
                        { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
                        { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: true },
                    ],
                });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG) {
                exportCalls += 1;
                if (payload.sourceId === 'opencode') {
                    return {
                        ok: true,
                        saved: false,
                        artifact: {
                            ...artifact,
                            variant: payload.variant === 'v1' ? 'opencode-v1' : 'opencode-v2',
                            fileName: `sourcepet-opencode-${payload.variant}.zip`,
                            mediaType: 'application/zip',
                            encoding: 'base64',
                            content: 'UEs=',
                            preview: `opencode preview ${payload.variant}`,
                        },
                    };
                }
                if (payload.directory === '/synthetic/missing') {
                    return { ok: false, errorCode: 'output_unavailable', error: 'Export directory is unavailable.' };
                }
                if (payload.directory) return { ok: true, saved: true, artifact };
                return { ok: true, saved: false, artifact };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-access-export-codex')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-external-sources-export-preview-codex');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG, { sourceId: 'codex' });
        expect(screen.findByTestId('settings-external-sources-export-preview-panel-codex')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-export-file-name-codex')).not.toBeNull();
        expect(exportCalls).toBe(1);

        pickDirectoryMock.mockResolvedValueOnce('/synthetic/export');
        await screen.pressByTestIdAsync('settings-external-sources-export-choose-dir-codex');
        await act(async () => { await Promise.resolve(); });
        await screen.pressByTestIdAsync('settings-external-sources-export-save-codex');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenLastCalledWith(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG, {
            sourceId: 'codex', directory: '/synthetic/export',
        });
        expect(screen.findByTestId('settings-external-sources-export-saved-codex')).not.toBeNull();

        await changeText(screen, 'settings-external-sources-export-dir-codex', '/synthetic/missing');
        await screen.pressByTestIdAsync('settings-external-sources-export-save-codex');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-export-error-codex')).not.toBeNull();

        // OpenCode exposes v1/v2 variants explicitly.
        await screen.pressByTestIdAsync('settings-external-sources-source-opencode');
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-export-variant-v1-opencode');
        await screen.pressByTestIdAsync('settings-external-sources-export-preview-opencode');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenLastCalledWith(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG, {
            sourceId: 'opencode', variant: 'v1',
        });
        expect(screen.findByTestId('settings-external-sources-export-preview-panel-opencode')).not.toBeNull();
    });

    it('shows full non-archived external history with source/status filters and truthful labels', async () => {
        desktopLocalState.current = true;
        const historySessions = [
            makeHistorySession({ sessionId: 'native-running', kind: 'started', presentation: 'started', title: 'Running task', updatedAtMs: 9_000 }),
            makeHistorySession({ sessionId: 'native-done', title: 'Completed task', updatedAtMs: 8_000 }),
            makeHistorySession({ sessionId: 'native-failed', kind: 'failed', presentation: 'failed', title: 'Failed task', updatedAtMs: 7_000 }),
            makeHistorySession({ sessionId: 'native-cancelled', kind: 'cancelled', presentation: 'cancelled', title: 'Cancelled task', updatedAtMs: 6_000 }),
            makeHistorySession({
                sessionId: 'native-manual', kind: 'started', presentation: 'tracking-ended',
                presentationReason: 'manual', title: 'Manual task', updatedAtMs: 5_000,
            }),
            makeHistorySession({ sessionId: 'native-unread', title: 'Unread task', unread: true, updatedAtMs: 4_000 }),
            makeHistorySession({
                sourceId: 'work-codex', sourceName: 'Work Codex', sourceColor: '#123456',
                sessionId: 'native-work', title: 'Disabled source task', updatedAtMs: 3_000,
            }),
            makeHistorySession({
                sourceId: 'removed-source', sourceName: 'removed-source', sourceColor: '#8C9AAE',
                sourceAdapter: 'unknown', sessionId: 'native-removed', title: 'Removed source task', updatedAtMs: 2_500,
            }),
        ];
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                return makeSnapshot({
                    sources: [
                        { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
                        { id: 'work-codex', name: 'Work Codex', color: '#123456', adapter: 'codex', enabled: false },
                    ],
                    sessions: [],
                    stoppedSessions: [],
                    historySessions,
                });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        for (const [sourceId, sessionId] of [
            ['codex', 'native-running'],
            ['codex', 'native-done'],
            ['codex', 'native-failed'],
            ['codex', 'native-cancelled'],
            ['codex', 'native-manual'],
            ['codex', 'native-unread'],
            ['work-codex', 'native-work'],
            ['removed-source', 'native-removed'],
        ]) {
            expect(screen.findByTestId(`settings-external-sources-session-${sourceId}-${sessionId}`)).not.toBeNull();
        }
        expect(screen.findByTestId('settings-external-sources-history-archived-note')).not.toBeNull();
        const doneSubtitle = screen.findByTestId('settings-external-sources-session-codex-native-done-subtitle')?.props.children;
        expect(String(doneSubtitle)).toContain('Codex');
        expect(String(doneSubtitle)).toContain('Completed');
        expect(String(doneSubtitle)).toContain('native-done');
        const removedSubtitle = screen.findByTestId('settings-external-sources-session-removed-source-native-removed-subtitle')?.props.children;
        expect(String(removedSubtitle)).toContain('removed-source');
        expect(String(removedSubtitle)).toContain('Removed');

        await screen.pressByTestIdAsync('settings-external-sources-status-filter:running');
        expect(screen.findByTestId('settings-external-sources-session-codex-native-running')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-status-filter:attention');
        expect(screen.findByTestId('settings-external-sources-session-codex-native-failed')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-status-filter:unread');
        expect(screen.findByTestId('settings-external-sources-session-codex-native-unread')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-status-filter:ended');
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-failed')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-cancelled')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-manual')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-running')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-status-filter:all');
        await screen.pressByTestIdAsync('settings-external-sources-source-filter:work-codex');
        expect(screen.findByTestId('settings-external-sources-session-work-codex-native-work')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-removed-source-native-removed')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-source-filter:removed-source');
        expect(screen.findByTestId('settings-external-sources-session-removed-source-native-removed')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-work-codex-native-work')).toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-source-filter:all');
        expect(screen.findByTestId('settings-external-sources-session-codex-native-done')).not.toBeNull();
    });

    it('opens a history session only on explicit action and keeps unread intact after launch failure', async () => {
        desktopLocalState.current = true;
        let currentSnapshot: any = makeSnapshot({
            sessions: [],
            stoppedSessions: [],
            historySessions: [makeHistorySession({
                sessionId: 'native-open', title: 'Open task', unread: true, presentation: 'completed', kind: 'completed',
            })],
        });
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return currentSnapshot;
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION) {
                if (payload?.sessionId === 'native-open-fail') {
                    return { ok: false, errorCode: 'launch_failed', error: 'Unable to open the external application.' };
                }
                return { ok: true, opened: 'application' };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-open')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-open-codex-native-open');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
            sourceId: 'codex', sessionId: 'native-open', runId: 'run-1',
        });
        expect(localRpcMock).not.toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            expect.anything(),
        );
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-open')).not.toBeNull();

        // A failed launch response after an unread row also preserves the unread marker.
        currentSnapshot = makeSnapshot({
            sessions: [],
            stoppedSessions: [],
            historySessions: [makeHistorySession({
                sessionId: 'native-open-fail', title: 'Failed open task', unread: true,
            })],
        });
        await screen.pressByTestIdAsync('settings-external-sources-refresh');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-open-fail')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-external-sources-open-codex-native-open-fail');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
            sourceId: 'codex', sessionId: 'native-open-fail', runId: 'run-1',
        });
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-open-fail')).not.toBeNull();
        expect(localRpcMock).not.toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            expect.anything(),
        );
    });

    it('persists the pet pin as a local complete session identity and handles an expired pin', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                return makeSnapshot({
                    sessions: [],
                    stoppedSessions: [],
                    historySessions: [makeHistorySession({
                        sessionId: 'native-pin', title: 'Pin target', presentation: 'completed', kind: 'completed',
                    })],
                });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-pin-codex-native-pin');
        await flushHookEffects();
        expect(storage.getState().localSettings.petsExternalSourcePinnedSession).toEqual({
            sourceId: 'codex',
            sessionId: 'native-pin',
        });
        expect(JSON.stringify(storage.getState().localSettings.petsExternalSourcePinnedSession)).not.toContain('Pin target');

        await screen.pressByTestIdAsync('settings-external-sources-pin-codex-native-pin');
        await flushHookEffects();
        expect(storage.getState().localSettings.petsExternalSourcePinnedSession).toBeNull();

        storage.setState((state) => ({
            ...state,
            localSettings: {
                ...state.localSettings,
                petsExternalSourcePinnedSession: { sourceId: 'codex', sessionId: 'expired-session' },
            },
        }));
        await screen.pressByTestIdAsync('settings-external-sources-refresh');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-pin-unavailable')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-external-sources-clear-stale-pin');
        await flushHookEffects();
        expect(storage.getState().localSettings.petsExternalSourcePinnedSession).toBeNull();
    });

    it('explains how to enable a disabled clean-install source before and after exporting its access files', async () => {
        desktopLocalState.current = true;
        let currentSource = { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false };
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                return makeSnapshot({ sources: [currentSource] });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG) {
                return {
                    ok: true,
                    saved: payload.directory === '/synthetic/export',
                    artifact: {
                        variant: 'codex-hooks',
                        fileName: 'sourcepet-codex-hooks-1234567890.json',
                        mediaType: 'application/json',
                        encoding: 'utf8',
                        content: '{"hooks":{}}',
                        preview: '{"hooks":{}}',
                        bridgePath: '/synthetic/sourcepet-local-sidecar',
                        root: '/synthetic/external-sources',
                    },
                };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES) {
                currentSource = payload.sources[0];
                return { ok: true };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-export-disabled-notice-codex')?.props.children)
            .toContain('enable this source');
        await changeText(screen, 'settings-external-sources-export-dir-codex', '/synthetic/export');
        await screen.pressByTestIdAsync('settings-external-sources-export-save-codex');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-export-saved-codex')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-export-disabled-notice-codex')).not.toBeNull();

        await act(async () => {
            screen.findByTestId('settings-external-sources-source-enabled-codex')?.props.onValueChange?.(true);
        });
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-export-disabled-notice-codex')).toBeNull();
    });

    it('unifies the desktop-local reminder switch across local settings and the source service', async () => {
        desktopLocalState.current = true;
        let currentSnapshot: any = makeSnapshot({
            notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
        });
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return currentSnapshot;
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS) {
                currentSnapshot = { ...currentSnapshot, notifications: payload.notifications };
                return { ok: true };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(localRpcMock).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, expect.anything());
        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-switch')?.props.onValueChange?.(true);
        });
        await flushHookEffects();
        expect(storage.getState().localSettings.desktopLocalNotificationsEnabled).toBe(true);
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
            notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
        });
        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-switch')?.props.onValueChange?.(false);
        });
        await flushHookEffects();
        expect(storage.getState().localSettings.desktopLocalNotificationsEnabled).toBe(false);
        await screen.pressByTestIdAsync('settings-external-sources-notifications-system-permission');
        expect(routerPushMock).toHaveBeenCalledWith('/settings/notifications');
    });

    it('uses native pickers for source CLI and launch application paths without saving automatically', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return makeSnapshot();
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        pickExecutableMock.mockResolvedValueOnce('/synthetic/codex-bin');
        pickExecutableMock.mockResolvedValueOnce('/Applications/Synthetic.app');
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-profile-cli-codex');
        await screen.pressByTestIdAsync('settings-external-sources-profile-cli-path-choose-codex');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-profile-cli-path-codex')?.props.value).toBe('/synthetic/codex-bin');
        await screen.pressByTestIdAsync('settings-external-sources-launch-choose-app-codex');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-launch-app-path-codex')?.props.value).toBe('/Applications/Synthetic.app');
        expect(localRpcMock).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_PROFILE, expect.anything());
        expect(localRpcMock).not.toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.SET_LAUNCH_APP, expect.anything());
    });

    it('loads diagnostics and exports only the previewed report into a chosen folder', async () => {
        desktopLocalState.current = true;
        localRpcMock.mockImplementation(async (method: string, payload?: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) return makeSnapshot();
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS) {
                return {
                    ok: true,
                    exportToken: 'preview-token',
                    report: {
                        schemaVersion: 1,
                        generatedAt: '2026-01-01T00:00:00.000Z',
                        version: '1.2.3',
                        platform: 'darwin',
                        arch: 'arm64',
                        sources: [],
                        sessions: [],
                        counts: {},
                        errors: [],
                    },
                };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS) {
                if (payload.directory === '/synthetic/missing') {
                    return { ok: false, errorCode: 'output_unavailable', error: 'unavailable' };
                }
                return { ok: true, fileName: 'happier-diagnostics-preview.json' };
            }
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        pickDirectoryMock.mockResolvedValueOnce('/synthetic/diagnostics-out');
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-load');
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-choose-dir');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-diagnostics-export-dir')?.props.value).toBe('/synthetic/diagnostics-out');
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-save');
        await flushHookEffects();
        expect(localRpcMock).toHaveBeenCalledWith(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS, {
            token: 'preview-token',
            directory: '/synthetic/diagnostics-out',
        });
        expect(String(screen.findByTestId('settings-external-sources-diagnostics-export-saved')?.props.children))
            .toContain('happier-diagnostics-preview.json');
        const exportCalls = () => localRpcMock.mock.calls.filter(
            ([method]) => method === EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS,
        );
        expect(exportCalls()).toHaveLength(1);
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-save');
        await flushHookEffects();
        expect(exportCalls()).toHaveLength(1);

        // A fresh preview token is required for another export; failures keep the token for retry.
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-load');
        await flushHookEffects();
        await changeText(screen, 'settings-external-sources-diagnostics-export-dir', '/synthetic/missing');
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-save');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-diagnostics-export-error')).not.toBeNull();
        expect(exportCalls()).toHaveLength(2);
        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-save');
        await flushHookEffects();
        expect(exportCalls()).toHaveLength(3);
    });

    it('confirms a pending reminder focus only after the exact source/session/run appears, and rejects stale runs', async () => {
        desktopLocalState.current = true;
        const historySessions = [
            makeHistorySession({
                sessionId: 'native-focus', runId: 'run-focus', title: 'Focus target',
                unread: true, presentation: 'completed', kind: 'completed',
            }),
        ];
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT) {
                return makeSnapshot({ sessions: [], stoppedSessions: [], historySessions });
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS) return { ok: true, preferences: [], sources: [] };
            return Promise.reject(new Error(`Unexpected local method ${method}`));
        });
        const opening = requestDesktopExternalSourceFocus({
            sourceId: 'codex', sessionId: 'native-focus', runId: 'run-focus',
        });
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        await expect(opening).resolves.toBe(true);
        expect(screen.findByTestId('settings-external-sources-session-codex-native-focus')).not.toBeNull();

        const stale = requestDesktopExternalSourceFocus({
            sourceId: 'codex', sessionId: 'native-focus', runId: 'run-older',
        });
        await flushHookEffects();
        await expect(stale).resolves.toBe(false);
    });
});
