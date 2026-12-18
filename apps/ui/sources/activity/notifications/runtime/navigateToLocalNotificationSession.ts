import { router } from 'expo-router';
import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourceSessionActionResponseV1Schema,
    ExternalSourcesSnapshotResponseV1Schema,
    type ExternalSourceSessionActionRequestV1,
} from '@happier-dev/protocol';

import { getCurrentAuth } from '@/auth/context/AuthContext';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import {
    callDesktopLocalSourcePetRpc,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';
import { openDesktopLocalChatSession } from '@/desktop/local/desktopLocalChatNavigation';
import {
    getDesktopLocalChatRunSequence,
    getDesktopLocalChatSession,
    markDesktopLocalChatRead,
} from '@/desktop/local/desktopLocalChatStore';
import {
    getPendingDesktopExternalSourceFocus,
    rejectDesktopExternalSourceFocus,
    requestDesktopExternalSourceFocus,
} from '@/desktop/externalSources/desktopExternalSourceFocus';
import { navigateToSessionRoute } from '@/hooks/session/navigateToSessionRoute';
import { parseNotificationTap } from '../notificationRouting';
import { navigateWithNotificationAccount } from './navigateWithNotificationAccount';
import { findSavedNotificationServerProfile } from './resolveNotificationPermissionTarget';

function readExternalSourceNotice(data: unknown): Readonly<{
    machineId: string;
    serverId: string;
    sourceId: string;
    sessionId: string;
    runId: string;
    desktopLocal: boolean;
    localChatSessionId: string | null;
    localChatRunSequence: number | null;
    accountId: string | null;
}> | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const outer = data as Record<string, unknown>;
    const notice = outer.externalSourceNotice;
    if (!notice || typeof notice !== 'object' || Array.isArray(notice)) return null;
    const record = notice as Record<string, unknown>;
    const machineId = typeof record.machineId === 'string' ? record.machineId.trim() : '';
    const serverId = typeof record.serverId === 'string' ? record.serverId.trim() : '';
    const sourceId = typeof record.sourceId === 'string' ? record.sourceId.trim() : '';
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
    const runId = typeof record.runId === 'string' ? record.runId.trim() : '';
    const desktopLocal = record.desktopLocal === true;
    const localChatSessionId = typeof record.localChatSessionId === 'string' && record.localChatSessionId.trim()
        ? record.localChatSessionId.trim()
        : null;
    const localChatRunSequence = typeof record.localChatRunSequence === 'number'
        && Number.isSafeInteger(record.localChatRunSequence)
        && record.localChatRunSequence > 0
        ? record.localChatRunSequence
        : null;
    if ((!desktopLocal && (!machineId || !serverId)) || !sourceId || !sessionId || !runId) return null;
    return {
        machineId,
        serverId,
        sourceId,
        sessionId,
        runId,
        desktopLocal,
        localChatSessionId,
        localChatRunSequence,
        accountId: typeof outer.accountId === 'string' && outer.accountId.trim() ? outer.accountId.trim() : null,
    };
}

function snapshotContainsExactExternalTarget(
    rawSnapshot: unknown,
    target: NonNullable<ReturnType<typeof readExternalSourceNotice>>,
): { unread: boolean } | null {
    const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse(rawSnapshot);
    if (!parsed.success || !parsed.data.ok) return null;
    const sessions = [
        ...parsed.data.sessions,
        ...(parsed.data.stoppedSessions ?? []),
        ...(parsed.data.historySessions ?? []),
    ];
    const match = sessions.find((session) => (
        session.sourceId === target.sourceId
        && session.sessionId === target.sessionId
        && session.runId === target.runId
    ));
    return match ? { unread: match.unread } : null;
}

async function openExternalSourceNotificationTarget(
    target: NonNullable<ReturnType<typeof readExternalSourceNotice>>,
    isDisposed: () => boolean,
): Promise<void> {
    const payload: ExternalSourceSessionActionRequestV1 = {
        sourceId: target.sourceId,
        sessionId: target.sessionId,
        runId: target.runId,
    };
    if (target.localChatSessionId) {
        if (!target.desktopLocal || !isDesktopLocalSourcePetTarget()) return;
        const current = getDesktopLocalChatSession(target.localChatSessionId);
        if (!current) return;
        // Older payloads without an exact round identity cannot prove which turn was clicked;
        // never adopt the current run or acknowledge a newer unread round.
        if (target.localChatRunSequence === null) return;
        const expectedRunSequence = target.localChatRunSequence;
        if (expectedRunSequence !== getDesktopLocalChatRunSequence(current)) return;
        const opened = await openDesktopLocalChatSession(target.localChatSessionId, router, { expectedRunSequence });
        if (!opened) return;
        const markedRead = await markDesktopLocalChatRead(target.localChatSessionId, expectedRunSequence);
        if (!markedRead) return;
        try {
            await callDesktopLocalSourcePetRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
                {
                    sourceId: target.sourceId,
                    sessionId: target.sessionId,
                    runId: target.runId,
                },
            );
        } catch {
            // The local session opened and was acknowledged; external hook read is best effort.
        }
        return;
    }
    if (!target.desktopLocal || !isDesktopLocalSourcePetTarget()) return;
    let matched: { unread: boolean } | null = null;
    try {
        const snapshot = await callDesktopLocalSourcePetRpc<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, {});
        matched = snapshotContainsExactExternalTarget(snapshot, target);
    } catch {
        return;
    }
    if (!matched || isDisposed()) return;
    const focusPromise = requestDesktopExternalSourceFocus({
        sourceId: target.sourceId,
        sessionId: target.sessionId,
        runId: target.runId,
    });
    const requestId = getPendingDesktopExternalSourceFocus()?.requestId;
    if (requestId === undefined) return;
    try {
        await Promise.resolve(router.push('/settings/external-sources?section=sources' as never));
    } catch {
        rejectDesktopExternalSourceFocus(requestId);
        return;
    }
    const confirmed = await focusPromise;
    if (!confirmed || isDisposed() || !matched.unread) return;
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, payload);
        ExternalSourceSessionActionResponseV1Schema.safeParse(raw);
    } catch {
        // A failed acknowledgement leaves the unread marker untouched.
    }
}

/** Browser and desktop local clicks share mobile notification parsing and Account admission. */
export async function navigateToLocalNotificationSession(data: unknown, isDisposed: () => boolean): Promise<void> {
    if (isDisposed()) return;
    const externalTarget = readExternalSourceNotice(data);
    if (externalTarget) {
        await openExternalSourceNotificationTarget(externalTarget, isDisposed);
        return;
    }
    const parsed = parseNotificationTap({
        response: { actionIdentifier: 'default', notification: { request: { content: { data } } } },
        defaultActionIdentifier: 'default',
    });
    if (!parsed?.routeSessionId || !parsed.route || isDisposed()) return;
    const sessionId = parsed.routeSessionId;
    const saved = parsed.serverUrl ? findSavedNotificationServerProfile(parsed.serverUrl) : null;
    const refreshAuth = getCurrentAuth()?.refreshFromActiveServer ?? null;
    await navigateWithNotificationAccount({
        target: { serverUrl: parsed.serverUrl, route: parsed.route, accountId: parsed.accountId },
        refreshAuth,
        isDisposed,
        navigate: () => navigateToSessionRoute({ router, sessionId, serverId: saved?.id, refreshAuth }),
    });
}
