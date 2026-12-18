import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { DEFAULT_BUILT_IN_PET_ID } from '@/components/pets/builtIns/builtInPetRegistry';
import {
    usePetCompanionActivityModel,
    usePetCompanionTrayDismissals,
    type PetCompanionActivityModel,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { DesktopPetOverlayContextActions } from '@/components/pets/desktop/actions/DesktopPetOverlayContextActions';
import { useDesktopPetOverlayActions } from '@/components/pets/desktop/actions/useDesktopPetOverlayActions';
import {
    type DesktopPetOverlayMeasurementElementResolver,
    type DesktopPetOverlayMeasuredLayout,
    type DesktopPetOverlayMeasuredRect,
    type DesktopPetOverlayNativeLayoutState,
    useDesktopPetOverlayMeasuredLayout,
} from '@/components/pets/desktop/layout/useDesktopPetOverlayMeasuredLayout';
import { DesktopPetOverlayTray } from '@/components/pets/desktop/tray/DesktopPetOverlayTray';
import { PET_VELOCITY_SAMPLE_WINDOW_MS } from '@/components/pets/interaction/petPointerDragConfig';
import {
    type PetPointerDragEnd,
    type PetPointerDragMove,
    type PetPointerDragRelease,
    type PetPointerDragStart,
    usePetPointerDragSession,
} from '@/components/pets/interaction/usePetPointerDragSession';
import { PetCompanionSurface } from '@/components/pets/render/PetCompanionSurface';
import { usePetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import type { SelectedPetPackageSource } from '@/components/pets/source/resolveSelectedPetPackage';
import { useRuntimeActive } from '@/hooks/runtime/useRuntimeActive';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useLocalSettings } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { applyDesktopPetOverlayTransparentDocumentBackground } from './DesktopPetOverlayTransparentDocumentBackground';
import {
    applyDesktopPetOverlayDragDelta,
    endDesktopPetOverlayDragSession,
    getDesktopPetOverlayWindowState,
    listenDesktopPetOverlayNativeMouse,
    listenDesktopPetOverlayWindowState,
    releaseDesktopPetOverlayDragVelocity,
    startDesktopPetOverlayDragSession,
    syncDesktopPetOverlayElementMetrics,
} from '../bridge/desktopPetOverlayBridge';
import {
    DESKTOP_PET_OVERLAY_CONTEXT_BOTTOM_GAP_PX,
    DESKTOP_PET_OVERLAY_CONTEXT_MASCOT_TOP_OVERLAP_PX,
    DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX,
    DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    DESKTOP_PET_OVERLAY_TRAY_GAP_PX,
    resolveDesktopPetOverlayGeometryFromWidthPx,
} from '../desktopPetOverlayGeometry';
import {
    normalizePetCompanionWidthPx,
    resolvePetCompanionWidthPxPreference,
} from '@/sync/domains/pets/companionSizeScale';

const CONTEXT_ACTION_SIZE_PX = 30;
const PET_TRAY_ITEM_KEY_ATTRIBUTE = 'data-pet-tray-item-key';

export type DesktopPetOverlayRouteProps = Readonly<{
    activityModel?: PetCompanionActivityModel | null;
    activitySource?: 'local' | 'native';
    nativeLayoutState?: DesktopPetOverlayNativeLayoutState | null;
    measurementElementResolver?: DesktopPetOverlayMeasurementElementResolver;
    onMeasuredLayoutChange?: (layout: DesktopPetOverlayMeasuredLayout) => void;
}>;

function isPetCompanionActivityModel(value: unknown): value is PetCompanionActivityModel {
    if (!value || typeof value !== 'object') return false;
    const record = value as Partial<PetCompanionActivityModel>;
    return (
        typeof record.state === 'string'
        && typeof record.reason === 'string'
        && (typeof record.sessionId === 'string' || record.sessionId === null)
        && Array.isArray(record.trayItems)
    );
}

function rectStyle(rect: DesktopPetOverlayMeasuredRect): ViewStyle {
    return {
        position: 'absolute',
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
    };
}

function trayRectStyle(
    rect: DesktopPetOverlayMeasuredRect,
    layout: DesktopPetOverlayNativeLayoutState,
): ViewStyle {
    const baseStyle: ViewStyle = {
        position: 'absolute',
        left: rect.x,
        width: rect.width,
    };
    if (layout.placement === 'bottomStart' || layout.placement === 'bottomEnd') {
        return {
            ...baseStyle,
            top: rect.y,
        };
    }
    return {
        ...baseStyle,
        bottom: layout.window.height - rect.y - rect.height,
    };
}

function normalizeNativeLayoutRect(rect: unknown): DesktopPetOverlayMeasuredRect | null {
    if (!rect || typeof rect !== 'object') return null;
    const record = rect as Record<string, unknown>;
    const x = typeof record.x === 'number' ? record.x : record.left;
    const y = typeof record.y === 'number' ? record.y : record.top;
    if (
        typeof x !== 'number'
        || typeof y !== 'number'
        || typeof record.width !== 'number'
        || typeof record.height !== 'number'
    ) {
        return null;
    }
    return {
        x,
        y,
        width: record.width,
        height: record.height,
    };
}

function normalizeNativeLayoutState(layout: unknown): DesktopPetOverlayNativeLayoutState | null {
    if (!layout || typeof layout !== 'object') return null;
    const record = layout as Record<string, unknown>;
    const windowRecord = record.window;
    if (!windowRecord || typeof windowRecord !== 'object') return null;
    const windowSize = windowRecord as Record<string, unknown>;
    const mascot = normalizeNativeLayoutRect(record.mascot);
    const controls = normalizeNativeLayoutRect(record.controls);
    if (
        typeof windowSize.width !== 'number'
        || typeof windowSize.height !== 'number'
        || !mascot
        || !controls
    ) {
        return null;
    }
    return {
        placement: typeof record.placement === 'string' ? record.placement : undefined,
        window: {
            width: windowSize.width,
            height: windowSize.height,
        },
        mascot,
        tray: record.tray === null ? null : normalizeNativeLayoutRect(record.tray),
        controls,
    };
}

function resolveNativeHoveredTrayItemKey(point: Readonly<{ x: number; y: number }>): string | null {
    const documentRef = globalThis.document;
    if (!documentRef || typeof documentRef.elementFromPoint !== 'function') return null;
    const element = documentRef.elementFromPoint(point.x, point.y);
    const trayItem = element?.closest?.(`[${PET_TRAY_ITEM_KEY_ATTRIBUTE}]`);
    const itemKey = trayItem?.getAttribute?.(PET_TRAY_ITEM_KEY_ATTRIBUTE)?.trim();
    return itemKey || null;
}

export function DesktopPetOverlayRoute(props: DesktopPetOverlayRouteProps = {}): React.ReactElement {
    React.useLayoutEffect(() => applyDesktopPetOverlayTransparentDocumentBackground(), []);
    if (props.activitySource === 'native') {
        return <DesktopPetOverlayRouteWithNativeActivity {...props} />;
    }
    return <DesktopPetOverlayRouteWithLocalActivity {...props} />;
}

type DesktopPetOverlayRouteContentProps = DesktopPetOverlayRouteProps & Readonly<{
    activity: PetCompanionActivityModel;
    onDismissTrayItem: (item: PetCompanionTrayItem) => void;
    selectedPetSourceOverride?: SelectedPetPackageSource | null;
    desktopPetWidthPxOverride?: number;
}>;

function normalizeDesktopPetOverlaySelectedPet(raw: unknown): SelectedPetPackageSource | null {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    if (record.kind === 'builtIn') {
        return typeof record.petId === 'string' && record.petId.trim().length > 0
            ? { kind: 'builtIn', petId: record.petId }
            : null;
    }
    if (
        record.kind !== 'detectedCodexHome'
        && record.kind !== 'happierManagedLocal'
        && record.kind !== 'localDirectory'
    ) {
        return null;
    }
    if (typeof record.sourceKey !== 'string' || record.sourceKey.trim().length === 0) return null;
    const mediaType = record.mediaType === 'image/png' || record.mediaType === 'image/webp'
        ? record.mediaType
        : undefined;
    return {
        kind: record.kind,
        sourceKey: record.sourceKey,
        ...(typeof record.petId === 'string' ? { petId: record.petId } : {}),
        ...(typeof record.displayName === 'string' ? { displayName: record.displayName } : {}),
        ...(mediaType ? { mediaType } : {}),
        ...(typeof record.digest === 'string' ? { digest: record.digest } : {}),
        ...(record.desktopLocal === true ? { desktopLocal: true as const } : {}),
    };
}

function readActivityFromWindowStatePayload(payload: unknown): PetCompanionActivityModel | null {
    if (!payload || typeof payload !== 'object') return null;
    const activity = (payload as { activity?: unknown }).activity;
    return isPetCompanionActivityModel(activity) ? activity : null;
}

function useNativeDesktopPetOverlayWindowState(): Readonly<{
    activity: PetCompanionActivityModel | null;
    layout: DesktopPetOverlayNativeLayoutState | null;
    desktopLocalPet: SelectedPetPackageSource | null | undefined;
    desktopPetWidthPx: number | null;
}> {
    const [activity, setActivity] = React.useState<PetCompanionActivityModel | null>(null);
    const [layout, setLayout] = React.useState<DesktopPetOverlayNativeLayoutState | null>(null);
    const [desktopLocalPet, setDesktopLocalPet] = React.useState<SelectedPetPackageSource | null | undefined>(undefined);
    const [desktopPetWidthPx, setDesktopPetWidthPx] = React.useState<number | null>(null);

    React.useEffect(() => {
        let active = true;
        let unsubscribe: (() => void) | null = null;
        const applyPayload = (payload: unknown) => {
            if (!active) return;
            const record = payload && typeof payload === 'object'
                ? payload as Record<string, unknown>
                : null;
            setLayout(normalizeNativeLayoutState(record?.layout));
            if (record && Object.hasOwn(record, 'desktopLocalPet')) {
                setDesktopLocalPet(normalizeDesktopPetOverlaySelectedPet(record.desktopLocalPet));
            }
            if (record && Object.hasOwn(record, 'desktopPetWidthPx')) {
                const widthPx = record.desktopPetWidthPx;
                setDesktopPetWidthPx(typeof widthPx === 'number' && Number.isFinite(widthPx)
                    ? normalizePetCompanionWidthPx(widthPx)
                    : null);
            }
            const nextActivity = readActivityFromWindowStatePayload(payload);
            if (nextActivity) {
                setActivity(nextActivity);
            }
        };

        void getDesktopPetOverlayWindowState()
            .then(applyPayload)
            .catch(() => undefined);
        void listenDesktopPetOverlayWindowState(applyPayload)
            .then((nextUnsubscribe) => {
                if (!active) {
                    nextUnsubscribe();
                    return;
                }
                unsubscribe = nextUnsubscribe;
            })
            .catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, []);

    return { activity, layout, desktopLocalPet, desktopPetWidthPx };
}

function DesktopPetOverlayRouteWithNativeActivity(props: DesktopPetOverlayRouteProps): React.ReactElement {
    const localSettings = useLocalSettings();
    const native = useNativeDesktopPetOverlayWindowState();
    const { dismissTrayItem } = usePetCompanionTrayDismissals();
    const effectiveWidthPx = native.desktopPetWidthPx ?? resolvePetCompanionWidthPxPreference(localSettings);
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometryFromWidthPx(effectiveWidthPx),
        [effectiveWidthPx],
    );
    const activity = props.activityModel ?? native.activity;
    if (!activity) {
        return (
            <View
                style={[
                    styles.root,
                    { width: geometry.windowWidth, height: geometry.windowHeight },
                ]}
                testID="desktop-pet-overlay-root"
            />
        );
    }

    return (
        <DesktopPetOverlayRouteContent
            {...props}
            nativeLayoutState={props.nativeLayoutState ?? native.layout}
            activity={activity}
            onDismissTrayItem={dismissTrayItem}
            selectedPetSourceOverride={native.desktopLocalPet}
            desktopPetWidthPxOverride={native.desktopPetWidthPx ?? undefined}
        />
    );
}

function DesktopPetOverlayRouteWithLocalActivity(props: DesktopPetOverlayRouteProps): React.ReactElement {
    const { dismissedTrayItemKeys, dismissTrayItem } = usePetCompanionTrayDismissals();
    const localActivity = usePetCompanionActivityModel({ dismissedTrayItemKeys });
    const activity = props.activityModel ?? localActivity;
    return (
        <DesktopPetOverlayRouteContent
            {...props}
            activity={activity}
            onDismissTrayItem={dismissTrayItem}
        />
    );
}

function DesktopPetOverlayRouteContent(props: DesktopPetOverlayRouteContentProps): React.ReactElement {
    const [nativeLayoutState, setNativeLayoutState] = React.useState<DesktopPetOverlayNativeLayoutState | null>(
        () => props.nativeLayoutState ?? null,
    );
    React.useEffect(() => {
        if (props.nativeLayoutState !== undefined) {
            setNativeLayoutState(props.nativeLayoutState);
        }
    }, [props.nativeLayoutState]);
    React.useEffect(() => {
        if (props.nativeLayoutState !== undefined) return undefined;
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayWindowState((payload) => {
            if (!active) return;
            setNativeLayoutState(normalizeNativeLayoutState((payload as { layout?: unknown }).layout));
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [props.nativeLayoutState]);
    const localSelectedPetPackage = useSelectedPetPackage();
    const selectedPetPackage = props.selectedPetSourceOverride !== undefined
        ? {
            enabled: props.selectedPetSourceOverride !== null,
            source: props.selectedPetSourceOverride,
            fallback: null,
        }
        : localSelectedPetPackage;
    const localSettings = useLocalSettings();
    const effectiveWidthPx = props.desktopPetWidthPxOverride !== undefined
        ? normalizePetCompanionWidthPx(props.desktopPetWidthPxOverride)
        : resolvePetCompanionWidthPxPreference(localSettings);
    const activity = props.activity;
    const reducedMotion = useReducedMotionPreference();
    const runtimeActive = useRuntimeActive();
    const [trayOpen, setTrayOpen] = React.useState(false);
    const [trayExpanded, setTrayExpanded] = React.useState(false);
    const [contextMenuTrigger, setContextMenuTrigger] = React.useState(0);
    const [mascotHovered, setMascotHovered] = React.useState(false);
    const [nativeHoveredItemKey, setNativeHoveredItemKey] = React.useState<string | null>(null);
    const trayItemCount = activity.trayItems.length;
    const actions = useDesktopPetOverlayActions();
    const petVisible = selectedPetPackage.enabled && selectedPetPackage.source !== null;
    const hasTrayItems = petVisible && trayItemCount > 0;
    const spritesheet = usePetSpritesheetSourceResult(
        selectedPetPackage.source,
        DEFAULT_BUILT_IN_PET_ID,
        { fallbackWhileLoading: false },
    );
    const spritesheetSource = spritesheet.source;
    // Rust validates drag commands against an active pointer, so preserve IPC order across async Tauri invokes.
    const dragCommandQueueRef = React.useRef<Promise<void>>(Promise.resolve());
    const enqueueDragCommand = React.useCallback((command: () => Promise<void>) => {
        const queuedCommand = dragCommandQueueRef.current
            .catch(() => undefined)
            .then(command);
        dragCommandQueueRef.current = queuedCommand.catch(() => undefined);
    }, []);
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometryFromWidthPx(effectiveWidthPx),
        [effectiveWidthPx],
    );
    const handleDragStart = React.useCallback((start: PetPointerDragStart) => {
        enqueueDragCommand(() => startDesktopPetOverlayDragSession({
            pointerId: start.pointerId,
            screenX: start.screenX,
            screenY: start.screenY,
            startedAtMs: start.startedAtMs,
        }));
    }, [enqueueDragCommand]);
    const handleDragMove = React.useCallback((move: PetPointerDragMove) => {
        if (move.coordinateSpace !== 'screen') return;
        enqueueDragCommand(() => applyDesktopPetOverlayDragDelta({
            pointerId: move.pointerId,
            dx: move.deltaX,
            dy: move.deltaY,
            coordinateSpace: 'screen',
        }));
    }, [enqueueDragCommand]);
    const handleDragEnd = React.useCallback((end: PetPointerDragEnd) => {
        enqueueDragCommand(() => endDesktopPetOverlayDragSession({
            pointerId: end.pointerId,
            cancelled: end.cancelled,
            screenX: end.screenX,
            screenY: end.screenY,
        }));
    }, [enqueueDragCommand]);
    const handleDragRelease = React.useCallback((release: PetPointerDragRelease) => {
        enqueueDragCommand(() => releaseDesktopPetOverlayDragVelocity({
            pointerId: release.pointerId,
            vx: release.velocityX,
            vy: release.velocityY,
            sampleWindowMs: PET_VELOCITY_SAMPLE_WINDOW_MS,
        }));
    }, [enqueueDragCommand]);
    const handleActivate = React.useCallback(() => {
        if (!hasTrayItems) return;
        if (trayOpen && trayExpanded) {
            setTrayExpanded(false);
            return;
        }
        setTrayOpen(true);
        setTrayExpanded(trayItemCount > 1);
    }, [hasTrayItems, trayExpanded, trayItemCount, trayOpen]);
    const handleMascotContextMenu = React.useCallback((event?: {
        preventDefault?: () => void;
        stopPropagation?: () => void;
    }) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setContextMenuTrigger((current) => current + 1);
    }, []);
    React.useEffect(() => {
        if (!petVisible) setMascotHovered(false);
    }, [petVisible]);
    const drag = usePetPointerDragSession({
        coordinateSpace: 'screen',
        onDragStart: handleDragStart,
        onDragMove: handleDragMove,
        onDragEnd: handleDragEnd,
        onDragRelease: handleDragRelease,
        onActivate: handleActivate,
    });
    React.useEffect(() => {
        setTrayOpen((current) => {
            if (trayItemCount === 0) return false;
            return current || trayItemCount > 0;
        });
        if (trayItemCount <= 1) setTrayExpanded(false);
    }, [trayItemCount]);
    React.useEffect(() => {
        if (!hasTrayItems || !trayOpen) return undefined;
        const target = (globalThis as {
            document?: {
                addEventListener?: (type: string, listener: (event: any) => void) => void;
                removeEventListener?: (type: string, listener: (event: any) => void) => void;
            };
            window?: {
                addEventListener?: (type: string, listener: (event: any) => void) => void;
                removeEventListener?: (type: string, listener: (event: any) => void) => void;
            };
        }).document ?? (globalThis as { window?: any }).window;
        if (!target?.addEventListener || !target?.removeEventListener) return undefined;
        const handleKeyDown = (event: { key?: string; preventDefault?: () => void; stopPropagation?: () => void }) => {
            if (event.key !== 'Escape') return;
            event.preventDefault?.();
            event.stopPropagation?.();
            if (trayItemCount > 1) {
                setTrayExpanded(false);
                return;
            }
            setTrayOpen(false);
            setTrayExpanded(false);
        };
        target.addEventListener('keydown', handleKeyDown);
        return () => {
            target.removeEventListener?.('keydown', handleKeyDown);
        };
    }, [hasTrayItems, trayExpanded, trayItemCount, trayOpen]);

    React.useEffect(() => {
        if (!hasTrayItems) {
            setNativeHoveredItemKey(null);
            return undefined;
        }
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayNativeMouse((payload) => {
            if (!active) return;
            if (!payload.inside) {
                setNativeHoveredItemKey(null);
                return;
            }
            setNativeHoveredItemKey(resolveNativeHoveredTrayItemKey(payload));
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [hasTrayItems]);
    const invalidateNativeLayoutState = React.useCallback(() => {
        setNativeLayoutState(null);
    }, []);
    const trayVisible = hasTrayItems && trayOpen;
    const resolvedNativeLayoutState = nativeLayoutState && (!trayVisible || nativeLayoutState.tray)
        ? nativeLayoutState
        : null;
    const windowSize = React.useMemo(
        () => {
            if (resolvedNativeLayoutState) return resolvedNativeLayoutState.window;
            return hasTrayItems
                ? { width: geometry.expandedWindowWidth, height: geometry.expandedWindowHeight }
                : { width: geometry.spriteWidth, height: geometry.spriteHeight };
        },
        [
            geometry.expandedWindowHeight,
            geometry.expandedWindowWidth,
            geometry.spriteHeight,
            geometry.spriteWidth,
            hasTrayItems,
            resolvedNativeLayoutState,
        ],
    );
    const mascotStyle = resolvedNativeLayoutState
        ? rectStyle(resolvedNativeLayoutState.mascot)
        : [
            styles.state,
            {
                width: geometry.spriteWidth,
                height: geometry.spriteHeight,
            },
            hasTrayItems ? styles.stateExpanded : styles.stateCompact,
        ];
    const trayStyle = resolvedNativeLayoutState?.tray
        ? trayRectStyle(resolvedNativeLayoutState.tray, resolvedNativeLayoutState)
        : [
            styles.tray,
            {
                bottom:
                    geometry.spriteHeight
                    + DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX
                    + DESKTOP_PET_OVERLAY_TRAY_GAP_PX,
            },
        ];
    const contextActionsStyle = resolvedNativeLayoutState
        ? rectStyle({
            ...resolvedNativeLayoutState.controls,
            width: resolvedNativeLayoutState.controls.width || CONTEXT_ACTION_SIZE_PX,
            height: resolvedNativeLayoutState.controls.height || CONTEXT_ACTION_SIZE_PX,
        })
        : hasTrayItems
            ? [
                styles.contextExpanded,
                {
                    bottom:
                        geometry.spriteHeight
                        + DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX
                        + DESKTOP_PET_OVERLAY_CONTEXT_BOTTOM_GAP_PX
                        - DESKTOP_PET_OVERLAY_CONTEXT_MASCOT_TOP_OVERLAP_PX,
                },
            ]
            : styles.contextCompact;
    useDesktopPetOverlayMeasuredLayout({
        enabled: petVisible,
        trayVisible,
        hasTrayItems,
        geometry,
        windowSize,
        elementResolver: props.measurementElementResolver,
        onMeasuredLayoutChange: props.onMeasuredLayoutChange,
        onElementMetricsChange: (metrics) => {
            void syncDesktopPetOverlayElementMetrics(metrics);
        },
    });

    return (
        <View
            style={[
                styles.root,
                { width: windowSize.width, height: windowSize.height },
            ]}
            testID="desktop-pet-overlay-root"
        >
            {petVisible ? (
                <PetCompanionSurface
                    state={drag.dragState ?? (mascotHovered ? 'jumping' : activity.state)}
                    reducedMotion={reducedMotion}
                    active={runtimeActive}
                    animationSpeeds={localSettings.petsAnimationSpeeds}
                    stateStyle={mascotStyle}
                    hitboxTestID="desktop-pet-overlay-hitbox"
                    spriteTestID="desktop-pet-overlay-sprite"
                    spritesheetSource={spritesheetSource}
                    atlasHeight={spritesheet.atlasHeight}
                    scale={geometry.scale}
                    dragTargetRef={drag.dragTargetRef}
                    pointerHandlers={drag.pointerHandlers}
                    accessibilityLabel={t('settingsPets.desktopOverlayTitle')}
                    onActivate={handleActivate}
                    onHoverIn={() => setMascotHovered(true)}
                    onHoverOut={() => setMascotHovered(false)}
                    onContextMenu={handleMascotContextMenu}
                    shouldSuppressPress={drag.shouldSuppressPress}
                />
            ) : null}
            {hasTrayItems ? (
                <DesktopPetOverlayTray
                    items={activity.trayItems}
                    open={trayOpen}
                    expanded={trayExpanded}
                    onExpandedChange={setTrayExpanded}
                    onOpenItem={actions.openTrayItem}
                    onDismissItem={props.onDismissTrayItem}
                    onQuickReply={actions.quickReply}
                    onInteractionLayoutChange={invalidateNativeLayoutState}
                    externalActiveItemKey={nativeHoveredItemKey}
                    capsuleOpacity={localSettings.desktopPetOverlayCapsuleOpacity}
                    style={trayStyle}
                />
            ) : null}
            {petVisible ? (
                <DesktopPetOverlayContextActions
                    trayCount={trayItemCount}
                    trayOpen={trayOpen}
                    onTrayOpenChange={(open) => {
                        setTrayOpen(open);
                        if (!open) setTrayExpanded(false);
                    }}
                    onOpenSources={actions.openSources}
                    onHide={actions.hide}
                    onManage={actions.managePets}
                    onQuit={actions.quit}
                    openTrigger={contextMenuTrigger}
                    hideTrigger={!hasTrayItems}
                    style={contextActionsStyle}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    root: {
        backgroundColor: 'transparent',
        position: 'relative',
        overflow: 'hidden',
    },
    state: {
        position: 'absolute',
        alignItems: 'center',
        justifyContent: 'center',
    },
    stateCompact: {
        right: 0,
        bottom: 0,
    },
    stateExpanded: {
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
        bottom: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX,
    },
    tray: {
        position: 'absolute',
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    },
    contextCompact: {
        right: 14,
        top: 22,
    },
    contextExpanded: {
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    },
});
