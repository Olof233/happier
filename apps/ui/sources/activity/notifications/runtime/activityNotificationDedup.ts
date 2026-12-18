export type ActivityNotificationDeliveryCategory = 'terminal' | 'attention';

export type ActivityNotificationDeliveryIdentity = Readonly<{
    machineId: string;
    sourceAdapter: string;
    sessionId: string;
    runId: string;
}>;

const DELIVERY_DEDUP_LIMIT = 1000;
const externalDelivered = new Map<string, true>();
const managedDelivered = new Map<string, true>();

function identityKey(identity: ActivityNotificationDeliveryIdentity, category: ActivityNotificationDeliveryCategory): string | null {
    const machineId = identity.machineId.trim();
    const sourceAdapter = identity.sourceAdapter.trim();
    const sessionId = identity.sessionId.trim();
    const runId = identity.runId.trim();
    if (!machineId || !sourceAdapter || !sessionId || !runId) return null;
    return JSON.stringify([machineId, sourceAdapter, sessionId, runId, category]);
}

function remember(store: Map<string, true>, key: string): void {
    store.delete(key);
    store.set(key, true);
    if (store.size > DELIVERY_DEDUP_LIMIT) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
    }
}

export function rememberExternalNotificationDelivered(
    identity: ActivityNotificationDeliveryIdentity,
    category: ActivityNotificationDeliveryCategory,
): void {
    const key = identityKey(identity, category);
    if (key) remember(externalDelivered, key);
}

export function rememberManagedNotificationDelivered(
    identity: ActivityNotificationDeliveryIdentity,
    category: ActivityNotificationDeliveryCategory,
): void {
    const key = identityKey(identity, category);
    if (key) remember(managedDelivered, key);
}

export function wasExternalNotificationDelivered(
    identity: ActivityNotificationDeliveryIdentity,
    category: ActivityNotificationDeliveryCategory,
): boolean {
    const key = identityKey(identity, category);
    return key !== null && externalDelivered.has(key);
}

export function wasManagedNotificationDelivered(
    identity: ActivityNotificationDeliveryIdentity,
    category: ActivityNotificationDeliveryCategory,
): boolean {
    const key = identityKey(identity, category);
    return key !== null && managedDelivered.has(key);
}

export function clearActivityNotificationDeliveryDedup(): void {
    externalDelivered.clear();
    managedDelivered.clear();
}

export function resetActivityNotificationDeliveryDedupForTests(): void {
    clearActivityNotificationDeliveryDedup();
}
