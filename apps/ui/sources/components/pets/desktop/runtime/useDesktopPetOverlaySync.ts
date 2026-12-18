import * as React from 'react';

import { isTauriDesktop } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { syncDesktopPetOverlayState } from '../bridge/desktopPetOverlayBridge';
import type { DesktopPetOverlayPolicy } from '../policy/resolveDesktopPetOverlayPolicy';
import type { DesktopPetOverlaySelectedPetPayload } from '../bridge/desktopPetOverlayBridge';
import type { PetCompanionActivityModel } from '@/components/pets/activity';

export type DesktopPetOverlaySyncWindow = Readonly<{
    width: number;
    height: number;
}>;

export type DesktopPetOverlaySyncInput = Readonly<{
    visible: boolean;
    expanded: boolean;
    window: DesktopPetOverlaySyncWindow;
    nativeMouseTrackingEnabled: boolean;
    activity: PetCompanionActivityModel;
    policy: DesktopPetOverlayPolicy;
    desktopLocalPet?: DesktopPetOverlaySelectedPetPayload | null;
    desktopPetWidthPx?: number;
}>;

export function useDesktopPetOverlaySync(input: DesktopPetOverlaySyncInput): void {
    React.useEffect(() => {
        if (!isTauriDesktop()) {
            return;
        }

        fireAndForget(syncDesktopPetOverlayState({
            visible: input.visible && input.policy.enabled,
            expanded: input.expanded,
            window: input.window,
            nativeMouseTrackingEnabled: input.nativeMouseTrackingEnabled,
            activity: input.activity,
            ...(input.desktopLocalPet !== undefined ? { desktopLocalPet: input.desktopLocalPet } : {}),
            ...(input.desktopPetWidthPx !== undefined ? { desktopPetWidthPx: input.desktopPetWidthPx } : {}),
            policy: {
                enabled: input.policy.enabled,
                alwaysOnTop: input.policy.alwaysOnTop,
                inputLocked: input.policy.inputLocked,
                anchor: input.policy.anchor,
            },
        }), {
            tag: 'DesktopPetOverlayRuntime.sync',
        });
    }, [
        input.expanded,
        input.activity,
        input.desktopLocalPet,
        input.desktopPetWidthPx,
        input.nativeMouseTrackingEnabled,
        input.policy.alwaysOnTop,
        input.policy.anchor,
        input.policy.enabled,
        input.policy.inputLocked,
        input.visible,
        input.window.height,
        input.window.width,
    ]);
}
