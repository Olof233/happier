import * as React from 'react';
import { Pressable, View } from 'react-native';

import type {
    LocalChatCheckProviderResponseV1,
    LocalChatProviderIdV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import { providerLabel } from './desktopLocalChatPresentation';
import type { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';

type Styles = typeof desktopLocalWorkspaceStylesheet;

export type DesktopLocalWorkspaceNewSessionProps = Readonly<{
    styles: Styles;
    cwd: string;
    onCwdChange: (value: string) => void;
    provider: LocalChatProviderIdV1 | null;
    providerCheck: Readonly<{
        state: 'checking' | 'ready';
        response: LocalChatCheckProviderResponseV1;
    }> | null;
    providerCheckError: string | null;
    cliPathDraft: string;
    onCliPathDraftChange: (value: string) => void;
    onPickDirectory: () => void;
    onPickExecutable: () => void;
    onSelectProvider: (providerId: LocalChatProviderIdV1) => void;
    onSaveProviderConfig: () => void;
    screenError: string | null;
    draft: string;
    onRetry: () => void;
    onBackToSessions?: () => void;
}>;

export function DesktopLocalWorkspaceNewSession(props: DesktopLocalWorkspaceNewSessionProps): React.ReactElement {
    const {
        styles,
        cwd,
        onCwdChange,
        provider,
        providerCheck,
        providerCheckError,
        cliPathDraft,
        onCliPathDraftChange,
        onPickDirectory,
        onPickExecutable,
        onSelectProvider,
        onSaveProviderConfig,
        screenError,
        draft,
        onRetry,
        onBackToSessions,
    } = props;

    const available = providerCheck?.state === 'ready' && providerCheck.response.ok
        ? providerCheck.response.available
        : null;
    const checking = providerCheck?.state === 'checking';

    return (
        <View style={styles.setupContainer}>
            {onBackToSessions ? (
                <View style={styles.row}>
                    <Pressable
                        testID="desktop-local-workspace-back-to-list"
                        accessibilityRole="button"
                        accessibilityLabel={t('common.back')}
                        onPress={onBackToSessions}
                        style={styles.backButton}
                    >
                        <Icon name="arrow-left" size={15} color="#8C9AAE" />
                        <Text style={styles.backButtonText}>{t('common.back')}</Text>
                    </Pressable>
                </View>
            ) : null}

            <View testID="desktop-local-chat-setup" style={styles.setupCard}>
                <Text style={styles.setupTitle}>{t('desktopLocalChat.newSessionTitle')}</Text>
                <Text style={styles.setupHint}>{t('desktopLocalChat.newSessionHint')}</Text>

                <Text style={styles.fieldLabel}>{t('desktopLocalChat.cwdLabel')}</Text>
                <View style={styles.folderRow}>
                    <TextInput
                        testID="desktop-local-chat-cwd-input"
                        value={cwd}
                        onChangeText={onCwdChange}
                        placeholder={t('desktopLocalChat.cwdPlaceholder')}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={[styles.input, styles.folderInput]}
                    />
                    <Pressable
                        testID="desktop-local-chat-pick-dir"
                        accessibilityRole="button"
                        onPress={onPickDirectory}
                        style={styles.secondaryButton}
                    >
                        <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.pickDirectory')}</Text>
                    </Pressable>
                </View>

                <Text style={styles.fieldLabel}>{t('desktopLocalChat.assistantLabel')}</Text>
                <View testID="desktop-local-chat-provider-options" style={styles.providerRow}>
                    {(['codex', 'claude-code', 'opencode'] as const).map((providerId) => {
                        const selected = provider === providerId;
                        return (
                            <Pressable
                                key={providerId}
                                testID={`desktop-local-chat-provider-${providerId}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                onPress={() => onSelectProvider(providerId)}
                                style={[
                                    styles.providerOption,
                                    selected ? styles.providerOptionSelected : undefined,
                                ]}
                            >
                                <Text
                                    style={[
                                        styles.providerOptionText,
                                        selected ? styles.providerOptionTextSelected : undefined,
                                    ]}
                                    numberOfLines={1}
                                >
                                    {providerLabel(providerId)}
                                </Text>
                                {selected ? <Icon name="check" size={13} color="#689DC2" /> : null}
                            </Pressable>
                        );
                    })}
                </View>

                {provider ? (
                    <View
                        testID="desktop-local-chat-provider-status"
                        style={available === false ? styles.providerConfigPanel : styles.providerStatusCompact}
                    >
                        {checking ? (
                            <Text style={styles.providerStatusText}>{t('desktopLocalChat.checkingProvider')}</Text>
                        ) : available === true ? (
                            <>
                                <Icon name="check-circle" size={14} color="#68A879" />
                                <Text style={styles.providerStatusText}>{t('desktopLocalChat.providerAvailable')}</Text>
                            </>
                        ) : available === false ? (
                            <Text style={styles.providerStatusText}>{t('desktopLocalChat.providerUnavailable')}</Text>
                        ) : null}
                        {available === false && providerCheck?.state === 'ready' && providerCheck.response.ok ? (
                            <>
                                <Text style={styles.providerStatusText}>
                                    {t('desktopLocalChat.providerConfigHint', { envKey: providerCheck.response.envKey })}
                                </Text>
                                <Text style={styles.fieldLabel}>{t('desktopLocalChat.cliPathLabel')}</Text>
                                <View style={styles.row}>
                                    <TextInput
                                        testID="desktop-local-chat-provider-path-input"
                                        value={cliPathDraft}
                                        onChangeText={onCliPathDraftChange}
                                        placeholder={t('desktopLocalChat.cliPathPlaceholder')}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        style={[styles.input, { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }]}
                                    />
                                    <Pressable
                                        testID="desktop-local-chat-provider-pick-executable"
                                        accessibilityRole="button"
                                        onPress={onPickExecutable}
                                        style={styles.secondaryButton}
                                    >
                                        <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.pickExecutable')}</Text>
                                    </Pressable>
                                </View>
                                <View style={styles.row}>
                                    <Pressable
                                        testID="desktop-local-chat-provider-save"
                                        accessibilityRole="button"
                                        onPress={onSaveProviderConfig}
                                        style={styles.secondaryButton}
                                    >
                                        <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.saveAndCheck')}</Text>
                                    </Pressable>
                                </View>
                            </>
                        ) : null}
                        {providerCheckError ? (
                            <Text style={styles.errorText}>{providerCheckError}</Text>
                        ) : null}
                    </View>
                ) : null}

                <View testID="desktop-local-chat-network-warning" style={styles.networkNote}>
                    <Text style={styles.networkNoteText}>{t('desktopLocalChat.networkWarning')}</Text>
                </View>
            </View>

            {screenError ? (
                <View testID="desktop-local-chat-error" style={styles.errorCard}>
                    <Text style={styles.permissionTitle}>{t('desktopLocalChat.errorTitle')}</Text>
                    <Text style={styles.errorText}>{screenError}</Text>
                    <View style={styles.wrap}>
                        <Pressable
                            testID="desktop-local-chat-retry"
                            accessibilityRole="button"
                            onPress={onRetry}
                            style={styles.secondaryButton}
                        >
                            <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.retryCheck')}</Text>
                        </Pressable>
                        {draft.trim() ? (
                            <Pressable
                                testID="desktop-local-chat-retry-send"
                                accessibilityRole="button"
                                onPress={onRetry}
                                style={styles.secondaryButton}
                            >
                                <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.retrySend')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                </View>
            ) : null}
        </View>
    );
}
