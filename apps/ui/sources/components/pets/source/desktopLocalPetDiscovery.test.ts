import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveredPetPackageV1 } from '@happier-dev/protocol';

import type { LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceMetadata';

const state = vi.hoisted(() => ({
    sources: {} as Record<string, LocalPetSourceMetadata>,
    rpc: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
}));

vi.mock('@/sync/domains/state/storage', () => ({
    storage: {
        getState: () => ({
            localPetSourcesBySourceKey: state.sources,
            upsertLocalPetSource: state.upsert,
            removeLocalPetSource: state.remove,
        }),
    },
}));

vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    callDesktopLocalSourcePetRpc: state.rpc,
}));

function discoveredPet(overrides: Partial<DiscoveredPetPackageV1> & Pick<DiscoveredPetPackageV1, 'sourceKey' | 'petId'>): DiscoveredPetPackageV1 {
    return {
        kind: 'detectedCodexHome',
        displayName: overrides.petId,
        description: 'fixture',
        originLabel: 'Codex home',
        packageFormat: 'codex-compatible-atlas-v1',
        manifest: {
            id: overrides.petId,
            displayName: overrides.petId,
            description: 'fixture',
            spritesheetPath: 'spritesheet.webp',
        },
        mediaType: 'image/webp',
        digest: 'sha256:fixture',
        sizeBytes: 10,
        ...overrides,
    } as DiscoveredPetPackageV1;
}

const jinzhen = discoveredPet({ sourceKey: 'pet:jinzhen', petId: 'jinzhen' });
const jinzhenV1 = discoveredPet({ sourceKey: 'pet:jinzhen-v1', petId: 'jinzhen-v1' });
const managed = discoveredPet({
    sourceKey: 'managed:local',
    petId: 'local-pet',
    kind: 'happierManagedLocal',
    displayName: 'Local Pet',
});

describe('desktopLocalPetDiscovery', () => {
    beforeEach(async () => {
        vi.resetModules();
        state.sources = {};
        state.upsert.mockReset();
        state.upsert.mockImplementation((metadata: LocalPetSourceMetadata) => {
            state.sources = { ...state.sources, [metadata.sourceKey]: metadata };
        });
        state.remove.mockReset();
        state.remove.mockImplementation((sourceKey: string) => {
            const next = { ...state.sources };
            delete next[sourceKey];
            state.sources = next;
        });
        state.rpc.mockReset();
        const { resetDesktopLocalPetDiscoveryStateForTests } = await import('./desktopLocalPetDiscovery');
        resetDesktopLocalPetDiscoveryStateForTests();
    });

    afterEach(async () => {
        const { resetDesktopLocalPetDiscoveryStateForTests } = await import('./desktopLocalPetDiscovery');
        resetDesktopLocalPetDiscoveryStateForTests();
    });

    it('shares concurrent discovery requests and rescans on the next explicit call', async () => {
        let resolveRpc!: (value: unknown) => void;
        state.rpc.mockImplementation(() => new Promise((resolve) => { resolveRpc = resolve; }));
        const discovery = await import('./desktopLocalPetDiscovery');

        const first = discovery.discoverDesktopLocalPets();
        const second = discovery.discoverDesktopLocalPets();
        expect(first).toBe(second);
        expect(state.rpc).toHaveBeenCalledTimes(1);
        expect(state.rpc).toHaveBeenCalledWith('pets.discoverPackages', expect.objectContaining({
            includeDetectedCodexHomes: true,
            includeUserCodexHome: true,
            includeManagedLocal: true,
        }));

        resolveRpc({ ok: true, pets: [jinzhen] });
        await expect(first).resolves.toMatchObject({ ok: true });
        expect(state.upsert).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'detectedCodexHome',
            sourceKey: 'pet:jinzhen',
            petId: 'jinzhen',
            desktopLocal: true,
        }));
        expect(discovery.getDesktopLocalPetDiscoverySnapshot()).toEqual({
            status: 'ready',
            defaultPetAvailable: true,
            hasSettled: true,
        });

        state.rpc.mockResolvedValue({ ok: true, pets: [jinzhenV1] });
        await discovery.discoverDesktopLocalPets();
        expect(state.rpc).toHaveBeenCalledTimes(2);
        expect(state.remove).toHaveBeenCalledWith('pet:jinzhen');
        expect(state.sources['pet:jinzhen-v1']).toMatchObject({ petId: 'jinzhen-v1' });
    });

    it('retries a transient daemon discovery rate limit so a user-triggered scan converges', async () => {
        state.rpc
            .mockResolvedValueOnce({ ok: false, errorCode: 'rate_limited', error: 'Pet discovery is rate limited.' })
            .mockResolvedValueOnce({ ok: true, pets: [jinzhen] });
        const discovery = await import('./desktopLocalPetDiscovery');

        await expect(discovery.discoverDesktopLocalPets()).resolves.toMatchObject({ ok: true });
        expect(state.rpc).toHaveBeenCalledTimes(2);
        expect(state.sources['pet:jinzhen']).toMatchObject({ petId: 'jinzhen' });
    });

    it('replaces stale detected packages on a complete scan, recovers on repair, and preserves managed packages', async () => {
        state.sources = {
            'managed:local': {
                kind: 'happierManagedLocal',
                sourceKey: 'managed:local',
                petId: 'local-pet',
                displayName: 'Local Pet',
                desktopLocal: true,
            },
            'pet:jinzhen': {
                kind: 'detectedCodexHome',
                sourceKey: 'pet:jinzhen',
                petId: 'jinzhen',
                displayName: 'jinzhen',
                desktopLocal: true,
            },
        };
        state.rpc.mockResolvedValueOnce({ ok: true, pets: [] });
        const discovery = await import('./desktopLocalPetDiscovery');
        await discovery.discoverDesktopLocalPets();
        expect(state.sources).toHaveProperty('managed:local');
        expect(state.sources).not.toHaveProperty('pet:jinzhen');
        expect(discovery.getDesktopLocalPetDiscoverySnapshot().defaultPetAvailable).toBe(false);

        state.rpc.mockResolvedValueOnce({ ok: true, pets: [jinzhen, managed] });
        await discovery.discoverDesktopLocalPets();
        expect(state.sources['pet:jinzhen']).toMatchObject({ petId: 'jinzhen' });
        expect(discovery.getDesktopLocalPetDiscoverySnapshot().defaultPetAvailable).toBe(true);
    });

    it('keeps previously known detected packages when discovery is partial', async () => {
        state.sources = {
            'pet:jinzhen': {
                kind: 'detectedCodexHome',
                sourceKey: 'pet:jinzhen',
                petId: 'jinzhen',
                displayName: 'jinzhen',
                desktopLocal: true,
            },
        };
        state.rpc.mockResolvedValueOnce({ ok: true, pets: [], partial: true });
        const discovery = await import('./desktopLocalPetDiscovery');
        await discovery.discoverDesktopLocalPets();
        expect(state.sources['pet:jinzhen']).toMatchObject({ petId: 'jinzhen' });
        expect(state.remove).not.toHaveBeenCalled();
    });

    it('settles on RPC errors without deleting existing sources and reports the failure', async () => {
        state.sources = {
            'pet:jinzhen': {
                kind: 'detectedCodexHome',
                sourceKey: 'pet:jinzhen',
                petId: 'jinzhen',
                displayName: 'jinzhen',
                desktopLocal: true,
            },
        };
        state.rpc.mockRejectedValueOnce(new Error('sidecar_unavailable'));
        const discovery = await import('./desktopLocalPetDiscovery');
        await expect(discovery.discoverDesktopLocalPets()).resolves.toMatchObject({
            ok: false,
            error: 'sidecar_unavailable',
        });
        expect(state.sources).toHaveProperty('pet:jinzhen');
        expect(discovery.getDesktopLocalPetDiscoverySnapshot()).toEqual({
            status: 'error',
            defaultPetAvailable: false,
            hasSettled: true,
        });
    });
});
