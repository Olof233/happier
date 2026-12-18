import { describe, expect, it, vi } from 'vitest';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import {
    openDesktopPetOverlayTrayItem,
    parseDesktopPetOverlayTrayActionItem,
    requestDesktopPetOverlayTrayItem,
} from './desktopPetOverlayActions';

const externalItem: PetCompanionTrayItem = {
    id: 'external:codex:native-1',
    dismissKey: 'external:codex:native-1',
    sessionId: 'native-1',
    status: 'review',
    priority: 2,
    title: 'External task',
    subtitle: null,
    activityAtMs: 100,
    expiresAtMs: null,
    actions: { open: true, dismiss: true, quickReply: false },
    origin: 'external',
    machineId: 'machine-1',
    sourceId: 'codex',
    nativeSessionId: 'native-1',
    runId: 'run-1',
    unread: true,
};

const managedItem: PetCompanionTrayItem = {
    ...externalItem,
    id: 'running:managed-1:live',
    dismissKey: 'running:managed-1:live',
    sessionId: 'managed-1',
    status: 'running',
    origin: 'managed',
    sourceId: 'work-codex',
    sourceAdapter: 'codex',
    mergedExternalReadTargets: [{
        sourceId: 'work-codex',
        sessionId: 'native-1',
        runId: 'run-1',
    }],
};

describe('desktopPetOverlayActions', () => {
    it('never opens external sessions through managed session.open and forwards them to the trusted main opener', async () => {
        const execute = vi.fn();
        const markRead = vi.fn();
        const openExternal = vi.fn(async () => ({ ok: true as const, result: { opened: 'session' } }));

        const result = await openDesktopPetOverlayTrayItem({
            item: externalItem,
            executor: { execute },
            openExternal,
            markShadowedExternalSourcesRead: markRead,
        });

        expect(result).toEqual({ ok: true, result: { opened: 'session' } });
        expect(execute).not.toHaveBeenCalled();
        expect(markRead).not.toHaveBeenCalled();
        expect(openExternal).toHaveBeenCalledWith(externalItem);
    });

    it('keeps external launch failures unread and does not acknowledge any merged read targets', async () => {
        const execute = vi.fn();
        const markRead = vi.fn();
        const openExternal = vi.fn(async () => ({
            ok: false as const,
            errorCode: 'launch_failed',
            error: 'failed',
        }));
        const result = await openDesktopPetOverlayTrayItem({
            item: { ...externalItem, mergedExternalReadTargets: [{ sourceId: 'work-codex', sessionId: 'native-1', runId: 'run-1' }] },
            executor: { execute },
            openExternal,
            markShadowedExternalSourcesRead: markRead,
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'launch_failed' });
        expect(execute).not.toHaveBeenCalled();
        expect(markRead).not.toHaveBeenCalled();
    });

    it('opens a managed tray item once in the main owner and acknowledges shadowed external unread only after success', async () => {
        let releaseExecute!: (value: { ok: true; result: null }) => void;
        const execute = vi.fn(() => new Promise<{ ok: true; result: null }>((resolve) => {
            releaseExecute = resolve;
        }));
        const markRead = vi.fn(async () => undefined);
        const pending = openDesktopPetOverlayTrayItem({
            item: managedItem,
            executor: { execute },
            markShadowedExternalSourcesRead: markRead,
        });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledWith(
            'session.open',
            { sessionId: 'managed-1' },
            { defaultSessionId: 'managed-1' },
        );
        expect(markRead).not.toHaveBeenCalled();
        releaseExecute({ ok: true, result: null });
        await expect(pending).resolves.toEqual({ ok: true, result: null });
        expect(markRead).toHaveBeenCalledTimes(1);
        expect(markRead).toHaveBeenCalledWith(managedItem);
    });

    it('does not acknowledge shadowed external unread when managed navigation fails or is missing', async () => {
        const markRead = vi.fn(async () => undefined);
        for (const result of [
            { ok: false as const, errorCode: 'not_found', error: 'missing' },
            { ok: false as const, errorCode: 'action_disabled', error: 'disabled' },
        ]) {
            const execute = vi.fn(async () => result);
            const opened = await openDesktopPetOverlayTrayItem({
                item: managedItem,
                executor: { execute },
                markShadowedExternalSourcesRead: markRead,
            });
            expect(opened).toEqual(result);
            expect(execute).toHaveBeenCalledTimes(1);
        }
        expect(markRead).not.toHaveBeenCalled();
    });

    it('opens a local chat tray item through the local owner only and acknowledges shadowed external unread after success', async () => {
        const execute = vi.fn();
        const openLocal = vi.fn(async () => ({ ok: true as const, result: { opened: 'session' } }));
        const markRead = vi.fn(async () => undefined);
        const localItem: PetCompanionTrayItem = {
            ...externalItem,
            id: 'local:lchat_1',
            dismissKey: 'local:lchat_1',
            sessionId: 'lchat_1',
            origin: 'local',
            machineId: 'desktop-local',
            sourceId: 'codex',
            sourceAdapter: 'codex',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
            mergedExternalReadTargets: [{ sourceId: 'codex', sessionId: 'codex-thread-1', runId: 'codex-turn-1' }],
        };
        const result = await openDesktopPetOverlayTrayItem({
            item: localItem,
            executor: { execute },
            openLocal,
            markShadowedExternalSourcesRead: markRead,
        });
        expect(result).toEqual({ ok: true, result: { opened: 'session' } });
        expect(execute).not.toHaveBeenCalled();
        expect(openLocal).toHaveBeenCalledWith(localItem);
        expect(markRead).toHaveBeenCalledWith(localItem);

        markRead.mockClear();
        openLocal.mockResolvedValueOnce({ ok: false, errorCode: 'navigation_failed', error: 'not opened' } as any);
        const failed = await openDesktopPetOverlayTrayItem({
            item: localItem,
            executor: { execute },
            openLocal,
            markShadowedExternalSourcesRead: markRead,
        });
        expect(failed).toMatchObject({ ok: false, errorCode: 'navigation_failed' });
        expect(markRead).not.toHaveBeenCalled();
        expect(parseDesktopPetOverlayTrayActionItem(localItem)).toMatchObject({
            origin: 'local',
            sessionId: 'lchat_1',
            nativeSessionId: 'codex-thread-1',
            runId: 'codex-turn-1',
        });
    });

    it('forwards overlay clicks to the main window without running actions in the overlay context', async () => {
        const requestMainWindow = vi.fn(async () => undefined);
        const result = await requestDesktopPetOverlayTrayItem({
            item: managedItem,
            requestMainWindow,
        });
        expect(result).toEqual({ ok: true, result: null });
        expect(requestMainWindow).toHaveBeenCalledWith(managedItem);
    });

    it('narrows overlay IPC item payloads before they reach any action owner', () => {
        expect(parseDesktopPetOverlayTrayActionItem(managedItem)).toEqual(managedItem);
        expect(parseDesktopPetOverlayTrayActionItem(externalItem)).toMatchObject({
            origin: 'external',
            sourceId: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            machineId: 'machine-1',
        });
        expect(parseDesktopPetOverlayTrayActionItem({ ...externalItem, origin: 'remote' })).toBeNull();
        expect(parseDesktopPetOverlayTrayActionItem({ ...externalItem, sourceId: undefined })).toBeNull();
        expect(parseDesktopPetOverlayTrayActionItem({
            ...managedItem,
            mergedExternalReadTargets: [{ sourceId: 'codex', sessionId: 42 }],
        })).toBeNull();
        expect(parseDesktopPetOverlayTrayActionItem({
            ...managedItem,
            mergedExternalReadTargets: Array.from({ length: 101 }, () => ({
                sourceId: 'codex', sessionId: 'native-1', runId: 'run-1',
            })),
        })).toBeNull();
    });
});
