import * as React from 'react';
import { Platform } from 'react-native';
import { useRouter } from 'expo-router';

import {
    resolveDesktopPetOverlayGeometryFromWidthPx,
} from '@/components/pets/desktop/desktopPetOverlayGeometry';
import { resolvePetCompanionWidthPxPreference } from '@/sync/domains/pets/companionSizeScale';
import {
    listenDesktopPetOverlayHideRequested,
    listenDesktopPetOverlayShowMainWindowRequested,
    listenDesktopPetOverlayTrayActionRequested,
} from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import {
    hideDesktopPetTemporarily,
    showDesktopPetFromTemporaryHide,
    useDesktopPetTemporarilyHidden,
} from '@/components/pets/desktop/visibility/desktopPetTemporaryVisibility';
import {
    openDesktopPetOverlayTrayItem,
    parseDesktopPetOverlayTrayActionItem,
} from '@/components/pets/desktop/actions/desktopPetOverlayActions';
import {
    useMarkShadowedExternalSourcesRead,
    useOpenExternalSourceTrayItem,
} from '@/components/pets/external/useOpenExternalSourceTrayItem';
import { useOpenLocalChatTrayItem } from '@/desktop/local/useOpenLocalChatTrayItem';
import { DesktopPetOverlayRuntime } from '@/components/pets/desktop/runtime/DesktopPetOverlayRuntime';
import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import { resolveDesktopPetOverlayPolicy } from '@/components/pets/desktop/policy/resolveDesktopPetOverlayPolicy';
import { buildPetCompanionActivityState } from '@/components/pets/state/buildPetCompanionActivityState';
import {
    usePetCompanionActivityState,
    type PetCompanionActivityState,
} from '@/components/pets/state/usePetCompanionActivityState';
import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { useDesktopLocalPetDiscoveryState } from '@/components/pets/source/desktopLocalPetDiscovery';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { storage, useLocalSettings, useSettings } from '@/sync/domains/state/storage';
import { isTauriDesktop } from '@/utils/platform/tauri';
import { isDesktopLocalMode } from '@/utils/platform/desktopLocalMode';
import type { SelectedPetPackageSource } from '@/components/pets/source/resolveSelectedPetPackage';
import type { DesktopPetOverlaySelectedPetPayload } from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';

const EMPTY_DESKTOP_PET_ACTIVITY: PetCompanionActivityState = {
    state: 'idle',
    reason: 'idle',
    sessionId: null,
    trayItems: [],
};

function toDesktopLocalPetPayload(source: SelectedPetPackageSource | null): DesktopPetOverlaySelectedPetPayload | null {
    if (!source) return null;
    if (source.kind === 'builtIn') return { kind: 'builtIn', petId: source.petId };
    if (source.kind === 'accountPet') return null;
    return {
        kind: source.kind,
        sourceKey: source.sourceKey,
        ...(source.petId ? { petId: source.petId } : {}),
        ...(source.displayName ? { displayName: source.displayName } : {}),
        ...(source.mediaType ? { mediaType: source.mediaType } : {}),
        ...(source.digest ? { digest: source.digest } : {}),
        ...(source.desktopLocal === true ? { desktopLocal: true as const } : {}),
    };
}

function shouldShowDesktopPetOverlay(params: Readonly<{
    policy: ReturnType<typeof resolveDesktopPetOverlayPolicy>;
    activity: ReturnType<typeof buildPetCompanionActivityState>;
}>): boolean {
    if (!params.policy.enabled) return false;
    if (params.policy.visibilityMode === 'alwaysWhenEnabled') return true;
    if (params.policy.visibilityMode === 'attentionOnly') {
        return params.activity.state === 'waiting' || params.activity.state === 'failed' || params.activity.state === 'review';
    }
    return params.activity.state !== 'idle' || params.activity.sessionId !== null;
}

function useDesktopPetOverlayMainWindowRequests(): void {
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const openExternal = useOpenExternalSourceTrayItem();
    const openLocal = useOpenLocalChatTrayItem();
    const markShadowedExternalSourcesRead = useMarkShadowedExternalSourcesRead();
    const actionExecutor = React.useMemo(
        () => createDefaultActionExecutor({
            resolveServerIdForSessionId: resolveServerIdForSessionIdFromLocalCache,
            openSession: async (sessionId) => {
                const state = storage.getState() as { sessions?: Record<string, unknown> } | undefined;
                if (!state?.sessions || !Object.hasOwn(state.sessions, sessionId)) {
                    throw new Error('session_not_found');
                }
                await navigateToSession(sessionId);
            },
        }),
        [navigateToSession],
    );

    React.useEffect(() => {
        let active = true;
        let unsubscribeWindow: (() => void) | null = null;
        let unsubscribeTrayAction: (() => void) | null = null;
        let unsubscribeHide: (() => void) | null = null;

        const runManagedItem = async (item: PetCompanionTrayItem) => {
            await openDesktopPetOverlayTrayItem({
                item,
                executor: actionExecutor,
                openExternal,
                openLocal,
                markShadowedExternalSourcesRead,
            });
        };

        listenDesktopPetOverlayShowMainWindowRequested((payload) => {
            if (payload.reason === 'manage-pets') {
                router.push('/settings/pets?section=desktop-overlay' as never);
                return;
            }
            if (payload.reason === 'open-sources') {
                router.push('/settings/external-sources?section=sources' as never);
                return;
            }
            const sessionId = typeof payload.targetSessionId === 'string' ? payload.targetSessionId.trim() : '';
            if (!sessionId) return;
            const legacyManagedItem: PetCompanionTrayItem = {
                id: `managed:${sessionId}`,
                dismissKey: `managed:${sessionId}`,
                sessionId,
                status: 'running',
                priority: 0,
                title: sessionId,
                subtitle: null,
                activityAtMs: null,
                expiresAtMs: null,
                actions: { open: true, dismiss: true, quickReply: false },
                origin: 'managed',
            };
            void runManagedItem(legacyManagedItem);
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribeWindow = nextUnsubscribe;
        }).catch(() => undefined);

        listenDesktopPetOverlayTrayActionRequested((payload) => {
            const item = parseDesktopPetOverlayTrayActionItem(payload?.item);
            if (!item) return;
            return runManagedItem(item);
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribeTrayAction = nextUnsubscribe;
        }).catch(() => undefined);

        listenDesktopPetOverlayHideRequested(() => {
            hideDesktopPetTemporarily();
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribeHide = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribeWindow?.();
            unsubscribeTrayAction?.();
            unsubscribeHide?.();
        };
    }, [actionExecutor, markShadowedExternalSourcesRead, openExternal, openLocal, router]);
}

export function DesktopPetOverlayRuntimeMount(): React.ReactElement | null {
    if (Platform.OS !== 'web' || !isTauriDesktop() || isDesktopPetOverlayWindowContext()) {
        return null;
    }

    return <TauriDesktopPetOverlayRuntimeMount />;
}

function TauriDesktopPetOverlayRuntimeMount(): React.ReactElement {
    const settings = useSettings();
    const localSettings = useLocalSettings();
    const selectedPetPackage = useSelectedPetPackage();
    const desktopLocal = isDesktopLocalMode();
    const petDiscovery = useDesktopLocalPetDiscoveryState();
    const temporarilyHidden = useDesktopPetTemporarilyHidden();
    useDesktopPetOverlayMainWindowRequests();
    const policy = React.useMemo(() => resolveDesktopPetOverlayPolicy({
        accountSettings: settings,
        localSettings,
        desktopLocal,
    }), [desktopLocal, localSettings, settings]);
    React.useEffect(() => {
        if (!policy.enabled) showDesktopPetFromTemporaryHide();
    }, [policy.enabled]);
    const desktopLocalPet = React.useMemo(
        () => desktopLocal ? toDesktopLocalPetPayload(selectedPetPackage.source) : null,
        [desktopLocal, selectedPetPackage.source],
    );
    const desktopPetWidthPx = React.useMemo(
        () => resolvePetCompanionWidthPxPreference(localSettings),
        [localSettings.petsCompanionSizeScale, localSettings.petsCompanionWidthPx],
    );
    const compactGeometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometryFromWidthPx(desktopPetWidthPx),
        [desktopPetWidthPx],
    );
    const compactWindow = React.useMemo(() => ({
        width: compactGeometry.windowWidth,
        height: compactGeometry.windowHeight,
    }), [compactGeometry.windowHeight, compactGeometry.windowWidth]);
    const discoveryReady = !desktopLocal || petDiscovery.hasSettled;

    if (!discoveryReady || !policy.enabled || temporarilyHidden || !selectedPetPackage.enabled || !selectedPetPackage.source) {
        return (
            <DesktopPetOverlayRuntime
                visible={false}
                expanded={false}
                window={compactWindow}
                nativeMouseTrackingEnabled={false}
                activity={EMPTY_DESKTOP_PET_ACTIVITY}
                policy={policy}
                desktopPetWidthPx={desktopPetWidthPx}
                desktopLocalPet={discoveryReady ? (desktopLocalPet ?? undefined) : undefined}
            />
        );
    }

    return (
        <TauriDesktopPetOverlayActivityRuntimeMount
            localSettings={localSettings}
            policy={policy}
            desktopLocalPet={desktopLocalPet}
        />
    );
}

function TauriDesktopPetOverlayActivityRuntimeMount(props: Readonly<{
    localSettings: ReturnType<typeof useLocalSettings>;
    policy: ReturnType<typeof resolveDesktopPetOverlayPolicy>;
    desktopLocalPet: DesktopPetOverlaySelectedPetPayload | null;
}>): React.ReactElement {
    const activity = usePetCompanionActivityState();
    const visible = shouldShowDesktopPetOverlay({ policy: props.policy, activity });
    const expanded = activity.trayItems.length > 0;
    const nativeMouseTrackingEnabled =
        visible
        && props.policy.enabled
        && !props.policy.inputLocked
        && activity.trayItems.length > 0;
    const desktopPetWidthPx = React.useMemo(
        () => resolvePetCompanionWidthPxPreference(props.localSettings),
        [props.localSettings.petsCompanionSizeScale, props.localSettings.petsCompanionWidthPx],
    );
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometryFromWidthPx(desktopPetWidthPx),
        [desktopPetWidthPx],
    );
    const window = expanded
        ? {
            width: geometry.expandedWindowWidth,
            height: geometry.expandedWindowHeight,
        }
        : {
            width: geometry.windowWidth,
            height: geometry.windowHeight,
        };

    return (
        <DesktopPetOverlayRuntime
            visible={visible}
            expanded={expanded}
            window={window}
            nativeMouseTrackingEnabled={nativeMouseTrackingEnabled}
            activity={activity}
            policy={props.policy}
            desktopPetWidthPx={desktopPetWidthPx}
            desktopLocalPet={props.desktopLocalPet}
        />
    );
}
