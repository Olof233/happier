import { describe, expect, it } from 'vitest';

import { BUILT_IN_PET_IDS, DEFAULT_BUILT_IN_PET_ID } from '../builtIns/builtInPetRegistry';
import { resolveSelectedPetPackage, type SelectedPetPackageSource } from './resolveSelectedPetPackage';

const companionEnabled = { state: 'enabled' } as const;
const syncDisabled = { state: 'disabled', blockedBy: 'server', blockerCode: 'server_feature_disabled' } as const;
const syncEnabled = { state: 'enabled' } as const;

describe('resolveSelectedPetPackage', () => {
    it('falls back to Blink without mutating account settings when an account pet is selected but pets sync is unavailable', () => {
        const accountRef = { kind: 'accountPet', accountPetId: 'acct_pet_1' } as const;

        expect(resolveSelectedPetPackage({
            companionDecision: companionEnabled,
            syncDecision: syncDisabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: accountRef,
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'inherit' },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink'],
                happierManagedLocalBySourceKey: new Map(),
            },
        })).toEqual({
            enabled: true,
            source: { kind: 'builtIn', petId: 'blink' },
            fallback: {
                reason: 'account_pet_sync_unavailable',
                originalRef: accountRef,
                shouldPersist: false,
            },
        });
    });

    it('uses a local managed-pet override before the account default', () => {
        const localSource = {
            kind: 'happierManagedLocal',
            sourceKey: 'local:blink-copy',
            packagePath: '/local/pets/blink-copy',
        } as const;

        expect(resolveSelectedPetPackage({
            companionDecision: companionEnabled,
            syncDecision: syncEnabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: localSource.sourceKey },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink'],
                happierManagedLocalBySourceKey: new Map([[localSource.sourceKey, localSource]]),
            },
        })).toEqual({
            enabled: true,
            source: localSource,
            fallback: null,
        });
    });

    it('does not render a stale detected Codex pet override before it is imported locally', () => {
        const detectedSource = {
            kind: 'detectedCodexHome',
            sourceKey: 'detected:blink-copy',
        } as const;

        expect(resolveSelectedPetPackage({
            companionDecision: companionEnabled,
            syncDecision: syncEnabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'fury' },
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'detectedCodexHome', sourceKey: detectedSource.sourceKey },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink', 'fury'],
                happierManagedLocalBySourceKey: new Map(),
            },
        })).toEqual({
            enabled: true,
            source: { kind: 'builtIn', petId: 'blink' },
            fallback: {
                reason: 'unknown_pet_source',
                originalRef: { kind: 'detectedCodexHome', sourceKey: detectedSource.sourceKey },
                shouldPersist: false,
            },
        });
    });

    it('keeps built-in local pets available when the companion feature decision is denied', () => {
        expect(resolveSelectedPetPackage({
            companionDecision: { state: 'disabled' },
            syncDecision: syncEnabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'inherit' },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink'],
                happierManagedLocalBySourceKey: new Map(),
            },
        })).toEqual({
            enabled: true,
            source: { kind: 'builtIn', petId: 'blink' },
            fallback: null,
        });
    });

    it('uses local managed pets without a server feature decision', () => {
        const localSource = {
            kind: 'happierManagedLocal',
            sourceKey: 'local:offline',
        } as const;
        expect(resolveSelectedPetPackage({
            companionDecision: { state: 'disabled' },
            syncDecision: syncDisabled,
            accountSettings: {
                petsEnabled: false,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            },
            localSettings: {
                petsEnabledOverride: 'enabled',
                petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: localSource.sourceKey },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink'],
                happierManagedLocalBySourceKey: new Map([[localSource.sourceKey, localSource]]),
            },
        })).toEqual({
            enabled: true,
            source: localSource,
            fallback: null,
        });
    });

    it('never uses a cached account pet when the companion feature decision is denied', () => {
        const accountRef = { kind: 'accountPet', accountPetId: 'acct_pet_1' } as const;
        const accountSource = {
            kind: 'accountPet',
            accountPetId: 'acct_pet_1',
            sourceKey: 'acct_pet_1',
        } as const;
        expect(resolveSelectedPetPackage({
            companionDecision: { state: 'disabled' },
            syncDecision: syncEnabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: accountRef,
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'inherit' },
            },
            sources: {
                accountPetsById: new Map([[accountRef.accountPetId, accountSource]]),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink'],
                happierManagedLocalBySourceKey: new Map(),
            },
        })).toEqual({
            enabled: true,
            source: { kind: 'builtIn', petId: 'blink' },
            fallback: {
                reason: 'account_pet_sync_unavailable',
                originalRef: accountRef,
                shouldPersist: false,
            },
        });
    });

    it('uses the built-in registry to resolve Blink as the default selected source', () => {
        expect(resolveSelectedPetPackage({
            companionDecision: companionEnabled,
            syncDecision: syncDisabled,
            accountSettings: {
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'builtIn', petId: DEFAULT_BUILT_IN_PET_ID },
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'inherit' },
            },
            sources: {
                accountPetsById: new Map(),
                builtInFallbackPetId: DEFAULT_BUILT_IN_PET_ID,
                builtInPetIds: BUILT_IN_PET_IDS,
                happierManagedLocalBySourceKey: new Map(),
            },
        })).toEqual({
            enabled: true,
            source: { kind: 'builtIn', petId: 'blink' },
            fallback: null,
        });
    });

    describe('desktop-local defaults', () => {
        const jinzhen = {
            kind: 'detectedCodexHome',
            sourceKey: 'detected:jinzhen',
            petId: 'jinzhen',
            displayName: 'Jinzhen',
        } as const;
        const jinzhenV1 = {
            kind: 'detectedCodexHome',
            sourceKey: 'detected:jinzhen-v1',
            petId: 'jinzhen-v1',
            displayName: 'Jinzhen v1',
        } as const;
        const detectedMap = () => new Map<string, SelectedPetPackageSource>([
            [jinzhenV1.sourceKey, jinzhenV1],
            [jinzhen.sourceKey, jinzhen],
        ]);
        const base = {
            companionDecision: syncDisabled,
            syncDecision: syncDisabled,
            desktopLocal: true,
            accountSettings: {
                petsEnabled: false,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            },
            localSettings: {
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'inherit' },
            },
        } as const;

        it('enables by default and resolves the exact jinzhen id, never a fuzzy or v1 package', () => {
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: { ...base.localSettings },
                sources: {
                    accountPetsById: new Map(),
                    builtInFallbackPetId: 'blink',
                    builtInPetIds: ['blink', 'fury'],
                    happierManagedLocalBySourceKey: new Map(),
                    detectedCodexHomeBySourceKey: detectedMap(),
                },
            })).toEqual({
                enabled: true,
                source: jinzhen,
                fallback: null,
            });
        });

        it('treats the legacy Blink default as unselected and uses jinzhen, but preserves other built-in choices', () => {
            const sources = {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink', 'fury'],
                happierManagedLocalBySourceKey: new Map(),
                detectedCodexHomeBySourceKey: detectedMap(),
            };
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: { ...base.localSettings },
                sources,
            }).source).toEqual(jinzhen);
            // Legacy non-default built-in remains selected.
            expect(resolveSelectedPetPackage({
                ...base,
                accountSettings: {
                    petsEnabled: false,
                    petsSelectedPetRef: { kind: 'builtIn', petId: 'fury' },
                },
                localSettings: { ...base.localSettings },
                sources,
            }).source).toEqual({ kind: 'builtIn', petId: 'fury' });
            // Explicit device-local built-in override (including Blink) wins over jinzhen.
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: {
                    petsEnabledOverride: 'inherit',
                    petsSelectedPetOverride: { kind: 'builtIn', petId: 'blink' },
                },
                sources,
            }).source).toEqual({ kind: 'builtIn', petId: 'blink' });
        });

        it('falls back to Blink when jinzhen is absent or missing, and recovers when discovered again', () => {
            const sources = {
                accountPetsById: new Map(),
                builtInFallbackPetId: 'blink',
                builtInPetIds: ['blink', 'fury'],
                happierManagedLocalBySourceKey: new Map(),
                detectedCodexHomeBySourceKey: new Map([[jinzhenV1.sourceKey, jinzhenV1]]),
            };
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: { ...base.localSettings },
                sources,
            })).toEqual({
                enabled: true,
                source: { kind: 'builtIn', petId: 'blink' },
                fallback: { reason: 'desktop_local_default_pet_unavailable', shouldPersist: false },
            });
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: { ...base.localSettings },
                sources: {
                    ...sources,
                    detectedCodexHomeBySourceKey: detectedMap(),
                },
            }).source).toEqual(jinzhen);
        });

        it('keeps an explicit detected pet selection and falls back without persisting when it disappears', () => {
            const localSettings = {
                petsEnabledOverride: 'inherit' as const,
                petsSelectedPetOverride: { kind: 'detectedCodexHome' as const, sourceKey: jinzhenV1.sourceKey },
            };
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings,
                sources: {
                    accountPetsById: new Map(),
                    builtInFallbackPetId: 'blink',
                    builtInPetIds: ['blink'],
                    happierManagedLocalBySourceKey: new Map(),
                    detectedCodexHomeBySourceKey: detectedMap(),
                },
            }).source).toEqual(jinzhenV1);
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings,
                sources: {
                    accountPetsById: new Map(),
                    builtInFallbackPetId: 'blink',
                    builtInPetIds: ['blink'],
                    happierManagedLocalBySourceKey: new Map(),
                    detectedCodexHomeBySourceKey: new Map([[jinzhen.sourceKey, jinzhen]]),
                },
            })).toEqual({
                enabled: true,
                source: { kind: 'builtIn', petId: 'blink' },
                fallback: {
                    reason: 'unknown_pet_source',
                    originalRef: localSettings.petsSelectedPetOverride,
                    shouldPersist: false,
                },
            });
        });

        it('honors an explicit disabled override', () => {
            expect(resolveSelectedPetPackage({
                ...base,
                localSettings: {
                    petsEnabledOverride: 'disabled',
                    petsSelectedPetOverride: { kind: 'inherit' },
                },
                sources: {
                    accountPetsById: new Map(),
                    builtInFallbackPetId: 'blink',
                    builtInPetIds: ['blink'],
                    happierManagedLocalBySourceKey: new Map(),
                    detectedCodexHomeBySourceKey: detectedMap(),
                },
            })).toEqual({
                enabled: false,
                source: null,
                fallback: { reason: 'pet_disabled', shouldPersist: false },
            });
        });
    });
});
