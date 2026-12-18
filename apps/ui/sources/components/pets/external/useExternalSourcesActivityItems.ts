import * as React from 'react';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesSnapshotResponseV1Schema,
    type ExternalSourcePresentationKindV1,
    type ExternalSourceSessionActionRequestV1,
} from '@happier-dev/protocol';

import {
    buildExternalPetTrayItems,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

import { useDesktopLocalSourcePetAssociation } from './desktopLocalSourcePetAssociation';
import { callExternalSourcesRpc } from './externalSourcesRpc';

export const EXTERNAL_SOURCES_POLL_INTERVAL_MS = 2000;

export type ExternalSourcesActivityAvailableSession = Readonly<{
    sourceId: string;
    sessionId: string;
}>;

const EMPTY_TRAY_ITEMS: PetCompanionTrayItem[] = [];
const EMPTY_AVAILABLE_SESSIONS: ExternalSourcesActivityAvailableSession[] = [];

export type ExternalSourcesActivityItemsResult = Readonly<{
    items: PetCompanionTrayItem[];
    /** Non-archived external session identities available for local pin validation. */
    availableSessions: readonly ExternalSourcesActivityAvailableSession[];
    refresh: () => Promise<void>;
    markRead: (item: PetCompanionTrayItem) => Promise<boolean>;
}>;

async function sendExternalSessionAction(
    machineId: string,
    serverId: string,
    method: typeof EXTERNAL_SOURCES_RPC_METHODS.MARK_READ
        | typeof EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END
        | typeof EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END,
    item: PetCompanionTrayItem,
): Promise<boolean> {
    if (item.origin !== 'external' || !item.sourceId || !item.nativeSessionId) return false;
    const payload: ExternalSourceSessionActionRequestV1 = {
        sourceId: item.sourceId,
        sessionId: item.nativeSessionId,
        ...(item.runId ? { runId: item.runId } : {}),
    };
    try {
        const raw = await callExternalSourcesRpc<unknown>(method, payload, { machineId, serverId });
        return Boolean(raw && typeof raw === 'object' && (raw as { ok?: unknown }).ok === true);
    } catch {
        return false;
    }
}

/**
 * Polls the machine-local external source service and maps its read-only
 * source sessions into tray items. Failures leave the previous items alone and
 * never imply that an external task succeeded or stopped.
 */
export function useExternalSourcesActivityItems(options?: Readonly<{
    enabled?: boolean;
    dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
}>): ExternalSourcesActivityItemsResult {
    const localDesktop = isDesktopLocalSourcePetTarget();
    const localAssociation = useDesktopLocalSourcePetAssociation();
    const targetMachineId = DESKTOP_LOCAL_SCOPE_MACHINE_ID;
    const itemMachineId = localAssociation.itemMachineId;
    const targetServerId = DESKTOP_LOCAL_SCOPE_SERVER_ID;
    const scopeKey = localDesktop ? localAssociation.scopeKey : 'disabled';
    const enabled = options?.enabled !== false && localDesktop;
    const [state, setState] = React.useState<Readonly<{
        scopeKey: string;
        items: PetCompanionTrayItem[];
        availableSessions: readonly ExternalSourcesActivityAvailableSession[];
    }>>(() => ({ scopeKey, items: [], availableSessions: EMPTY_AVAILABLE_SESSIONS }));
    const mountedRef = React.useRef(true);
    const activeScopeKeyRef = React.useRef(scopeKey);
    activeScopeKeyRef.current = scopeKey;
    const requestSeqRef = React.useRef(0);
    const inFlightScopeKeyRef = React.useRef<string | null>(null);
    const dismissedKey = options?.dismissedTrayItemKeys instanceof Set
        ? [...options.dismissedTrayItemKeys].sort().join('\u001f')
        : Array.isArray(options?.dismissedTrayItemKeys)
            ? [...options.dismissedTrayItemKeys].sort().join('\u001f')
            : '';

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const fetchSnapshot = React.useCallback(async (): Promise<void> => {
        if (!enabled) return;
        const requestScopeKey = scopeKey;
        if (activeScopeKeyRef.current !== requestScopeKey) return;
        if (inFlightScopeKeyRef.current === requestScopeKey) return;
        inFlightScopeKeyRef.current = requestScopeKey;
        const requestSeq = ++requestSeqRef.current;
        try {
            const raw = await callExternalSourcesRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
                {},
                { machineId: targetMachineId, serverId: targetServerId },
            );
            const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse(raw);
            if (!parsed.success || !parsed.data.ok) return;
            if (
                !mountedRef.current
                || activeScopeKeyRef.current !== requestScopeKey
                || requestSeqRef.current !== requestSeq
            ) return;
            const next = buildExternalPetTrayItems(parsed.data.sessions.map((session) => ({
                machineId: itemMachineId,
                sourceId: session.sourceId,
                sourceAdapter: session.sourceAdapter,
                sourceName: session.sourceName,
                sourceColor: session.sourceColor,
                sessionId: session.sessionId,
                runId: session.runId,
                sequence: session.sequence,
                updatedAtMs: session.updatedAtMs,
                presentation: session.presentation as ExternalSourcePresentationKindV1,
                title: session.title,
                unread: session.unread,
            })));
            const history = parsed.data.historySessions
                ?? [...parsed.data.sessions, ...(parsed.data.stoppedSessions ?? [])];
            const seenSessions = new Set<string>();
            const availableSessions: ExternalSourcesActivityAvailableSession[] = [];
            for (const session of history) {
                const key = JSON.stringify([session.sourceId, session.sessionId]);
                if (seenSessions.has(key)) continue;
                seenSessions.add(key);
                availableSessions.push({ sourceId: session.sourceId, sessionId: session.sessionId });
            }
            setState({ scopeKey: requestScopeKey, items: next, availableSessions });
        } catch {
            // Keep the last successful snapshot for the same scope. Connectivity
            // failures are represented by the daemon's connection state, not invented here.
        } finally {
            if (inFlightScopeKeyRef.current === requestScopeKey) {
                inFlightScopeKeyRef.current = null;
            }
        }
    }, [enabled, itemMachineId, scopeKey, targetMachineId, targetServerId]);

    React.useEffect(() => {
        requestSeqRef.current += 1;
        inFlightScopeKeyRef.current = null;
        if (!enabled) {
            setState({ scopeKey, items: EMPTY_TRAY_ITEMS, availableSessions: EMPTY_AVAILABLE_SESSIONS });
            return undefined;
        }
        setState({ scopeKey, items: EMPTY_TRAY_ITEMS, availableSessions: EMPTY_AVAILABLE_SESSIONS });
        void fetchSnapshot();
        const timer = setInterval(() => {
            void fetchSnapshot();
        }, EXTERNAL_SOURCES_POLL_INTERVAL_MS);
        return () => {
            clearInterval(timer);
        };
    }, [enabled, fetchSnapshot, scopeKey]);

    const items = state.scopeKey === scopeKey ? state.items : EMPTY_TRAY_ITEMS;
    const availableSessions = state.scopeKey === scopeKey
        ? state.availableSessions
        : EMPTY_AVAILABLE_SESSIONS;

    const refresh = React.useCallback(async () => {
        await fetchSnapshot();
    }, [fetchSnapshot]);

    const markRead = React.useCallback(async (item: PetCompanionTrayItem): Promise<boolean> => {
        const requestScopeKey = scopeKey;
        if (!enabled || activeScopeKeyRef.current !== requestScopeKey) return false;
        if (item.machineId && item.machineId !== itemMachineId) return false;
        const ok = await sendExternalSessionAction(
            targetMachineId,
            targetServerId,
            EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            item,
        );
        if (!ok || !mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return false;
        await fetchSnapshot();
        return mountedRef.current && activeScopeKeyRef.current === requestScopeKey;
    }, [enabled, fetchSnapshot, itemMachineId, scopeKey, targetMachineId, targetServerId]);

    // Re-filtering locally mirrors the daemon's dismissed-key view between polls.
    const visibleItems = React.useMemo(() => {
        if (!dismissedKey) return items;
        const dismissed = new Set(dismissedKey.split('\u001f'));
        return items.filter((item) => !dismissed.has(item.dismissKey));
    }, [dismissedKey, items]);

    return { items: visibleItems, availableSessions, refresh, markRead };
}
