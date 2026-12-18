import { invokeTauri } from './tauri';

/**
 * Hidden automation is selected only by the desktop shell (non-empty SOURCEPET_DATA_ROOT).
 * The UI asks before touching OS permission prompts, notification plugins, or dialogs.
 */
export async function isHiddenAutomationDesktop(): Promise<boolean> {
    try {
        return (await invokeTauri<boolean>('desktop_hidden_automation_state')) === true;
    } catch {
        return false;
    }
}

/** Audit a blocked notification without asking for OS permission or calling the plugin. */
export async function recordHiddenAutomationBlockedNotification(
    data?: Readonly<Record<string, unknown>>,
): Promise<boolean> {
    try {
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            return (await invokeTauri<boolean>('desktop_hidden_block_notification', { data })) === true;
        }
        return (await invokeTauri<boolean>('desktop_hidden_block_notification')) === true;
    } catch {
        return false;
    }
}
