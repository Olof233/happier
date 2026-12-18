import type { SessionTurnsProjectionV1 } from '@happier-dev/protocol';

export type ManagedExternalSessionIdentity = Readonly<{
    machineId: string | null;
    sourceId: string | null;
    sourceAdapter: string | null;
    nativeSessionId: string | null;
    providerTurnId: string | null;
}>;

const MANAGED_EXTERNAL_SOURCE_BY_FLAVOR: Readonly<Record<string, string>> = {
    codex: 'codex',
    claude: 'claude-code',
    'claude-code': 'claude-code',
    opencode: 'opencode',
};

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readNonEmptyString(record: Record<string, unknown> | null | undefined, key: string): string | null {
    const value = record?.[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function resolveProviderTurnId(input: Readonly<{
    latestTurnId?: unknown;
    providerTurnId?: unknown;
    sessionTurns?: SessionTurnsProjectionV1 | unknown;
}>): string | null {
    const explicit = typeof input.providerTurnId === 'string' && input.providerTurnId.trim().length > 0
        ? input.providerTurnId.trim()
        : null;
    if (explicit) return explicit;
    const latestTurnId = typeof input.latestTurnId === 'string' && input.latestTurnId.trim().length > 0
        ? input.latestTurnId.trim()
        : null;
    const projection = readRecord(input.sessionTurns);
    const turns = Array.isArray(projection?.turns) ? projection.turns : [];
    if (latestTurnId) {
        for (const turn of turns) {
            const turnRecord = readRecord(turn);
            const turnId = readNonEmptyString(turnRecord, 'turnId');
            if (turnId === latestTurnId) {
                return readNonEmptyString(turnRecord, 'providerTurnId') ?? latestTurnId;
            }
        }
    }
    for (let index = turns.length - 1; index >= 0; index -= 1) {
        const providerTurnId = readNonEmptyString(readRecord(turns[index]), 'providerTurnId');
        if (providerTurnId) return providerTurnId;
    }
    return latestTurnId;
}

export function resolveManagedExternalIdentity(input: Readonly<{
    metadata?: unknown;
    latestTurnId?: unknown;
    providerTurnId?: unknown;
    sessionTurns?: SessionTurnsProjectionV1 | unknown;
}>): ManagedExternalSessionIdentity {
    const metadata = readRecord(input.metadata);
    const descriptor = readRecord(metadata?.agentRuntimeDescriptorV1);
    const rawFlavor = readNonEmptyString(metadata, 'flavor') ?? readNonEmptyString(descriptor, 'providerId');
    const flavor = rawFlavor && rawFlavor.startsWith('acp:') ? rawFlavor.slice(4) : rawFlavor;
    const sourceAdapter = flavor ? MANAGED_EXTERNAL_SOURCE_BY_FLAVOR[flavor] ?? flavor : null;
    const nativeSessionId = flavor === 'codex'
        ? readNonEmptyString(metadata, 'codexSessionId')
        : flavor === 'claude' || flavor === 'claude-code'
            ? readNonEmptyString(metadata, 'claudeSessionId')
            : flavor === 'opencode'
                ? readNonEmptyString(metadata, 'opencodeSessionId')
                : null;
    return {
        machineId: readNonEmptyString(metadata, 'machineId'),
        sourceId: sourceAdapter,
        sourceAdapter,
        nativeSessionId,
        providerTurnId: resolveProviderTurnId({
            latestTurnId: input.latestTurnId,
            providerTurnId: input.providerTurnId ?? readNonEmptyString(metadata, 'providerTurnId'),
            sessionTurns: input.sessionTurns,
        }),
    };
}
