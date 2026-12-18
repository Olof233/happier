import * as React from 'react';
import { useRouter } from 'expo-router';

import type { ActionExecuteResult } from '@happier-dev/protocol';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { useDesktopLocalSourcePetAssociation } from '@/components/pets/external/desktopLocalSourcePetAssociation';
import { isDesktopLocalSourcePetTarget } from '@/utils/platform/desktopLocalSourcePet';

import { openDesktopLocalChatSession } from './desktopLocalChatNavigation';
import {
    desktopLocalChatActions,
    getDesktopLocalChatRunSequence,
    getDesktopLocalChatSession,
    markDesktopLocalChatRead,
} from './desktopLocalChatStore';

/**
 * Main-window owner for opening a local-chat tray item. Read state is acknowledged only after
 * the workspace route confirms that the exact local session opened and was selected.
 */
export function useOpenLocalChatTrayItem(): (item: PetCompanionTrayItem) => Promise<ActionExecuteResult> {
    const router = useRouter();
    const association = useDesktopLocalSourcePetAssociation();
    return React.useCallback(async (item: PetCompanionTrayItem): Promise<ActionExecuteResult> => {
        if (item.origin !== 'local') {
            return {
                ok: false,
                errorCode: 'invalid_request',
                error: 'Local chat session identity is missing.',
            };
        }
        if (!isDesktopLocalSourcePetTarget()) {
            return {
                ok: false,
                errorCode: 'no_machine_target',
                error: 'No reachable local workspace is available.',
            };
        }
        if (item.machineId && item.machineId !== association.itemMachineId) {
            return {
                ok: false,
                errorCode: 'stale_target',
                error: 'The local session belongs to a different machine scope.',
            };
        }
        if (!getDesktopLocalChatSession(item.sessionId)) {
            await desktopLocalChatActions.refresh();
        }
        const session = getDesktopLocalChatSession(item.sessionId);
        if (!session) {
            return {
                ok: false,
                errorCode: 'not_found',
                error: 'The local session is no longer available.',
            };
        }
        const currentRunSequence = getDesktopLocalChatRunSequence(session);
        if (item.runSequence !== undefined && item.runSequence !== currentRunSequence) {
            return {
                ok: false,
                errorCode: 'stale_target',
                error: 'The local session changed after this reminder was shown.',
            };
        }
        const itemRunId = typeof item.runId === 'string' ? item.runId.trim() : '';
        const sessionRunId = typeof session.lastRun?.runId === 'string' ? session.lastRun.runId.trim() : '';
        if (itemRunId && sessionRunId && itemRunId !== sessionRunId) {
            return {
                ok: false,
                errorCode: 'stale_target',
                error: 'The local session moved to a newer round.',
            };
        }
        if (item.runSequence === undefined) {
            return {
                ok: false,
                errorCode: 'stale_target',
                error: 'The local session round identity is missing.',
            };
        }
        const expectedRunSequence = item.runSequence;
        const opened = await openDesktopLocalChatSession(item.sessionId, router, { expectedRunSequence });
        if (!opened || !getDesktopLocalChatSession(item.sessionId)) {
            return {
                ok: false,
                errorCode: 'navigation_failed',
                error: 'The local session could not be opened.',
            };
        }
        const marked = await markDesktopLocalChatRead(item.sessionId, expectedRunSequence);
        if (!marked) {
            return {
                ok: false,
                errorCode: 'read_failed',
                error: 'The session opened, but its read state could not be saved.',
            };
        }
        return { ok: true, result: { opened: 'session' } };
    }, [association.itemMachineId, router]);
}
