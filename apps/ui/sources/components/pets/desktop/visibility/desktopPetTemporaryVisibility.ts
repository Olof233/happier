import * as React from 'react';

type Listener = () => void;

let temporarilyHidden = false;
const listeners = new Set<Listener>();

function emit(): void {
    for (const listener of Array.from(listeners)) {
        listener();
    }
}

function subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): boolean {
    return temporarilyHidden;
}

function getServerSnapshot(): boolean {
    return false;
}

export function isDesktopPetTemporarilyHidden(): boolean {
    return temporarilyHidden;
}

export function setDesktopPetTemporarilyHidden(next: boolean): void {
    if (temporarilyHidden === next) return;
    temporarilyHidden = next;
    emit();
}

export function hideDesktopPetTemporarily(): void {
    setDesktopPetTemporarilyHidden(true);
}

export function showDesktopPetFromTemporaryHide(): void {
    setDesktopPetTemporarilyHidden(false);
}

/** Ephemeral per-process visibility; restarting the app always restores the pet. */
export function useDesktopPetTemporarilyHidden(): boolean {
    return React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function resetDesktopPetTemporaryVisibilityForTests(): void {
    temporarilyHidden = false;
    emit();
}
