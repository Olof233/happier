import {
    PET_COMPANION_ACTIVITY_PRIORITY,
} from './petCompanionActivityConstants';
import type {
    PetCompanionActivityModel,
    PetCompanionActivityStatus,
    PetCompanionTrayItem,
} from './petCompanionActivityTypes';

export type ExternalPetPresentationKind =
    | 'started'
    | 'resumed'
    | 'waiting'
    | 'unconfirmed'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'tracking-ended';

export type ExternalPetSessionDisplayInput = Readonly<{
    machineId?: string | null;
    sourceId: string;
    sourceAdapter?: string | null;
    sourceName: string;
    sourceColor?: string | null;
    sessionId: string;
    nativeSessionId?: string | null;
    runId: string;
    sequence: number;
    updatedAtMs: number;
    presentation: ExternalPetPresentationKind;
    title: string;
    subtitle?: string | null;
    unread?: boolean;
    archived?: boolean;
}>;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function normalizePetSourceColor(value: unknown): string | null {
    return typeof value === 'string' && HEX_COLOR.test(value) ? value : null;
}

export function mapExternalPresentationToTrayStatus(
    presentation: ExternalPetPresentationKind,
): Exclude<PetCompanionActivityStatus, 'idle'> | null {
    switch (presentation) {
        case 'started':
        case 'resumed':
            return 'running';
        case 'waiting':
        case 'unconfirmed':
            return 'waiting';
        case 'completed':
            return 'review';
        case 'failed':
        case 'cancelled':
            return 'failed';
        case 'tracking-ended':
            return null;
    }
}

export function buildExternalPetTrayItem(
    input: ExternalPetSessionDisplayInput,
): PetCompanionTrayItem | null {
    if (input.archived === true) return null;
    const status = mapExternalPresentationToTrayStatus(input.presentation);
    if (!status) return null;
    const waiting = status === 'waiting';
    const sequence = Number.isSafeInteger(input.sequence) && input.sequence > 0 ? input.sequence : 1;
    const dismissKey = [
        'external',
        input.machineId ?? '',
        input.sourceId,
        input.sessionId,
        input.runId,
        status,
        String(sequence),
    ].join(':');
    return {
        id: dismissKey,
        dismissKey,
        sessionId: input.sessionId,
        status,
        priority: PET_COMPANION_ACTIVITY_PRIORITY[status],
        title: input.title,
        subtitle: input.subtitle ?? null,
        activityAtMs: Number.isFinite(input.updatedAtMs) ? input.updatedAtMs : null,
        expiresAtMs: null,
        actions: {
            open: true,
            dismiss: true,
            quickReply: false,
        },
        origin: 'external',
        machineId: input.machineId ?? null,
        sourceId: input.sourceId,
        sourceAdapter: input.sourceAdapter ?? null,
        sourceName: input.sourceName,
        nativeSessionId: input.nativeSessionId ?? input.sessionId,
        runId: input.runId,
        sourceColor: normalizePetSourceColor(input.sourceColor),
        unread: input.unread === true,
        waiting,
    };
}

export function buildExternalPetTrayItems(
    inputs: readonly ExternalPetSessionDisplayInput[],
): PetCompanionTrayItem[] {
    return inputs
        .map((input) => buildExternalPetTrayItem(input))
        .filter((item): item is PetCompanionTrayItem => item !== null);
}

function readIdentityPart(value: string | null | undefined): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function resolveIdentityKey(item: PetCompanionTrayItem): string | null {
    const machineId = readIdentityPart(item.machineId);
    const sourceIdentity = readIdentityPart(item.sourceAdapter) ?? readIdentityPart(item.sourceId);
    const nativeSessionId = readIdentityPart(item.nativeSessionId);
    const runId = readIdentityPart(item.runId);
    const sessionId = readIdentityPart(item.sessionId);
    // Cross-report deduplication needs a complete machine + source + native session + run
    // identity. Any missing part must stay separate; guessing by title, session or machine
    // would swallow another task.
    if (machineId && sourceIdentity && nativeSessionId && runId) {
        return JSON.stringify([
            machineId,
            sourceIdentity,
            nativeSessionId,
            runId,
        ]);
    }
    if ((item.origin ?? 'managed') !== 'managed' || !machineId || !sessionId || !runId) return null;
    return JSON.stringify([
        machineId,
        'managed',
        sessionId,
        runId,
    ]);
}

function compareTrayItems(a: PetCompanionTrayItem, b: PetCompanionTrayItem): number {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const aActivity = a.activityAtMs ?? Number.NEGATIVE_INFINITY;
    const bActivity = b.activityAtMs ?? Number.NEGATIVE_INFINITY;
    if (aActivity !== bActivity) return bActivity - aActivity;
    return a.sessionId.localeCompare(b.sessionId);
}

function localItemPreferenceRank(item: PetCompanionTrayItem): number {
    const origin = item.origin ?? 'managed';
    if (origin === 'managed') return 2;
    if (origin === 'local') return 1;
    return 0;
}

function pickPreferredItem(a: PetCompanionTrayItem, b: PetCompanionTrayItem): PetCompanionTrayItem {
    const aRank = localItemPreferenceRank(a);
    const bRank = localItemPreferenceRank(b);
    if (aRank !== bRank) return aRank > bRank ? a : b;
    return compareTrayItems(a, b) <= 0 ? a : b;
}

/**
 * Merge managed Happier activity with external read-only source activity.
 * Deduplication uses machine + source + native session + run identity only;
 * titles are never used to merge items. Managed native execution wins conflicts.
 */
function readMergedExternalReadTarget(item: PetCompanionTrayItem) {
    if (item.origin !== 'external' || !item.sourceId || !item.nativeSessionId) return null;
    return {
        sourceId: item.sourceId,
        sessionId: item.nativeSessionId,
        ...(item.runId ? { runId: item.runId } : {}),
    };
}

function attachMergedExternalReadTargets(
    managed: PetCompanionTrayItem,
    shadowedExternalItems: readonly PetCompanionTrayItem[],
): PetCompanionTrayItem {
    if (shadowedExternalItems.length === 0) return managed;
    const seen = new Set<string>();
    const targets: NonNullable<PetCompanionTrayItem['mergedExternalReadTargets']>[number][] = [];
    for (const external of shadowedExternalItems) {
        const target = readMergedExternalReadTarget(external);
        if (!target) continue;
        const key = JSON.stringify([target.sourceId, target.sessionId, target.runId ?? '']);
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push(target);
    }
    return targets.length > 0 ? { ...managed, mergedExternalReadTargets: targets } : managed;
}

export type ExternalPetSessionIdentity = Readonly<{
    sourceId: string;
    sessionId: string;
}>;

function isSameExternalIdentity(
    candidate: Readonly<{ sourceId: string | null; sessionId: string | null }>,
    pin: ExternalPetSessionIdentity,
): boolean {
    return candidate.sourceId === pin.sourceId
        && (candidate.sessionId ? candidate.sessionId === pin.sessionId : false);
}

function isPinnedExternalTrayItem(
    item: PetCompanionTrayItem,
    pin: ExternalPetSessionIdentity | null,
): boolean {
    if (!pin || (item.origin ?? 'managed') !== 'external' || !item.sourceId) return false;
    const nativeSessionId = item.nativeSessionId ?? item.sessionId;
    return item.sourceId === pin.sourceId && nativeSessionId === pin.sessionId;
}

function resolveValidPinnedExternalSession(
    pin: ExternalPetSessionIdentity | null | undefined,
    externalItems: readonly PetCompanionTrayItem[],
    availableExternalSessions: readonly ExternalPetSessionIdentity[] | undefined,
): ExternalPetSessionIdentity | null {
    if (!pin || !pin.sourceId || !pin.sessionId) return null;
    if (availableExternalSessions !== undefined) {
        return availableExternalSessions.some((candidate) => isSameExternalIdentity(candidate, pin)) ? pin : null;
    }
    return externalItems.some((item) => isPinnedExternalTrayItem(item, pin)) ? pin : null;
}

function compareUnifiedTrayItems(
    a: PetCompanionTrayItem,
    b: PetCompanionTrayItem,
    pin: ExternalPetSessionIdentity | null,
): number {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (pin) {
        const aPinned = isPinnedExternalTrayItem(a, pin);
        const bPinned = isPinnedExternalTrayItem(b, pin);
        if (aPinned !== bPinned) {
            const other = aPinned ? b : a;
            // A pinned external session is preferred among external capsules, but it never
            // displaces a managed/local-chat capsule at the same priority.
            if ((other.origin ?? 'managed') === 'external') return aPinned ? -1 : 1;
        }
    }
    return compareTrayItems(a, b);
}

export function mergeUnifiedPetCompanionActivityModel(input: Readonly<{
    managedItems: readonly PetCompanionTrayItem[];
    externalItems: readonly PetCompanionTrayItem[];
    dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
    fallbackSessionId?: string | null;
    pinnedExternalSession?: ExternalPetSessionIdentity | null;
    availableExternalSessions?: readonly ExternalPetSessionIdentity[];
}>): PetCompanionActivityModel {
    const dismissed = input.dismissedTrayItemKeys
        ? input.dismissedTrayItemKeys instanceof Set
            ? input.dismissedTrayItemKeys
            : new Set(input.dismissedTrayItemKeys)
        : new Set<string>();
    const byIdentity = new Map<string, PetCompanionTrayItem[]>();
    let unidentifiedIndex = 0;
    for (const item of [...input.managedItems, ...input.externalItems]) {
        const normalized: PetCompanionTrayItem = item.origin
            ? item
            : { ...item, origin: 'managed' };
        if (dismissed.has(normalized.dismissKey)) continue;
        const identityKey = resolveIdentityKey(normalized);
        const key = identityKey ?? JSON.stringify([
            '__unidentified__',
            unidentifiedIndex++,
            normalized.origin ?? 'managed',
            normalized.sessionId,
            normalized.dismissKey,
        ]);
        const group = byIdentity.get(key);
        if (group) group.push(normalized);
        else byIdentity.set(key, [normalized]);
    }
    const validPin = resolveValidPinnedExternalSession(
        input.pinnedExternalSession,
        input.externalItems,
        input.availableExternalSessions,
    );
    const trayItems = [...byIdentity.values()]
        .map((group) => {
            const preferred = group.reduce((current, candidate) => pickPreferredItem(current, candidate));
            if ((preferred.origin ?? 'managed') === 'external') return preferred;
            return attachMergedExternalReadTargets(
                preferred,
                group.filter((item) => item.origin === 'external'),
            );
        })
        .sort((a, b) => compareUnifiedTrayItems(a, b, validPin));
    const primary = trayItems[0] ?? null;
    if (primary) {
        return {
            state: primary.status,
            reason: primary.status,
            sessionId: primary.sessionId,
            trayItems,
        };
    }
    return {
        state: 'idle',
        reason: 'idle',
        // A valid pinned session stays selected while idle; this never fabricates activity.
        sessionId: validPin?.sessionId ?? input.fallbackSessionId ?? null,
        trayItems,
    };
}
