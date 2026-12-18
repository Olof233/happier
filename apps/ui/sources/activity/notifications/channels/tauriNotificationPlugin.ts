import {
    isPermissionGranted as pluginIsPermissionGranted,
    requestPermission as pluginRequestPermission,
    sendNotification as pluginSendNotification,
} from '@tauri-apps/plugin-notification';

import { invokeTauri } from '@/utils/platform/tauri';
import {
    isHiddenAutomationDesktop,
    recordHiddenAutomationBlockedNotification,
} from '@/utils/platform/hiddenAutomation';

type NotificationPermission = Awaited<ReturnType<typeof pluginRequestPermission>>;

type TauriNotificationModule = {
    isPermissionGranted: () => Promise<boolean>;
    requestPermission: () => Promise<NotificationPermission>;
    sendNotification: (payload: { title: string; body: string }) => void;
};

const plugin: TauriNotificationModule = {
    isPermissionGranted: pluginIsPermissionGranted,
    requestPermission: pluginRequestPermission,
    sendNotification: pluginSendNotification,
};

export async function isPermissionGranted(): Promise<boolean> {
    if (await isHiddenAutomationDesktop()) return false;
    try {
        const status = await invokeTauri<string>('desktop_notification_permission_state');
        if (status === 'granted') return true;
        if (status === 'denied' || status === 'undetermined') return false;
    } catch {
        // Fall back to the existing plugin permission probe when the local shell is unavailable.
    }
    return await plugin.isPermissionGranted();
}

export async function requestPermission(): Promise<NotificationPermission> {
    if (await isHiddenAutomationDesktop()) {
        await recordHiddenAutomationBlockedNotification();
        return 'denied';
    }
    try {
        const status = await invokeTauri<string>('desktop_request_notification_permission');
        if (status === 'granted') return 'granted';
        if (status === 'denied') return 'denied';
    } catch {
        // Fall back to the existing plugin permission request when the local shell is unavailable.
    }
    return await plugin.requestPermission();
}

export async function sendNotification(payload: { title: string; body: string }): Promise<void> {
    if (await isHiddenAutomationDesktop()) {
        await recordHiddenAutomationBlockedNotification();
        return;
    }
    plugin.sendNotification(payload);
}
