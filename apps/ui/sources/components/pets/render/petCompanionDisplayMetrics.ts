import { PET_ATLAS_V1 } from '@happier-dev/protocol';

import {
    normalizePetCompanionSizeScale,
    normalizePetCompanionWidthPx,
    PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX,
} from '@/sync/domains/pets/companionSizeScale';

export const PET_COMPANION_OVERLAY_SPRITE_WIDTH = PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX;
export const PET_COMPANION_OVERLAY_SCALE = PET_COMPANION_OVERLAY_SPRITE_WIDTH / PET_ATLAS_V1.cellWidth;
export const PET_COMPANION_OVERLAY_PADDING_PX = 12;

export type PetCompanionOverlayMetrics = Readonly<{
    sizeScale: number;
    scale: number;
    spriteWidth: number;
    spriteHeight: number;
    windowWidth: number;
    windowHeight: number;
}>;

function buildMetrics(scale: number, sizeScale: number): PetCompanionOverlayMetrics {
    const spriteWidth = PET_ATLAS_V1.cellWidth * scale;
    const spriteHeight = PET_ATLAS_V1.cellHeight * scale;
    return {
        sizeScale,
        scale,
        spriteWidth,
        spriteHeight,
        windowWidth: Math.ceil(spriteWidth + (PET_COMPANION_OVERLAY_PADDING_PX * 2)),
        windowHeight: Math.ceil(spriteHeight + (PET_COMPANION_OVERLAY_PADDING_PX * 2)),
    };
}

export function resolvePetCompanionOverlayMetrics(sizeScale: unknown): PetCompanionOverlayMetrics {
    const resolvedSizeScale = normalizePetCompanionSizeScale(sizeScale);
    return buildMetrics(PET_COMPANION_OVERLAY_SCALE * resolvedSizeScale, resolvedSizeScale);
}

/** Resolve the desktop overlay from an actual sprite pixel width (80–224). */
export function resolvePetCompanionOverlayMetricsFromWidthPx(widthPx: unknown): PetCompanionOverlayMetrics {
    const resolvedWidthPx = normalizePetCompanionWidthPx(widthPx);
    return buildMetrics(resolvedWidthPx / PET_ATLAS_V1.cellWidth, resolvedWidthPx / PET_COMPANION_SIZE_SCALE_BASE_WIDTH_PX);
}
