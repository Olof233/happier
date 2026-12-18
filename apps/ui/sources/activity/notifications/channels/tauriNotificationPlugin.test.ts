import { beforeEach, describe, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({
    isPermissionGranted: vi.fn(async () => true),
    requestPermission: vi.fn(async () => 'granted'),
    sendNotification: vi.fn(),
}));
const hiddenState = vi.hoisted(() => ({ current: false }));
const invokeTauri = vi.hoisted(() => vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => false));

vi.mock('@tauri-apps/plugin-notification', () => plugin);
vi.mock('@/utils/platform/tauri', () => ({ invokeTauri }));

describe('tauriNotificationPlugin', () => {
    beforeEach(() => {
        plugin.isPermissionGranted.mockClear();
        plugin.requestPermission.mockClear();
        plugin.sendNotification.mockClear();
        invokeTauri.mockReset().mockImplementation(async (command: string) => (
            command === 'desktop_hidden_automation_state' ? hiddenState.current : false
        ));
    });

    it('never calls the notification plugin in hidden automation mode', async () => {
        hiddenState.current = true;
        const mod = await import('./tauriNotificationPlugin');
        expect(await mod.isPermissionGranted()).toBe(false);
        expect(await mod.requestPermission()).toBe('denied');
        await mod.sendNotification({ title: 'Synthetic', body: 'Synthetic' });
        expect(plugin.isPermissionGranted).not.toHaveBeenCalled();
        expect(plugin.requestPermission).not.toHaveBeenCalled();
        expect(plugin.sendNotification).not.toHaveBeenCalled();
        expect(invokeTauri).toHaveBeenCalledWith('desktop_hidden_block_notification');
    });

    it('preserves the normal plugin path outside hidden automation', async () => {
        hiddenState.current = false;
        const mod = await import('./tauriNotificationPlugin');
        expect(await mod.isPermissionGranted()).toBe(true);
        expect(await mod.requestPermission()).toBe('granted');
        await mod.sendNotification({ title: 'Normal', body: 'Normal' });
        expect(plugin.isPermissionGranted).toHaveBeenCalledTimes(1);
        expect(plugin.requestPermission).toHaveBeenCalledTimes(1);
        expect(plugin.sendNotification).toHaveBeenCalledWith({ title: 'Normal', body: 'Normal' });
    });

    it('uses the local shell authorization status and explicit request commands', async () => {
        hiddenState.current = false;
        invokeTauri.mockImplementation(async (command: string) => {
            if (command === 'desktop_notification_permission_state') return 'undetermined';
            if (command === 'desktop_request_notification_permission') return 'granted';
            return false;
        });
        const mod = await import('./tauriNotificationPlugin');
        expect(await mod.isPermissionGranted()).toBe(false);
        expect(plugin.isPermissionGranted).not.toHaveBeenCalled();
        expect(await mod.requestPermission()).toBe('granted');
        expect(plugin.requestPermission).not.toHaveBeenCalled();
        expect(invokeTauri).toHaveBeenCalledWith('desktop_notification_permission_state');
        expect(invokeTauri).toHaveBeenCalledWith('desktop_request_notification_permission');
    });
});
