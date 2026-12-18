import * as React from 'react';

import {
    mergeUnifiedPetCompanionActivityModel,
    type PetCompanionActivityModel,
} from '@/components/pets/activity';
import { useLocalSetting } from '@/sync/domains/state/storage';

import { useExternalSourcesActivityItems } from './useExternalSourcesActivityItems';

/**
 * Merge the managed Happier activity model with external read-only source
 * capsules from the local daemon. Managed native events stay authoritative
 * when both report the same machine/source/native-session/run identity.
 */
export function useMergedPetCompanionActivityModel(
    managedActivity: PetCompanionActivityModel,
    options?: Readonly<{
        dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
        includeExternalSources?: boolean;
        localItems?: readonly import('@/components/pets/activity').PetCompanionTrayItem[];
    }>,
): PetCompanionActivityModel {
    const external = useExternalSourcesActivityItems({
        enabled: options?.includeExternalSources !== false,
    });
    const pinnedExternalSession = useLocalSetting('petsExternalSourcePinnedSession');
    return React.useMemo(
        () => mergeUnifiedPetCompanionActivityModel({
            managedItems: [
                ...managedActivity.trayItems,
                ...(options?.localItems ?? []),
            ],
            externalItems: external.items,
            availableExternalSessions: external.availableSessions,
            pinnedExternalSession,
            dismissedTrayItemKeys: options?.dismissedTrayItemKeys,
            fallbackSessionId: managedActivity.sessionId,
        }),
        [
            external.availableSessions,
            external.items,
            managedActivity.sessionId,
            managedActivity.trayItems,
            options?.dismissedTrayItemKeys,
            options?.localItems,
            pinnedExternalSession,
        ],
    );
}
