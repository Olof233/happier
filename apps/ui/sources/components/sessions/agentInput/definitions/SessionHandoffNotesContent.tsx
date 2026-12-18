import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { SessionHandoffContextV1 } from '@happier-dev/protocol';

import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import {
    buildSessionHandoffEditableDraft,
    EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT,
    planSessionHandoffContextFromDraft,
    readSessionHandoffAgentSuggestions,
    type SessionHandoffEditableDraft,
    type SessionHandoffFieldKey,
    type TrustedSessionHandoffFacts,
} from '@/sync/domains/session/input/sessionHandoffContextDraft';

export function SessionHandoffNotesContent(props: Readonly<{
    value: SessionHandoffContextV1 | null | undefined;
    snapshot: TrustedSessionHandoffFacts;
    editable: boolean;
    onSave: (next: SessionHandoffContextV1 | undefined) => void;
    requestClose: () => void;
}>) {
    const { theme } = useUnistyles();
    const [draft, setDraft] = React.useState<SessionHandoffEditableDraft>(() => (
        buildSessionHandoffEditableDraft(props.value)
    ));
    const suggestions = React.useMemo(
        () => readSessionHandoffAgentSuggestions(props.value, props.snapshot),
        [props.snapshot, props.value],
    );
    const planned = React.useMemo(
        () => planSessionHandoffContextFromDraft({ draft, suggestions }),
        [draft, suggestions],
    );
    const setField = React.useCallback((field: keyof SessionHandoffEditableDraft) => (text: string) => {
        setDraft((current) => ({ ...current, [field]: text }));
    }, []);

    const save = React.useCallback(() => {
        if (!props.editable) return;
        props.onSave(planned.context);
        props.requestClose();
    }, [planned.context, props]);
    const clear = React.useCallback(() => {
        if (!props.editable) return;
        const next = planSessionHandoffContextFromDraft({
            draft: EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT,
            suggestions: null,
        }).context;
        props.onSave(next);
        props.requestClose();
    }, [props]);

    const fieldRows = [
        { key: 'goals', labelKey: 'session.agentContinuation.handoffNotes.goalsLabel', testID: 'handoff-notes-goals' },
        { key: 'constraints', labelKey: 'session.agentContinuation.handoffNotes.constraintsLabel', testID: 'handoff-notes-constraints' },
        { key: 'nextSteps', labelKey: 'session.agentContinuation.handoffNotes.nextStepsLabel', testID: 'handoff-notes-nextSteps' },
        { key: 'decisions', labelKey: 'session.agentContinuation.handoffNotes.decisionsLabel', testID: 'handoff-notes-decisions' },
        { key: 'proposedDecisions', labelKey: 'session.agentContinuation.handoffNotes.proposedDecisionsLabel', testID: 'handoff-notes-proposedDecisions' },
        { key: 'openQuestions', labelKey: 'session.agentContinuation.handoffNotes.openQuestionsLabel', testID: 'handoff-notes-openQuestions' },
    ] as const satisfies readonly Readonly<{
        key: keyof SessionHandoffEditableDraft;
        labelKey: Parameters<typeof t>[0];
        testID: string;
    }>[];
    const fieldLabelKeyByField: Readonly<Record<SessionHandoffFieldKey, Parameters<typeof t>[0]>> = {
        goals: 'session.agentContinuation.handoffNotes.goalsLabel',
        constraints: 'session.agentContinuation.handoffNotes.constraintsLabel',
        nextSteps: 'session.agentContinuation.handoffNotes.nextStepsLabel',
        decisions: 'session.agentContinuation.handoffNotes.decisionsLabel',
        openQuestions: 'session.agentContinuation.handoffNotes.openQuestionsLabel',
    };

    const suggestionLines = [
        ...(suggestions.goals ?? []).map((entry) => ({
            kind: t('session.agentContinuation.handoffNotes.goalKind'),
            text: entry.text,
        })),
        ...(suggestions.nextSteps ?? []).map((entry) => ({
            kind: t('session.agentContinuation.handoffNotes.nextStepKind'),
            text: entry.text,
        })),
    ];
    const visibleIssues = planned.analysis.issues;

    return (
        <View testID="handoff-notes-content" style={styles.content}>
            <Text style={[styles.title, { color: theme.colors.text.primary }]}>
                {t('session.agentContinuation.handoffNotes.title')}
            </Text>
            <Text style={[styles.description, { color: theme.colors.text.secondary }]}>
                {t('session.agentContinuation.handoffNotes.description')}
            </Text>
            {fieldRows.map((row) => (
                <View key={row.key} style={styles.field}>
                    <Text style={[styles.label, { color: theme.colors.text.secondary }]}>
                        {t(row.labelKey)}
                    </Text>
                    <TextInput
                        testID={row.testID}
                        value={draft[row.key] ?? ''}
                        onChangeText={setField(row.key)}
                        editable={props.editable}
                        multiline
                        placeholder={t('session.agentContinuation.handoffNotes.onePerLineHint')}
                        placeholderTextColor={theme.colors.input.placeholder}
                        style={[
                            styles.input,
                            {
                                color: theme.colors.text.primary,
                                borderColor: theme.colors.border.default,
                                opacity: props.editable ? 1 : 0.6,
                            },
                        ]}
                    />
                </View>
            ))}
            {planned.analysis.hasIssues ? (
                <View testID="handoff-notes-limit-warning" style={[styles.warning, { borderColor: theme.colors.border.default }]}>
                    <Text style={[styles.label, { color: theme.colors.text.primary }]}>
                        {t('session.agentContinuation.handoffNotes.limitsTitle')}
                    </Text>
                    <Text style={[styles.description, { color: theme.colors.text.secondary }]}>
                        {t('session.agentContinuation.handoffNotes.limitsFieldEntries')}
                    </Text>
                    <Text style={[styles.description, { color: theme.colors.text.secondary }]}>
                        {t('session.agentContinuation.handoffNotes.limitsTotalEntries')}
                    </Text>
                    <Text style={[styles.description, { color: theme.colors.text.secondary }]}>
                        {t('session.agentContinuation.handoffNotes.limitsEntryChars')}
                    </Text>
                    {visibleIssues.map((issue, index) => {
                        const fieldLabel = t(fieldLabelKeyByField[issue.field]);
                        const sourceLabel = issue.source === 'user'
                            ? t('session.agentContinuation.handoffNotes.sourceUser')
                            : t('session.agentContinuation.handoffNotes.sourceAgent');
                        const issueText = issue.kind === 'entry_clipped'
                            ? `${t('session.agentContinuation.handoffNotes.clippedEntry')}: ${sourceLabel} · ${fieldLabel} (${issue.originalChars} → ${issue.keptChars}): ${issue.preview}`
                            : `${t('session.agentContinuation.handoffNotes.omittedEntry')}: ${sourceLabel} · ${fieldLabel} — ${t(issue.reason === 'field_limit'
                                ? 'session.agentContinuation.handoffNotes.reasonFieldLimit'
                                : 'session.agentContinuation.handoffNotes.reasonTotalLimit')}: ${issue.text}`;
                        return (
                            <Text key={`issue-${index}`} testID={`handoff-notes-limit-issue-${index}`} style={[styles.suggestion, { color: theme.colors.text.secondary }]}>
                                {issueText}
                            </Text>
                        );
                    })}
                </View>
            ) : null}
            {suggestionLines.length > 0 ? (
                <View testID="handoff-notes-suggestions" style={[styles.suggestions, { borderColor: theme.colors.border.default }]}>
                    <Text style={[styles.label, { color: theme.colors.text.secondary }]}>
                        {t('session.agentContinuation.handoffNotes.agentSuggestionsTitle')}
                    </Text>
                    <Text style={[styles.description, { color: theme.colors.text.tertiary }]}>
                        {t('session.agentContinuation.handoffNotes.agentSuggestionsNote')}
                    </Text>
                    {suggestionLines.map((line, index) => (
                        <Text key={`${line.kind}-${index}`} style={[styles.suggestion, { color: theme.colors.text.secondary }]}>
                            {`- ${line.kind} [${t('session.agentContinuation.handoffNotes.suggestionSource')}]: ${line.text}`}
                        </Text>
                    ))}
                </View>
            ) : null}
            <View style={styles.actions}>
                <Pressable
                    testID="handoff-notes-save"
                    accessibilityRole="button"
                    disabled={!props.editable}
                    onPress={save}
                    style={({ pressed }) => [
                        styles.primaryButton,
                        {
                            backgroundColor: theme.colors.button.primary.background,
                            opacity: !props.editable ? 0.42 : pressed ? 0.88 : 1,
                        },
                    ]}
                >
                    <Text style={[styles.actionText, { color: theme.colors.button.primary.tint }]}>
                        {t('common.save')}
                    </Text>
                </Pressable>
                <Pressable
                    testID="handoff-notes-clear"
                    accessibilityRole="button"
                    disabled={!props.editable}
                    onPress={clear}
                    style={({ pressed }) => [
                        styles.secondaryButton,
                        { borderColor: theme.colors.border.default, opacity: !props.editable ? 0.42 : pressed ? 0.7 : 1 },
                    ]}
                >
                    <Text style={[styles.actionText, { color: theme.colors.text.secondary }]}>
                        {t('common.remove')}
                    </Text>
                </Pressable>
            </View>
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    content: {
        gap: 12,
        minWidth: 0,
        maxWidth: '100%',
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 14,
    },
    title: {
        fontSize: 15,
        fontWeight: '600',
    },
    description: {
        fontSize: 12,
        lineHeight: 17,
    },
    field: {
        gap: 4,
    },
    label: {
        fontSize: 12,
        fontWeight: '600',
    },
    input: {
        minHeight: 64,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        textAlignVertical: 'top',
    },
    suggestions: {
        gap: 4,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
    },
    warning: {
        gap: 4,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
    },
    suggestion: {
        fontSize: 12,
        lineHeight: 17,
    },
    actions: {
        flexDirection: 'row',
        gap: 8,
    },
    primaryButton: {
        minHeight: 36,
        paddingHorizontal: 14,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    secondaryButton: {
        minHeight: 36,
        paddingHorizontal: 14,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    actionText: {
        fontSize: 13,
        fontWeight: '600',
    },
}));
