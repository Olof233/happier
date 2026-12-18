import * as React from 'react';

import type {
    LocalChatPreviewHandoffResponseV1,
    LocalChatProviderIdV1,
    LocalChatSessionV1,
    SessionHandoffContextV1,
} from '@happier-dev/protocol';

import {
    EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT,
    buildSessionHandoffContextFromDraft,
    buildSessionHandoffEditableDraft,
    readSessionHandoffAgentSuggestions,
    type SessionHandoffEditableDraft,
} from '@/sync/domains/session/input/sessionHandoffContextDraft';

export type DesktopLocalHandoffPreviewState = Readonly<{
    loading: boolean;
    response: LocalChatPreviewHandoffResponseV1 | null;
    error: string | null;
}>;

export type DesktopLocalHandoffState = Readonly<{
    panelOpen: boolean;
    setPanelOpen: (open: boolean) => void;
    togglePanel: () => void;
    targetProvider: LocalChatProviderIdV1 | null;
    selectTargetProvider: (provider: LocalChatProviderIdV1) => void;
    notesDraft: SessionHandoffEditableDraft;
    notesDirty: boolean;
    setNotesField: (field: keyof SessionHandoffEditableDraft, value: string) => void;
    clearNotes: () => void;
    preview: DesktopLocalHandoffPreviewState;
    requestPreview: () => Promise<void>;
    clearPreview: () => void;
    buildSendPayload: () => Readonly<{
        targetProvider?: LocalChatProviderIdV1;
        handoffContext?: SessionHandoffContextV1;
        handoffContextMode?: 'replace' | 'merge';
        previewToken?: string;
    }>;
}>;

function normalizedDraft(draft: SessionHandoffEditableDraft): Record<keyof SessionHandoffEditableDraft, string> {
    return {
        goals: draft.goals,
        constraints: draft.constraints,
        nextSteps: draft.nextSteps,
        decisions: draft.decisions,
        proposedDecisions: draft.proposedDecisions ?? '',
        openQuestions: draft.openQuestions,
    };
}

function draftsEqual(left: SessionHandoffEditableDraft, right: SessionHandoffEditableDraft): boolean {
    const a = normalizedDraft(left);
    const b = normalizedDraft(right);
    return (Object.keys(a) as Array<keyof SessionHandoffEditableDraft>).every((field) => a[field] === b[field]);
}

function cloneEmptyDraft(): SessionHandoffEditableDraft {
    return { ...EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT };
}

export function useDesktopLocalHandoff(params: Readonly<{
    session: LocalChatSessionV1 | null;
    previewHandoff: (input: Readonly<{
        sessionId: string;
        targetProvider: LocalChatProviderIdV1;
        handoffContext?: SessionHandoffContextV1;
        handoffContextMode?: 'replace' | 'merge';
    }>) => Promise<LocalChatPreviewHandoffResponseV1>;
}>): DesktopLocalHandoffState {
    const { session, previewHandoff } = params;
    const sessionIdentity = session
        ? `${session.id}:${session.provider}:${session.transitions?.length ?? 0}`
        : 'none';
    const [panelOpen, setPanelOpen] = React.useState(false);
    const [targetProvider, setTargetProvider] = React.useState<LocalChatProviderIdV1 | null>(null);
    const [notesDraft, setNotesDraft] = React.useState<SessionHandoffEditableDraft>(() => cloneEmptyDraft());
    const [preview, setPreview] = React.useState<DesktopLocalHandoffPreviewState>({ loading: false, response: null, error: null });
    const previewSeqRef = React.useRef(0);

    const baselineDraft = React.useMemo(
        () => buildSessionHandoffEditableDraft(session?.handoffContext),
        [session?.handoffContext],
    );

    React.useEffect(() => {
        previewSeqRef.current += 1;
        setTargetProvider(null);
        setNotesDraft(buildSessionHandoffEditableDraft(session?.handoffContext));
        setPreview({ loading: false, response: null, error: null });
        if (!session) setPanelOpen(false);
        // Reset only when the logical session or accepted provider boundary changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionIdentity]);

    const clearPreview = React.useCallback(() => {
        previewSeqRef.current += 1;
        setPreview({ loading: false, response: null, error: null });
    }, []);

    const buildRequestContext = React.useCallback((): SessionHandoffContextV1 | undefined => {
        if (!session || draftsEqual(notesDraft, baselineDraft)) return undefined;
        const suggestions = readSessionHandoffAgentSuggestions(session.handoffContext, null);
        const built = buildSessionHandoffContextFromDraft({ draft: notesDraft, suggestions });
        return built ?? { v: 1 };
    }, [baselineDraft, notesDraft, session]);

    const setNotesField = React.useCallback((field: keyof SessionHandoffEditableDraft, value: string) => {
        setNotesDraft((current) => ({ ...current, [field]: value }));
        clearPreview();
    }, [clearPreview]);

    const clearNotes = React.useCallback(() => {
        setNotesDraft(cloneEmptyDraft());
        clearPreview();
    }, [clearPreview]);

    const selectTargetProvider = React.useCallback((provider: LocalChatProviderIdV1) => {
        setTargetProvider((current) => {
            const next = provider === session?.provider ? null : provider;
            return next === current ? current : next;
        });
        clearPreview();
    }, [clearPreview, session?.provider]);

    const requestPreview = React.useCallback(async () => {
        if (!session) return;
        const seq = previewSeqRef.current + 1;
        previewSeqRef.current = seq;
        const target = targetProvider ?? session.provider;
        const requestContext = buildRequestContext();
        setPreview({ loading: true, response: null, error: null });
        const response = await previewHandoff({
            sessionId: session.id,
            targetProvider: target,
            ...(requestContext !== undefined
                ? { handoffContext: requestContext, handoffContextMode: 'replace' as const }
                : {}),
        });
        if (previewSeqRef.current !== seq) return;
        if (!response.ok) {
            setPreview({ loading: false, response, error: response.error });
            return;
        }
        setPreview({ loading: false, response, error: null });
    }, [buildRequestContext, previewHandoff, session, targetProvider]);

    const buildSendPayload = React.useCallback(() => {
        if (!session || !targetProvider) return {};
        const requestContext = buildRequestContext();
        const previewResponse = preview.response;
        const previewToken = previewResponse?.ok
            && previewResponse.targetProvider === targetProvider
            && previewResponse.previewToken
            ? previewResponse.previewToken
            : undefined;
        return {
            targetProvider,
            ...(requestContext !== undefined
                ? { handoffContext: requestContext, handoffContextMode: 'replace' as const }
                : {}),
            ...(previewToken !== undefined ? { previewToken } : {}),
        };
    }, [buildRequestContext, preview.response, session, targetProvider]);

    const notesDirty = !draftsEqual(notesDraft, baselineDraft);

    return {
        panelOpen,
        setPanelOpen,
        togglePanel: () => setPanelOpen((open) => !open),
        targetProvider,
        selectTargetProvider,
        notesDraft,
        notesDirty,
        setNotesField,
        clearNotes,
        preview,
        requestPreview,
        clearPreview,
        buildSendPayload,
    };
}
