import { describe, expect, it } from 'vitest';
import type { ImportedLocalPetPackageV1 } from '@happier-dev/protocol';

import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { PET_COMPANION_ANIMATION_SPEEDS_DEFAULT } from '@/sync/domains/pets/companionAnimationSpeeds';
import { applyLocalSettings } from '@/sync/domains/settings/localSettings';
import {
    buildLegacyDeviceApplicationPlan,
    buildLegacyDeviceAppliedSnapshot,
    buildLegacyDeviceRollback,
    resolveLegacyOverlayWorkArea,
    snapshotLegacyDeviceSettings,
} from './legacyS0MigrationDevice';

const importedPet: ImportedLocalPetPackageV1 = {
    sourceKey: 'pet:0123456789abcdef0123456789abcdef',
    kind: 'happierManagedLocal',
    petId: 'legacy-mochi',
    displayName: 'Legacy Mochi',
    description: 'Imported from SourcePet.',
    originLabel: 'This device',
    digest: 'sha256:abc',
    sizeBytes: 123,
    mediaType: 'image/png',
    previewHandle: { kind: 'daemonSourceKey', sourceKey: 'pet:0123456789abcdef0123456789abcdef' },
    manifest: {
        id: 'legacy-mochi',
        displayName: 'Legacy Mochi',
        description: 'Imported from SourcePet.',
        spritesheetPath: 'spritesheet.png',
    },
};

const devicePreferences = {
    width: 144,
    x: 100,
    y: 50,
    capsuleOpacity: 0.55,
    theme: 'dark' as const,
    animationSpeeds: {
        idle: 0.5,
        'running-right': 2,
        'running-left': 0.75,
        waving: 1.25,
        jumping: 3,
        failed: 0.25,
        waiting: 1.5,
        running: 2.5,
        completed: 0.4,
    },
};

describe('legacyS0MigrationDevice', () => {
    it('resolves a valid work area only from finite positive screen bounds', () => {
        expect(resolveLegacyOverlayWorkArea({ availLeft: 0, availTop: 25, availWidth: 1440, availHeight: 875 }))
            .toEqual({ x: 0, y: 25, width: 1440, height: 875 });
        expect(resolveLegacyOverlayWorkArea({ availLeft: 0, availTop: 0, availWidth: 0, availHeight: 800 })).toBeUndefined();
        expect(resolveLegacyOverlayWorkArea({})).toBeUndefined();
    });

    it('applies supported defaults, preserves existing device preferences and maps overlay offsets', () => {
        const workArea = { x: 0, y: 25, width: 1440, height: 875 };
        const plan = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: localSettingsDefaults,
            devicePreferences,
            importedPet,
            workArea,
        });
        expect(plan.localSettingsPatch).toMatchObject({
            petsCompanionWidthPx: 144,
            petsCompanionSizeScale: 1.5,
            desktopPetOverlayCapsuleOpacity: 0.55,
            themePreference: 'dark',
            petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: importedPet.sourceKey },
            desktopPetOverlayAnchor: 'bottomRight',
            desktopPetOverlayOffset: {
                x: 100 - (1440 - 300 - 12),
                y: 50 - (25 + 875 - 340 - 12),
            },
            petsAnimationSpeeds: expect.objectContaining({
                idle: 0.5,
                review: 0.4,
                jumping: 3,
            }),
        });
        expect(plan.upsertPetSource).toMatchObject({
            kind: 'happierManagedLocal',
            sourceKey: importedPet.sourceKey,
            desktopLocal: true,
        });
        expect(plan.upsertPetSource).not.toHaveProperty('daemonTarget');
        expect(plan.overlayOffset).toEqual(plan.localSettingsPatch.desktopPetOverlayOffset);
        expect(plan.conflicts).toEqual([]);

        const applied = applyLocalSettings(localSettingsDefaults, plan.localSettingsPatch);
        const repeat = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: applied,
            devicePreferences,
            importedPet,
            workArea,
        });
        expect(repeat.conflicts).toEqual([]);
        expect(repeat.localSettingsPatch.petsCompanionWidthPx).toBe(144);
        expect(repeat.localSettingsPatch.petsCompanionSizeScale).toBe(1.5);
        expect(repeat.localSettingsPatch.petsAnimationSpeeds).toEqual(
            expect.objectContaining({ review: 0.4 }),
        );

        const largest = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: localSettingsDefaults,
            devicePreferences: { width: 224 },
            importedPet,
        });
        expect(largest.localSettingsPatch).toMatchObject({
            petsCompanionWidthPx: 224,
            petsCompanionSizeScale: 1.5,
        });
        expect(applyLocalSettings(localSettingsDefaults, largest.localSettingsPatch).petsCompanionWidthPx).toBe(224);
    });

    it('does not overwrite existing non-default device settings or pet selection and reports conflicts', () => {
        const custom = applyLocalSettings(localSettingsDefaults, {
            petsCompanionSizeScale: 1.15,
            desktopPetOverlayCapsuleOpacity: 0.9,
            themePreference: 'light',
            petsAnimationSpeeds: { ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT, idle: 1.75 },
            desktopPetOverlayAnchor: 'topLeft',
            desktopPetOverlayOffset: { x: 12, y: 34 },
            petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: 'pet:ffffffffffffffffffffffffffffffff' },
        });
        const plan = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: custom,
            devicePreferences,
            importedPet,
            workArea: { x: 0, y: 0, width: 1440, height: 900 },
        });
        expect(plan.localSettingsPatch).toEqual({});
        expect(plan.upsertPetSource?.sourceKey).toBe(importedPet.sourceKey);
        expect(plan.conflicts.map((item) => item.code)).toEqual(expect.arrayContaining([
            'existing-size-scale',
            'existing-capsule-opacity',
            'existing-animation-speeds',
            'existing-theme',
            'existing-overlay-position',
            'existing-pet-selection',
        ]));
        expect(plan.deviceSnapshot).toMatchObject({
            petsCompanionWidthPx: 106,
            petsCompanionSizeScale: 1.15,
            themePreference: 'light',
            petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: 'pet:ffffffffffffffffffffffffffffffff' },
        });
    });

    it('computes an applied snapshot and builds a targeted rollback patch without restoring untouched fields', () => {
        const current = applyLocalSettings(localSettingsDefaults, {
            petsCompanionSizeScale: 1.5,
            themePreference: 'dark',
        });
        expect(buildLegacyDeviceAppliedSnapshot(localSettingsDefaults, {
            petsCompanionWidthPx: 144,
            petsCompanionSizeScale: 1.5,
            themePreference: 'dark',
        })).toMatchObject({
            petsCompanionWidthPx: 144,
            petsCompanionSizeScale: 1.5,
            themePreference: 'dark',
            desktopPetOverlayCapsuleOpacity: 0.65,
        });
        const rollback = buildLegacyDeviceRollback({
            deviceRollback: {
                localSettingsPatch: {
                    petsCompanionWidthPx: 92,
                    petsCompanionSizeScale: 1,
                    themePreference: 'adaptive',
                    desktopPetOverlayCapsuleOpacity: 0.8,
                },
                removePetSourceMetadata: true,
            },
            importedPet,
        });
        expect(rollback.localSettingsPatch).toEqual({
            petsCompanionWidthPx: 92,
            petsCompanionSizeScale: 1,
            themePreference: 'adaptive',
            desktopPetOverlayCapsuleOpacity: 0.8,
        });
        expect(rollback.localSettingsPatch).not.toHaveProperty('petsAnimationSpeeds');
        expect(rollback.removePetSourceKey).toBe(importedPet.sourceKey);
        expect(rollback.overlayOffset).toBeUndefined();
        expect(buildLegacyDeviceRollback({
            deviceRollback: {
                localSettingsPatch: { desktopPetOverlayOffset: { x: 0, y: 0 } },
                removePetSourceMetadata: false,
            },
            importedPet,
        })).toEqual({
            localSettingsPatch: { desktopPetOverlayOffset: { x: 0, y: 0 } },
            overlayOffset: { x: 0, y: 0 },
        });
    });
});
