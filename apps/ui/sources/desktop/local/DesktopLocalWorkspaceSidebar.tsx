import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import type { LocalChatSessionV1 } from '@happier-dev/protocol';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { formatLocalFolderName, providerLabel, statusLabel } from './desktopLocalChatPresentation';
import type { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';

type Styles = typeof desktopLocalWorkspaceStylesheet;

export type DesktopLocalWorkspaceSidebarProps = Readonly<{
    styles: Styles;
    theme: { colors: { text: { secondary: string }; accent: { blue: string } } };
    sessions: readonly LocalChatSessionV1[];
    selectedSessionId: string | null;
    narrow: boolean;
    width: number | '100%';
    sending: boolean;
    sourceSummaryLabel?: string;
    sourceUnreadCount?: number;
    onNewSession: () => void;
    onSelectSession: (sessionId: string) => void;
    onPush: (route: string) => void;
}>;

type QuickAction = Readonly<{
    testID: string;
    label: string;
    tooltip: string;
    icon: IconName;
    route: string;
}>;

export function DesktopLocalWorkspaceSidebar(props: DesktopLocalWorkspaceSidebarProps): React.ReactElement {
    const {
        styles,
        theme,
        sessions,
        selectedSessionId,
        narrow,
        width,
        sending,
        sourceSummaryLabel,
        sourceUnreadCount = 0,
        onNewSession,
        onSelectSession,
        onPush,
    } = props;

    const quickActions: readonly QuickAction[] = [
        {
            testID: 'desktop-local-workspace-open-pets',
            label: t('settings.pets'),
            tooltip: t('settings.pets'),
            icon: 'paw-print',
            route: '/settings/pets',
        },
        {
            testID: 'desktop-local-workspace-open-sources',
            label: t('settingsExternalSources.sourcesTitle'),
            tooltip: sourceSummaryLabel
                ? `${t('settingsPets.relatedSourcesTitle')} · ${sourceSummaryLabel}`
                : t('settingsPets.relatedSourcesTitle'),
            icon: 'share',
            route: '/settings/external-sources?section=sources',
        },
        {
            testID: 'desktop-local-workspace-open-settings',
            label: t('settings.title'),
            tooltip: t('settings.title'),
            icon: 'gear',
            route: '/settings',
        },
    ];

    return (
        <View
            testID="desktop-local-workspace-sidebar"
            style={[
                styles.sidebar,
                narrow
                    ? styles.sidebarNarrow
                    : { width, maxWidth: width, flexBasis: width },
            ]}
        >
            <View style={styles.sidebarTop}>
                <Pressable
                    testID="desktop-local-chat-new"
                    accessibilityRole="button"
                    onPress={onNewSession}
                    style={[styles.newSessionButton, sending ? styles.primaryButtonDisabled : undefined]}
                >
                    <Icon name="plus" size={15} color="#FFFFFF" />
                    <Text style={styles.primaryButtonText} numberOfLines={1}>
                        {t('desktopLocalChat.newSession')}
                    </Text>
                </Pressable>
            </View>

            <ScrollView
                testID="desktop-local-workspace-sidebar-list"
                style={styles.sidebarList}
                contentContainerStyle={styles.sidebarContent}
                nestedScrollEnabled
            >
                <Text style={styles.sectionHeader}>{t('desktopLocalChat.localSessions')}</Text>
                {sessions.length === 0 ? (
                    <View testID="desktop-local-chat-empty">
                        <Text style={styles.emptyText}>{t('desktopLocalChat.noSessions')}</Text>
                    </View>
                ) : sessions.map((session) => {
                    const selected = session.id === selectedSessionId;
                    const waiting = session.status === 'waiting_permission';
                    const folderName = formatLocalFolderName(session.cwd) || session.cwd;
                    return (
                        <Pressable
                            key={session.id}
                            testID={`desktop-local-chat-session-${toTestIdSafeValue(session.id)}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            accessibilityLabel={`${session.title}, ${providerLabel(session.provider)}, ${session.cwd}`}
                            onPress={() => onSelectSession(session.id)}
                            style={[styles.sessionRow, selected ? styles.sessionRowSelected : undefined]}
                        >
                            <View style={styles.sessionTitleRow}>
                                <Text style={styles.sessionTitle} numberOfLines={1}>{session.title}</Text>
                                {session.unread ? <View testID={`desktop-local-chat-unread-${toTestIdSafeValue(session.id)}`} style={styles.unreadDot} /> : null}
                            </View>
                            <Text style={styles.sessionMeta} numberOfLines={1}>
                                {`${providerLabel(session.provider)} · ${waiting ? t('desktopLocalChat.statusWaitingPermission') : statusLabel(session.status)} · ${folderName}`}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>

            <View testID="desktop-local-workspace-quick-actions" style={styles.sidebarFooter}>
                {quickActions.map((action) => (
                    <Pressable
                        key={action.testID}
                        testID={action.testID}
                        accessibilityRole="button"
                        accessibilityLabel={action.tooltip}
                        onPress={() => onPush(action.route)}
                        style={styles.quickAction}
                    >
                        <View style={{ position: 'relative' }}>
                            <Icon name={action.icon} size={17} color={theme.colors.text.secondary} />
                            {action.testID === 'desktop-local-workspace-open-sources' && sourceUnreadCount > 0 ? (
                                <View testID="desktop-local-workspace-sources-unread" style={styles.quickActionBadge} />
                            ) : null}
                        </View>
                        <Text style={styles.quickActionLabel} numberOfLines={1}>{action.label}</Text>
                    </Pressable>
                ))}
            </View>
        </View>
    );
}
