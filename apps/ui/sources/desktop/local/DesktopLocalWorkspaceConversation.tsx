import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import type { LocalChatSessionV1 } from '@happier-dev/protocol';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { formatLocalFolderName, providerLabel, statusLabel } from './desktopLocalChatPresentation';
import type { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';

type Styles = typeof desktopLocalWorkspaceStylesheet;

export type DesktopLocalWorkspaceConversationProps = Readonly<{
    styles: Styles;
    session: LocalChatSessionV1;
    errorText: string | null;
    screenError: string | null;
    isBusy: boolean;
    canceling: boolean;
    permissionBusyId: string | null;
    messagesScrollRef: React.RefObject<ScrollView | null>;
    onMessagesScroll?: (event: unknown) => void;
    handoffToggle: React.ReactNode;
    handoffPanel: React.ReactNode;
    onCancel: () => void;
    onPermission: (permissionId: string, approved: boolean) => void;
    onRetry: () => void;
    onDegradeToNewSession: () => void;
    onBackToSessions?: () => void;
}>;

export function DesktopLocalWorkspaceConversation(props: DesktopLocalWorkspaceConversationProps): React.ReactElement {
    const {
        styles,
        session,
        errorText,
        screenError,
        isBusy,
        canceling,
        permissionBusyId,
        messagesScrollRef,
        onMessagesScroll,
        handoffToggle,
        handoffPanel,
        onCancel,
        onPermission,
        onRetry,
        onDegradeToNewSession,
        onBackToSessions,
    } = props;
    const [showFullPath, setShowFullPath] = React.useState(false);
    React.useEffect(() => {
        setShowFullPath(false);
    }, [session.id]);
    const folderName = formatLocalFolderName(session.cwd) || session.cwd;

    return (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <View style={styles.conversationHeader}>
                <View style={styles.conversationHeaderMain}>
                    <View style={styles.conversationTitleRow}>
                        {onBackToSessions ? (
                            <Pressable
                                testID="desktop-local-workspace-back-to-list"
                                accessibilityRole="button"
                                accessibilityLabel={t('common.back')}
                                onPress={onBackToSessions}
                                style={styles.backButton}
                            >
                                <Icon name="arrow-left" size={15} color="#8C9AAE" />
                            </Pressable>
                        ) : null}
                        <Text testID="desktop-local-chat-active-title" style={styles.conversationTitle} numberOfLines={1}>
                            {session.title}
                        </Text>
                        <View testID="desktop-local-chat-status" style={styles.badge}>
                            <Text style={styles.badgeText}>{statusLabel(session.status)}</Text>
                        </View>
                        {session.unread ? <Text style={styles.badgeText}>{t('desktopLocalChat.unread')}</Text> : null}
                    </View>
                    <View style={styles.conversationMetaRow}>
                        <Text style={styles.emptyText} numberOfLines={1}>{providerLabel(session.provider)}</Text>
                        <Text style={styles.metaSeparator}>·</Text>
                        <Pressable
                            testID="desktop-local-chat-folder-path-toggle"
                            accessibilityRole="button"
                            accessibilityLabel={session.cwd}
                            onPress={() => setShowFullPath((current) => !current)}
                            style={styles.folderPathButton}
                        >
                            <Icon name="folder" size={13} color="#8C9AAE" />
                            <Text testID="desktop-local-chat-folder-path-text" style={styles.folderPathText} numberOfLines={1} selectable>
                                {showFullPath ? session.cwd : folderName}
                            </Text>
                        </Pressable>
                    </View>
                </View>
                <View style={styles.conversationActions}>
                    {handoffToggle}
                    {isBusy ? (
                        <Pressable
                            testID="desktop-local-chat-cancel"
                            accessibilityRole="button"
                            disabled={canceling}
                            onPress={onCancel}
                            style={[styles.secondaryButton, styles.dangerButton, canceling ? styles.primaryButtonDisabled : undefined]}
                        >
                            <Text style={[styles.secondaryButtonText, styles.dangerButtonText]}>
                                {canceling ? t('desktopLocalChat.stopping') : t('desktopLocalChat.stop')}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
            </View>
            {handoffPanel}

            <ScrollView
                ref={messagesScrollRef}
                testID="desktop-local-chat-messages"
                style={styles.conversationScroll}
                contentContainerStyle={styles.conversationContent}
                onScroll={onMessagesScroll}
                scrollEventThrottle={16}
                keyboardShouldPersistTaps="handled"
            >
                {errorText || screenError ? (
                    <View testID="desktop-local-chat-error" style={styles.errorCard}>
                        <Text style={styles.permissionTitle}>{t('desktopLocalChat.errorTitle')}</Text>
                        <Text style={styles.errorText}>{errorText ?? screenError}</Text>
                        <View style={styles.wrap}>
                            <Pressable
                                testID="desktop-local-chat-retry"
                                accessibilityRole="button"
                                onPress={onRetry}
                                style={styles.secondaryButton}
                            >
                                <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.retryCheck')}</Text>
                            </Pressable>
                            <Pressable
                                testID="desktop-local-chat-retry-send"
                                accessibilityRole="button"
                                onPress={onRetry}
                                style={styles.secondaryButton}
                            >
                                <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.retrySend')}</Text>
                            </Pressable>
                            <Pressable
                                testID="desktop-local-chat-new-session-degrade"
                                accessibilityRole="button"
                                onPress={onDegradeToNewSession}
                                style={styles.secondaryButton}
                            >
                                <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.newSessionDegrade')}</Text>
                            </Pressable>
                        </View>
                    </View>
                ) : null}

                {session.messages.map((message) => {
                    if (message.role === 'divider') {
                        return (
                            <View
                                key={message.id}
                                testID={`desktop-local-chat-divider-${toTestIdSafeValue(message.transitionId ?? message.id)}`}
                                style={styles.dividerRow}
                            >
                                <View style={styles.dividerLine} />
                                <Text style={styles.dividerText}>{message.text}</Text>
                                <View style={styles.dividerLine} />
                            </View>
                        );
                    }
                    return (
                        <View
                            key={message.id}
                            testID={`desktop-local-chat-message-${toTestIdSafeValue(message.id)}`}
                            style={message.role === 'user' ? styles.messageRowUser : styles.messageRowAssistant}
                        >
                            {message.role === 'user' ? (
                                <Text testID="desktop-local-chat-message-text" selectable style={styles.messageText}>
                                    {message.text}
                                </Text>
                            ) : message.text.length > 0 ? (
                                <MarkdownView
                                    testID="desktop-local-chat-message-text"
                                    markdown={message.text}
                                    selectable
                                    onLinkPress={() => true}
                                    streamingMode={message.state === 'streaming' ? 'streaming' : 'static'}
                                    textStyle={styles.messageText}
                                />
                            ) : (
                                <Text testID="desktop-local-chat-message-text" style={styles.messageText}>
                                    {message.state === 'cancelled'
                                        ? t('desktopLocalChat.cancelled')
                                        : message.state === 'streaming'
                                            ? t('desktopLocalChat.waitingResponse')
                                            : ''}
                                </Text>
                            )}
                            {message.role === 'assistant' && message.state !== 'complete' && message.text.length > 0 ? (
                                <Text style={styles.messageState}>
                                    {message.state === 'streaming'
                                        ? t('desktopLocalChat.statusRunning')
                                        : message.state === 'cancelled'
                                            ? t('desktopLocalChat.cancelled')
                                            : t('desktopLocalChat.statusError')}
                                </Text>
                            ) : null}
                        </View>
                    );
                })}

                {session.status === 'running' && session.messages.at(-1)?.role === 'user' ? (
                    <View style={styles.messageRowAssistant}>
                        <Text style={styles.messageText}>{t('desktopLocalChat.waitingResponse')}</Text>
                    </View>
                ) : null}

                {session.pendingPermissions.map((permission) => (
                    <View
                        key={permission.id}
                        testID={`desktop-local-chat-permission-${toTestIdSafeValue(permission.id)}`}
                        style={styles.permissionCard}
                    >
                        <Text style={styles.permissionTitle}>
                            {`${t('desktopLocalChat.permissionTitle')} · ${permission.toolName}`}
                        </Text>
                        <Text style={styles.errorText}>{permission.summary}</Text>
                        <View style={styles.wrap}>
                            <Pressable
                                testID={`desktop-local-chat-permission-${toTestIdSafeValue(permission.id)}-approve`}
                                accessibilityRole="button"
                                disabled={permissionBusyId === permission.id}
                                onPress={() => onPermission(permission.id, true)}
                                style={[styles.primaryButton, permissionBusyId === permission.id ? styles.primaryButtonDisabled : undefined]}
                            >
                                <Text style={styles.primaryButtonText}>{t('desktopLocalChat.approve')}</Text>
                            </Pressable>
                            <Pressable
                                testID={`desktop-local-chat-permission-${toTestIdSafeValue(permission.id)}-deny`}
                                accessibilityRole="button"
                                disabled={permissionBusyId === permission.id}
                                onPress={() => onPermission(permission.id, false)}
                                style={[styles.secondaryButton, styles.dangerButton]}
                            >
                                <Text style={[styles.secondaryButtonText, styles.dangerButtonText]}>
                                    {t('desktopLocalChat.deny')}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                ))}

                {session.messages.length === 0 && session.status !== 'running' ? (
                    <Text style={styles.emptyText}>{t('desktopLocalChat.localHistoryOnly')}</Text>
                ) : null}
            </ScrollView>
        </View>
    );
}
