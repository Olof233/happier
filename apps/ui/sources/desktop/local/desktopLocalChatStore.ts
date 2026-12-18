import {
    LOCAL_CHAT_EVENT_NAME,
    LOCAL_CHAT_RPC_METHODS,
    LocalChatCheckProviderResponseV1Schema,
    LocalChatEventV1Schema,
    LocalChatPreviewHandoffResponseV1Schema,
    LocalChatSaveProviderConfigResponseV1Schema,
    LocalChatSendMessageResponseV1Schema,
    LocalChatSessionResponseV1Schema,
    LocalChatSnapshotResponseV1Schema,
    type LocalChatCheckProviderResponseV1,
    type LocalChatPreviewHandoffResponseV1,
    type LocalChatProviderConfigsV1,
    type LocalChatProviderIdV1,
    type LocalChatSaveProviderConfigResponseV1,
    type LocalChatSendMessageResponseV1,
    type LocalChatSessionResponseV1,
    type LocalChatSessionV1,
    type SessionHandoffContextV1,
} from '@happier-dev/protocol';

import { callDesktopLocalSourcePetRpc, isDesktopLocalSourcePetTarget } from '@/utils/platform/desktopLocalSourcePet';
import { listenTauriEvent } from '@/utils/platform/tauri';

export const DESKTOP_LOCAL_CHAT_POLL_INTERVAL_MS = 1_500;

const EMPTY_PROVIDER_CONFIGS: LocalChatProviderConfigsV1 = {
    codex: {},
    'claude-code': {},
    opencode: {},
};

export type DesktopLocalChatSnapshot = Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    sessions: LocalChatSessionV1[];
    providerConfigs: LocalChatProviderConfigsV1;
    error: string | null;
}>;

export type DesktopLocalChatActions = Readonly<{
    refresh: () => Promise<void>;
    markRead: (sessionId: string, expectedRunSequence: number) => Promise<void>;
    createSession: (input: Readonly<{ provider: LocalChatProviderIdV1; cwd: string; title?: string }>) => Promise<LocalChatSessionResponseV1>;
    sendMessage: (input: Readonly<{
        sessionId: string;
        requestId: string;
        text: string;
        targetProvider?: LocalChatProviderIdV1;
        handoffContext?: SessionHandoffContextV1;
        handoffContextMode?: 'replace' | 'merge';
        previewToken?: string;
    }>) => Promise<LocalChatSendMessageResponseV1>;
    previewHandoff: (input: Readonly<{
        sessionId: string;
        targetProvider: LocalChatProviderIdV1;
        handoffContext?: SessionHandoffContextV1;
        handoffContextMode?: 'replace' | 'merge';
    }>) => Promise<LocalChatPreviewHandoffResponseV1>;
    cancel: (sessionId: string) => Promise<LocalChatSessionResponseV1>;
    respondPermission: (input: Readonly<{ sessionId: string; permissionId: string; approved: boolean }>) => Promise<LocalChatSessionResponseV1>;
    checkProvider: (provider: LocalChatProviderIdV1) => Promise<LocalChatCheckProviderResponseV1>;
    saveProviderConfig: (input: Readonly<{ provider: LocalChatProviderIdV1; cliPath: string | null }>) => Promise<LocalChatSaveProviderConfigResponseV1>;
}>;

let snapshot: DesktopLocalChatSnapshot = {
    status: 'loading',
    sessions: [],
    providerConfigs: EMPTY_PROVIDER_CONFIGS,
    error: null,
};
const listeners = new Set<() => void>();
let ownerStarted = false;
let ownerStopped = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let stopEventListener: (() => void) | null = null;
let requestSeq = 0;
let pendingRefresh: Promise<void> | null = null;

function notify(): void {
    for (const listener of Array.from(listeners)) {
        try {
            listener();
        } catch {
            // ignore listener failures
        }
    }
}

function setSnapshot(next: DesktopLocalChatSnapshot): void {
    snapshot = next;
    notify();
}

function sortSessions(sessions: readonly LocalChatSessionV1[]): LocalChatSessionV1[] {
    return [...sessions].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

function upsertSession(sessions: readonly LocalChatSessionV1[], session: LocalChatSessionV1): LocalChatSessionV1[] {
    const existing = sessions.find((entry) => entry.id === session.id);
    if (existing && existing.updatedAtMs > session.updatedAtMs) return [...sessions];
    const next = sessions.filter((entry) => entry.id !== session.id);
    next.push(session);
    return sortSessions(next);
}

function mergeSessionsFromSnapshot(
    incoming: readonly LocalChatSessionV1[],
    current: readonly LocalChatSessionV1[],
): LocalChatSessionV1[] {
    const byId = new Map<string, LocalChatSessionV1>();
    for (const session of incoming) byId.set(session.id, session);
    for (const session of current) {
        const fromSnapshot = byId.get(session.id);
        if (!fromSnapshot || session.updatedAtMs > fromSnapshot.updatedAtMs) {
            byId.set(session.id, session);
        }
    }
    return sortSessions(Array.from(byId.values()));
}

function errorMessage(error: unknown): string {
    return error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'Local chat request failed.';
}

function applySession(session: LocalChatSessionV1): void {
    if (ownerStopped) return;
    setSnapshot({
        ...snapshot,
        status: 'ready',
        sessions: upsertSession(snapshot.sessions, session),
        error: null,
    });
}

export function getDesktopLocalChatSnapshot(): DesktopLocalChatSnapshot {
    return snapshot;
}

export function getDesktopLocalChatSession(sessionId: string): LocalChatSessionV1 | null {
    return snapshot.sessions.find((session) => session.id === sessionId) ?? null;
}

/** The presented run round that a read acknowledgement must match. */
export function getDesktopLocalChatRunSequence(session: Pick<LocalChatSessionV1, 'lastRun' | 'runSeq'> | null | undefined): number {
    const sequence = session?.lastRun?.sequence ?? session?.runSeq ?? 1;
    return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 1;
}

export function subscribeDesktopLocalChat(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

async function refresh(): Promise<void> {
    if (pendingRefresh) return await pendingRefresh;
    const seq = ++requestSeq;
    let markSettled = () => {};
    const run = (async () => {
        try {
            const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT, {});
            if (ownerStopped || requestSeq !== seq) return;
            const parsed = LocalChatSnapshotResponseV1Schema.safeParse(raw);
            if (parsed.success && parsed.data.ok) {
                setSnapshot({
                    status: 'ready',
                    sessions: mergeSessionsFromSnapshot(parsed.data.sessions, snapshot.sessions),
                    providerConfigs: parsed.data.providerConfigs,
                    error: null,
                });
            } else {
                const message = parsed.success && !parsed.data.ok
                    ? parsed.data.error
                    : 'Local chat snapshot was invalid.';
                setSnapshot({
                    ...snapshot,
                    status: snapshot.sessions.length > 0 ? 'ready' : 'unavailable',
                    error: message,
                });
            }
        } catch (error) {
            if (ownerStopped || requestSeq !== seq) return;
            setSnapshot({
                ...snapshot,
                status: snapshot.sessions.length > 0 ? 'ready' : 'unavailable',
                error: errorMessage(error),
            });
        } finally {
            markSettled();
        }
    })();
    markSettled = () => {
        if (pendingRefresh === run) pendingRefresh = null;
    };
    pendingRefresh = run;
    await run;
}

async function createSession(input: Readonly<{ provider: LocalChatProviderIdV1; cwd: string; title?: string }>): Promise<LocalChatSessionResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.CREATE_SESSION, input);
        const parsed = LocalChatSessionResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local session response was invalid.' };
        }
        if (parsed.data.ok) applySession(parsed.data.session);
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

async function sendMessage(input: Readonly<{
    sessionId: string;
    requestId: string;
    text: string;
    targetProvider?: LocalChatProviderIdV1;
    handoffContext?: SessionHandoffContextV1;
    handoffContextMode?: 'replace' | 'merge';
    previewToken?: string;
}>): Promise<LocalChatSendMessageResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.SEND_MESSAGE, input);
        const parsed = LocalChatSendMessageResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local message response was invalid.' };
        }
        if (parsed.data.ok) applySession(parsed.data.session);
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

async function previewHandoff(input: Readonly<{
    sessionId: string;
    targetProvider: LocalChatProviderIdV1;
    handoffContext?: SessionHandoffContextV1;
    handoffContextMode?: 'replace' | 'merge';
}>): Promise<LocalChatPreviewHandoffResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.PREVIEW_HANDOFF, input);
        const parsed = LocalChatPreviewHandoffResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local handoff preview response was invalid.' };
        }
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

async function cancel(sessionId: string): Promise<LocalChatSessionResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.CANCEL, { sessionId });
        const parsed = LocalChatSessionResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local cancel response was invalid.' };
        }
        if (parsed.data.ok) applySession(parsed.data.session);
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

async function respondPermission(input: Readonly<{ sessionId: string; permissionId: string; approved: boolean }>): Promise<LocalChatSessionResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.RESPOND_PERMISSION, input);
        const parsed = LocalChatSessionResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local permission response was invalid.' };
        }
        if (parsed.data.ok) applySession(parsed.data.session);
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

export async function markDesktopLocalChatRead(sessionId: string, expectedRunSequence: number): Promise<boolean> {
    if (!Number.isSafeInteger(expectedRunSequence) || expectedRunSequence < 1) return false;
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.MARK_READ, {
            sessionId,
            expectedRunSequence,
        });
        const parsed = LocalChatSessionResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            applySession(parsed.data.session);
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

async function markRead(sessionId: string, expectedRunSequence: number): Promise<void> {
    await markDesktopLocalChatRead(sessionId, expectedRunSequence);
}

async function checkProvider(provider: LocalChatProviderIdV1): Promise<LocalChatCheckProviderResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER, { provider });
        const parsed = LocalChatCheckProviderResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local provider check response was invalid.' };
        }
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

async function saveProviderConfig(input: Readonly<{ provider: LocalChatProviderIdV1; cliPath: string | null }>): Promise<LocalChatSaveProviderConfigResponseV1> {
    try {
        const raw = await callDesktopLocalSourcePetRpc<unknown>(LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG, input);
        const parsed = LocalChatSaveProviderConfigResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'internal_error', error: 'Local provider configuration response was invalid.' };
        }
        if (parsed.data.ok) {
            setSnapshot({ ...snapshot, providerConfigs: parsed.data.providerConfigs });
        }
        return parsed.data;
    } catch (error) {
        return { ok: false, errorCode: 'internal_error', error: errorMessage(error) };
    }
}

/**
 * Start the one main-window local-chat owner: snapshot refresh, targeted Tauri events, and the
 * single background reconciliation timer. Re-entrant calls share the same owner and listeners.
 */
export function ensureDesktopLocalChatOwner(): void {
    if (ownerStarted || ownerStopped) return;
    if (!isDesktopLocalSourcePetTarget()) return;
    ownerStarted = true;
    void refresh();
    void listenTauriEvent<unknown>(LOCAL_CHAT_EVENT_NAME, (payload) => {
        const parsed = LocalChatEventV1Schema.safeParse(payload);
        if (parsed.success) applySession(parsed.data.session);
    }).then((stop) => {
        if (ownerStopped) {
            stop();
            return;
        }
        stopEventListener = stop;
    }).catch(() => {});
    pollTimer = setInterval(() => {
        void refresh();
    }, DESKTOP_LOCAL_CHAT_POLL_INTERVAL_MS);
}

export function stopDesktopLocalChatOwner(): void {
    if (ownerStopped) return;
    ownerStopped = true;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    try {
        stopEventListener?.();
    } catch {
        // ignore listener disposal failures
    }
    stopEventListener = null;
    listeners.clear();
}

/** Test-only reset that drops the singleton owner between isolated test cases. */
export function resetDesktopLocalChatOwnerForTests(): void {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    try {
        stopEventListener?.();
    } catch {}
    stopEventListener = null;
    ownerStarted = false;
    ownerStopped = false;
    requestSeq += 1;
    pendingRefresh = null;
    snapshot = {
        status: 'loading',
        sessions: [],
        providerConfigs: EMPTY_PROVIDER_CONFIGS,
        error: null,
    };
    listeners.clear();
}

export const desktopLocalChatActions: DesktopLocalChatActions = {
    refresh,
    markRead,
    createSession,
    sendMessage,
    previewHandoff,
    cancel,
    respondPermission,
    checkProvider,
    saveProviderConfig,
};
