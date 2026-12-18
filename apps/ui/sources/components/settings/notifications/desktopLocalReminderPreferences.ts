import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesConfigMutationResponseV1Schema,
    ExternalSourcesSnapshotResponseV1Schema,
} from '@happier-dev/protocol';

import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

const desktopLocalScope = {
    machineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    serverId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
} as const;

/**
 * The desktop-local settings UI exposes one reminder switch even though local-chat delivery and
 * external-source notice generation are persisted by separate owners. Write both stores while
 * preserving the other external-source notification preferences.
 */
export async function saveDesktopLocalExternalReminderEnabled(enabled: boolean): Promise<boolean> {
    if (!isDesktopLocalSourcePetTarget()) return false;
    try {
        const rawSnapshot = await callExternalSourcesRpc<unknown>(
            EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
            {},
            desktopLocalScope,
        );
        const parsedSnapshot = ExternalSourcesSnapshotResponseV1Schema.safeParse(rawSnapshot);
        if (!parsedSnapshot.success || !parsedSnapshot.data.ok) return false;
        const rawSave = await callExternalSourcesRpc<unknown>(
            EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS,
            {
                notifications: {
                    ...parsedSnapshot.data.notifications,
                    enabled,
                },
            },
            desktopLocalScope,
        );
        const parsedSave = ExternalSourcesConfigMutationResponseV1Schema.safeParse(rawSave);
        return parsedSave.success && parsedSave.data.ok;
    } catch {
        return false;
    }
}
