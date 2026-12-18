import * as React from 'react';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import {
    requestDesktopPetOverlayHide,
    requestDesktopPetOverlayQuit,
    requestDesktopPetOverlayTrayAction,
    showMainWindowFromDesktopPetOverlay,
} from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';

import {
    requestDesktopPetOverlayTrayItem,
    sendDesktopPetOverlayQuickReply,
    tuckDesktopPetOverlay,
} from './desktopPetOverlayActions';

export function useDesktopPetOverlayActions(): Readonly<{
    openTrayItem: (item: PetCompanionTrayItem) => Promise<void>;
    quickReply: (item: PetCompanionTrayItem, message: string) => Promise<void>;
    openSources: () => void;
    hide: () => void;
    tuck: () => void;
    managePets: () => void;
    quit: () => void;
}> {
    const applyLocalSettings = useApplyLocalSettings();
    const executor = React.useMemo(() => createDefaultActionExecutor(), []);

    const openTrayItem = React.useCallback(async (item: PetCompanionTrayItem) => {
        await requestDesktopPetOverlayTrayItem({
            item,
            requestMainWindow: requestDesktopPetOverlayTrayAction,
        });
    }, []);

    const quickReply = React.useCallback(async (item: PetCompanionTrayItem, message: string) => {
        await sendDesktopPetOverlayQuickReply({ item, message, executor });
    }, [executor]);

    const openSources = React.useCallback(() => {
        void showMainWindowFromDesktopPetOverlay({ reason: 'open-sources' });
    }, []);

    const hide = React.useCallback(() => {
        void requestDesktopPetOverlayHide().catch(() => undefined);
    }, []);

    const tuck = React.useCallback(() => {
        tuckDesktopPetOverlay({ applyLocalSettings });
    }, [applyLocalSettings]);

    const managePets = React.useCallback(() => {
        void showMainWindowFromDesktopPetOverlay({ reason: 'manage-pets' });
    }, []);

    const quit = React.useCallback(() => {
        void requestDesktopPetOverlayQuit().catch(() => undefined);
    }, []);

    return { openTrayItem, quickReply, openSources, hide, tuck, managePets, quit };
}
