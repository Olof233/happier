import * as React from 'react';

import type { ActionExecuteResult } from '@happier-dev/protocol';
import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourceSessionOpenResponseV1Schema,
    type ExternalSourceSessionActionRequestV1,
} from '@happier-dev/protocol';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

import { useDesktopLocalSourcePetAssociation } from './desktopLocalSourcePetAssociation';
import { callExternalSourcesRpc } from './externalSourcesRpc';

function useExternalSourcesMachineTarget(): Readonly<{
    targetMachineId: string;
    targetServerId: string;
    itemMachineId: string;
    localDesktop: boolean;
    scopeKey: string;
    activeScopeKeyRef: React.MutableRefObject<string>;
}> {
    const localDesktop = isDesktopLocalSourcePetTarget();
    const localAssociation = useDesktopLocalSourcePetAssociation();
    const targetMachineId = DESKTOP_LOCAL_SCOPE_MACHINE_ID;
    const itemMachineId = localAssociation.itemMachineId;
    const targetServerId = DESKTOP_LOCAL_SCOPE_SERVER_ID;
    const scopeKey = localDesktop ? localAssociation.scopeKey : 'disabled';
    const activeScopeKeyRef = React.useRef(scopeKey);
    activeScopeKeyRef.current = scopeKey;
    return { targetMachineId, targetServerId, itemMachineId, localDesktop, scopeKey, activeScopeKeyRef };
}

function isStaleExternalTarget(item: PetCompanionTrayItem, itemMachineId: string): boolean {
    return Boolean(item.machineId && item.machineId !== itemMachineId);
}

/**
 * Opens an external read-only session through the local daemon, using the
 * verified precise session URL or application fallback. The daemon clears the
 * unread marker only after the OS reports a successful open, so a failed launch
 * returns a failure result and leaves the capsule in place.
 */
export function useOpenExternalSourceTrayItem(): (item: PetCompanionTrayItem) => Promise<ActionExecuteResult> {
    const { targetMachineId, targetServerId, itemMachineId, localDesktop, scopeKey, activeScopeKeyRef } = useExternalSourcesMachineTarget();

    return React.useCallback(async (item: PetCompanionTrayItem): Promise<ActionExecuteResult> => {
        if (item.origin !== 'external' || !item.sourceId || !item.nativeSessionId) {
            return {
                ok: false,
                errorCode: 'invalid_request',
                error: 'External source session is missing its source identity.',
            };
        }
        if (!localDesktop || !targetMachineId || !targetServerId || activeScopeKeyRef.current !== scopeKey) {
            return {
                ok: false,
                errorCode: 'no_machine_target',
                error: 'No reachable machine is available to open the external session.',
            };
        }
        if (isStaleExternalTarget(item, itemMachineId)) {
            return {
                ok: false,
                errorCode: 'stale_target',
                error: 'The external session belongs to a different machine.',
            };
        }
        const payload: ExternalSourceSessionActionRequestV1 = {
            sourceId: item.sourceId,
            sessionId: item.nativeSessionId,
            ...(item.runId ? { runId: item.runId } : {}),
        };
        try {
            const raw = await callExternalSourcesRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION,
                payload,
                { machineId: targetMachineId, serverId: targetServerId },
            );
            if (activeScopeKeyRef.current !== scopeKey) {
                return {
                    ok: false,
                    errorCode: 'stale_target',
                    error: 'The external session target changed while opening.',
                };
            }
            const parsed = ExternalSourceSessionOpenResponseV1Schema.safeParse(raw);
            if (!parsed.success) {
                return {
                    ok: false,
                    errorCode: 'invalid_response',
                    error: 'External source open returned an invalid response.',
                };
            }
            if (!parsed.data.ok) {
                return {
                    ok: false,
                    errorCode: parsed.data.errorCode,
                    error: parsed.data.error,
                };
            }
            return { ok: true, result: { opened: parsed.data.opened } };
        } catch {
            return {
                ok: false,
                errorCode: 'launch_failed',
                error: 'Unable to open the external application.',
            };
        }
    }, [activeScopeKeyRef, itemMachineId, localDesktop, scopeKey, targetMachineId, targetServerId]);
}

/**
 * A managed capsule can shadow a same-identity external capsule. Once the
 * managed session opens successfully, acknowledge the shadowed external unread
 * marker through the daemon's read action without opening the external app.
 */
export function useMarkShadowedExternalSourcesRead(): (item: PetCompanionTrayItem) => Promise<void> {
    const { targetMachineId, targetServerId, itemMachineId, localDesktop, scopeKey, activeScopeKeyRef } = useExternalSourcesMachineTarget();

    return React.useCallback(async (item: PetCompanionTrayItem): Promise<void> => {
        const targets = item.mergedExternalReadTargets ?? [];
        if (
            targets.length === 0
            || !localDesktop
            || !targetMachineId
            || !targetServerId
            || activeScopeKeyRef.current !== scopeKey
            || isStaleExternalTarget(item, itemMachineId)
        ) return;
        await Promise.all(targets.map(async (target) => {
            if (activeScopeKeyRef.current !== scopeKey) return;
            try {
                await callExternalSourcesRpc<unknown>(
                    EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
                    target,
                    { machineId: targetMachineId, serverId: targetServerId },
                );
            } catch {
                // Read acknowledgement is best effort after the managed open succeeded.
            }
        }));
    }, [activeScopeKeyRef, itemMachineId, localDesktop, scopeKey, targetMachineId, targetServerId]);
}
