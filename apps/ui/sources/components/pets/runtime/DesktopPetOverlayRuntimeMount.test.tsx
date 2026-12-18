import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { PetCompanionActivityState } from '@/components/pets/state/buildPetCompanionActivityState';
import type { Settings } from '@/sync/domains/settings/settings';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { resetDesktopPetTemporaryVisibilityForTests } from '@/components/pets/desktop/visibility/desktopPetTemporaryVisibility';

type AccountPetsSettingsSubset = Pick<
    Settings,
    'petsEnabled' | 'petsDesktopOverlayDefaultEnabled' | 'petsDesktopOverlayDefaultVisibilityMode'
>;

type LocalPetsSettingsSubset = Pick<
    LocalSettings,
    | 'petsEnabledOverride'
    | 'desktopPetOverlayEnabledOverride'
    | 'desktopPetOverlayVisibilityModeOverride'
    | 'desktopPetOverlayAnchor'
    | 'desktopPetOverlayLocked'
> & { petsCompanionSizeScale: number; petsCompanionWidthPx?: number };

const desktopRuntimeProps = vi.hoisted(() => ({
    calls: [] as Record<string, unknown>[],
}));
const routerPushMock = vi.hoisted(() => vi.fn());
const listenDesktopPetOverlayShowMainWindowRequestedMock = vi.hoisted(() =>
    vi.fn(async (_handler: (payload: { reason?: string; targetSessionId?: string }) => void | Promise<void>) => () => {}),
);
const listenDesktopPetOverlayTrayActionRequestedMock = vi.hoisted(() =>
    vi.fn(async (_handler: (payload: { item?: unknown }) => void | Promise<void>) => () => {}),
);
const listenDesktopPetOverlayHideRequestedMock = vi.hoisted(() =>
    vi.fn(async (_handler: () => void) => () => {}),
);
const executePetOverlayMainWindowActionMock = vi.hoisted(() => vi.fn(async (): Promise<any> => ({ ok: true })));
const localRpcMock = vi.hoisted(() => vi.fn());
const petDiscoveryState = vi.hoisted(() => ({
    current: { status: 'ready', defaultPetAvailable: false, hasSettled: true } as {
        status: string;
        defaultPetAvailable: boolean;
        hasSettled: boolean;
    },
}));
const inspectionState = vi.hoisted(() => ({ current: { status: 'pending' } as any }));
const activeServerState = vi.hoisted(() => ({
    current: { serverId: '', serverUrl: '', activeLocalRelayUrl: null as string | null, generation: 1 },
}));
const accountScopeState = vi.hoisted(() => ({
    current: null as { serverId: string; accountId: string } | null,
}));
const createDefaultActionExecutorMock = vi.hoisted(() =>
    vi.fn(() => ({
        execute: executePetOverlayMainWindowActionMock,
    })),
);
const featureState = vi.hoisted(() => ({
    companionEnabled: true,
}));
const platformState = vi.hoisted(() => ({
    os: 'web',
    tauri: true,
}));
const activityState = vi.hoisted((): { current: PetCompanionActivityState } => ({
    current: {
        state: 'running',
        reason: 'running',
        sessionId: 'session-running',
        trayItems: [
            {
                id: 'running:session-running:live',
                dismissKey: 'running:session-running:live',
                sessionId: 'session-running',
                status: 'running',
                priority: 0,
                title: 'Running session',
                subtitle: null,
                activityAtMs: null,
                expiresAtMs: null,
                actions: {
                    open: true,
                    dismiss: true,
                    quickReply: true,
                },
            },
        ],
    },
}));
const accountSettingsState = vi.hoisted((): { current: AccountPetsSettingsSubset } => ({
    current: {
        petsEnabled: true,
        petsDesktopOverlayDefaultEnabled: true,
        petsDesktopOverlayDefaultVisibilityMode: 'alwaysWhenEnabled',
    },
}));
const localSettingsState = vi.hoisted((): { current: LocalPetsSettingsSubset } => ({
    current: {
        petsEnabledOverride: 'inherit',
        desktopPetOverlayEnabledOverride: 'inherit',
        desktopPetOverlayVisibilityModeOverride: 'inherit',
        desktopPetOverlayAnchor: 'bottomRight',
        desktopPetOverlayLocked: false,
        petsCompanionSizeScale: 1,
        petsCompanionWidthPx: 92,
    },
}));

vi.mock('expo-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('expo-router')>();
    return {
        ...actual,
        useRouter: () => ({ push: routerPushMock }),
    };
});

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Platform: {
            ...actual.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => platformState.tauri,
}));

vi.mock('@/utils/platform/desktopLocalSourcePet', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/desktopLocalSourcePet')>();
    return {
        ...actual,
        callDesktopLocalSourcePetRpc: localRpcMock,
    };
});

vi.mock('@/setup/useDesktopLocalInspection', () => ({
    useDesktopLocalInspection: () => ({ inspection: inspectionState.current, refresh: () => undefined }),
}));

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => activeServerState.current,
}));

vi.mock('@/components/pets/desktop/runtime/DesktopPetOverlayRuntime', () => ({
    DesktopPetOverlayRuntime: (props: Record<string, unknown>) => {
        desktopRuntimeProps.calls.push(props);
        return React.createElement('DesktopPetOverlayRuntime', props);
    },
}));

vi.mock('@/components/pets/desktop/bridge/desktopPetOverlayBridge', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/pets/desktop/bridge/desktopPetOverlayBridge')>();
    return {
        ...actual,
        listenDesktopPetOverlayShowMainWindowRequested: listenDesktopPetOverlayShowMainWindowRequestedMock,
        listenDesktopPetOverlayTrayActionRequested: listenDesktopPetOverlayTrayActionRequestedMock,
        listenDesktopPetOverlayHideRequested: listenDesktopPetOverlayHideRequestedMock,
    };
});

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: createDefaultActionExecutorMock,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache', () => ({
    resolveServerIdForSessionIdFromLocalCache: (sessionId: string) => (sessionId === 'session-from-tray' ? 'server-pets' : null),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'pets.companion' && featureState.companionEnabled,
}));

vi.mock('@/components/pets/state/usePetCompanionActivityState', () => ({
    usePetCompanionActivityState: () => activityState.current,
}));

vi.mock('@/components/pets/source/useSelectedPetPackage', () => ({
    useSelectedPetPackage: () => ({
        enabled: true,
        source: { kind: 'builtIn', petId: 'happier-cat' },
        fallback: null,
    }),
}));

vi.mock('@/components/pets/source/desktopLocalPetDiscovery', () => ({
    useDesktopLocalPetDiscoveryState: () => petDiscoveryState.current,
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { localSettingsDefaults } = await import('@/sync/domains/settings/localSettings');
    return createStorageModuleMock({
        importOriginal,
        overrides: {
            ...actual,
            useSettings: () => ({
                ...settingsDefaults,
                ...accountSettingsState.current,
            }),
            useLocalSettings: () => ({
                ...localSettingsDefaults,
                ...localSettingsState.current,
            }),
            useActiveServerAccountScope: () => accountScopeState.current,
        },
    });
});

describe('DesktopPetOverlayRuntimeMount', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(12_000);
        activityState.current = {
            state: 'running',
            reason: 'running',
            sessionId: 'session-running',
            trayItems: [
                {
                    id: 'running:session-running:live',
                    dismissKey: 'running:session-running:live',
                    sessionId: 'session-running',
                    status: 'running',
                    priority: 0,
                    title: 'Running session',
                    subtitle: null,
                    activityAtMs: null,
                    expiresAtMs: null,
                    actions: {
                        open: true,
                        dismiss: true,
                        quickReply: true,
                    },
                },
            ],
        };
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockResolvedValue(() => {});
        listenDesktopPetOverlayTrayActionRequestedMock.mockResolvedValue(() => {});
        listenDesktopPetOverlayHideRequestedMock.mockResolvedValue(() => {});
        executePetOverlayMainWindowActionMock.mockReset();
        executePetOverlayMainWindowActionMock.mockResolvedValue({ ok: true });
        localRpcMock.mockReset();
        petDiscoveryState.current = { status: 'ready', defaultPetAvailable: false, hasSettled: true };
        inspectionState.current = { status: 'pending' };
        activeServerState.current = { serverId: '', serverUrl: '', activeLocalRelayUrl: null, generation: 1 };
        accountScopeState.current = null;
    });

    afterEach(() => {
        vi.useRealTimers();
        standardCleanup();
        desktopRuntimeProps.calls = [];
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockReset();
        listenDesktopPetOverlayTrayActionRequestedMock.mockReset();
        listenDesktopPetOverlayHideRequestedMock.mockReset();
        executePetOverlayMainWindowActionMock.mockReset();
        resetDesktopPetTemporaryVisibilityForTests();
        routerPushMock.mockReset();
        createDefaultActionExecutorMock.mockClear();
        featureState.companionEnabled = true;
        activityState.current = {
            state: 'running',
            reason: 'running',
            sessionId: 'session-running',
            trayItems: [
                {
                    id: 'running:session-running:live',
                    dismissKey: 'running:session-running:live',
                    sessionId: 'session-running',
                    status: 'running',
                    priority: 0,
                    title: 'Running session',
                    subtitle: null,
                    activityAtMs: null,
                    expiresAtMs: null,
                    actions: {
                        open: true,
                        dismiss: true,
                        quickReply: true,
                    },
                },
            ],
        };
        accountSettingsState.current = {
            petsEnabled: true,
            petsDesktopOverlayDefaultEnabled: true,
            petsDesktopOverlayDefaultVisibilityMode: 'alwaysWhenEnabled',
        };
        localSettingsState.current = {
            petsEnabledOverride: 'inherit',
            desktopPetOverlayEnabledOverride: 'inherit',
            desktopPetOverlayVisibilityModeOverride: 'inherit',
            desktopPetOverlayAnchor: 'bottomRight',
            desktopPetOverlayLocked: false,
            petsCompanionSizeScale: 1,
            petsCompanionWidthPx: 92,
        };
        platformState.os = 'web';
        platformState.tauri = true;
        localRpcMock.mockReset();
        inspectionState.current = { status: 'pending' };
        activeServerState.current = { serverId: '', serverUrl: '', activeLocalRelayUrl: null, generation: 1 };
        accountScopeState.current = null;
        delete (globalThis as Partial<{ window: unknown }>).window;
    });

    it('mounts the desktop runtime without a hidden duplicate companion surface in the main app tree', async () => {
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: true,
            policy: {
                enabled: true,
                visibilityMode: 'alwaysWhenEnabled',
                alwaysOnTop: false,
                inputLocked: false,
                anchor: 'bottomRight',
            },
        });
        expect(desktopRuntimeProps.calls[0]?.window).toEqual({
            width: expect.any(Number),
            height: expect.any(Number),
        });
        expect((desktopRuntimeProps.calls[0]?.window as { width: number }).width).toBeGreaterThanOrEqual(320);
        expect((desktopRuntimeProps.calls[0]?.window as { height: number }).height).toBeGreaterThanOrEqual(280);
    });


    it('waits for desktop-local pet discovery before showing the overlay and syncs the selected local pet', async () => {
        petDiscoveryState.current = { status: 'loading', defaultPetAvailable: false, hasSettled: false };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const first = await renderScreen(<DesktopPetOverlayRuntimeMount />);
        const loadingCall = desktopRuntimeProps.calls.at(-1);
        expect(loadingCall).toMatchObject({ visible: false, expanded: false });
        expect(loadingCall?.desktopLocalPet).toBeUndefined();
        standardCleanup();

        petDiscoveryState.current = { status: 'ready', defaultPetAvailable: true, hasSettled: true };
        desktopRuntimeProps.calls = [];
        await renderScreen(<DesktopPetOverlayRuntimeMount />);
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({
            visible: true,
            desktopLocalPet: { kind: 'builtIn', petId: 'happier-cat' },
            policy: { alwaysOnTop: false },
        });
    });

    it('opens the pet settings section for a manage-pets native request', async () => {
        let requestHandler: ((payload: { reason?: string; targetSessionId?: string }) => void | Promise<void>) | null = null;
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockImplementation(async (handler) => {
            requestHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);
        expect(requestHandler).not.toBeNull();

        await act(async () => {
            await requestHandler?.({ reason: 'manage-pets' });
        });

        expect(routerPushMock).toHaveBeenCalledWith('/settings/pets?section=desktop-overlay');
        expect(executePetOverlayMainWindowActionMock).not.toHaveBeenCalled();
    });

    it('opens the sources and sessions settings for an open-sources native request', async () => {
        let requestHandler: ((payload: { reason?: string; targetSessionId?: string }) => void | Promise<void>) | null = null;
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockImplementation(async (handler) => {
            requestHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);
        expect(requestHandler).not.toBeNull();

        await act(async () => {
            await requestHandler?.({ reason: 'open-sources' });
        });

        expect(routerPushMock).toHaveBeenCalledWith('/settings/external-sources?section=sources');
        expect(executePetOverlayMainWindowActionMock).not.toHaveBeenCalled();
    });

    it('opens tray target sessions from native main-window requests in the main app runtime', async () => {
        let requestHandler: ((payload: { targetSessionId?: string }) => void | Promise<void>) | null = null;
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockImplementation(async (handler) => {
            requestHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(listenDesktopPetOverlayShowMainWindowRequestedMock).toHaveBeenCalledTimes(1);
        expect(createDefaultActionExecutorMock).toHaveBeenCalledWith(expect.objectContaining({
            resolveServerIdForSessionId: expect.any(Function),
            openSession: expect.any(Function),
        }));
        expect(requestHandler).not.toBeNull();

        await act(async () => {
            await requestHandler?.({ targetSessionId: 'session-from-tray' });
        });

        expect(executePetOverlayMainWindowActionMock).toHaveBeenCalledWith(
            'session.open',
            { sessionId: 'session-from-tray' },
            { defaultSessionId: 'session-from-tray' },
        );
        routerPushMock.mockClear();
    });

    it('shows the desktop pet overlay when enabled even if the companion is idle', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'alwaysWhenEnabled',
            },
        });
        expect((desktopRuntimeProps.calls[0]?.window as { width: number }).width).toBeLessThan(192);
        expect((desktopRuntimeProps.calls[0]?.window as { height: number }).height).toBeLessThan(208);
    });

    it.each([
        {
            label: 'desktop overlay off while in-app pets stay on',
            account: { petsEnabled: true, petsDesktopOverlayDefaultEnabled: true },
            local: { petsEnabledOverride: 'inherit', desktopPetOverlayEnabledOverride: 'disabled' },
            expectedEnabled: false,
        },
        {
            label: 'in-app pets off disables an explicitly enabled desktop overlay',
            account: { petsEnabled: false, petsDesktopOverlayDefaultEnabled: true },
            local: { petsEnabledOverride: 'disabled', desktopPetOverlayEnabledOverride: 'enabled' },
            expectedEnabled: false,
        },
        {
            label: 'in-app pets and desktop overlay both enabled',
            account: { petsEnabled: true, petsDesktopOverlayDefaultEnabled: false },
            local: { petsEnabledOverride: 'enabled', desktopPetOverlayEnabledOverride: 'enabled' },
            expectedEnabled: true,
        },
    ] as const)('renders the observable desktop overlay state for switch combination: $label', async ({ account, local, expectedEnabled }) => {
        accountSettingsState.current = {
            ...accountSettingsState.current,
            ...account,
            petsDesktopOverlayDefaultVisibilityMode: 'alwaysWhenEnabled',
        };
        localSettingsState.current = {
            ...localSettingsState.current,
            ...local,
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: expectedEnabled,
            expanded: expectedEnabled,
            policy: {
                enabled: expectedEnabled,
            },
        });
    });

    it('sizes the compact desktop overlay window from the actual pixel width preference', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        localSettingsState.current = {
            ...localSettingsState.current,
            petsCompanionWidthPx: 138,
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]?.window).toEqual({
            width: 162,
            height: 174,
        });
    });

    it('supports the maximum 224px desktop pet width without clipping', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        localSettingsState.current = {
            ...localSettingsState.current,
            petsCompanionWidthPx: 224,
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]?.window).toEqual({
            width: 248,
            height: 267,
        });
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            desktopPetWidthPx: 224,
        });
    });

    it('temporarily hides the overlay without persisting settings and restores on a native show event', async () => {
        let hideHandler: (() => void) | null = null;
        listenDesktopPetOverlayHideRequestedMock.mockImplementation(async (handler) => {
            hideHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');
        const { showDesktopPetFromTemporaryHide } = await import(
            '@/components/pets/desktop/visibility/desktopPetTemporaryVisibility'
        );

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({ visible: true });

        await act(async () => {
            hideHandler?.();
        });
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({
            visible: false,
            expanded: false,
        });
        expect(desktopRuntimeProps.calls.at(-1)?.window).toEqual({ width: 116, height: 124 });

        await act(async () => {
            showDesktopPetFromTemporaryHide();
        });
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({ visible: true });

        await act(async () => {
            hideHandler?.();
        });
        localSettingsState.current = {
            ...localSettingsState.current,
            desktopPetOverlayEnabledOverride: 'disabled',
        };
        await screen.update(<DesktopPetOverlayRuntimeMount />);
        localSettingsState.current = {
            ...localSettingsState.current,
            desktopPetOverlayEnabledOverride: 'enabled',
        };
        await screen.update(<DesktopPetOverlayRuntimeMount />);
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({ visible: true });
    });

    it('keeps attention-or-active overlays visible for active idle sessions', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: 'session-active-idle',
            trayItems: [],
        };
        accountSettingsState.current = {
            ...accountSettingsState.current,
            petsDesktopOverlayDefaultVisibilityMode: 'attentionOrActive',
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'attentionOrActive',
            },
        });
    });

    it('hides attention-or-active overlays when there is no active or attention-bearing session', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        accountSettingsState.current = {
            ...accountSettingsState.current,
            petsDesktopOverlayDefaultVisibilityMode: 'attentionOrActive',
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: false,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'attentionOrActive',
            },
        });
    });

    it('does not sync overlay state from inside the pet overlay window route', async () => {
        Object.defineProperty(globalThis, 'window', {
            value: {
                location: {
                    href: 'http://localhost:8081/desktop/pet-overlay?desktopPetOverlayWindow=1',
                },
            },
            configurable: true,
            writable: true,
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls).toHaveLength(0);
    });

    it('does not mount the desktop overlay runtime in ordinary browser web', async () => {
        platformState.tauri = false;
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls).toHaveLength(0);
    });

    it('executes overlay tray actions in the main window with the trusted main association', async () => {
        inspectionState.current = {
            status: 'resolved',
            facts: {
                auth: {
                    credentialState: 'valid', validatedAccountId: 'account-1', accountId: 'account-1',
                    accountLabel: null, machineId: 'machine-1',
                },
                server: { serverUrl: 'https://example.test', publicServerUrl: null, localServerUrl: null, comparableKey: null },
                service: { installed: true, running: true, autostart: 'at-login', targetMode: 'default-following' },
                runtimeConvergence: {
                    controlReachable: true, serviceOwnsRunningDaemon: true, machineIdMatches: true, cliVersionMatches: true,
                },
            },
            serviceRows: [{
                relayUrl: 'https://example.test', state: 'connected', appManaged: true,
                serving: 'default-following', actions: ['restart', 'stop'],
            }],
        };
        activeServerState.current = { serverId: 'server-1', serverUrl: 'https://example.test', activeLocalRelayUrl: null, generation: 1 };
        accountScopeState.current = { serverId: 'server-1', accountId: 'account-1' };
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === 'externalSources.openSession') return { ok: true, opened: 'application' };
            return { ok: true };
        });
        let trayHandler: ((payload: { item?: unknown }) => void | Promise<void>) | null = null;
        listenDesktopPetOverlayTrayActionRequestedMock.mockImplementation(async (handler) => {
            trayHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');
        await renderScreen(<DesktopPetOverlayRuntimeMount />);
        expect(trayHandler).not.toBeNull();
        const externalItem = {
            id: 'external:codex:native-1:run-1:review:2',
            dismissKey: 'external:codex:native-1:run-1:review:2',
            sessionId: 'native-1',
            status: 'review',
            priority: 2,
            title: 'External item from overlay',
            subtitle: null,
            activityAtMs: 2_000,
            expiresAtMs: null,
            actions: { open: true, dismiss: true, quickReply: false },
            origin: 'external',
            machineId: 'machine-1',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68A879',
            unread: true,
        };
        await act(async () => {
            await trayHandler?.({ item: externalItem });
        });
        expect(localRpcMock).toHaveBeenCalledWith('externalSources.openSession', {
            sourceId: 'codex', sessionId: 'native-1', runId: 'run-1',
        });
        expect(localRpcMock).not.toHaveBeenCalledWith('externalSources.markRead', expect.anything());
        expect(executePetOverlayMainWindowActionMock).not.toHaveBeenCalled();

        // A stale machine item is rejected instead of opening another machine's task.
        localRpcMock.mockClear();
        await act(async () => {
            await trayHandler?.({ item: { ...externalItem, machineId: 'machine-stale' } });
        });
        expect(localRpcMock).not.toHaveBeenCalled();

        // Managed navigation runs once in the main window; merged external read waits for success.
        let releaseNavigation!: (value: any) => void;
        executePetOverlayMainWindowActionMock.mockImplementationOnce(() => new Promise((resolve) => {
            releaseNavigation = resolve;
        }));
        localRpcMock.mockClear();
        localRpcMock.mockImplementation(async (method: string) => {
            if (method === 'externalSources.markRead') return { ok: true };
            throw new Error(`Unexpected ${method}`);
        });
        const managedItem = {
            ...externalItem,
            id: 'running:managed-1:live',
            dismissKey: 'running:managed-1:live',
            sessionId: 'managed-1',
            status: 'running',
            origin: 'managed',
            sourceId: 'work-codex',
            mergedExternalReadTargets: [{ sourceId: 'work-codex', sessionId: 'native-1', runId: 'run-1' }],
        };
        let pending: Promise<void> | void = undefined;
        await act(async () => {
            pending = trayHandler?.({ item: managedItem });
            await Promise.resolve();
        });
        expect(executePetOverlayMainWindowActionMock).toHaveBeenCalledTimes(1);
        expect(executePetOverlayMainWindowActionMock).toHaveBeenCalledWith(
            'session.open',
            { sessionId: 'managed-1' },
            { defaultSessionId: 'managed-1' },
        );
        expect(localRpcMock).not.toHaveBeenCalledWith('externalSources.markRead', expect.anything());
        localRpcMock.mockClear();
        await act(async () => {
            releaseNavigation({ ok: true, result: null });
            await pending;
        });
        expect(localRpcMock).toHaveBeenCalledWith('externalSources.markRead', {
            sourceId: 'work-codex', sessionId: 'native-1', runId: 'run-1',
        });

        // Navigation failure leaves merged external unread untouched.
        localRpcMock.mockClear();
        executePetOverlayMainWindowActionMock.mockResolvedValueOnce({
            ok: false, errorCode: 'not_found', error: 'missing',
        });
        await act(async () => {
            await trayHandler?.({ item: managedItem });
        });
        expect(executePetOverlayMainWindowActionMock).toHaveBeenCalledTimes(2);
        expect(localRpcMock).not.toHaveBeenCalledWith('externalSources.markRead', expect.anything());
    });
});
