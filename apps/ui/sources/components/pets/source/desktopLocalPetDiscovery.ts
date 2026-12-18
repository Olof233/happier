import * as React from 'react';
import {
    DaemonPetDiscoverResponseV1Schema,
    PET_DAEMON_RPC_METHODS,
    type DaemonPetDiscoverRequestV1,
    type DiscoveredPetPackageV1,
} from '@happier-dev/protocol';

import { createLocalPetSourceMetadata, type LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceMetadata';
import { storage } from '@/sync/domains/state/storage';
import { callDesktopLocalSourcePetRpc } from '@/utils/platform/desktopLocalSourcePet';

import { isDesktopLocalDefaultDetectedPetSource } from './desktopLocalPetSelection';

export type DesktopLocalPetDiscoveryStatus = 'idle' | 'loading' | 'ready' | 'error';

export type DesktopLocalPetDiscoverySnapshot = Readonly<{
    status: DesktopLocalPetDiscoveryStatus;
    defaultPetAvailable: boolean;
    hasSettled: boolean;
}>;

export type DesktopLocalPetDiscoveryResult =
    | Readonly<{
        ok: true;
        pets: DiscoveredPetPackageV1[];
        diagnostics?: unknown[];
        partial?: boolean;
    }>
    | Readonly<{
        ok: false;
        errorCode: string;
        error: string;
    }>;

const DISCOVERY_REQUEST: DaemonPetDiscoverRequestV1 = {
    includeDetectedCodexHomes: true,
    includeUserCodexHome: true,
    includeConnectedServiceCodexHomes: true,
    includeManagedLocal: true,
};

const listeners = new Set<() => void>();
let snapshot: DesktopLocalPetDiscoverySnapshot = Object.freeze({
    status: 'idle',
    defaultPetAvailable: false,
    hasSettled: false,
});
let inFlight: Promise<DesktopLocalPetDiscoveryResult> | null = null;

function updateSnapshot(next: DesktopLocalPetDiscoverySnapshot): void {
    snapshot = Object.freeze(next);
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useDesktopLocalPetDiscoveryState(): DesktopLocalPetDiscoverySnapshot {
    return React.useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

export function getDesktopLocalPetDiscoverySnapshot(): DesktopLocalPetDiscoverySnapshot {
    return snapshot;
}

export function resetDesktopLocalPetDiscoveryStateForTests(): void {
    inFlight = null;
    updateSnapshot({ status: 'idle', defaultPetAvailable: false, hasSettled: false });
}

/**
 * Reconcile a successful discovery with the device-local source registry.
 * Detected Codex-home packages are replaced by the latest discovery so a removed or invalid
 * package disappears and can recover on the next scan; managed imports not discovered in a
 * partial/error response are preserved. Managed entries returned by discovery are upserted too.
 */
export function applyDesktopLocalPetDiscoveryToSources(
    current: Readonly<Record<string, LocalPetSourceMetadata>>,
    discoveredPets: readonly DiscoveredPetPackageV1[],
    options: Readonly<{ partial?: boolean }> = {},
): Record<string, LocalPetSourceMetadata> {
    const next: Record<string, LocalPetSourceMetadata> = { ...current };
    const discoveredDetectedKeys = new Set<string>();
    for (const pet of discoveredPets) {
        if (pet.kind === 'detectedCodexHome') discoveredDetectedKeys.add(pet.sourceKey);
        const metadata = createLocalPetSourceMetadata(pet, null, { desktopLocal: true });
        if (!metadata) continue;
        if (metadata.kind !== 'detectedCodexHome' && metadata.kind !== 'happierManagedLocal') continue;
        next[metadata.sourceKey] = metadata;
    }
    // A partial discovery (time/root/pet budget) did not inspect every package. Keep
    // previously known detected packages until a complete scan can prove they are gone;
    // otherwise a truncated scan would transiently drop a working default pet.
    if (options.partial === true) return next;
    for (const [sourceKey, source] of Object.entries(next)) {
        if (
            source.kind === 'detectedCodexHome'
            && source.desktopLocal === true
            && !discoveredDetectedKeys.has(sourceKey)
        ) {
            delete next[sourceKey];
        }
    }
    return next;
}

function syncDesktopLocalPetSources(
    discoveredPets: readonly DiscoveredPetPackageV1[],
    options: Readonly<{ partial?: boolean }> = {},
): void {
    const current = storage.getState().localPetSourcesBySourceKey;
    const next = applyDesktopLocalPetDiscoveryToSources(current, discoveredPets, options);
    for (const sourceKey of Object.keys(current)) {
        if (!Object.hasOwn(next, sourceKey)) {
            storage.getState().removeLocalPetSource(sourceKey);
        }
    }
    for (const [sourceKey, metadata] of Object.entries(next)) {
        if (JSON.stringify(current[sourceKey]) === JSON.stringify(metadata)) continue;
        storage.getState().upsertLocalPetSource(metadata);
    }
}

export function discoverDesktopLocalPets(): Promise<DesktopLocalPetDiscoveryResult> {
    // Single-flight concurrent startup/settings/refresh requests, but never serve a stale
    // completed result: a manual re-scan must observe repaired or newly added packages.
    if (inFlight) return inFlight;

    updateSnapshot({
        status: 'loading',
        defaultPetAvailable: snapshot.defaultPetAvailable,
        hasSettled: snapshot.hasSettled,
    });

    inFlight = (async (): Promise<DesktopLocalPetDiscoveryResult> => {
        try {
            let parsed: ReturnType<typeof DaemonPetDiscoverResponseV1Schema.parse> | null = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const raw = await callDesktopLocalSourcePetRpc<unknown>(
                    PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
                    DISCOVERY_REQUEST,
                );
                parsed = DaemonPetDiscoverResponseV1Schema.parse(raw);
                if (parsed.ok) break;
                // The daemon-side RPC debounce protects against rapid scans. A user clicking
                // Detect immediately after startup discovery should still converge on the
                // requested fresh scan instead of surfacing a transient rate-limit error.
                if (parsed.errorCode !== 'rate_limited' || attempt === 2) {
                    throw new Error(parsed.error || parsed.errorCode);
                }
                await new Promise((resolve) => setTimeout(resolve, 800));
            }
            if (!parsed || !parsed.ok) {
                throw new Error(parsed && !parsed.ok ? (parsed.error || parsed.errorCode) : 'desktop_local_pet_discovery_failed');
            }
            const partial = parsed.partial === true;
            syncDesktopLocalPetSources(parsed.pets, { partial });
            const defaultPetAvailable = parsed.pets.some((pet) => (
                pet.kind === 'detectedCodexHome'
                && isDesktopLocalDefaultDetectedPetSource({ kind: pet.kind, petId: pet.petId })
            ));
            const result: DesktopLocalPetDiscoveryResult = {
                ok: true,
                pets: parsed.pets,
                ...(parsed.diagnostics ? { diagnostics: parsed.diagnostics } : {}),
                ...(typeof parsed.partial === 'boolean' ? { partial: parsed.partial } : {}),
            };
            updateSnapshot({ status: 'ready', defaultPetAvailable, hasSettled: true });
            return result;
        } catch (error) {
            const message = error instanceof Error && error.message ? error.message : 'desktop_local_pet_discovery_failed';
            const result: DesktopLocalPetDiscoveryResult = {
                ok: false,
                errorCode: message,
                error: message,
            };
            updateSnapshot({ status: 'error', defaultPetAvailable: false, hasSettled: true });
            return result;
        } finally {
            inFlight = null;
        }
    })();

    return inFlight;
}
