import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import type {
    LocalChatProviderIdV1,
    LocalChatSessionV1,
    SessionHandoffContextEntryV1,
    SessionHandoffContextV1,
    WorkspaceHandoffFactsV1,
} from '@happier-dev/protocol';

import type { SessionHandoffEditableDraft } from '@/sync/domains/session/input/sessionHandoffContextDraft';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import { providerLabel } from './desktopLocalChatPresentation';
import type { DesktopLocalHandoffPreviewState } from './useDesktopLocalHandoff';
import type { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';

type Styles = typeof desktopLocalWorkspaceStylesheet;

export type DesktopLocalHandoffPanelProps = Readonly<{
    styles: Styles;
    session: LocalChatSessionV1;
    targetProvider: LocalChatProviderIdV1 | null;
    onSelectTarget: (provider: LocalChatProviderIdV1) => void;
    notesDraft: SessionHandoffEditableDraft;
    notesDirty: boolean;
    onNotesFieldChange: (field: keyof SessionHandoffEditableDraft, value: string) => void;
    onClearNotes: () => void;
    preview: DesktopLocalHandoffPreviewState;
    onPreview: () => void;
    disabled: boolean;
}>;

type TranslationKey = Parameters<typeof t>[0];

const NOTE_FIELDS: ReadonlyArray<Readonly<{
    field: keyof SessionHandoffEditableDraft;
    labelKey: TranslationKey;
    testId: string;
}>> = [
    { field: 'goals', labelKey: 'session.agentContinuation.handoffNotes.goalsLabel', testId: 'goals' },
    { field: 'constraints', labelKey: 'session.agentContinuation.handoffNotes.constraintsLabel', testId: 'constraints' },
    { field: 'nextSteps', labelKey: 'session.agentContinuation.handoffNotes.nextStepsLabel', testId: 'nextSteps' },
    { field: 'decisions', labelKey: 'session.agentContinuation.handoffNotes.decisionsLabel', testId: 'decisions' },
    { field: 'proposedDecisions', labelKey: 'session.agentContinuation.handoffNotes.proposedDecisionsLabel', testId: 'proposedDecisions' },
    { field: 'openQuestions', labelKey: 'session.agentContinuation.handoffNotes.openQuestionsLabel', testId: 'openQuestions' },
];

const CONTEXT_FIELDS: ReadonlyArray<Readonly<{ field: keyof Omit<SessionHandoffContextV1, 'v'>; labelKey: TranslationKey }>> = [
    { field: 'goals', labelKey: 'session.agentContinuation.handoffNotes.goalsLabel' },
    { field: 'constraints', labelKey: 'session.agentContinuation.handoffNotes.constraintsLabel' },
    { field: 'nextSteps', labelKey: 'session.agentContinuation.handoffNotes.nextStepsLabel' },
    { field: 'decisions', labelKey: 'session.agentContinuation.handoffNotes.decisionsLabel' },
    { field: 'openQuestions', labelKey: 'session.agentContinuation.handoffNotes.openQuestionsLabel' },
];

function workspaceFactsLabel(facts: WorkspaceHandoffFactsV1): string {
    if (facts.status !== 'ok') return `${t('desktopLocalChat.handoffWorkspaceUnavailable')} (${facts.status})`;
    if (facts.baseline.available === false) {
        if (facts.baseline.reason === 'baseline_truncated') return t('desktopLocalChat.handoffWorkspaceTruncated');
        if (facts.baseline.reason === 'workspace_changed') return t('desktopLocalChat.handoffWorkspaceChanged');
        return t('desktopLocalChat.handoffWorkspaceNoBaseline');
    }
    return t('desktopLocalChat.handoffWorkspaceIncluded');
}

export function DesktopLocalHandoffPanel(props: DesktopLocalHandoffPanelProps): React.ReactElement {
    const {
        styles,
        session,
        targetProvider,
        onSelectTarget,
        notesDraft,
        notesDirty,
        onNotesFieldChange,
        onClearNotes,
        preview,
        onPreview,
        disabled,
    } = props;

    const effectiveTarget = targetProvider ?? session.provider;
    const response = preview.response && preview.response.ok ? preview.response : null;

    return (
        <View testID="desktop-local-chat-handoff-panel" style={[styles.handoffPanel, styles.handoffPanelBounded]}>
            <ScrollView
                testID="desktop-local-chat-handoff-scroll"
                style={styles.handoffPanelScroll}
                contentContainerStyle={styles.handoffPanelScrollContent}
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
            >
            <Text style={styles.handoffSectionTitle}>{t('desktopLocalChat.handoffTitle')}</Text>
            <Text style={styles.emptyText}>{t('desktopLocalChat.handoffHint')}</Text>

            <Text style={styles.fieldLabel}>{t('desktopLocalChat.handoffTargetLabel')}</Text>
            <View style={styles.wrap}>
                {(['codex', 'claude-code', 'opencode'] as const).map((providerId) => (
                    <Pressable
                        key={providerId}
                        testID={`desktop-local-chat-handoff-target-${providerId}`}
                        accessibilityRole="button"
                        disabled={disabled}
                        onPress={() => onSelectTarget(providerId)}
                        style={[
                            styles.providerChip,
                            effectiveTarget === providerId ? styles.providerChipSelected : undefined,
                        ]}
                    >
                        <Text style={styles.providerChipText}>{providerLabel(providerId)}</Text>
                    </Pressable>
                ))}
            </View>

            <Text style={styles.handoffSectionTitle}>{t('session.agentContinuation.handoffNotes.title')}</Text>
            <Text style={styles.emptyText}>{t('session.agentContinuation.handoffNotes.description')}</Text>
            {NOTE_FIELDS.map((entry) => (
                <View key={entry.testId} style={{ gap: 4 }}>
                    <Text style={styles.fieldLabel}>{t(entry.labelKey)}</Text>
                    <TextInput
                        testID={`desktop-local-chat-handoff-notes-${entry.testId}`}
                        value={notesDraft[entry.field] ?? ''}
                        onChangeText={(value: string) => onNotesFieldChange(entry.field, value)}
                        editable={!disabled}
                        multiline
                        autoCapitalize="sentences"
                        style={[styles.input, styles.handoffNotesInput]}
                    />
                </View>
            ))}
            <View style={styles.row}>
                <Pressable
                    testID="desktop-local-chat-handoff-notes-clear"
                    accessibilityRole="button"
                    disabled={disabled}
                    onPress={onClearNotes}
                    style={styles.secondaryButton}
                >
                    <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.handoffClearNotes')}</Text>
                </Pressable>
                <Pressable
                    testID="desktop-local-chat-handoff-preview-button"
                    accessibilityRole="button"
                    disabled={disabled || preview.loading}
                    onPress={onPreview}
                    style={[styles.secondaryButton, disabled || preview.loading ? styles.primaryButtonDisabled : undefined]}
                >
                    <Text style={styles.secondaryButtonText}>
                        {preview.loading ? t('desktopLocalChat.handoffPreviewing') : t('desktopLocalChat.handoffPreview')}
                    </Text>
                </Pressable>
                {notesDirty ? (
                    <Text testID="desktop-local-chat-handoff-notes-dirty" style={styles.emptyText}>
                        {t('desktopLocalChat.handoffNotesDirty')}
                    </Text>
                ) : null}
            </View>

            {preview.error ? (
                <Text testID="desktop-local-chat-handoff-preview-error" style={styles.errorText}>{preview.error}</Text>
            ) : null}

            {response ? (
                <View testID="desktop-local-chat-handoff-preview" style={styles.subtleCard}>

                    <Text style={styles.handoffSectionTitle}>{t('desktopLocalChat.handoffPreviewTitle')}</Text>
                    <Text testID="desktop-local-chat-handoff-preview-mode" style={styles.emptyText}>
                        {response.requiresHandoff
                            ? t('desktopLocalChat.handoffRequiresHandoff')
                            : t('desktopLocalChat.handoffNoHandoff')}
                    </Text>
                    <Text testID="desktop-local-chat-handoff-preview-native" style={styles.emptyText}>
                        {response.nativeResume.kind === 'resume_native'
                            ? t('desktopLocalChat.handoffNativeResume')
                            : response.nativeResume.kind === 'same_provider'
                                ? t('desktopLocalChat.handoffNativeSame')
                                : t('desktopLocalChat.handoffNativeFresh')}
                    </Text>
                    {response.workspaceFacts ? (
                        <Text testID="desktop-local-chat-handoff-preview-workspace" style={styles.emptyText}>
                            {workspaceFactsLabel(response.workspaceFacts)}
                        </Text>
                    ) : null}
                    {response.effectiveHandoffContext ? (
                        <View testID="desktop-local-chat-handoff-preview-notes" style={{ gap: 4 }}>
                            {CONTEXT_FIELDS.map(({ field, labelKey }) => {
                                const entries = response.effectiveHandoffContext?.[field] ?? [];
                                if (entries.length === 0) return null;
                                return (
                                    <View key={field} style={{ gap: 2 }}>
                                        <Text style={styles.fieldLabel}>{t(labelKey)}</Text>
                                        {entries.map((entry, index) => (
                                            <View
                                                key={`${field}-${index}`}
                                                testID={`desktop-local-chat-handoff-preview-note-${field}-${index}`}
                                                style={styles.row}
                                            >
                                                <Text style={styles.sourceBadge}>
                                                    {entry.source === 'agent'
                                                        ? t('session.agentContinuation.handoffNotes.sourceAgent')
                                                        : field === 'decisions'
                                                            ? entry.confirmed === true
                                                                ? `${t('session.agentContinuation.handoffNotes.sourceUser')} · ${t('desktopLocalChat.handoffSourceConfirmed')}`
                                                                : `${t('session.agentContinuation.handoffNotes.sourceUser')} · ${t('desktopLocalChat.handoffSourceProposed')}`
                                                            : t('session.agentContinuation.handoffNotes.sourceUser')}
                                                </Text>
                                                <Text style={[styles.handoffPreviewText, { flex: 1 }]}>{entry.text}</Text>
                                            </View>
                                        ))}
                                    </View>
                                );
                            })}
                        </View>
                    ) : (
                        <Text testID="desktop-local-chat-handoff-preview-notes-empty" style={styles.emptyText}>
                            {t('desktopLocalChat.handoffNotesEmpty')}
                        </Text>
                    )}
                    {response.previewText.length > 0 ? (
                        <Text testID="desktop-local-chat-handoff-preview-text" selectable style={styles.handoffPreviewText}>
                            {response.previewText}
                        </Text>
                    ) : (
                        <Text testID="desktop-local-chat-handoff-preview-text" style={styles.emptyText}>
                            {response.requiresHandoff
                                ? t('desktopLocalChat.handoffPreviewEmpty')
                                : t('desktopLocalChat.handoffPreviewNotNeeded')}
                        </Text>
                    )}
                </View>
            ) : null}
            </ScrollView>
        </View>
    );
}
