import { beforeEach, describe, expect, it, vi } from 'vitest';

const isPermissionGranted = vi.hoisted(() => vi.fn(async () => true));
const sendNotification = vi.hoisted(() => vi.fn());
const invokeTauri = vi.hoisted(() => vi.fn(async (_command: string, _args?: unknown) => false));

vi.mock('@/utils/platform/tauri', () => ({ invokeTauri }));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const labels: Record<string, string> = {
        'notifications.activity.readyFallbackBody': 'Turn finished. Open the session to continue.',
        'notifications.activity.permissionFallbackBody': 'A session needs your approval.',
        'notifications.activity.userActionFallbackBody': 'A session needs your input.',
        'notifications.activity.externalSourceCompleted': 'Task completed.',
        'notifications.activity.externalSourceFailed': 'Task failed.',
        'notifications.activity.externalSourceCancelled': 'Task cancelled.',
        'notifications.activity.externalSourceWaiting': 'Waiting for your action.',
        'notifications.activity.externalSourceUnconfirmed': 'Status needs confirmation.',
    };
    return createTextModuleMock({ translate: (key: string) => labels[key] ?? key });
});

vi.mock('./tauriNotificationPlugin', () => ({
    isPermissionGranted,
    sendNotification,
}));

describe('sendTauriLocalNotification', () => {
    beforeEach(() => {
        isPermissionGranted.mockReset().mockResolvedValue(true);
        sendNotification.mockClear();
        invokeTauri.mockReset().mockResolvedValue(false);
    });

    it('does not silently request OS permission from a background notification', async () => {
        isPermissionGranted.mockResolvedValueOnce(false);
        const { sendTauriLocalNotification } = await import('./sendTauriLocalNotification');

        const sent = await sendTauriLocalNotification({
            title: 'Permission request',
            body: 'A session needs approval.',
        });

        expect(sent).toBe(false);
        expect(sendNotification).not.toHaveBeenCalled();
        expect(invokeTauri).not.toHaveBeenCalledWith('desktop_show_clickable_notification', expect.anything());
    });

    it('replaces sensitive presentation with a generic local body and preserves click data', async () => {
        invokeTauri.mockImplementation(async (command: string) => command === 'desktop_show_clickable_notification');
        const { sendTauriLocalNotification } = await import('./sendTauriLocalNotification');
        const data = {
            externalSourceNotice: {
                key: 'notice-key',
                machineId: 'desktop-local',
                serverId: 'desktop-local',
                sourceId: 'codex',
                sourceAdapter: 'codex',
                sessionId: 'codex-thread-1',
                sessionKey: 'lchat_1',
                runId: 'turn-1',
                kind: 'completed',
                sequence: 1,
                desktopLocal: true,
                localChatSessionId: 'lchat_1',
                localChatRunSequence: 2,
            },
        };
        expect(await sendTauriLocalNotification({
            title: 'Private prompt title /Users/private',
            body: 'Secret assistant answer and command output',
            data,
        })).toBe(true);
        const call = invokeTauri.mock.calls.find(([command]) => command === 'desktop_show_clickable_notification');
        expect(call?.[1]).toEqual({ title: 'Happier', body: 'Task completed.', data });
        const serializedCall = JSON.stringify(call);
        expect(serializedCall).not.toContain('Private prompt title');
        expect(serializedCall).not.toContain('Secret assistant answer');
        expect(sendNotification).not.toHaveBeenCalled();
    });

    it('blocks hidden automation deliveries before requesting permission or calling the plugin', async () => {
        invokeTauri.mockImplementation(async (command: string) => command === 'desktop_hidden_automation_state');
        const { sendTauriLocalNotification } = await import('./sendTauriLocalNotification');
        expect(await sendTauriLocalNotification({ title: 'Hidden', body: 'Synthetic' })).toBe(true);
        expect(isPermissionGranted).not.toHaveBeenCalled();
        expect(sendNotification).not.toHaveBeenCalled();
        expect(invokeTauri).toHaveBeenCalledWith('desktop_hidden_block_notification');
        expect(invokeTauri).not.toHaveBeenCalledWith('desktop_show_clickable_notification', expect.anything());
    });

    it('reports a native delivery failure before using the generic plugin fallback', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        invokeTauri.mockImplementation(async (command: string) => {
            if (command === 'desktop_hidden_automation_state') return false;
            throw new Error('native delivery unavailable');
        });
        const { sendTauriLocalNotification } = await import('./sendTauriLocalNotification');
        expect(await sendTauriLocalNotification({
            title: 'Private prompt title',
            body: 'Secret body',
            data: { kind: 'permission' },
        })).toBe(true);
        expect(warning).toHaveBeenCalled();
        expect(sendNotification).toHaveBeenCalledWith({
            title: 'Happier',
            body: 'A session needs your approval.',
        });
        warning.mockRestore();
    });
});
