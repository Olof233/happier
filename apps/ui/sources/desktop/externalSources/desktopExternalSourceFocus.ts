import * as React from 'react';

export type DesktopExternalSourceFocusTarget = Readonly<{
    sourceId: string;
    sessionId: string;
    runId: string;
}>;

export type PendingDesktopExternalSourceFocus = Readonly<{
    requestId: number;
    target: DesktopExternalSourceFocusTarget;
}>;

type FocusRequestInternal = PendingDesktopExternalSourceFocus & Readonly<{
    resolve: (opened: boolean) => void;
    timer: ReturnType<typeof setTimeout> | null;
}>;

let nextRequestId = 1;
let pending: FocusRequestInternal | null = null;
let pendingSnapshot: PendingDesktopExternalSourceFocus | null = null;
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

function normalizeTarget(target: DesktopExternalSourceFocusTarget): DesktopExternalSourceFocusTarget | null {
    const sourceId = typeof target.sourceId === 'string' ? target.sourceId.trim() : '';
    const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
    const runId = typeof target.runId === 'string' ? target.runId.trim() : '';
    if (!sourceId || !sessionId || !runId) return null;
    return { sourceId, sessionId, runId };
}

function setPendingSnapshot(next: FocusRequestInternal | null): void {
    pending = next;
    pendingSnapshot = next
        ? Object.freeze({ requestId: next.requestId, target: next.target })
        : null;
    notify();
}

function settlePending(ok: boolean): void {
    const current = pending;
    if (!current) return;
    if (current.timer) clearTimeout(current.timer);
    current.resolve(ok);
    setPendingSnapshot(null);
}

export function getPendingDesktopExternalSourceFocus(): PendingDesktopExternalSourceFocus | null {
    return pendingSnapshot;
}

export function subscribeDesktopExternalSourceFocus(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function usePendingDesktopExternalSourceFocus(): PendingDesktopExternalSourceFocus | null {
    return React.useSyncExternalStore(
        subscribeDesktopExternalSourceFocus,
        getPendingDesktopExternalSourceFocus,
        getPendingDesktopExternalSourceFocus,
    );
}

/**
 * The settings view confirms only after the current local snapshot contains the exact
 * source/session/run and the matching row is presented. A superseded or missing target resolves
 * false and must not mark any newer unread round read.
 */
export function confirmDesktopExternalSourceFocus(requestId: number): boolean {
    if (!pending || pending.requestId !== requestId) return false;
    const current = pending;
    if (current.timer) clearTimeout(current.timer);
    current.resolve(true);
    setPendingSnapshot(null);
    return true;
}

export function rejectDesktopExternalSourceFocus(requestId: number): boolean {
    if (!pending || pending.requestId !== requestId) return false;
    settlePending(false);
    return true;
}

export function requestDesktopExternalSourceFocus(
    target: DesktopExternalSourceFocusTarget,
): Promise<boolean> {
    const normalized = normalizeTarget(target);
    if (!normalized) return Promise.resolve(false);
    if (pending) settlePending(false);
    return new Promise<boolean>((resolve) => {
        const requestId = nextRequestId++;
        const timer = setTimeout(() => {
            if (pending?.requestId === requestId) settlePending(false);
        }, 2_000) as unknown as ReturnType<typeof setTimeout> & { unref?: () => void };
        timer?.unref?.();
        setPendingSnapshot({ requestId, target: normalized, resolve, timer });
    });
}

export function resetDesktopExternalSourceFocusForTests(): void {
    if (pending) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.resolve(false);
        pending = null;
    }
    pendingSnapshot = null;
    listeners.clear();
}
