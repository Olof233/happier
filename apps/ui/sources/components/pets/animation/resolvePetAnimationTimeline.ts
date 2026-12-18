import {
    PET_ANIMATION_ROWS_V1,
    PET_ATLAS_V1,
    type PetAnimationStateV1,
} from '@happier-dev/protocol';

import { resolvePetCompanionAnimationSpeed } from '@/sync/domains/pets/companionAnimationSpeeds';

import {
    PET_ACTION_LOOP_COUNT,
    PET_IDLE_DURATION_MULTIPLIER,
} from './petAnimationPlaybackConfig';

export type ResolvedPetAnimationFrame = Readonly<{
    state: PetAnimationStateV1;
    row: number;
    frame: number;
    cellWidth: number;
    cellHeight: number;
}>;

export type ResolvePetAnimationTimelineInput = Readonly<{
    state: PetAnimationStateV1;
    elapsedMs: number;
    reducedMotion: boolean;
    animationSpeeds?: Readonly<Record<string, unknown>>;
}>;

function resolveAnimationRow(state: PetAnimationStateV1) {
    return PET_ANIMATION_ROWS_V1.find((row) => row.state === state) ?? PET_ANIMATION_ROWS_V1[0];
}

function normalizeElapsedMs(elapsedMs: number): number {
    return Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
}

function resolveFrameFromDurations(durationsMs: readonly number[], elapsedMs: number): number {
    let cursorMs = 0;
    for (let index = 0; index < durationsMs.length; index += 1) {
        cursorMs += durationsMs[index] ?? 0;
        if (elapsedMs < cursorMs) return index;
    }
    return Math.max(0, durationsMs.length - 1);
}

function resolveRowTotalDurationMs(durationsMs: readonly number[]): number {
    return durationsMs.reduce((sum, value) => sum + value, 0);
}

function scaleDurationsMs(
    durationsMs: readonly number[],
    multiplier: number,
    speed: number,
): number[] {
    return durationsMs.map((durationMs) => (durationMs * multiplier) / speed);
}

export function resolvePetAnimationStateDurationMs(
    state: PetAnimationStateV1,
    animationSpeeds?: Readonly<Record<string, unknown>>,
): number {
    const row = resolveAnimationRow(state);
    const speed = resolvePetCompanionAnimationSpeed(animationSpeeds, row.state);
    const totalDurationMs = resolveRowTotalDurationMs(row.durationsMs) / speed;
    if (row.state === 'idle') return totalDurationMs * PET_IDLE_DURATION_MULTIPLIER;
    return totalDurationMs * PET_ACTION_LOOP_COUNT;
}

function withAtlasFrame(state: PetAnimationStateV1, row: number, frame: number): ResolvedPetAnimationFrame {
    return {
        state,
        row,
        frame,
        cellWidth: PET_ATLAS_V1.cellWidth,
        cellHeight: PET_ATLAS_V1.cellHeight,
    };
}

function resolveLoopedFrame(
    row: (typeof PET_ANIMATION_ROWS_V1)[number],
    elapsedMs: number,
    multiplier: number,
    speed: number,
): ResolvedPetAnimationFrame {
    const durationsMs = scaleDurationsMs(row.durationsMs, multiplier, speed);
    const totalDurationMs = resolveRowTotalDurationMs(durationsMs);
    const loopElapsedMs = totalDurationMs > 0 ? elapsedMs % totalDurationMs : 0;
    return withAtlasFrame(
        row.state,
        row.row,
        resolveFrameFromDurations(durationsMs, loopElapsedMs),
    );
}

export function resolvePetAnimationTimeline(input: ResolvePetAnimationTimelineInput): ResolvedPetAnimationFrame {
    const elapsedMs = normalizeElapsedMs(input.elapsedMs);
    const requestedRow = resolveAnimationRow(input.state);
    if (input.reducedMotion) {
        return withAtlasFrame(requestedRow.state, requestedRow.row, 0);
    }

    const speed = resolvePetCompanionAnimationSpeed(input.animationSpeeds, requestedRow.state);
    const idleRow = resolveAnimationRow('idle');
    const idleSpeed = resolvePetCompanionAnimationSpeed(input.animationSpeeds, idleRow.state);

    // SourcePet keeps thinking/running active for the entire run and applies the 6x
    // multiplier only to idle. Other actions loop three times, then hand any leftover
    // elapsed time to idle playback at idle's independent speed.
    if (requestedRow.state === 'idle') {
        return resolveLoopedFrame(requestedRow, elapsedMs, PET_IDLE_DURATION_MULTIPLIER, speed);
    }
    if (requestedRow.state === 'running') {
        return resolveLoopedFrame(requestedRow, elapsedMs, 1, speed);
    }

    const actionDurationMs = resolveRowTotalDurationMs(requestedRow.durationsMs) / speed;
    const actionWindowMs = actionDurationMs * PET_ACTION_LOOP_COUNT;
    if (actionDurationMs <= 0 || elapsedMs >= actionWindowMs) {
        const remainingElapsedMs = Math.max(0, elapsedMs - actionWindowMs);
        return resolveLoopedFrame(idleRow, remainingElapsedMs, PET_IDLE_DURATION_MULTIPLIER, idleSpeed);
    }

    const loopElapsedMs = elapsedMs % actionDurationMs;
    const actionDurationsMs = scaleDurationsMs(requestedRow.durationsMs, 1, speed);
    return withAtlasFrame(
        requestedRow.state,
        requestedRow.row,
        resolveFrameFromDurations(actionDurationsMs, loopElapsedMs),
    );
}
