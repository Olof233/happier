import type { ExternalSourceNoticeKindV1 } from '@happier-dev/protocol';
import type { Message } from '@/sync/domains/messages/messageTypes';
import type { AgentRequestKind } from '@/utils/sessions/permissions/permissionPromptPolicy';

export type ActivityLocalNotificationEvent =
    | Readonly<{
        kind: 'ready';
        sessionId: string;
        messages?: Message[];
        /** The ready event's transcript sequence: the identity every client shares for this turn end. */
        readyEventSeq?: number;
    }>
    | Readonly<{
        kind: 'agent-request';
        sessionId: string;
        requestId: string;
        occurrenceId?: string;
        requestKind: AgentRequestKind;
        toolName: string;
        toolArgs: unknown;
    }>
    | Readonly<{
        kind: 'external-source';
        key: string;
        machineId: string;
        serverId: string;
        desktopLocal?: boolean;
        accountId?: string;
        sourceId: string;
        sourceAdapter: string;
        sourceName: string;
        sessionId: string;
        sessionKey: string;
        runId: string;
        noticeKind: ExternalSourceNoticeKindV1;
        sequence: number;
        title?: string;
        localChatSessionId?: string;
        localChatRunSequence?: number;
    }>;

type Listener = (event: ActivityLocalNotificationEvent) => void;

const listeners = new Set<Listener>();

export function subscribeActivityLocalNotifications(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function notifyActivityReady(sessionId: string, messages?: Message[], readyEventSeq?: number | null): void {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) return;

    const event: ActivityLocalNotificationEvent = {
        kind: 'ready',
        sessionId: normalizedSessionId,
        messages,
        ...(typeof readyEventSeq === 'number' && Number.isFinite(readyEventSeq) ? { readyEventSeq } : {}),
    };

    for (const listener of Array.from(listeners)) {
        try {
            listener(event);
        } catch {
            // ignore listener failures
        }
    }
}

export function notifyActivityAgentRequest(params: Readonly<{
    sessionId: string;
    requestId: string;
    occurrenceId?: string;
    requestKind: AgentRequestKind;
    toolName: string;
    toolArgs: unknown;
}>): void {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    const requestId = typeof params.requestId === 'string' ? params.requestId.trim() : '';
    const toolName = typeof params.toolName === 'string' ? params.toolName.trim() : '';
    if (!sessionId || !requestId || !toolName) return;

    const event: ActivityLocalNotificationEvent = {
        kind: 'agent-request',
        sessionId,
        requestId,
        ...(typeof params.occurrenceId === 'string' ? { occurrenceId: params.occurrenceId } : {}),
        requestKind: params.requestKind,
        toolName,
        toolArgs: params.toolArgs,
    };

    for (const listener of Array.from(listeners)) {
        try {
            listener(event);
        } catch {
            // ignore listener failures
        }
    }
}

export function notifyExternalSourceNotice(params: Readonly<{
    key: string;
    machineId: string;
    serverId: string;
    desktopLocal?: boolean;
    accountId?: string;
    sourceId: string;
    sourceAdapter: string;
    sourceName: string;
    sessionId: string;
    sessionKey: string;
    runId: string;
    noticeKind: ExternalSourceNoticeKindV1;
    sequence: number;
    title?: string;
    localChatSessionId?: string;
    localChatRunSequence?: number;
}>): void {
    const normalized = {
        key: typeof params.key === 'string' ? params.key.trim() : '',
        machineId: typeof params.machineId === 'string' ? params.machineId.trim() : '',
        serverId: typeof params.serverId === 'string' ? params.serverId.trim() : '',
        sourceId: typeof params.sourceId === 'string' ? params.sourceId.trim() : '',
        sourceAdapter: typeof params.sourceAdapter === 'string' ? params.sourceAdapter.trim() : '',
        sourceName: typeof params.sourceName === 'string' ? params.sourceName.trim() : '',
        sessionId: typeof params.sessionId === 'string' ? params.sessionId.trim() : '',
        sessionKey: typeof params.sessionKey === 'string' ? params.sessionKey : '',
        runId: typeof params.runId === 'string' ? params.runId.trim() : '',
    };
    if (
        !normalized.key
        || !normalized.machineId
        || !normalized.serverId
        || !normalized.sourceId
        || !normalized.sourceAdapter
        || !normalized.sourceName
        || !normalized.sessionId
        || !normalized.sessionKey
        || !normalized.runId
    ) return;
    const event: ActivityLocalNotificationEvent = {
        kind: 'external-source',
        ...normalized,
        ...(params.desktopLocal === true ? { desktopLocal: true } : {}),
        ...(typeof params.accountId === 'string' && params.accountId.trim() ? { accountId: params.accountId.trim() } : {}),
        noticeKind: params.noticeKind,
        sequence: Number.isSafeInteger(params.sequence) && params.sequence > 0 ? params.sequence : 1,
        ...(typeof params.title === 'string' && params.title.trim() ? { title: params.title.trim() } : {}),
        ...(typeof params.localChatSessionId === 'string' && params.localChatSessionId.trim()
            ? { localChatSessionId: params.localChatSessionId.trim() }
            : {}),
        ...(typeof params.localChatRunSequence === 'number'
            && Number.isSafeInteger(params.localChatRunSequence)
            && params.localChatRunSequence > 0
            ? { localChatRunSequence: params.localChatRunSequence }
            : {}),
    };
    for (const listener of Array.from(listeners)) {
        try {
            listener(event);
        } catch {
            // ignore listener failures
        }
    }
}

export function resetActivityLocalNotificationRuntimeForTests(): void {
    listeners.clear();
}
