export const PET_COMPANION_SIZE_SCALE_MIN = 0.75;
export const PET_COMPANION_SIZE_SCALE_DEFAULT = 1;
export const PET_COMPANION_SIZE_SCALE_MAX = 1.5;
export const PET_COMPANION_SIZE_SCALE_STEP = 0.05;
export const PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX = 92;

export const PET_COMPANION_WIDTH_MIN_PX = 80;
export const PET_COMPANION_WIDTH_MAX_PX = 224;
/** Keep the existing 92px base width for clean installs; legacy SourcePet width migrates explicitly. */
export const PET_COMPANION_WIDTH_DEFAULT_PX = PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function normalizePetCompanionWidthPx(value: unknown): number {
    const raw = typeof value === 'number' && Number.isFinite(value)
        ? value
        : PET_COMPANION_WIDTH_DEFAULT_PX;
    return Math.round(clamp(raw, PET_COMPANION_WIDTH_MIN_PX, PET_COMPANION_WIDTH_MAX_PX));
}

/** Preserve a legacy multiplier preference as the closest actual sprite width. */
export function resolvePetCompanionWidthPxFromSizeScale(value: unknown): number {
    return normalizePetCompanionWidthPx(
        PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX * normalizePetCompanionSizeScale(value),
    );
}

/** Keep legacy scale consumers aligned with an actual pixel width selection. */
export function resolvePetCompanionSizeScaleFromWidthPx(value: unknown): number {
    return normalizePetCompanionSizeScale(
        normalizePetCompanionWidthPx(value) / PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX,
    );
}

export function resolvePetCompanionWidthPxFromTrackPosition(params: Readonly<{
    locationX: number;
    trackWidth: number;
}>): number {
    const trackWidth = Number.isFinite(params.trackWidth) && params.trackWidth > 0
        ? params.trackWidth
        : 1;
    const progress = clamp(params.locationX / trackWidth, 0, 1);
    const raw =
        PET_COMPANION_WIDTH_MIN_PX
        + progress * (PET_COMPANION_WIDTH_MAX_PX - PET_COMPANION_WIDTH_MIN_PX);
    return normalizePetCompanionWidthPx(raw);
}

export function resolvePetCompanionWidthPxPreference(input: Readonly<{
    petsCompanionWidthPx?: unknown;
    petsCompanionSizeScale?: unknown;
}> | null | undefined): number {
    if (typeof input?.petsCompanionWidthPx === 'number' && Number.isFinite(input.petsCompanionWidthPx)) {
        return normalizePetCompanionWidthPx(input.petsCompanionWidthPx);
    }
    return resolvePetCompanionWidthPxFromSizeScale(input?.petsCompanionSizeScale);
}

export function normalizePetCompanionSizeScale(value: unknown): number {
    const raw = typeof value === 'number' && Number.isFinite(value)
        ? value
        : PET_COMPANION_SIZE_SCALE_DEFAULT;
    const clamped = clamp(raw, PET_COMPANION_SIZE_SCALE_MIN, PET_COMPANION_SIZE_SCALE_MAX);
    const snapped =
        PET_COMPANION_SIZE_SCALE_MIN
        + Math.round((clamped - PET_COMPANION_SIZE_SCALE_MIN) / PET_COMPANION_SIZE_SCALE_STEP)
        * PET_COMPANION_SIZE_SCALE_STEP;
    return Number(clamp(snapped, PET_COMPANION_SIZE_SCALE_MIN, PET_COMPANION_SIZE_SCALE_MAX).toFixed(2));
}

export function petCompanionSizeScaleToPercent(value: unknown): number {
    return Math.round(normalizePetCompanionSizeScale(value) * 100);
}

export function resolvePetCompanionSizeScaleFromTrackPosition(params: Readonly<{
    locationX: number;
    trackWidth: number;
}>): number {
    const trackWidth = Number.isFinite(params.trackWidth) && params.trackWidth > 0
        ? params.trackWidth
        : 1;
    const progress = clamp(params.locationX / trackWidth, 0, 1);
    const raw =
        PET_COMPANION_SIZE_SCALE_MIN
        + progress * (PET_COMPANION_SIZE_SCALE_MAX - PET_COMPANION_SIZE_SCALE_MIN);
    return normalizePetCompanionSizeScale(raw);
}
