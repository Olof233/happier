import type {
    ActionExecuteResult,
    ActionExecutorContext,
    ActionId,
} from '@happier-dev/protocol';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';

export type DesktopPetOverlayActionExecutor = Readonly<{
    execute: (
        actionId: ActionId,
        input: unknown,
        context?: ActionExecutorContext,
    ) => Promise<ActionExecuteResult>;
}>;

function readOptionalString(value: unknown, max = 1024): string | null | undefined {
    if (value === undefined || value === null) return undefined;
    return typeof value === 'string' && value.length <= max ? value : null;
}

function readRequiredString(value: unknown, max = 1024): string | null {
    return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

/** Narrow the overlay->main IPC payload before it reaches any action or read path. */
export function parseDesktopPetOverlayTrayActionItem(raw: unknown): PetCompanionTrayItem | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const origin = record.origin === undefined || record.origin === 'managed'
        ? 'managed'
        : record.origin === 'local'
            ? 'local'
            : record.origin === 'external'
                ? 'external'
                : null;
    if (!origin) return null;
    const sessionId = readRequiredString(record.sessionId);
    if (!sessionId) return null;
    const sourceId = readOptionalString(record.sourceId, 1024);
    const sourceAdapter = readOptionalString(record.sourceAdapter, 200);
    const sourceName = readOptionalString(record.sourceName, 500);
    const nativeSessionId = readOptionalString(record.nativeSessionId, 1024);
    const runId = readOptionalString(record.runId, 1024);
    const runSequence = typeof record.runSequence === 'number'
        && Number.isSafeInteger(record.runSequence)
        && record.runSequence > 0
        ? record.runSequence
        : undefined;
    const machineId = readOptionalString(record.machineId, 1024);
    const sourceColor = readOptionalString(record.sourceColor, 32);
    if ([sourceId, sourceAdapter, sourceName, nativeSessionId, runId, machineId, sourceColor].includes(null)) return null;
    if (origin === 'external' && (!sourceId || !nativeSessionId)) return null;
    if (origin === 'local' && !sessionId) return null;
    const rawTargets = record.mergedExternalReadTargets;
    const targets: NonNullable<PetCompanionTrayItem['mergedExternalReadTargets']>[number][] = [];
    if (rawTargets !== undefined) {
        if (!Array.isArray(rawTargets) || rawTargets.length > 100) return null;
        for (const targetRaw of rawTargets) {
            if (!targetRaw || typeof targetRaw !== 'object' || Array.isArray(targetRaw)) return null;
            const target = targetRaw as Record<string, unknown>;
            const targetSourceId = readRequiredString(target.sourceId);
            const targetSessionId = readRequiredString(target.sessionId);
            const targetRunId = readOptionalString(target.runId, 1024);
            if (!targetSourceId || !targetSessionId || targetRunId === null) return null;
            targets.push({
                sourceId: targetSourceId,
                sessionId: targetSessionId,
                ...(targetRunId !== undefined ? { runId: targetRunId } : {}),
            });
        }
    }
    const status = record.status === 'waiting' || record.status === 'failed' || record.status === 'review' || record.status === 'running'
        ? record.status
        : origin === 'external' || origin === 'local' ? 'review' : 'running';
    const title = typeof record.title === 'string' && record.title.length > 0 && record.title.length <= 500
        ? record.title
        : sessionId;
    const activityAtMs = typeof record.activityAtMs === 'number' && Number.isFinite(record.activityAtMs)
        ? record.activityAtMs
        : null;
    return {
        id: typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 2048 ? record.id : `${origin}:${sessionId}`,
        dismissKey: typeof record.dismissKey === 'string' && record.dismissKey.length > 0 && record.dismissKey.length <= 2048
            ? record.dismissKey
            : `${origin}:${sessionId}`,
        sessionId,
        status,
        priority: typeof record.priority === 'number' && Number.isFinite(record.priority) ? record.priority : 0,
        title,
        subtitle: typeof record.subtitle === 'string' && record.subtitle.length <= 1000 ? record.subtitle : null,
        activityAtMs,
        expiresAtMs: typeof record.expiresAtMs === 'number' && Number.isFinite(record.expiresAtMs) ? record.expiresAtMs : null,
        actions: {
            open: true,
            dismiss: record.actions && typeof record.actions === 'object'
                ? (record.actions as { dismiss?: unknown }).dismiss !== false
                : true,
            quickReply: false,
        },
        origin,
        ...(machineId !== undefined ? { machineId } : {}),
        ...(sourceId !== undefined ? { sourceId } : {}),
        ...(sourceAdapter !== undefined ? { sourceAdapter } : {}),
        ...(sourceName !== undefined ? { sourceName } : {}),
        ...(nativeSessionId !== undefined ? { nativeSessionId } : {}),
        ...(runId !== undefined ? { runId } : {}),
        ...(runSequence !== undefined ? { runSequence } : {}),
        ...(sourceColor !== undefined ? { sourceColor } : {}),
        unread: record.unread === true,
        ...(record.waiting === true ? { waiting: true } : {}),
        ...(targets.length > 0 ? { mergedExternalReadTargets: targets } : {}),
    };
}

/**
 * Overlay-side dispatch only: it forwards the tray item to the main window instead of running
 * session.open or acknowledging reads in the independent overlay context.
 */
export async function requestDesktopPetOverlayTrayItem(params: Readonly<{
    item: PetCompanionTrayItem;
    requestMainWindow: (item: PetCompanionTrayItem) => Promise<void>;
}>): Promise<ActionExecuteResult> {
    if (params.item.origin === 'external' && (!params.item.sourceId || !params.item.nativeSessionId)) {
        return {
            ok: false,
            errorCode: 'invalid_request',
            error: 'External source session is missing its source identity.',
        };
    }
    if (!params.item.sessionId) {
        return { ok: false, errorCode: 'invalid_request', error: 'Tray item is missing its session id.' };
    }
    try {
        await params.requestMainWindow(params.item);
        return { ok: true, result: null };
    } catch {
        return {
            ok: false,
            errorCode: 'overlay_dispatch_failed',
            error: 'Unable to reach the main window.',
        };
    }
}

/**
 * The single main-window owner for opening a tray item. Managed tasks go through the main
 * executor exactly once; merged external unread is acknowledged only after that navigation
 * succeeds. External tasks use the verified local owner path and never touch managed read state.
 */
export async function openDesktopPetOverlayTrayItem(params: Readonly<{
    item: PetCompanionTrayItem;
    executor: DesktopPetOverlayActionExecutor;
    openExternal?: (item: PetCompanionTrayItem) => Promise<ActionExecuteResult>;
    openLocal?: (item: PetCompanionTrayItem) => Promise<ActionExecuteResult>;
    markShadowedExternalSourcesRead?: (item: PetCompanionTrayItem) => Promise<unknown>;
}>): Promise<ActionExecuteResult> {
    if (params.item.origin === 'local') {
        if (!params.openLocal) {
            return {
                ok: false,
                errorCode: 'local_open_unavailable',
                error: 'Local chat navigation is not available.',
            };
        }
        const result = await params.openLocal(params.item);
        if (!result.ok) return result;
        if ((params.item.mergedExternalReadTargets?.length ?? 0) > 0) {
            await params.markShadowedExternalSourcesRead?.(params.item).catch(() => undefined);
        }
        return result;
    }
    if (params.item.origin === 'external') {
        if (!params.openExternal) {
            return {
                ok: false,
                errorCode: 'external_open_unavailable',
                error: 'External source opening is not available.',
            };
        }
        // Never route an external native session id through managed session.open.
        return await params.openExternal(params.item);
    }
    const context: ActionExecutorContext = { defaultSessionId: params.item.sessionId };
    const result = await params.executor.execute(
        'session.open',
        { sessionId: params.item.sessionId },
        context,
    );
    if (!result.ok) return result;
    if ((params.item.mergedExternalReadTargets?.length ?? 0) > 0) {
        await params.markShadowedExternalSourcesRead?.(params.item).catch(() => undefined);
    }
    return result;
}

export async function sendDesktopPetOverlayQuickReply(params: Readonly<{
    item: PetCompanionTrayItem;
    message: string;
    executor: DesktopPetOverlayActionExecutor;
}>): Promise<ActionExecuteResult | null> {
    const message = params.message.trim();
    if (!message) return null;
    if (params.item.origin === 'external' || params.item.origin === 'local' || !params.item.actions.quickReply) return null;
    return params.executor.execute(
        'session.message.send',
        { sessionId: params.item.sessionId, message },
        { defaultSessionId: params.item.sessionId },
    );
}

export function tuckDesktopPetOverlay(params: Readonly<{
    applyLocalSettings: (delta: Partial<LocalSettings>) => void;
}>): void {
    params.applyLocalSettings({
        desktopPetOverlayEnabledOverride: 'disabled',
    });
}
