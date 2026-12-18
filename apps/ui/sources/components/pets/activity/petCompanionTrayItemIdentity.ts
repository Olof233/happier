import type { PetCompanionTrayItem } from './petCompanionActivityTypes';

function readPart(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Stable interaction identity for tray cards. Session ids alone collide across
 * sources, machines and runs; origin, machine, source, native session and run
 * must all participate in keys, hover state and quick-reply state.
 */
export function resolvePetCompanionTrayItemIdentity(item: PetCompanionTrayItem): string {
    const origin = item.origin === 'external' || item.origin === 'local' ? item.origin : 'managed';
    return JSON.stringify([
        origin,
        readPart(item.machineId),
        readPart(item.sourceId),
        readPart(item.sourceAdapter),
        readPart(item.nativeSessionId) || readPart(item.sessionId),
        readPart(item.runId),
        readPart(item.sessionId),
    ]);
}
