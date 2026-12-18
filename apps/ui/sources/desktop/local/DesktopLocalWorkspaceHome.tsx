import * as React from 'react';
import {
    Platform,
    Pressable,
    ScrollView,
    View,
    useWindowDimensions,
} from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUnistyles } from 'react-native-unistyles';

import type {
    LocalChatCheckProviderResponseV1,
    LocalChatProviderIdV1,
    LocalChatSessionV1,
} from '@happier-dev/protocol';

import { pickDesktopPetDirectory } from '@/components/settings/pets/pickDesktopPetDirectory';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { DesktopLocalChatComposer } from './DesktopLocalChatComposer';
import { DesktopLocalHandoffPanel } from './DesktopLocalHandoffPanel';
import { DesktopLocalWorkspaceConversation } from './DesktopLocalWorkspaceConversation';
import { DesktopLocalWorkspaceNewSession } from './DesktopLocalWorkspaceNewSession';
import { DesktopLocalWorkspaceSidebar } from './DesktopLocalWorkspaceSidebar';
import { newRequestId, sessionErrorText } from './desktopLocalChatPresentation';
import { desktopLocalWorkspaceStylesheet } from './desktopLocalWorkspaceStyles';
import { useDesktopLocalChat } from './useDesktopLocalChat';
import { useDesktopLocalHandoff } from './useDesktopLocalHandoff';
import {
    confirmDesktopLocalChatOpenRequest,
    rejectDesktopLocalChatOpenRequest,
    usePendingDesktopLocalChatOpenRequest,
} from './desktopLocalChatNavigation';
import { useDesktopLocalWorkspaceSnapshot } from './useDesktopLocalWorkspaceSnapshot';
import { useDesktopLocalWorkspaceActivity } from './useDesktopLocalWorkspaceActivity';
import { getDesktopLocalChatRunSequence } from './desktopLocalChatStore';
import { pickDesktopProviderExecutable } from './pickDesktopProviderExecutable';
import { useDesktopWindowChromePolicy } from '@/hooks/ui/useDesktopWindowChromePolicy';

export const DESKTOP_LOCAL_SIDEBAR_WIDTH_PX = 224;
export const DESKTOP_LOCAL_NARROW_MAX_WIDTH_PX = 719;

export function resolveDesktopLocalWorkspaceLayout(width: number): Readonly<{
    narrow: boolean;
    bodyDirection: 'column' | 'row';
    sidebarWidth: number | '100%';
}> {
    const narrow = !Number.isFinite(width) || width < DESKTOP_LOCAL_NARROW_MAX_WIDTH_PX + 1;
    return {
        narrow,
        bodyDirection: narrow ? 'column' : 'row',
        sidebarWidth: narrow ? '100%' : DESKTOP_LOCAL_SIDEBAR_WIDTH_PX,
    };
}

export function DesktopLocalWorkspaceHome(): React.ReactElement {
    const { theme } = useUnistyles();
    const styles = desktopLocalWorkspaceStylesheet;
    const router = useRouter();
    const pathname = usePathname();
    const insets = useSafeAreaInsets();
    const { width } = useWindowDimensions();
    const { narrow, bodyDirection, sidebarWidth } = resolveDesktopLocalWorkspaceLayout(width);
    const windowChromePolicy = useDesktopWindowChromePolicy();
    const external = useDesktopLocalWorkspaceSnapshot();
    const chat = useDesktopLocalChat();
    const activity = useDesktopLocalWorkspaceActivity();
    const pendingOpenRequest = usePendingDesktopLocalChatOpenRequest();
    const [selectedSessionId, setSelectedSessionId] = React.useState<string | null>(null);
    const [narrowPane, setNarrowPane] = React.useState<'list' | 'detail'>('list');
    const previousNarrowRef = React.useRef(narrow);
    const [drafts, setDrafts] = React.useState<Readonly<Record<string, string>>>({});
    const draftKey = selectedSessionId ?? 'new';
    const draft = drafts[draftKey] ?? '';
    const setDraft = React.useCallback((next: string) => {
        setDrafts((current) => ({ ...current, [draftKey]: next }));
    }, [draftKey]);
    const clearDraft = React.useCallback((key = draftKey) => {
        setDrafts((current) => {
            if (!(key in current)) return current;
            const next = { ...current };
            delete next[key];
            return next;
        });
    }, [draftKey]);
    const [cwd, setCwd] = React.useState('');
    const [provider, setProvider] = React.useState<LocalChatProviderIdV1 | null>(null);
    const [providerCheck, setProviderCheck] = React.useState<Readonly<{
        state: 'checking' | 'ready';
        response: LocalChatCheckProviderResponseV1;
    }> | null>(null);
    const [providerCheckError, setProviderCheckError] = React.useState<string | null>(null);
    const [cliPathDraft, setCliPathDraft] = React.useState('');
    const [screenError, setScreenError] = React.useState<string | null>(null);
    const [sending, setSending] = React.useState(false);
    const [canceling, setCanceling] = React.useState(false);
    const [permissionBusyId, setPermissionBusyId] = React.useState<string | null>(null);
    const checkSeqRef = React.useRef(0);
    const messagesScrollRef = React.useRef<ScrollView>(null);
    const isMessagesAtTailRef = React.useRef(true);
    const previousMessagesSessionIdRef = React.useRef<string | null>(null);

    const push = React.useCallback((route: string) => {
        router.push(route as never);
    }, [router]);

    const activeSession = React.useMemo<LocalChatSessionV1 | null>(() => (
        selectedSessionId
            ? chat.sessions.find((session) => session.id === selectedSessionId) ?? null
            : null
    ), [chat.sessions, selectedSessionId]);

    const fallbackPreviewHandoff = React.useCallback(async () => ({
        ok: false as const,
        errorCode: 'internal_error' as const,
        error: 'Local handoff preview is unavailable.',
    }), []);
    const previewHandoff = chat.previewHandoff ?? fallbackPreviewHandoff;
    const handoff = useDesktopLocalHandoff({
        session: activeSession,
        previewHandoff,
    });

    React.useEffect(() => {
        if (!pendingOpenRequest || pathname !== '/') return;
        if (chat.sessions.some((session) => session.id === pendingOpenRequest.sessionId)) {
            setSelectedSessionId((current) => current === pendingOpenRequest.sessionId ? current : pendingOpenRequest.sessionId);
            setNarrowPane('detail');
            return;
        }
        if (chat.status === 'ready') {
            rejectDesktopLocalChatOpenRequest(pendingOpenRequest.requestId);
        }
    }, [chat.sessions, chat.status, pathname, pendingOpenRequest]);

    React.useEffect(() => {
        if (narrow && !previousNarrowRef.current) {
            setNarrowPane(selectedSessionId ? 'detail' : 'list');
        }
        previousNarrowRef.current = narrow;
    }, [narrow, selectedSessionId]);

    React.useEffect(() => {
        if (!pendingOpenRequest || pathname !== '/') return;
        if (selectedSessionId !== pendingOpenRequest.sessionId) return;
        if (!chat.sessions.some((session) => session.id === pendingOpenRequest.sessionId)) return;
        confirmDesktopLocalChatOpenRequest(pendingOpenRequest.requestId);
    }, [chat.sessions, pathname, pendingOpenRequest, selectedSessionId]);

    const sources = external.snapshot?.sources ?? [];
    const enabledSourceCount = sources.filter((source) => source.enabled).length;
    const sourceSummaryLabel = external.snapshot
        ? t('desktopLocalWorkspace.sourcesSummarySubtitle', { enabled: enabledSourceCount, total: sources.length })
        : t('desktopLocalWorkspace.loading');
    const externalUnreadCount = React.useMemo(() => (
        [...(external.snapshot?.sessions ?? []), ...(external.snapshot?.stoppedSessions ?? [])]
            .filter((session) => session.unread).length
    ), [external.snapshot?.sessions, external.snapshot?.stoppedSessions]);

    const presentedRunSequence = activeSession ? getDesktopLocalChatRunSequence(activeSession) : null;
    React.useEffect(() => {
        if (pathname !== '/' || !activeSession || !activeSession.unread) return;
        // Only acknowledge after the session is actually presented in a visible, focused main
        // window. Hidden/minimized/background windows keep the reminder unread.
        if (!activity.activelyViewed || presentedRunSequence === null) return;
        void chat.markRead(activeSession.id, presentedRunSequence);
    }, [
        activeSession?.id,
        activeSession?.unread,
        activity.activelyViewed,
        chat.markRead,
        pathname,
        presentedRunSequence,
    ]);

    React.useEffect(() => {
        if (!provider) {
            setCliPathDraft('');
            return;
        }
        setCliPathDraft(chat.providerConfigs[provider]?.cliPath ?? '');
    }, [provider, chat.providerConfigs]);

    const lastMessageTextLength = activeSession?.messages.at(-1)?.text.length ?? 0;
    const handleMessagesScroll = React.useCallback((event: unknown) => {
        const nativeEvent = (event as {
            nativeEvent?: {
                contentOffset?: { y?: number };
                contentSize?: { height?: number };
                layoutMeasurement?: { height?: number };
            };
        } | null)?.nativeEvent;
        const offsetY = nativeEvent?.contentOffset?.y;
        const contentHeight = nativeEvent?.contentSize?.height;
        const viewportHeight = nativeEvent?.layoutMeasurement?.height;
        if (
            typeof offsetY !== 'number'
            || typeof contentHeight !== 'number'
            || typeof viewportHeight !== 'number'
        ) return;
        isMessagesAtTailRef.current = contentHeight - (offsetY + viewportHeight) <= 96;
    }, []);

    React.useEffect(() => {
        const currentSessionId = activeSession?.id ?? null;
        if (previousMessagesSessionIdRef.current !== currentSessionId) {
            previousMessagesSessionIdRef.current = currentSessionId;
            isMessagesAtTailRef.current = true;
        }
        if (!isMessagesAtTailRef.current) return;
        const timer = setTimeout(() => {
            messagesScrollRef.current?.scrollToEnd({ animated: true });
        }, 30);
        return () => clearTimeout(timer);
    }, [
        activeSession?.messages.length,
        activeSession?.pendingPermissions.length,
        activeSession?.id,
        lastMessageTextLength,
    ]);

    const handleSelectProvider = React.useCallback(async (nextProvider: LocalChatProviderIdV1) => {
        setProvider(nextProvider);
        setProviderCheckError(null);
        const seq = checkSeqRef.current + 1;
        checkSeqRef.current = seq;
        setProviderCheck({
            state: 'checking',
            response: { ok: true, provider: nextProvider, available: false, source: 'none', envKey: '' },
        });
        const result = await chat.checkProvider(nextProvider);
        if (checkSeqRef.current !== seq) return;
        if (!result.ok) {
            setProviderCheck(null);
            setProviderCheckError(result.error);
            return;
        }
        setProviderCheck({ state: 'ready', response: result });
    }, [chat.checkProvider]);

    const handleSaveProviderConfig = React.useCallback(async () => {
        if (!provider) return;
        setProviderCheckError(null);
        const saved = await chat.saveProviderConfig({
            provider,
            cliPath: cliPathDraft.trim().length > 0 ? cliPathDraft.trim() : null,
        });
        if (!saved.ok) {
            setProviderCheckError(saved.error);
            return;
        }
        const seq = checkSeqRef.current + 1;
        checkSeqRef.current = seq;
        setProviderCheck({
            state: 'checking',
            response: { ok: true, provider, available: false, source: 'none', envKey: '' },
        });
        const checked = await chat.checkProvider(provider);
        if (checkSeqRef.current !== seq) return;
        if (!checked.ok) {
            setProviderCheck(null);
            setProviderCheckError(checked.error);
            return;
        }
        setProviderCheck({ state: 'ready', response: checked });
    }, [chat.checkProvider, chat.saveProviderConfig, cliPathDraft, provider]);

    const handlePickDirectory = React.useCallback(async () => {
        const picked = await pickDesktopPetDirectory();
        if (picked) {
            setCwd(picked);
            setScreenError(null);
        }
    }, []);

    const handlePickExecutable = React.useCallback(async () => {
        const picked = await pickDesktopProviderExecutable();
        if (picked) {
            setCliPathDraft(picked);
            setProviderCheckError(null);
        }
    }, []);

    const isActiveSessionBusy = activeSession?.status === 'running' || activeSession?.status === 'waiting_permission';
    const canSend = draft.trim().length > 0
        && !sending
        && !isActiveSessionBusy
        && (activeSession !== null || (provider !== null && cwd.trim().length > 0));

    const sendText = React.useCallback(async (text: string, options?: Readonly<{
        reuseSession?: LocalChatSessionV1 | null;
        clearComposerDraft?: boolean;
    }>) => {
        if (sending) return;
        const targetSession = options?.reuseSession === undefined ? activeSession : options.reuseSession;
        const trimmedCwd = cwd.trim();
        if (!targetSession) {
            if (!provider) {
                setScreenError(t('desktopLocalChat.requestFailed'));
                return;
            }
            if (!trimmedCwd) {
                setScreenError(t('desktopLocalChat.requestFailed'));
                return;
            }
        }
        setSending(true);
        setScreenError(null);
        try {
            let session = targetSession;
            if (!session) {
                const created = await chat.createSession({ provider: provider!, cwd: trimmedCwd });
                if (!created.ok) {
                    setScreenError(created.error);
                    return;
                }
                session = created.session;
                setSelectedSessionId(session.id);
            }
            const handoffPayload = targetSession && activeSession && targetSession.id === activeSession.id
                ? handoff.buildSendPayload()
                : {};
            const sent = await chat.sendMessage({
                sessionId: session.id,
                requestId: newRequestId(),
                text,
                ...handoffPayload,
            });
            if (!sent.ok) {
                setScreenError(sent.error);
                return;
            }
            if (options?.clearComposerDraft === true) clearDraft(draftKey);
            if (handoffPayload.targetProvider) handoff.clearPreview();
        } finally {
            setSending(false);
        }
    }, [activeSession, chat, cwd, draftKey, clearDraft, handoff, provider, sending]);

    const handleSend = React.useCallback(() => {
        const text = draft.trim();
        if (!text) return;
        if (activeSession) {
            if (activeSession.status === 'running' || activeSession.status === 'waiting_permission') return;
        } else if (!provider || !cwd.trim()) {
            setScreenError(t('desktopLocalChat.requestFailed'));
            return;
        }
        void sendText(draft, { clearComposerDraft: true });
    }, [activeSession, cwd, draft, provider, sendText]);

    const handleRetry = React.useCallback(async () => {
        setScreenError(null);
        if (activeSession) {
            const lastUser = [...activeSession.messages].reverse().find((message) => message.role === 'user');
            if (lastUser && !isActiveSessionBusy) {
                await sendText(lastUser.text);
                return;
            }
        } else if (provider) {
            await handleSelectProvider(provider);
            if (draft.trim()) await sendText(draft, { clearComposerDraft: true });
            return;
        }
        await chat.refresh();
    }, [activeSession, chat, draft, handleSelectProvider, isActiveSessionBusy, provider, sendText]);

    const handleCancel = React.useCallback(async () => {
        if (!activeSession || canceling) return;
        setCanceling(true);
        try {
            const result = await chat.cancel(activeSession.id);
            if (!result.ok) setScreenError(result.error);
        } finally {
            setCanceling(false);
        }
    }, [activeSession, canceling, chat]);

    const handlePermission = React.useCallback(async (permissionId: string, approved: boolean) => {
        if (!activeSession || permissionBusyId) return;
        setPermissionBusyId(permissionId);
        try {
            const result = await chat.respondPermission({
                sessionId: activeSession.id,
                permissionId,
                approved,
            });
            if (!result.ok) setScreenError(result.error);
        } finally {
            setPermissionBusyId(null);
        }
    }, [activeSession, chat, permissionBusyId]);

    const handleNewSession = React.useCallback(() => {
        setSelectedSessionId(null);
        setNarrowPane('detail');
        setScreenError(null);
        setProvider(null);
        setProviderCheck(null);
        setProviderCheckError(null);
    }, []);

    const handleDegradeToNewSession = React.useCallback(() => {
        const degradedCwd = activeSession?.cwd ?? '';
        const degradedProvider = handoff.targetProvider ?? activeSession?.provider ?? null;
        setSelectedSessionId(null);
        setNarrowPane('detail');
        setScreenError(null);
        clearDraft('new');
        setProviderCheck(null);
        setProviderCheckError(null);
        if (degradedCwd) setCwd(degradedCwd);
        if (degradedProvider) {
            void handleSelectProvider(degradedProvider);
        } else {
            setProvider(null);
        }
    }, [activeSession?.cwd, activeSession?.provider, clearDraft, handoff.targetProvider, handleSelectProvider]);

    const handleSelectSession = React.useCallback((sessionId: string) => {
        setSelectedSessionId(sessionId);
        setNarrowPane('detail');
        setScreenError(null);
    }, []);

    const errorText = activeSession ? sessionErrorText(activeSession) : null;
    const showSidebar = !narrow || narrowPane === 'list';
    const showMain = !narrow || narrowPane === 'detail';
    const headerLeftInset = Platform.OS === 'web' && windowChromePolicy.strategy === 'native-macos-traffic-lights'
        ? 88
        : Platform.OS === 'web' && windowChromePolicy.strategy === 'custom-controls'
            ? 112
            : 16;
    const headerRightInset = windowChromePolicy.strategy === 'native-macos-traffic-lights' ? headerLeftInset : 16;

    return (
        <View testID="desktop-local-workspace-home" style={styles.root}>
            <View
                testID="desktop-local-workspace-hero"
                style={[
                    styles.header,
                    {
                        paddingTop: Math.max(insets.top, 7),
                        paddingLeft: headerLeftInset,
                        paddingRight: headerRightInset,
                    },
                ]}
            >
                <View style={styles.headerLine}>
                    <Text testID="desktop-local-workspace-title" style={styles.title} numberOfLines={1}>
                        {t('desktopLocalWorkspace.title')}
                    </Text>
                    <View testID="desktop-local-workspace-status" style={styles.statusRow}>
                        <View style={styles.statusDot} />
                        <Text style={styles.statusText} numberOfLines={1}>{t('desktopLocalWorkspace.localOnlyStatus')}</Text>
                    </View>
                </View>
            </View>

            <View testID="desktop-local-workspace-body" style={[styles.body, { flexDirection: bodyDirection }]}>
                {showSidebar ? (
                    <DesktopLocalWorkspaceSidebar
                        styles={styles}
                        theme={theme}
                        width={sidebarWidth}
                        sessions={chat.sessions}
                        selectedSessionId={selectedSessionId}
                        narrow={narrow}
                        sending={sending}
                        sourceSummaryLabel={sourceSummaryLabel}
                        sourceUnreadCount={externalUnreadCount}
                        onNewSession={handleNewSession}
                        onSelectSession={handleSelectSession}
                        onPush={push}
                    />
                ) : null}

                {showMain ? (
                    <View testID="desktop-local-workspace-main" style={styles.main}>
                        {activeSession ? (
                            <DesktopLocalWorkspaceConversation
                                styles={styles}
                                session={activeSession}
                                errorText={errorText}
                                screenError={screenError}
                                isBusy={isActiveSessionBusy}
                                canceling={canceling}
                                permissionBusyId={permissionBusyId}
                                messagesScrollRef={messagesScrollRef}
                                onMessagesScroll={handleMessagesScroll}
                                onBackToSessions={narrow ? () => setNarrowPane('list') : undefined}
                                handoffToggle={(
                                    <Pressable
                                        testID="desktop-local-chat-handoff-toggle"
                                        accessibilityRole="button"
                                        disabled={isActiveSessionBusy}
                                        onPress={handoff.togglePanel}
                                        style={[styles.secondaryButton, isActiveSessionBusy ? styles.primaryButtonDisabled : undefined]}
                                    >
                                        <Text style={styles.secondaryButtonText}>{t('desktopLocalChat.handoffToggle')}</Text>
                                    </Pressable>
                                )}
                                handoffPanel={handoff.panelOpen ? (
                                    <DesktopLocalHandoffPanel
                                        styles={styles}
                                        session={activeSession}
                                        targetProvider={handoff.targetProvider}
                                        onSelectTarget={handoff.selectTargetProvider}
                                        notesDraft={handoff.notesDraft}
                                        notesDirty={handoff.notesDirty}
                                        onNotesFieldChange={handoff.setNotesField}
                                        onClearNotes={handoff.clearNotes}
                                        preview={handoff.preview}
                                        onPreview={() => { void handoff.requestPreview(); }}
                                        disabled={isActiveSessionBusy || sending}
                                    />
                                ) : null}
                                onCancel={() => { void handleCancel(); }}
                                onPermission={(permissionId, approved) => { void handlePermission(permissionId, approved); }}
                                onRetry={() => { void handleRetry(); }}
                                onDegradeToNewSession={handleDegradeToNewSession}
                            />
                        ) : (
                            <ScrollView
                                testID="desktop-local-chat-new-session-scroll"
                                style={styles.conversationScroll}
                                contentContainerStyle={styles.newSessionScrollContent}
                                keyboardShouldPersistTaps="handled"
                            >
                                <DesktopLocalWorkspaceNewSession
                                    styles={styles}
                                    cwd={cwd}
                                    onCwdChange={setCwd}
                                    provider={provider}
                                    providerCheck={providerCheck}
                                    providerCheckError={providerCheckError}
                                    cliPathDraft={cliPathDraft}
                                    onCliPathDraftChange={setCliPathDraft}
                                    onPickDirectory={() => { void handlePickDirectory(); }}
                                    onPickExecutable={() => { void handlePickExecutable(); }}
                                    onSelectProvider={(providerId) => { void handleSelectProvider(providerId); }}
                                    onSaveProviderConfig={() => { void handleSaveProviderConfig(); }}
                                    screenError={screenError}
                                    draft={draft}
                                    onRetry={() => { void handleRetry(); }}
                                    onBackToSessions={narrow ? () => setNarrowPane('list') : undefined}
                                />
                            </ScrollView>
                        )}

                        <DesktopLocalChatComposer
                            styles={styles}
                            draft={draft}
                            onDraftChange={setDraft}
                            onSend={handleSend}
                            sending={sending}
                            canSend={canSend}
                            inputDisabled={sending || isActiveSessionBusy}
                        />
                    </View>
                ) : null}
            </View>
        </View>
    );
}
