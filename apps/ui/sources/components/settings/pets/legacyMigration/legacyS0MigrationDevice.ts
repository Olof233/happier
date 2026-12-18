import type {
    ImportedLocalPetPackageV1,
    ExternalSourcesLegacyMigrationDevicePreferencesV1,
} from '@happier-dev/protocol';

import { createLocalPetSourceMetadata, type LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceMetadata';
import { applyLocalSettings, localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { PET_COMPANION_ANIMATION_SPEEDS_DEFAULT } from '@/sync/domains/pets/companionAnimationSpeeds';
import {
    buildLegacySourcePetLocalSettingsPatch,
    type LegacyOverlayWorkArea,
    type LegacySourcePetLocalSettingsPatch,
} from '@/sync/domains/pets/legacySourcePetPreferences';

export type LegacyDeviceSnapshot = Readonly<{
    petsCompanionWidthPx: number;
    petsCompanionSizeScale: number;
    desktopPetOverlayCapsuleOpacity: number;
    petsAnimationSpeeds: Record<string, number>;
    themePreference: 'light' | 'dark' | 'adaptive';
    desktopPetOverlayAnchor: 'bottomRight' | 'bottomLeft' | 'topRight' | 'topLeft';
    desktopPetOverlayOffset: { x: number; y: number };
    petsSelectedPetOverride:
        | { kind: 'inherit' }
        | { kind: 'builtIn'; petId: string }
        | { kind: 'detectedCodexHome'; sourceKey: string }
        | { kind: 'happierManagedLocal'; sourceKey: string };
}>;

export type LegacyDeviceConflict = Readonly<{
    kind: 'device';
    code: string;
}>;

export type LegacyDeviceApplicationPlan = Readonly<{
    localSettingsPatch: Partial<LocalSettings>;
    conflicts: LegacyDeviceConflict[];
    upsertPetSource?: LocalPetSourceMetadata;
    deviceSnapshot: LegacyDeviceSnapshot;
    overlayOffset?: { x: number; y: number };
}>;

export type LegacyDevicePreferences = ExternalSourcesLegacyMigrationDevicePreferencesV1;

type ScreenLike = Readonly<{
    availLeft?: unknown;
    availTop?: unknown;
    availWidth?: unknown;
    availHeight?: unknown;
}>;

export function resolveLegacyOverlayWorkArea(screenLike?: ScreenLike): LegacyOverlayWorkArea | undefined {
    const source = screenLike ?? (typeof globalThis !== 'undefined'
        ? (globalThis as unknown as { screen?: ScreenLike }).screen
        : undefined);
    if (!source) return undefined;
    const x = source.availLeft;
    const y = source.availTop;
    const width = source.availWidth;
    const height = source.availHeight;
    if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))) return undefined;
    const area = { x: x as number, y: y as number, width: width as number, height: height as number };
    if (area.width <= 0 || area.height <= 0) return undefined;
    return area;
}

export function snapshotLegacyDeviceSettings(localSettings: LocalSettings): LegacyDeviceSnapshot {
    const override = localSettings.petsSelectedPetOverride;
    const safeOverride: LegacyDeviceSnapshot['petsSelectedPetOverride'] =
        override.kind === 'happierManagedLocal'
            ? { kind: 'happierManagedLocal', sourceKey: override.sourceKey }
            : override.kind === 'detectedCodexHome'
                ? { kind: 'detectedCodexHome', sourceKey: override.sourceKey }
                : override.kind === 'builtIn'
                    ? { kind: 'builtIn', petId: override.petId }
                    : { kind: 'inherit' };
    return {
        petsCompanionWidthPx: localSettings.petsCompanionWidthPx,
        petsCompanionSizeScale: localSettings.petsCompanionSizeScale,
        desktopPetOverlayCapsuleOpacity: localSettings.desktopPetOverlayCapsuleOpacity,
        petsAnimationSpeeds: { ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT, ...localSettings.petsAnimationSpeeds },
        themePreference: localSettings.themePreference,
        desktopPetOverlayAnchor: localSettings.desktopPetOverlayAnchor,
        desktopPetOverlayOffset: {
            x: localSettings.desktopPetOverlayOffset.x,
            y: localSettings.desktopPetOverlayOffset.y,
        },
        petsSelectedPetOverride: safeOverride,
    };
}

function sameNumber(left: number, right: number): boolean {
    return Math.abs(left - right) < 1e-9;
}

function sameAnimationSpeeds(left: Record<string, number>, right: Record<string, number>): boolean {
    return Object.keys(PET_COMPANION_ANIMATION_SPEEDS_DEFAULT).every((key) => sameNumber(left[key] ?? 1, right[key] ?? 1));
}

function canApplyField(input: Readonly<{
    current: number;
    defaultValue: number;
    next: number | undefined;
}>): boolean {
    if (input.next === undefined) return false;
    if (sameNumber(input.current, input.defaultValue)) return true;
    return sameNumber(input.current, input.next);
}

export function buildLegacyDeviceApplicationPlan(input: Readonly<{
    currentLocalSettings: LocalSettings;
    devicePreferences: LegacyDevicePreferences;
    importedPet?: ImportedLocalPetPackageV1 | null;
    importedPetSourceKey?: string;
    workArea?: LegacyOverlayWorkArea;
    windowSize?: Readonly<{ width: number; height: number }>;
}>): LegacyDeviceApplicationPlan {
    const current = input.currentLocalSettings;
    const conflicts: LegacyDeviceConflict[] = [];
    const patch: Partial<LocalSettings> = {};
    const legacyPatch: LegacySourcePetLocalSettingsPatch = buildLegacySourcePetLocalSettingsPatch(
        input.devicePreferences,
        input.workArea
            ? {
                workArea: input.workArea,
                ...(input.windowSize ? { windowSize: input.windowSize } : {}),
            }
            : undefined,
    );

    if (legacyPatch.petsCompanionWidthPx !== undefined) {
        if (canApplyField({
            current: current.petsCompanionWidthPx,
            defaultValue: localSettingsDefaults.petsCompanionWidthPx,
            next: legacyPatch.petsCompanionWidthPx,
        })) {
            patch.petsCompanionWidthPx = legacyPatch.petsCompanionWidthPx;
            if (legacyPatch.petsCompanionSizeScale !== undefined) {
                patch.petsCompanionSizeScale = legacyPatch.petsCompanionSizeScale;
            }
        } else {
            conflicts.push({ kind: 'device', code: 'existing-size-scale' });
        }
    } else if (legacyPatch.petsCompanionSizeScale !== undefined) {
        if (canApplyField({
            current: current.petsCompanionSizeScale,
            defaultValue: localSettingsDefaults.petsCompanionSizeScale,
            next: legacyPatch.petsCompanionSizeScale,
        })) {
            patch.petsCompanionSizeScale = legacyPatch.petsCompanionSizeScale;
        } else {
            conflicts.push({ kind: 'device', code: 'existing-size-scale' });
        }
    }
    if (legacyPatch.desktopPetOverlayCapsuleOpacity !== undefined) {
        if (canApplyField({
            current: current.desktopPetOverlayCapsuleOpacity,
            defaultValue: localSettingsDefaults.desktopPetOverlayCapsuleOpacity,
            next: legacyPatch.desktopPetOverlayCapsuleOpacity,
        })) {
            patch.desktopPetOverlayCapsuleOpacity = legacyPatch.desktopPetOverlayCapsuleOpacity;
        } else {
            conflicts.push({ kind: 'device', code: 'existing-capsule-opacity' });
        }
    }
    if (legacyPatch.petsAnimationSpeeds !== undefined) {
        const defaults = PET_COMPANION_ANIMATION_SPEEDS_DEFAULT;
        const currentSpeeds = { ...defaults, ...current.petsAnimationSpeeds };
        const currentIsDefault = sameAnimationSpeeds(currentSpeeds, defaults);
        const alreadyApplied = sameAnimationSpeeds(currentSpeeds, legacyPatch.petsAnimationSpeeds);
        if (currentIsDefault || alreadyApplied) {
            patch.petsAnimationSpeeds = legacyPatch.petsAnimationSpeeds;
        } else {
            conflicts.push({ kind: 'device', code: 'existing-animation-speeds' });
        }
    }
    if (legacyPatch.themePreference !== undefined) {
        if (
            current.themePreference === localSettingsDefaults.themePreference
            || current.themePreference === legacyPatch.themePreference
        ) {
            patch.themePreference = legacyPatch.themePreference;
        } else {
            conflicts.push({ kind: 'device', code: 'existing-theme' });
        }
    }
    if (legacyPatch.desktopPetOverlayAnchor !== undefined && legacyPatch.desktopPetOverlayOffset !== undefined) {
        const offset = legacyPatch.desktopPetOverlayOffset;
        const currentOffset = current.desktopPetOverlayOffset;
        const currentIsDefault = current.desktopPetOverlayAnchor === localSettingsDefaults.desktopPetOverlayAnchor
            && sameNumber(currentOffset.x, localSettingsDefaults.desktopPetOverlayOffset.x)
            && sameNumber(currentOffset.y, localSettingsDefaults.desktopPetOverlayOffset.y);
        const alreadyApplied = current.desktopPetOverlayAnchor === legacyPatch.desktopPetOverlayAnchor
            && sameNumber(currentOffset.x, offset.x)
            && sameNumber(currentOffset.y, offset.y);
        if (currentIsDefault || alreadyApplied) {
            patch.desktopPetOverlayAnchor = legacyPatch.desktopPetOverlayAnchor;
            patch.desktopPetOverlayOffset = offset;
        } else {
            conflicts.push({ kind: 'device', code: 'existing-overlay-position' });
        }
    } else if (
        (typeof input.devicePreferences.x === 'number' && Number.isFinite(input.devicePreferences.x))
        || (typeof input.devicePreferences.y === 'number' && Number.isFinite(input.devicePreferences.y))
    ) {
        if (!input.workArea) conflicts.push({ kind: 'device', code: 'work-area-unavailable' });
    }

    let upsertPetSource: LocalPetSourceMetadata | undefined;
    const importedPetSourceKey = input.importedPet?.sourceKey ?? input.importedPetSourceKey;
    if (input.importedPet) {
        const metadata = createLocalPetSourceMetadata(input.importedPet, null, { desktopLocal: true });
        if (metadata) upsertPetSource = metadata;
    }
    if (importedPetSourceKey) {
        const targetOverride = {
            kind: 'happierManagedLocal' as const,
            sourceKey: importedPetSourceKey,
        };
        if (current.petsSelectedPetOverride.kind === 'inherit') {
            patch.petsSelectedPetOverride = targetOverride;
        } else if (
            current.petsSelectedPetOverride.kind === 'happierManagedLocal'
            && current.petsSelectedPetOverride.sourceKey === importedPetSourceKey
        ) {
            // Already selected by a previous import.
        } else {
            conflicts.push({ kind: 'device', code: 'existing-pet-selection' });
        }
    }

    return {
        localSettingsPatch: patch,
        conflicts,
        ...(upsertPetSource ? { upsertPetSource } : {}),
        deviceSnapshot: snapshotLegacyDeviceSettings(current),
        ...(patch.desktopPetOverlayOffset ? { overlayOffset: patch.desktopPetOverlayOffset } : {}),
    };
}

export function buildLegacyDeviceAppliedSnapshot(
    currentLocalSettings: LocalSettings,
    localSettingsPatch: Partial<LocalSettings>,
): LegacyDeviceSnapshot {
    return snapshotLegacyDeviceSettings(applyLocalSettings(currentLocalSettings, localSettingsPatch));
}

export type LegacyDeviceRollbackPatch = Readonly<{
    petsCompanionWidthPx?: number;
    petsCompanionSizeScale?: number;
    desktopPetOverlayCapsuleOpacity?: number;
    petsAnimationSpeeds?: Record<string, number>;
    themePreference?: 'light' | 'dark' | 'adaptive';
    desktopPetOverlayAnchor?: 'bottomRight' | 'bottomLeft' | 'topRight' | 'topLeft';
    desktopPetOverlayOffset?: { x: number; y: number };
    petsSelectedPetOverride?:
        | { kind: 'inherit' }
        | { kind: 'builtIn'; petId: string }
        | { kind: 'detectedCodexHome'; sourceKey: string }
        | { kind: 'happierManagedLocal'; sourceKey: string };
}>;

export function buildLegacyDeviceRollback(input: Readonly<{
    deviceRollback: Readonly<{
        localSettingsPatch: LegacyDeviceRollbackPatch;
        removePetSourceMetadata: boolean;
    }>;
    importedPet?: ImportedLocalPetPackageV1 | null;
}>): Readonly<{
    localSettingsPatch: Partial<LocalSettings>;
    removePetSourceKey?: string;
    overlayOffset?: { x: number; y: number };
}> {
    const patch: Partial<LocalSettings> = {};
    const source = input.deviceRollback.localSettingsPatch;
    if (source.petsCompanionWidthPx !== undefined) patch.petsCompanionWidthPx = source.petsCompanionWidthPx;
    if (source.petsCompanionSizeScale !== undefined) patch.petsCompanionSizeScale = source.petsCompanionSizeScale;
    if (source.desktopPetOverlayCapsuleOpacity !== undefined) {
        patch.desktopPetOverlayCapsuleOpacity = source.desktopPetOverlayCapsuleOpacity;
    }
    if (source.petsAnimationSpeeds !== undefined) {
        patch.petsAnimationSpeeds = {
            ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT,
            ...source.petsAnimationSpeeds,
        };
    }
    if (source.themePreference !== undefined) patch.themePreference = source.themePreference;
    if (source.desktopPetOverlayAnchor !== undefined) patch.desktopPetOverlayAnchor = source.desktopPetOverlayAnchor;
    if (source.desktopPetOverlayOffset !== undefined) {
        patch.desktopPetOverlayOffset = {
            x: source.desktopPetOverlayOffset.x,
            y: source.desktopPetOverlayOffset.y,
        };
    }
    if (source.petsSelectedPetOverride !== undefined) {
        patch.petsSelectedPetOverride = source.petsSelectedPetOverride;
    }
    return {
        localSettingsPatch: patch,
        ...(input.deviceRollback.removePetSourceMetadata && input.importedPet
            ? { removePetSourceKey: input.importedPet.sourceKey }
            : {}),
        ...(source.desktopPetOverlayOffset
            ? { overlayOffset: { x: source.desktopPetOverlayOffset.x, y: source.desktopPetOverlayOffset.y } }
            : {}),
    };
}
