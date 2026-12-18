import * as React from 'react';
import { Pressable, View } from 'react-native';

import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';

type Styles = typeof desktopLocalWorkspaceStylesheet;

export type DesktopLocalChatComposerProps = Readonly<{
    styles: Styles;
    draft: string;
    onDraftChange: (value: string) => void;
    onSend: () => void;
    sending: boolean;
    canSend: boolean;
    inputDisabled: boolean;
}>;

export function DesktopLocalChatComposer(props: DesktopLocalChatComposerProps): React.ReactElement {
    const { styles, draft, onDraftChange, onSend, sending, canSend, inputDisabled } = props;
    const handleKeyPress = React.useCallback((event: any) => {
        const nativeEvent = event?.nativeEvent ?? {};
        const key = nativeEvent.key;
        if (key !== 'Enter' || nativeEvent.shiftKey === true || nativeEvent.isComposing === true || nativeEvent.keyCode === 229) {
            return;
        }
        event?.preventDefault?.();
        onSend();
    }, [onSend]);

    return (
        <View testID="desktop-local-chat-composer" style={styles.composer}>
            <TextInput
                testID="desktop-local-chat-input"
                value={draft}
                onChangeText={onDraftChange}
                onKeyPress={handleKeyPress}
                placeholder={t('desktopLocalChat.composerPlaceholder')}
                multiline
                editable={!inputDisabled}
                style={[styles.input, styles.composerInput]}
            />
            <Pressable
                testID="desktop-local-chat-send"
                accessibilityRole="button"
                disabled={!canSend}
                onPress={onSend}
                style={[
                    styles.primaryButton,
                    styles.sendButton,
                    !canSend ? styles.primaryButtonDisabled : undefined,
                ]}
            >
                <Text style={styles.primaryButtonText} numberOfLines={1}>
                    {sending ? t('desktopLocalChat.sending') : t('desktopLocalChat.send')}
                </Text>
            </Pressable>
        </View>
    );
}
