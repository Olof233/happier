import { describe, expect, it } from 'vitest';

import {
    PET_ANIMATION_ROWS_V1,
    PET_ANIMATION_STATES_V1,
    type PetAnimationStateV1,
} from '@happier-dev/protocol';

import { resolvePetAnimationTimeline } from './resolvePetAnimationTimeline';

/**
 * Independent oracle matching the archived SourcePet `packages/core/playback.ts`
 * contract. Kept literal (rather than importing production helpers) so a regression
 * in the Happier timeline cannot silently move the expected values with it.
 */
const SOURCEPET_DURATIONS_MS: readonly (readonly number[])[] = [
    [280, 110, 110, 140, 140, 320],
    [120, 120, 120, 120, 120, 120, 120, 220],
    [120, 120, 120, 120, 120, 120, 120, 220],
    [140, 140, 140, 280],
    [140, 140, 140, 140, 280],
    [140, 140, 140, 140, 140, 140, 140, 240],
    [150, 150, 150, 150, 150, 260],
    [120, 120, 120, 120, 120, 220],
    [150, 150, 150, 150, 150, 280],
];
const SOURCEPET_KEYS = [
    'idle',
    'running-right',
    'running-left',
    'waving',
    'jumping',
    'failed',
    'waiting',
    'running',
    'completed',
] as const;

function sourcePetSpeed(speeds: Readonly<Record<string, number>>, key: string): number {
    const value = speeds[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0.25 && value <= 3 ? value : 1;
}

function sourcePetSpriteFrame(
    kind: string,
    elapsedMs: number,
    reducedMotion: boolean,
    speeds: Readonly<Record<string, number>>,
): { row: number; column: number } {
    const rows: Record<string, number> = {
        jumping: 4,
        'running-right': 1,
        'running-left': 2,
        started: 7,
        resumed: 7,
        running: 7,
        waiting: 6,
        failed: 5,
        cancelled: 5,
        completed: 8,
        review: 8,
        waving: 3,
    };
    let row = Object.hasOwn(rows, kind) ? rows[kind]! : 0;
    if (reducedMotion) return { row, column: 0 };
    let time = Math.max(0, elapsedMs);
    if (row !== 0 && row !== 7) {
        const duration = SOURCEPET_DURATIONS_MS[row]!.reduce((sum, value) => sum + value, 0) * 3
            / sourcePetSpeed(speeds, SOURCEPET_KEYS[row]!);
        if (time >= duration) {
            row = 0;
            time -= duration;
        }
    }
    const timing = SOURCEPET_DURATIONS_MS[row]!.map((value) => (row === 0 ? value * 6 : value)
        / sourcePetSpeed(speeds, SOURCEPET_KEYS[row]!));
    let phase = time % timing.reduce((sum, value) => sum + value, 0);
    for (let column = 0; column < timing.length; column += 1) {
        if (phase < timing[column]!) return { row, column };
        phase -= timing[column]!;
    }
    return { row, column: 0 };
}

function canonicalSourcePetKind(state: PetAnimationStateV1): string {
    return state === 'review' ? 'completed' : state;
}

function expectTimelineMatchesSourcePet(params: Readonly<{
    state: PetAnimationStateV1;
    elapsedMs: number;
    reducedMotion?: boolean;
    animationSpeeds?: Readonly<Record<string, number>>;
}>): void {
    const speeds = params.animationSpeeds ?? {};
    const oracleSpeeds = params.state === 'review'
        && typeof speeds.review === 'number'
        && typeof speeds.completed !== 'number'
        ? { ...speeds, completed: speeds.review }
        : speeds;
    const expected = sourcePetSpriteFrame(
        canonicalSourcePetKind(params.state),
        params.elapsedMs,
        params.reducedMotion === true,
        oracleSpeeds,
    );
    const actual = resolvePetAnimationTimeline({
        state: params.state,
        elapsedMs: params.elapsedMs,
        reducedMotion: params.reducedMotion === true,
        animationSpeeds: speeds,
    });
    expect({ row: actual.row, column: actual.frame }).toEqual(expected);
}

describe('SourcePet playback parity', () => {
    it('pins all nine atlas rows and their frame durations to SourcePet', () => {
        expect(PET_ANIMATION_ROWS_V1.map((row) => row.state)).toEqual([
            'idle',
            'running-right',
            'running-left',
            'waving',
            'jumping',
            'failed',
            'waiting',
            'running',
            'review',
        ]);
        for (const [rowIndex, durations] of PET_ANIMATION_ROWS_V1.entries()) {
            expect(durations.row).toBe(rowIndex);
            expect(durations.durationsMs).toEqual(SOURCEPET_DURATIONS_MS[rowIndex]);
        }
    });

    it('matches SourcePet frame timing across representative time and speed samples', () => {
        const sampleTimesMs = [
            0, 1, 50, 99, 100, 119, 120, 139, 140, 149, 150, 179, 180, 219, 220, 239, 240,
            279, 280, 300, 500, 1_679, 1_680, 2_000, 3_000, 5_000, 20_000, 100_000,
        ];
        for (const state of PET_ANIMATION_STATES_V1) {
            for (const elapsedMs of sampleTimesMs) {
                expectTimelineMatchesSourcePet({ state, elapsedMs });
                expectTimelineMatchesSourcePet({ state, elapsedMs, animationSpeeds: { idle: 0.5, [state]: 2 } });
                expectTimelineMatchesSourcePet({ state, elapsedMs, animationSpeeds: { idle: 3, [state]: 0.25 } });
            }
        }
    });

    it('keeps the running thinking row active past three loops at every speed', () => {
        for (const speed of [0.25, 0.5, 1, 2, 3]) {
            for (const elapsedMs of [830, 1_500, 5_000, 82_130, 1_000_000]) {
                const frame = resolvePetAnimationTimeline({
                    state: 'running',
                    elapsedMs,
                    reducedMotion: false,
                    animationSpeeds: { running: speed, idle: 0.25 },
                });
                expect(frame.state).toBe('running');
                expect(frame.row).toBe(7);
                expect({ row: frame.row, column: frame.frame }).toEqual(sourcePetSpriteFrame(
                    'started',
                    elapsedMs,
                    false,
                    { running: speed, idle: 0.25 },
                ));
            }
        }
        expect(resolvePetAnimationTimeline({
            state: 'running',
            elapsedMs: 82_130 / 3,
            reducedMotion: false,
            animationSpeeds: { running: 3 },
        })).toMatchObject({ state: 'running', row: 7, frame: 1 });
    });

    it('hands action leftovers to idle playback with idle multiplier and independent speed', () => {
        for (const state of ['running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'review'] as const) {
            const actionDurations = SOURCEPET_DURATIONS_MS[
                PET_ANIMATION_ROWS_V1.find((row) => row.state === state)!.row
            ]!;
            const actionTotalMs = actionDurations.reduce((sum, value) => sum + value, 0);
            const actionWindowMs = actionTotalMs * 3 / 2;
            expectTimelineMatchesSourcePet({
                state,
                elapsedMs: actionWindowMs - 1,
                animationSpeeds: { idle: 0.5, [state]: 2 },
            });
            expect(resolvePetAnimationTimeline({
                state,
                elapsedMs: actionWindowMs,
                reducedMotion: false,
                animationSpeeds: { idle: 0.5, [state]: 2 },
            })).toMatchObject({ state: 'idle', row: 0, frame: 0 });
            expect(resolvePetAnimationTimeline({
                state,
                elapsedMs: actionWindowMs + (280 * 6) + 1,
                reducedMotion: false,
                animationSpeeds: { idle: 1, [state]: 2 },
            })).toMatchObject({ state: 'idle', row: 0, frame: 1 });
            expectTimelineMatchesSourcePet({
                state,
                elapsedMs: actionWindowMs + 5_000,
                animationSpeeds: { idle: 1, [state]: 2 },
            });
        }
    });

    it('freezes on the requested row first frame when reduced motion is enabled', () => {
        for (const state of PET_ANIMATION_STATES_V1) {
            for (const speed of [0.25, 1, 3]) {
                expectTimelineMatchesSourcePet({
                    state,
                    elapsedMs: 100_000,
                    reducedMotion: true,
                    animationSpeeds: { [state]: speed },
                });
                expect(resolvePetAnimationTimeline({
                    state,
                    elapsedMs: 100_000,
                    reducedMotion: true,
                    animationSpeeds: { [state]: speed },
                }).state).toBe(state);
            }
        }
    });
});
