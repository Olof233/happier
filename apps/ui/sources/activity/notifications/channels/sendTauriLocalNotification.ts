import { t } from '@/text';
import { invokeTauri } from '@/utils/platform/tauri';
import {
    isHiddenAutomationDesktop,
    recordHiddenAutomationBlockedNotification,
} from '@/utils/platform/hiddenAutomation';

import {
    isPermissionGranted,
    sendNotification,
} from './tauriNotificationPlugin';

/**
 * The OS notification must stay content-free: no message body, prompt, path, permission detail,
 * secret or generated session title. Both the native clickable channel and the local plugin
 * fallback receive only a generic label derived from bounded event metadata.
 */
function resolveSafeTauriNotificationContent(params: Readonly<{
    data?: Readonly<Record<string, unknown>>;
}>): Readonly<{ title: string; body: string }> {
    const data = params.data;
    const externalSourceNotice = data && typeof data === 'object'
        ? (data as Record<string, unknown>).externalSourceNotice
        : null;
    const externalKind = externalSourceNotice && typeof externalSourceNotice === 'object'
        ? (externalSourceNotice as Record<string, unknown>).kind
        : null;
    if (externalKind === 'completed') {
        return { title: 'Happier', body: t('notifications.activity.externalSourceCompleted') };
    }
    if (externalKind === 'failed') {
        return { title: 'Happier', body: t('notifications.activity.externalSourceFailed') };
    }
    if (externalKind === 'cancelled') {
        return { title: 'Happier', body: t('notifications.activity.externalSourceCancelled') };
    }
    if (externalKind === 'waiting') {
        return { title: 'Happier', body: t('notifications.activity.externalSourceWaiting') };
    }
    if (externalKind === 'unconfirmed') {
        return { title: 'Happier', body: t('notifications.activity.externalSourceUnconfirmed') };
    }
    const activityKind = data && typeof data === 'object'
        ? (data as Record<string, unknown>).kind
        : null;
    if (activityKind === 'permission') {
        return { title: 'Happier', body: t('notifications.activity.permissionFallbackBody') };
    }
    if (activityKind === 'user_action') {
        return { title: 'Happier', body: t('notifications.activity.userActionFallbackBody') };
    }
    return { title: 'Happier', body: t('notifications.activity.readyFallbackBody') };
}

/**
 * Asks the desktop shell to show a local clickable toast (macOS/Windows production path).
 * Resolves false where the shell does not handle clickable delivery and a generic local fallback
 * is appropriate.
 */
async function showClickableDesktopNotification(params: Readonly<{
    title: string;
    body: string;
    data?: Readonly<Record<string, unknown>>;
}>): Promise<boolean> {
    try {
        return (await invokeTauri<boolean>('desktop_show_clickable_notification', {
            title: params.title,
            body: params.body,
            data: params.data ?? null,
        })) === true;
    } catch {
        console.warn('[notifications] Clickable desktop delivery unavailable; using local fallback');
        return false;
    }
}

export async function sendTauriLocalNotification(params: Readonly<{
    title: string;
    body: string;
    data?: Readonly<Record<string, unknown>>;
}>): Promise<boolean> {
    // Hidden automation substitutes delivery before permission requests and before any plugin
    // fallback, so automated checks never show an OS permission prompt or a real notification.
    if (await isHiddenAutomationDesktop()) {
        await recordHiddenAutomationBlockedNotification(params.data);
        return true;
    }

    // Background events never ask for OS permission automatically: the user must explicitly
    // enable the local desktop switch and grant permission from the settings action.
    const granted = await isPermissionGranted();
    if (!granted) {
        return false;
    }

    const safe = resolveSafeTauriNotificationContent(params);
    if (await showClickableDesktopNotification({
        title: safe.title,
        body: safe.body,
        data: params.data,
    })) {
        return true;
    }

    await sendNotification(safe);
    return true;
}
