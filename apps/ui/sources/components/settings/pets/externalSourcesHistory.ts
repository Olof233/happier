import type { ExternalSourceSessionV1 } from '@happier-dev/protocol';

/** Mirrors the external-source canonical StatusFilter vocabulary and presentation semantics. */
export type ExternalSourceHistoryStatusFilter =
    | 'all'
    | 'running'
    | 'attention'
    | 'ended'
    | 'unread';

export const EXTERNAL_SOURCE_HISTORY_STATUS_FILTERS: readonly ExternalSourceHistoryStatusFilter[] = [
    'all',
    'running',
    'attention',
    'ended',
    'unread',
];

export function matchesExternalSourceHistoryStatus(
    session: ExternalSourceSessionV1,
    filter: ExternalSourceHistoryStatusFilter,
): boolean {
    if (filter === 'all') return true;
    const presentation = session.presentation;
    if (filter === 'running') return presentation === 'started' || presentation === 'resumed';
    if (filter === 'attention') return presentation === 'waiting' || presentation === 'failed' || presentation === 'unconfirmed';
    if (filter === 'ended') {
        return presentation === 'completed'
            || presentation === 'failed'
            || presentation === 'cancelled'
            || presentation === 'tracking-ended';
    }
    return session.unread;
}

export function filterExternalSourceHistory(
    sessions: readonly ExternalSourceSessionV1[],
    filters: Readonly<{ sourceId: string; status: ExternalSourceHistoryStatusFilter }>,
): ExternalSourceSessionV1[] {
    return sessions.filter((session) => (
        (filters.sourceId === 'all' || session.sourceId === filters.sourceId)
        && matchesExternalSourceHistoryStatus(session, filters.status)
    ));
}

export function mergeExternalSourceHistory(input: Readonly<{
    historySessions?: readonly ExternalSourceSessionV1[] | null;
    sessions?: readonly ExternalSourceSessionV1[] | null;
    stoppedSessions?: readonly ExternalSourceSessionV1[] | null;
}>): ExternalSourceSessionV1[] {
    if (input.historySessions) return [...input.historySessions];
    const seen = new Set<string>();
    const result: ExternalSourceSessionV1[] = [];
    for (const session of [...(input.sessions ?? []), ...(input.stoppedSessions ?? [])]) {
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        result.push(session);
    }
    return result;
}

export function boundExternalSourceIdentity(value: string, max = 16): string {
    if (max <= 0) return '';
    const characters = Array.from(value);
    if (characters.length <= max) return value;
    return `${characters.slice(0, max - 1).join('')}\u2026`;
}
