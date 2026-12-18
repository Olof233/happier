import * as React from 'react';

import { Platform } from 'react-native';

import { storage, useLocalSetting } from '@/sync/domains/state/storage';
import { getActiveViewingSessionId } from '@/sync/domains/session/activeViewingSession';
import { getActiveServerUrl } from '@/sync/domains/server/serverProfiles';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { isTauriDesktop } from '@/utils/platform/tauri';
import { isDesktopLocalMode } from '@/utils/platform/desktopLocalMode';
import { isHostActivelyViewed } from '@/utils/runtime/isRuntimeActive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { buildActivityLocalNotificationContent } from '../buildActivityLocalNotificationContent';
import { resolveForegroundNotificationBehavior, type ForegroundNotificationBehavior } from '../resolveForegroundNotificationBehavior';
import { sendExpoLocalNotification } from '../channels/sendExpoLocalNotification';
import { sendTauriLocalNotification } from '../channels/sendTauriLocalNotification';
import { sendWebLocalNotification } from '../channels/sendWebLocalNotification';
import { subscribeActivityLocalNotifications, type ActivityLocalNotificationEvent } from './activityLocalNotificationBus';
import { useDesktopNotificationClickRouting } from './useDesktopNotificationClickRouting';
import { navigateToLocalNotificationSession } from './navigateToLocalNotificationSession';
import { usePresentedAgentRequestSettlement } from './usePresentedAgentRequestSettlement';
import { resolveManagedExternalIdentity } from '@/sync/domains/session/identity/managedExternalIdentity';
import {
    rememberManagedNotificationDelivered,
    wasExternalNotificationDelivered,
    type ActivityNotificationDeliveryCategory,
    type ActivityNotificationDeliveryIdentity,
} from './activityNotificationDedup';

type ActivityLocalNotificationSettings = Readonly<{
    localNotificationsEnabled: boolean;
    localNotificationsShowReady: boolean;
    localNotificationsShowReadyMessageText: boolean;
    localNotificationsShowRequestMessageText: boolean;
    localNotificationsShowPendingPermissionRequests: boolean;
    localNotificationsShowPendingUserActionRequests: boolean;
}>;

function useActivityLocalNotificationSettings(): ActivityLocalNotificationSettings {
    const localNotificationsEnabled = useLocalSetting('localNotificationsEnabled');
    const desktopLocalNotificationsEnabled = useLocalSetting('desktopLocalNotificationsEnabled');
    const localNotificationsShowReady = useLocalSetting('localNotificationsShowReady');
    const localNotificationsShowReadyMessageText = useLocalSetting('localNotificationsShowReadyMessageText');
    const localNotificationsShowRequestMessageText = useLocalSetting('localNotificationsShowRequestMessageText');
    const localNotificationsShowPendingPermissionRequests = useLocalSetting('localNotificationsShowPendingPermissionRequests');
    const localNotificationsShowPendingUserActionRequests = useLocalSetting('localNotificationsShowPendingUserActionRequests');
    const desktopLocalMode = isDesktopLocalMode();
    const effectiveLocalNotificationsEnabled = desktopLocalMode
        ? desktopLocalNotificationsEnabled === true
        : localNotificationsEnabled !== false;

    return React.useMemo(
        () => ({
            localNotificationsEnabled: effectiveLocalNotificationsEnabled,
            localNotificationsShowReady,
            localNotificationsShowReadyMessageText,
            localNotificationsShowRequestMessageText,
            localNotificationsShowPendingPermissionRequests,
            localNotificationsShowPendingUserActionRequests,
        }),
        [
            effectiveLocalNotificationsEnabled,
            localNotificationsShowPendingPermissionRequests,
            localNotificationsShowPendingUserActionRequests,
            localNotificationsShowReady,
            localNotificationsShowReadyMessageText,
            localNotificationsShowRequestMessageText,
        ],
    );
}

function shouldNotifyForEvent(
    localSettings: ActivityLocalNotificationSettings,
    event: ActivityLocalNotificationEvent,
): boolean {
    if (localSettings.localNotificationsEnabled === false) {
        return false;
    }

    if (event.kind === 'external-source') {
        return true;
    }

    if (event.kind === 'ready') {
        return localSettings.localNotificationsShowReady !== false;
    }

    if (event.requestKind === 'permission') {
        return localSettings.localNotificationsShowPendingPermissionRequests !== false;
    }

    return localSettings.localNotificationsShowPendingUserActionRequests !== false;
}

function resolveManagedNotificationDeliveryIdentity(
    sessionId: string,
    category: ActivityNotificationDeliveryCategory,
): ActivityNotificationDeliveryIdentity | null {
    const session = storage.getState().sessions?.[sessionId];
    if (!session) return null;
    const identity = resolveManagedExternalIdentity({
        metadata: session.metadata,
        latestTurnId: 'latestTurnId' in session ? session.latestTurnId : null,
        sessionTurns: 'sessionTurns' in session ? session.sessionTurns : null,
    });
    if (!identity.machineId || !identity.sourceAdapter || !identity.nativeSessionId || !identity.providerTurnId) {
        return null;
    }
    return {
        machineId: identity.machineId,
        sourceAdapter: identity.sourceAdapter,
        sessionId: identity.nativeSessionId,
        runId: identity.providerTurnId,
    };
}

function shouldSuppressSameSessionNotification(event: ActivityLocalNotificationEvent): boolean {
    if (event.kind === 'external-source') {
        return false;
    }
    if (getActiveViewingSessionId() !== event.sessionId) {
        return false;
    }

    // A browser tab or the desktop app can keep a session open while the person works elsewhere.
    if (Platform.OS === 'web') {
        return isHostActivelyViewed();
    }

    return true;
}

/**
 * Every open tab delivers the same event, and the browser replaces a notification with the same
 * tag, so an event-scoped tag shows one notification per event without merging distinct events.
 */
function resolveWebNotificationTag(event: ActivityLocalNotificationEvent): string | undefined {
    if (event.kind === 'external-source') {
        return `happier:external:${event.key}`;
    }
    if (event.kind === 'agent-request') {
        return `happier:${event.sessionId}:request:${event.occurrenceId ?? event.requestId}`;
    }

    if (event.readyEventSeq !== undefined) {
        return `happier:${event.sessionId}:ready:seq:${event.readyEventSeq}`;
    }
    const lastMessageId = event.messages?.at(-1)?.id;
    return lastMessageId ? `happier:${event.sessionId}:ready:${lastMessageId}` : undefined;
}

/**
 * The in-app choice applies while someone is using this browser tab or desktop window. Native
 * applies the same choice from its Expo foreground handler.
 */
function resolveDocumentHostForegroundBehavior(): ForegroundNotificationBehavior {
    if (!isHostActivelyViewed()) {
        return 'full';
    }
    const state = storage.getState();
    const localSettings = isDesktopLocalMode()
        ? {
            ...state.localSettings,
            localNotificationsEnabled: state.localSettings.desktopLocalNotificationsEnabled === true,
        }
        : state.localSettings;
    return resolveForegroundNotificationBehavior({
        localSettings,
        accountSettings: state.settings,
    });
}

export function ActivityLocalNotificationRuntime(): React.ReactElement | null {
    const localSettings = useActivityLocalNotificationSettings();
    const reconcilePresentedRequests = usePresentedAgentRequestSettlement();
    useDesktopNotificationClickRouting();

    React.useEffect(() => {
        return subscribeActivityLocalNotifications((event) => {
            if (!shouldNotifyForEvent(localSettings, event)) {
                return;
            }

            if (shouldSuppressSameSessionNotification(event)) {
                return;
            }

            const foregroundBehavior = Platform.OS === 'web' ? resolveDocumentHostForegroundBehavior() : 'full';
            if (foregroundBehavior === 'off') {
                return;
            }

            if (event.kind !== 'external-source') {
                const category: ActivityNotificationDeliveryCategory = event.kind === 'ready' ? 'terminal' : 'attention';
                const identity = resolveManagedNotificationDeliveryIdentity(event.sessionId, category);
                if (identity) {
                    // A Hook/plugin reminder may have arrived first for the same provider turn.
                    if (wasExternalNotificationDelivered(identity, category)) return;
                    rememberManagedNotificationDelivered(identity, category);
                }
            }

            const session = storage.getState().sessions[event.sessionId];
            const notification = buildActivityLocalNotificationContent({
                event,
                session,
                serverUrl: getActiveServerUrl(),
                accountId: getActiveServerAccountScope()?.accountId,
                includeReadyMessageText: localSettings.localNotificationsShowReadyMessageText !== false,
                includeRequestMessageText: localSettings.localNotificationsShowRequestMessageText !== false,
            });

            if (isTauriDesktop()) {
                fireAndForget(sendTauriLocalNotification({
                    title: notification.title,
                    body: notification.body,
                    data: notification.data,
                }), { tag: 'ActivityLocalNotificationRuntime.sendTauriLocalNotification' });
                return;
            }

            if (Platform.OS === 'web') {
                fireAndForget(sendWebLocalNotification({
                    title: notification.title,
                    body: notification.body,
                    tag: resolveWebNotificationTag(event),
                    silent: foregroundBehavior === 'silent',
                    onClick: () => {
                        fireAndForget(navigateToLocalNotificationSession(notification.data, () => false), { tag: 'notificationSessionNavigation' });
                    },
                }), { tag: 'ActivityLocalNotificationRuntime.sendWebLocalNotification' });
                return;
            }

            fireAndForget(sendExpoLocalNotification({
                title: notification.title,
                body: notification.body,
                data: notification.data,
                categoryIdentifier: notification.expo.categoryIdentifier,
                channelId: notification.expo.channelId,
            }).then(reconcilePresentedRequests), { tag: 'ActivityLocalNotificationRuntime.sendExpoLocalNotification' });
        });
    }, [localSettings, reconcilePresentedRequests]);

    return null;
}
