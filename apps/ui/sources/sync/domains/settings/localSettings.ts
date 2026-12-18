import { z } from 'zod';
import {
    normalizePetCompanionWidthPx,
    resolvePetCompanionWidthPxFromSizeScale,
} from '../pets/companionSizeScale';
import { LOCAL_SETTING_ARTIFACTS } from './registry/local/localSettingDefinitions';

//
// Schema
//

export const LocalSettingsSchema = z.object(LOCAL_SETTING_ARTIFACTS.shape);

//
// NOTE: Local settings are device-specific and should NOT be synced.
// These are preferences that make sense to be different on each device.
//

const LocalSettingsSchemaPartial = LocalSettingsSchema.passthrough().partial();
type LocalSettingsParseInput = z.infer<typeof LocalSettingsSchemaPartial>;

export type LocalSettings = z.infer<typeof LocalSettingsSchema>;

//
// Defaults
//

export const localSettingsDefaults: LocalSettings = LOCAL_SETTING_ARTIFACTS.defaults;
Object.freeze(localSettingsDefaults);

const deprecatedLocalSettingKeys = [
    'editorFocusModeEnabled',
    'commandPaletteEnabled',
    'keyboardShortcutsV2Enabled',
    'keyboardSingleKeyShortcutsEnabled',
    'keyboardShortcutDisabledCommandIdsV1',
    'keyboardShortcutOverridesV1',
] as const;

function stripDeprecatedLocalSettingsKeys(settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const next: Record<string, unknown> = { ...settings };
    for (const key of deprecatedLocalSettingKeys) {
        delete next[key];
    }
    return next;
}

//
// Parsing
//

export function localSettingsParse(settings: unknown): LocalSettings {
    const parsed = LocalSettingsSchemaPartial.safeParse(settings);
    if (!parsed.success) {
        return { ...localSettingsDefaults };
    }

    const legacyScaleBySize: Record<string, number> = {
        xxsmall: 0.8,
        xsmall: 0.85,
        small: 0.93,
        default: 1,
        large: 1.1,
        xlarge: 1.2,
        xxlarge: 1.3,
    };

    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

    const UI_FONT_SCALE_MIN = 0.5;
    const UI_FONT_SCALE_MAX = 2.5;

    const data = stripDeprecatedLocalSettingsKeys(parsed.data) as LocalSettingsParseInput;
    const nextUiFontScaleRaw =
        typeof data.uiFontScale === 'number'
            ? data.uiFontScale
            : (typeof data.uiFontSize === 'string' ? legacyScaleBySize[data.uiFontSize] : undefined);

    const nextUiFontScale =
        typeof nextUiFontScaleRaw === 'number' && Number.isFinite(nextUiFontScaleRaw)
            ? clamp(nextUiFontScaleRaw, UI_FONT_SCALE_MIN, UI_FONT_SCALE_MAX)
            : localSettingsDefaults.uiFontScale;

    const rawRecord = settings && typeof settings === 'object' && !Array.isArray(settings)
        ? settings as Record<string, unknown>
        : null;
    const hasStoredWidthPx = rawRecord !== null && Object.hasOwn(rawRecord, 'petsCompanionWidthPx');
    const storedScale = rawRecord !== null && Object.hasOwn(rawRecord, 'petsCompanionSizeScale')
        ? rawRecord.petsCompanionSizeScale
        : undefined;
    const nextWidthPx = hasStoredWidthPx
        ? normalizePetCompanionWidthPx(data.petsCompanionWidthPx)
        : typeof storedScale === 'number' && Number.isFinite(storedScale)
            ? resolvePetCompanionWidthPxFromSizeScale(storedScale)
            : localSettingsDefaults.petsCompanionWidthPx;

    return {
        ...localSettingsDefaults,
        ...data,
        uiFontScale: nextUiFontScale,
        petsCompanionWidthPx: nextWidthPx,
    };
}

//
// Applying changes
//

export function applyLocalSettings(settings: LocalSettings, delta: Partial<LocalSettings> | Readonly<Record<string, unknown>>): LocalSettings {
    const merged = stripDeprecatedLocalSettingsKeys({ ...localSettingsDefaults, ...settings, ...delta });
    if (
        delta && typeof delta === 'object'
        && Object.hasOwn(delta, 'petsCompanionSizeScale')
        && !Object.hasOwn(delta, 'petsCompanionWidthPx')
    ) {
        const scale = (delta as Record<string, unknown>).petsCompanionSizeScale;
        if (typeof scale === 'number' && Number.isFinite(scale)) {
            merged.petsCompanionWidthPx = resolvePetCompanionWidthPxFromSizeScale(scale);
        }
    }
    return localSettingsParse(merged);
}
