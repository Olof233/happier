import * as React from 'react';

import { getDesktopLocalChatRunSequence, getDesktopLocalChatSession } from './desktopLocalChatStore';

export type PendingDesktopLocalChatOpenRequest = Readonly<{
    requestId: number;
    sessionId: string;
    expectedRunSequence: number;
}>;

type OpenRequestInternal = PendingDesktopLocalChatOpenRequest & Readonly<{
    resolve: (opened: boolean) => void;
    timer: ReturnType<typeof setTimeout> | null;
}>;

let nextRequestId = 1;
let pending: OpenRequestInternal | null = null;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of Array.from(listeners)) {
        try {
            listener();
        } catch {
            // ignore
        }
    }
}

function settlePending(ok: boolean): void {
    const current = pending;
    if (!current) return;
    pending = null;
    if (current.timer) clearTimeout(current.timer);
    current.resolve(ok);
    notify();
}

export function getPendingDesktopLocalChatOpenRequest(): PendingDesktopLocalChatOpenRequest | null {
    return pending
        ? {
            requestId: pending.requestId,
            sessionId: pending.sessionId,
            expectedRunSequence: pending.expectedRunSequence,
        }
        : null;
}

export function subscribeDesktopLocalChatOpenRequest(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function usePendingDesktopLocalChatOpenRequest(): PendingDesktopLocalChatOpenRequest | null {
    return React.useSyncExternalStore(
        subscribeDesktopLocalChatOpenRequest,
        getPendingDesktopLocalChatOpenRequest,
        getPendingDesktopLocalChatOpenRequest,
    );
}

/**
 * The Home screen confirms only after it has mounted on the workspace route and selected the
 * requested session. A superseded or failed navigation resolves false and must not mark read.
 */
export function confirmDesktopLocalChatOpenRequest(requestId: number): boolean {
    if (!pending || pending.requestId !== requestId) return false;
    const sessionId = pending.sessionId;
    const session = getDesktopLocalChatSession(sessionId);
    if (!session || getDesktopLocalChatRunSequence(session) !== pending.expectedRunSequence) {
        settlePending(false);
        return false;
    }
    const current = pending;
    pending = null;
    if (current.timer) clearTimeout(current.timer);
    current.resolve(true);
    notify();
    return true;
}

export function rejectDesktopLocalChatOpenRequest(requestId: number): boolean {
    if (!pending || pending.requestId !== requestId) return false;
    settlePending(false);
    return true;
}

export function requestDesktopLocalChatOpen(
    sessionId: string,
    expectedRunSequence?: number,
): Promise<boolean> {
    const normalized = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalized) return Promise.resolve(false);
    const session = getDesktopLocalChatSession(normalized);
    if (!session) return Promise.resolve(false);
    const expected = expectedRunSequence ?? getDesktopLocalChatRunSequence(session);
    if (!Number.isSafeInteger(expected) || expected !== getDesktopLocalChatRunSequence(session)) {
        return Promise.resolve(false);
    }
    if (pending) settlePending(false);
    return new Promise<boolean>((resolve) => {
        const requestId = nextRequestId++;
        const timer = setTimeout(() => {
            if (pending?.requestId === requestId) settlePending(false);
        }, 2_000) as unknown as ReturnType<typeof setTimeout> & { unref?: () => void };
        timer?.unref?.();
        pending = { requestId, sessionId: normalized, expectedRunSequence: expected, resolve, timer };
        notify();
    });
}

/**
 * Open the real local workspace session route and wait until Home selects that exact session.
 * Callers must only acknowledge read state after this resolves true.
 */
export async function openDesktopLocalChatSession(
    sessionId: string,
    router: Readonly<{ navigate: (href: never) => unknown }>,
    options?: Readonly<{ expectedRunSequence?: number }>,
): Promise<boolean> {
    const current = getDesktopLocalChatSession(sessionId);
    if (!current) return false;
    const expectedRunSequence = options?.expectedRunSequence ?? getDesktopLocalChatRunSequence(current);
    if (expectedRunSequence !== getDesktopLocalChatRunSequence(current)) return false;
    const opened = requestDesktopLocalChatOpen(sessionId, expectedRunSequence);
    const requestId = getPendingDesktopLocalChatOpenRequest()?.requestId;
    if (requestId === undefined) return await opened;
    try {
        // navigate reuses the existing workspace screen when it is already mounted, instead of
        // pushing a second hidden Home screen that could consume the open request before the
        // visible screen mounts.
        await Promise.resolve(router.navigate('/' as never));
    } catch {
        rejectDesktopLocalChatOpenRequest(requestId);
        return false;
    }
    return await opened;
}

export function resetDesktopLocalChatNavigationForTests(): void {
    if (pending) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.resolve(false);
        pending = null;
    }
    listeners.clear();
}
