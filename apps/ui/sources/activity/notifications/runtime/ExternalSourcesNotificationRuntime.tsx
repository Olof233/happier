import * as React from 'react';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesTakeNoticesResponseV1Schema,
    type ExternalSourceNoticeV1,
} from '@happier-dev/protocol';

import { resolveManagedExternalIdentity } from '@/sync/domains/session/identity/managedExternalIdentity';
import {
    storage,
    useActiveServerAccountScope,
    useLocalSetting,
} from '@/sync/domains/state/storage';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

import { useDesktopLocalSourcePetAssociation } from '@/components/pets/external/desktopLocalSourcePetAssociation';
import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import { getDesktopLocalChatSnapshot } from '@/desktop/local/desktopLocalChatStore';
import { notifyExternalSourceNotice } from './activityLocalNotificationBus';
import {
    clearActivityNotificationDeliveryDedup,
    rememberExternalNotificationDelivered,
    wasExternalNotificationDelivered,
    wasManagedNotificationDelivered,
    type ActivityNotificationDeliveryCategory,
} from './activityNotificationDedup';
import { getCurrentAuth, useOptionalAuth } from '@/auth/context/AuthContext';

export const EXTERNAL_SOURCES_NOTICE_POLL_INTERVAL_MS = 2000;
const SEEN_NOTICE_LIMIT = 1000;

type ExternalNoticeWithTarget = ExternalSourceNoticeV1 & Readonly<{
    machineId: string;
    desktopLocal?: boolean;
}>;

/**
 * Managed native execution is authoritative when the same provider session/turn is
 * already represented in the session list (including the lightweight renderable
 * projection). Hook reminders for that run must not produce a second notification.
 * The machine identity must match exactly; an unassociated local sidecar uses its
 * synthetic identity and therefore never guesses another device's managed task.
 */
export function shouldPreferManagedExternalNotice(
    notice: ExternalNoticeWithTarget,
    state: ReturnType<typeof storage.getState> = storage.getState(),
    options?: Readonly<{ localMachineId?: string | null }>,
): boolean {
    if (!notice.machineId) return false;
    const localMachineId = typeof options?.localMachineId === 'string' && options.localMachineId.trim()
        ? options.localMachineId.trim()
        : notice.machineId === DESKTOP_LOCAL_SCOPE_MACHINE_ID
            ? DESKTOP_LOCAL_SCOPE_MACHINE_ID
            : null;
    const candidates = [
        ...Object.values(state.sessions ?? {}),
        ...Object.values(state.sessionListRenderables ?? {}),
    ];
    for (const session of candidates) {
        const identity = resolveManagedExternalIdentity({
            metadata: session.metadata,
            latestTurnId: 'latestTurnId' in session ? session.latestTurnId : null,
            sessionTurns: 'sessionTurns' in session ? session.sessionTurns : null,
        });
        if (
            identity.machineId === notice.machineId
            && identity.sourceAdapter === notice.sourceAdapter
            && identity.nativeSessionId === notice.sessionId
            && identity.providerTurnId === notice.runId
        ) {
            return true;
        }
    }
    for (const session of getDesktopLocalChatSnapshot().sessions) {
        const run = session.lastRun;
        const runId = typeof run?.runId === 'string' && run.runId.trim()
            ? run.runId.trim()
            : `local:${session.id}:${Math.max(1, run?.sequence ?? session.runSeq ?? 1)}`;
        if (!run) continue;
        const mappedNative = session.providerSessions?.[run.provider]?.nativeSessionId;
        const topLevelNative = run.provider === session.provider ? session.nativeSessionId : undefined;
        const nativeSessionId = mappedNative ?? topLevelNative ?? run.nativeSessionId;
        if (
            identityMatchesNotice(notice, {
                sourceAdapter: run.provider,
                nativeSessionId,
                runId,
            }, localMachineId)
        ) return true;
    }
    return false;
}

function identityMatchesNotice(
    notice: Pick<ExternalNoticeWithTarget, 'machineId' | 'sourceAdapter' | 'sessionId' | 'runId'>,
    local: Readonly<{ sourceAdapter: string; nativeSessionId?: string | null; runId: string }>,
    localMachineId: string | null,
): boolean {
    return Boolean(
        notice.machineId
        && localMachineId
        && notice.machineId === localMachineId
        && notice.sourceAdapter === local.sourceAdapter
        && local.nativeSessionId === notice.sessionId
        && local.runId === notice.runId,
    );
}

function externalNoticeDeliveryCategory(kind: ExternalSourceNoticeV1['kind']): ActivityNotificationDeliveryCategory {
    return kind === 'completed' || kind === 'failed' || kind === 'cancelled' ? 'terminal' : 'attention';
}

function trustedAccountBoundaryKey(
    authenticated: boolean,
    accountScope: ReturnType<typeof useActiveServerAccountScope>,
): string | null {
    if (!authenticated || !accountScope) return null;
    const serverId = typeof accountScope.serverId === 'string' ? accountScope.serverId.trim() : '';
    const accountId = typeof accountScope.accountId === 'string' ? accountScope.accountId.trim() : '';
    return serverId && accountId ? JSON.stringify([serverId, accountId]) : null;
}

/**
 * Only the desktop Tauri consumer may drain this device's local external-source outbox.
 * Web/mobile clients render nothing here, so they cannot steal local TAKE_NOTICES.
 * Local reminders do not require an account: never-signed-in and offline users still receive
 * new local-source reminders when device notifications are enabled. Account isolation uses only
 * the trusted active-server/account scope (never credentials or tokens): leaving that account
 * scope (logout or A→B) drains the first response and clears cross-account dedup state, while
 * same-account machine association/inspection refreshes keep their in-flight poll delivery.
 * Missing auth context is never treated as authenticated, and account-machine association is
 * used only with a trusted authenticated account boundary plus local daemon proof.
 */
export function ExternalSourcesNotificationRuntime(): null {
    const desktopLocalNotificationsEnabled = useLocalSetting('desktopLocalNotificationsEnabled');
    const localDesktop = isDesktopLocalSourcePetTarget();
    const localAssociation = useDesktopLocalSourcePetAssociation();
    const activeAccountScope = useActiveServerAccountScope();
    const auth = useOptionalAuth() ?? getCurrentAuth();
    const authenticated = auth?.isAuthenticated === true;
    const accountBoundaryKey = trustedAccountBoundaryKey(authenticated, activeAccountScope);
    const deliverNotices = localDesktop && desktopLocalNotificationsEnabled === true;
    const noticeMachineId = localDesktop && authenticated && accountBoundaryKey !== null
        ? localAssociation.associatedMachineId ?? DESKTOP_LOCAL_SCOPE_MACHINE_ID
        : DESKTOP_LOCAL_SCOPE_MACHINE_ID;
    const noticeMachineIdRef = React.useRef(noticeMachineId);
    noticeMachineIdRef.current = noticeMachineId;
    const scopeKey = localDesktop
        ? JSON.stringify([
            'externalSourcesNotice',
            authenticated ? 'authenticated' : 'signed-out',
            accountBoundaryKey ?? 'unavailable',
        ])
        : 'disabled';
    const mountedRef = React.useRef(true);
    const activeScopeKeyRef = React.useRef(scopeKey);
    activeScopeKeyRef.current = scopeKey;
    const previousAccountBoundaryKeyRef = React.useRef(accountBoundaryKey);
    const pendingScopeDrainRef = React.useRef(false);
    const inFlightScopeKeyRef = React.useRef<string | null>(null);
    const seenNoticeKeysRef = React.useRef(new Set<string>());

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        const previousBoundaryKey = previousAccountBoundaryKeyRef.current;
        if (previousBoundaryKey !== accountBoundaryKey) {
            if (previousBoundaryKey !== null) {
                pendingScopeDrainRef.current = true;
                seenNoticeKeysRef.current.clear();
                clearActivityNotificationDeliveryDedup();
            }
            previousAccountBoundaryKeyRef.current = accountBoundaryKey;
        }
    }, [accountBoundaryKey]);

    React.useEffect(() => {
        if (!localDesktop) return undefined;
        let stopped = false;
        const poll = async () => {
            if (stopped) return;
            const requestScopeKey = scopeKey;
            if (activeScopeKeyRef.current !== requestScopeKey) return;
            if (inFlightScopeKeyRef.current === requestScopeKey) return;
            inFlightScopeKeyRef.current = requestScopeKey;
            try {
                const raw = await callExternalSourcesRpc<unknown>(
                    EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES,
                    {},
                    {
                        machineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
                        serverId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
                    },
                );
                if (!mountedRef.current || stopped || activeScopeKeyRef.current !== requestScopeKey) return;
                const parsed = ExternalSourcesTakeNoticesResponseV1Schema.safeParse(raw);
                if (!parsed.success || !parsed.data.ok) return;
                if (pendingScopeDrainRef.current) {
                    pendingScopeDrainRef.current = false;
                    return;
                }
                const currentNoticeMachineId = noticeMachineIdRef.current;
                for (const notice of parsed.data.notices) {
                    if (!deliverNotices) continue;
                    if (seenNoticeKeysRef.current.has(notice.key)) continue;
                    seenNoticeKeysRef.current.add(notice.key);
                    if (seenNoticeKeysRef.current.size > SEEN_NOTICE_LIMIT) {
                        const oldest = seenNoticeKeysRef.current.values().next().value;
                        if (oldest !== undefined) seenNoticeKeysRef.current.delete(oldest);
                    }
                    if (!notice.localChatSessionId && shouldPreferManagedExternalNotice({
                        ...notice,
                        machineId: currentNoticeMachineId,
                        desktopLocal: true,
                    }, undefined, { localMachineId: currentNoticeMachineId })) {
                        continue;
                    }
                    const category = externalNoticeDeliveryCategory(notice.kind);
                    const identity = {
                        machineId: currentNoticeMachineId,
                        sourceAdapter: notice.sourceAdapter,
                        sessionId: notice.sessionId,
                        runId: notice.runId,
                    };
                    if (
                        wasManagedNotificationDelivered(identity, category)
                        || wasExternalNotificationDelivered(identity, category)
                    ) {
                        continue;
                    }
                    rememberExternalNotificationDelivered(identity, category);
                    notifyExternalSourceNotice({
                        ...notice,
                        machineId: currentNoticeMachineId,
                        serverId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
                        desktopLocal: true,
                        noticeKind: notice.kind,
                        ...(notice.localChatSessionId ? { localChatSessionId: notice.localChatSessionId } : {}),
                        ...(notice.localChatRunSequence ? { localChatRunSequence: notice.localChatRunSequence } : {}),
                    });
                }
            } catch {
                // Keep polling; a transient failure must not invent or drop local state.
            } finally {
                if (inFlightScopeKeyRef.current === requestScopeKey) {
                    inFlightScopeKeyRef.current = null;
                }
            }
        };
        void poll();
        const timer = setInterval(() => {
            void poll();
        }, EXTERNAL_SOURCES_NOTICE_POLL_INTERVAL_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [deliverNotices, localDesktop, scopeKey]);

    return null;
}
