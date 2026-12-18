import type { FeatureDecision, PetAssetMediaTypeV1, PetPackageSourceV1 } from '@happier-dev/protocol';
import type { LocalPetDaemonTarget } from '@/sync/domains/pets/localPetSourceMetadata';
import { isDesktopLocalDefaultDetectedPetSource } from './desktopLocalPetSelection';

type AccountPetReference =
    | Extract<PetPackageSourceV1, { kind: 'builtIn' }>
    | Pick<Extract<PetPackageSourceV1, { kind: 'accountPet' }>, 'kind' | 'accountPetId'>;

type LocalPetReferenceOverride =
    | Readonly<{ kind: 'inherit' }>
    | Readonly<{ kind: 'builtIn'; petId: string }>
    | Pick<Extract<PetPackageSourceV1, { kind: 'detectedCodexHome' }>, 'kind' | 'sourceKey'>
    | Pick<Extract<PetPackageSourceV1, { kind: 'happierManagedLocal' }>, 'kind' | 'sourceKey'>;

type PetEnabledOverride = 'inherit' | 'enabled' | 'disabled';

export type SelectedPetPackageSource =
    | Extract<PetPackageSourceV1, { kind: 'builtIn' }>
    | Readonly<{
        kind: 'accountPet';
        accountPetId: string;
        sourceKey: string;
        mediaType?: PetAssetMediaTypeV1;
        digest?: string;
    }>
    | Readonly<{
        kind: 'detectedCodexHome';
        sourceKey: string;
        petId?: string;
        displayName?: string;
        mediaType?: PetAssetMediaTypeV1;
        digest?: string;
        daemonTarget?: LocalPetDaemonTarget;
        desktopLocal?: true;
    }>
    | Readonly<{
        kind: 'happierManagedLocal';
        sourceKey: string;
        petId?: string;
        displayName?: string;
        mediaType?: PetAssetMediaTypeV1;
        digest?: string;
        daemonTarget?: LocalPetDaemonTarget;
        desktopLocal?: true;
    }>
    | Readonly<{
        kind: 'localDirectory';
        sourceKey: string;
        petId?: string;
        displayName?: string;
        mediaType?: PetAssetMediaTypeV1;
        digest?: string;
        daemonTarget?: LocalPetDaemonTarget;
        desktopLocal?: true;
    }>;

export type ResolveSelectedPetPackageInput = Readonly<{
    companionDecision: Pick<FeatureDecision, 'state'> | null;
    syncDecision: Pick<FeatureDecision, 'state'> | null;
    accountSettings: Readonly<{
        petsEnabled: boolean;
        petsSelectedPetRef: AccountPetReference;
    }>;
    localSettings: Readonly<{
        petsEnabledOverride: PetEnabledOverride;
        petsSelectedPetOverride: LocalPetReferenceOverride;
    }>;
    sources: Readonly<{
        accountPetsById: ReadonlyMap<string, SelectedPetPackageSource>;
        builtInFallbackPetId: string;
        builtInPetIds: readonly string[];
        happierManagedLocalBySourceKey: ReadonlyMap<string, SelectedPetPackageSource>;
        detectedCodexHomeBySourceKey?: ReadonlyMap<string, SelectedPetPackageSource>;
    }>;
    desktopLocal?: boolean;
}>;

export type ResolveSelectedPetPackageResult = Readonly<{
    enabled: boolean;
    source: SelectedPetPackageSource | null;
    fallback: null | Readonly<{
        reason: 'companion_feature_disabled' | 'account_pet_sync_unavailable' | 'unknown_pet_source' | 'pet_disabled' | 'desktop_local_default_pet_unavailable';
        originalRef?: AccountPetReference | LocalPetReferenceOverride;
        shouldPersist: false;
    }>;
}>;

function builtInFallbackSource(petId: string): SelectedPetPackageSource {
    return { kind: 'builtIn', petId };
}

function resolveBuiltInSource(
    petId: string,
    builtInPetIds: readonly string[],
    builtInFallbackPetId: string,
): SelectedPetPackageSource {
    if (builtInPetIds.includes(petId)) {
        return { kind: 'builtIn', petId };
    }
    return builtInFallbackSource(builtInFallbackPetId);
}

export function resolveSelectedPetPackage(input: ResolveSelectedPetPackageInput): ResolveSelectedPetPackageResult {
    const companionAllowed = input.companionDecision?.state === 'enabled';
    const desktopLocal = input.desktopLocal === true;

    // Local pets (built-in assets and device-managed packages) do not require a
    // server feature decision. Account pets still require both the companion and
    // sync decisions so offline/logged-out accounts never leak stale account art.
    // The fully-local desktop client starts with pets enabled unless the device has
    // an explicit opt-out, while legacy persisted 'inherit' stays equivalent to the
    // new local default instead of reading the account-settings false default.
    const enabled = desktopLocal
        ? input.localSettings.petsEnabledOverride !== 'disabled'
        : input.localSettings.petsEnabledOverride === 'enabled'
            ? true
            : input.localSettings.petsEnabledOverride === 'disabled'
                ? false
                : input.accountSettings.petsEnabled;

    if (!enabled) {
        return {
            enabled: false,
            source: null,
            fallback: {
                reason: 'pet_disabled',
                shouldPersist: false,
            },
        };
    }

    const localOverride = input.localSettings.petsSelectedPetOverride;
    if (localOverride.kind === 'builtIn') {
        return {
            enabled: true,
            source: resolveBuiltInSource(
                localOverride.petId,
                input.sources.builtInPetIds,
                input.sources.builtInFallbackPetId,
            ),
            fallback: null,
        };
    }
    if (localOverride.kind === 'detectedCodexHome') {
        const source = input.sources.detectedCodexHomeBySourceKey?.get(localOverride.sourceKey) ?? null;
        return source
            ? { enabled: true, source, fallback: null }
            : {
                enabled: true,
                source: builtInFallbackSource(input.sources.builtInFallbackPetId),
                fallback: { reason: 'unknown_pet_source', originalRef: localOverride, shouldPersist: false },
            };
    }

    if (localOverride.kind === 'happierManagedLocal') {
        const source = input.sources.happierManagedLocalBySourceKey.get(localOverride.sourceKey) ?? null;
        return source
            ? { enabled: true, source, fallback: null }
            : {
                enabled: true,
                source: builtInFallbackSource(input.sources.builtInFallbackPetId),
                fallback: { reason: 'unknown_pet_source', originalRef: localOverride, shouldPersist: false },
            };
    }

    const accountRef = input.accountSettings.petsSelectedPetRef;
    if (desktopLocal) {
        // Old desktop-local builds defaulted the account ref to Blink. Treat that legacy
        // implicit default (or empty inherit overrides) as "not chosen" so an existing
        // Codex jinzhen package becomes the default. Any other built-in selection is
        // preserved, and an explicit click on Blink writes the device-local builtIn override
        // above rather than changing account settings.
        if (accountRef.kind === 'builtIn' && accountRef.petId !== input.sources.builtInFallbackPetId) {
            return {
                enabled: true,
                source: resolveBuiltInSource(
                    accountRef.petId,
                    input.sources.builtInPetIds,
                    input.sources.builtInFallbackPetId,
                ),
                fallback: null,
            };
        }
        const detectedSources = input.sources.detectedCodexHomeBySourceKey
            ? Array.from(input.sources.detectedCodexHomeBySourceKey.values())
            : [];
        const defaultDetectedPet = detectedSources.find((source) => isDesktopLocalDefaultDetectedPetSource({
            kind: source.kind,
            petId: source.kind === 'detectedCodexHome' ? source.petId : null,
        })) ?? null;
        if (defaultDetectedPet) {
            return { enabled: true, source: defaultDetectedPet, fallback: null };
        }
        return {
            enabled: true,
            source: builtInFallbackSource(input.sources.builtInFallbackPetId),
            fallback: { reason: 'desktop_local_default_pet_unavailable', shouldPersist: false },
        };
    }
    if (accountRef.kind === 'builtIn') {
        return {
            enabled: true,
            source: resolveBuiltInSource(
                accountRef.petId,
                input.sources.builtInPetIds,
                input.sources.builtInFallbackPetId,
            ),
            fallback: null,
        };
    }

    if (!companionAllowed || input.syncDecision?.state !== 'enabled') {
        return {
            enabled: true,
            source: builtInFallbackSource(input.sources.builtInFallbackPetId),
            fallback: {
                reason: 'account_pet_sync_unavailable',
                originalRef: accountRef,
                shouldPersist: false,
            },
        };
    }

    const accountSource = input.sources.accountPetsById.get(accountRef.accountPetId) ?? null;
    return accountSource
        ? { enabled: true, source: accountSource, fallback: null }
        : {
            enabled: true,
            source: builtInFallbackSource(input.sources.builtInFallbackPetId),
            fallback: { reason: 'unknown_pet_source', originalRef: accountRef, shouldPersist: false },
        };
}
