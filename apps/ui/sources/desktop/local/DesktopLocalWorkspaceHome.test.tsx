import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';

const routerPushMock = vi.hoisted(() => vi.fn());
const callExternalSourcesRpcMock = vi.hoisted(() => vi.fn());
const pickDirectoryMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const pickExecutableMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const localChatState = vi.hoisted(() => ({
    sessions: [] as any[],
    providerConfigs: { codex: {}, 'claude-code': {}, opencode: {} },
    status: 'ready' as const,
    error: null as string | null,
    refresh: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    createSession: vi.fn(async () => ({
        ok: true as const,
        session: {
            id: 'lchat_1',
            title: 'New local session',
            provider: 'codex' as const,
            cwd: '/synthetic/work',
            createdAtMs: 1,
            updatedAtMs: 1,
            status: 'idle' as const,
            unread: false,
            messages: [],
            pendingPermissions: [],
        },
    })),
    sendMessage: vi.fn(async () => ({ ok: true as const, accepted: true as const })),
    previewHandoff: vi.fn() as any,
    cancel: vi.fn(async () => ({ ok: true as const })),
    respondPermission: vi.fn(async () => ({ ok: true as const })),
    checkProvider: vi.fn(async () => ({
        ok: true as const,
        provider: 'codex' as const,
        available: true,
        source: 'system' as const,
        envKey: 'HAPPIER_CODEX_PATH',
    })),
    saveProviderConfig: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock('@/utils/platform/desktopLocalSourcePet', () => ({
    DESKTOP_LOCAL_SCOPE_MACHINE_ID: 'desktop-local',
    DESKTOP_LOCAL_SCOPE_SERVER_ID: 'desktop-local',
    isDesktopLocalSourcePetTarget: () => true,
    callDesktopLocalSourcePetRpc: vi.fn(),
}));

vi.mock('@/components/pets/external/externalSourcesRpc', () => ({
    callExternalSourcesRpc: (...args: unknown[]) => callExternalSourcesRpcMock(...args),
}));

vi.mock('./useDesktopLocalChat', () => ({
    useDesktopLocalChat: () => localChatState,
}));

vi.mock('@/components/settings/pets/pickDesktopPetDirectory', () => ({
    pickDesktopPetDirectory: () => pickDirectoryMock(),
}));

vi.mock('./pickDesktopProviderExecutable', () => ({
    pickDesktopProviderExecutable: () => pickExecutableMock(),
}));

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: (props: Record<string, unknown>) => React.createElement('MarkdownView', props, props.markdown as React.ReactNode),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: { push: routerPushMock },
    }).module;
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: () => null,
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown>) => React.createElement('Text', props, props.children as React.ReactNode),
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => (
            params ? `${key}:${Object.values(params).join('/')}` : key
        ),
    });
});

import { DesktopLocalWorkspaceHome, resolveDesktopLocalWorkspaceLayout } from './DesktopLocalWorkspaceHome';
import { formatLocalFolderName } from './desktopLocalChatPresentation';

function createSnapshot(overrides: Record<string, unknown> = {}) {
    return {
        ok: true as const,
        v: 1 as const,
        generatedAtMs: 1000,
        sources: [
            { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false },
            { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: false },
            { id: 'claude-cowork', name: 'Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: false },
            { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: false },
        ],
        sessions: [{
            id: 'codex\u0000synthetic-session',
            sourceId: 'codex',
            sourceName: 'Codex',
            sourceColor: '#68A879',
            sourceAdapter: 'codex',
            sessionId: 'synthetic-session',
            runId: 'run-1',
            sequence: 1,
            kind: 'started' as const,
            presentation: 'started' as const,
            updatedAtMs: 2000,
            title: 'Synthetic local session',
            unread: true,
            waiting: false,
        }],
        stoppedSessions: [],
        notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
        configurationIssues: [],
        settings: {
            staleAfterSeconds: 120,
            inboxes: {},
            profiles: {},
            launches: {},
        },
        aliases: {},
        sourceHealth: {},
        ...overrides,
    };
}

function createSession(overrides: Record<string, unknown> = {}) {
    return {
        id: 'lchat_1',
        title: 'Fix the local app',
        provider: 'codex' as const,
        cwd: '/synthetic/work',
        createdAtMs: 1,
        updatedAtMs: 2,
        status: 'idle' as const,
        unread: false,
        messages: [
            { id: 'm1', role: 'user' as const, text: 'Hello', createdAtMs: 1, state: 'complete' as const },
            { id: 'm2', role: 'assistant' as const, text: 'Hi there', createdAtMs: 2, state: 'complete' as const },
        ],
        pendingPermissions: [],
        ...overrides,
    };
}

describe('DesktopLocalWorkspaceHome', () => {
    afterEach(() => {
        standardCleanup();
        routerPushMock.mockReset();
        callExternalSourcesRpcMock.mockReset();
        pickDirectoryMock.mockReset();
        pickDirectoryMock.mockResolvedValue(null);
        pickExecutableMock.mockReset();
        pickExecutableMock.mockResolvedValue(null);
        for (const fn of Object.values(localChatState)) {
            if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();
        }
        localChatState.sessions = [];
        localChatState.providerConfigs = { codex: {}, 'claude-code': {}, opencode: {} };
        localChatState.status = 'ready';
        localChatState.error = null;
        localChatState.refresh = vi.fn(async () => undefined);
        localChatState.markRead = vi.fn(async () => undefined);
        localChatState.createSession = vi.fn(async () => ({
            ok: true as const,
            session: createSession({ title: 'New local session', messages: [] }),
        }));
        localChatState.sendMessage = vi.fn(async () => ({ ok: true as const, accepted: true as const }));
        localChatState.previewHandoff = vi.fn(async () => ({
            ok: true as const,
            currentProvider: 'codex' as const,
            targetProvider: 'claude-code' as const,
            requiresHandoff: true,
            sourceCutoffSeqInclusive: 2,
            nativeResume: { kind: 'fresh' as const },
            workspaceFacts: { v: 1 as const, status: 'not_git' as const },
            effectiveHandoffContext: null,
            previewText: 'Preview seed text',
            hasHistory: true,
            previewToken: 'pt_seed_1',
        })) as any;
        localChatState.cancel = vi.fn(async () => ({ ok: true as const }));
        localChatState.respondPermission = vi.fn(async () => ({ ok: true as const }));
        localChatState.checkProvider = vi.fn(async () => ({
            ok: true as const,
            provider: 'codex' as const,
            available: true,
            source: 'system' as const,
            envKey: 'HAPPIER_CODEX_PATH',
        }));
        localChatState.saveProviderConfig = vi.fn(async () => ({ ok: true as const }));
    });

    it('renders the compact local workspace with one-click pets, sources and settings without account flows', async () => {
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot());
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        expect(screen.findByTestId('desktop-local-workspace-home')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-title')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-status')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-new')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-empty')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-pets')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-sources')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-settings')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-reminders')).toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-backups')).toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-diagnostics')).toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-open-migration')).toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-session-codex-synthetic-session')).toBeNull();
        expect(callExternalSourcesRpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
            {},
            { machineId: 'desktop-local', serverId: 'desktop-local' },
        );

        await screen.pressByTestIdAsync('desktop-local-workspace-open-pets');
        expect(routerPushMock).toHaveBeenCalledWith('/settings/pets');
        await screen.pressByTestIdAsync('desktop-local-workspace-open-sources');
        expect(routerPushMock).toHaveBeenCalledWith('/settings/external-sources?section=sources');
        await screen.pressByTestIdAsync('desktop-local-workspace-open-settings');
        expect(routerPushMock).toHaveBeenCalledWith('/settings');
    });

    it('shows the clean-install virtual disabled presets as zero enabled external sources without crowding the session list', async () => {
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({
            sessions: [],
            stoppedSessions: [],
        }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        const sourcesAction = screen.findByTestId('desktop-local-workspace-open-sources');
        expect(sourcesAction).not.toBeNull();
        expect(String(sourcesAction?.props.accessibilityLabel)).toContain('0');
        expect(String(sourcesAction?.props.accessibilityLabel)).toContain('4');
        expect(screen.findByTestId('desktop-local-workspace-sources-summary')).toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-sessions-summary')).toBeNull();
    });

    it('lets the user choose an unavailable CLI executable in Finder before saving and checking it', async () => {
        localChatState.checkProvider = vi.fn()
            .mockResolvedValueOnce({
                ok: true as const,
                provider: 'claude-code' as const,
                available: false,
                source: 'none' as const,
                envKey: 'HAPPIER_CLAUDE_PATH',
            })
            .mockResolvedValueOnce({
                ok: true as const,
                provider: 'claude-code' as const,
                available: true,
                source: 'override' as const,
                envKey: 'HAPPIER_CLAUDE_PATH',
            });
        pickExecutableMock.mockResolvedValue('/synthetic/bin/claude');
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        await screen.pressByTestIdAsync('desktop-local-chat-provider-claude-code');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-provider-path-input')).not.toBeNull();
        await screen.pressByTestIdAsync('desktop-local-chat-provider-pick-executable');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-provider-path-input')?.props.value).toBe('/synthetic/bin/claude');
        expect(localChatState.createSession).not.toHaveBeenCalled();
        expect(localChatState.sendMessage).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('desktop-local-chat-provider-save');
        await flushHookEffects();
        expect(localChatState.saveProviderConfig).toHaveBeenCalledWith({
            provider: 'claude-code',
            cliPath: '/synthetic/bin/claude',
        });
        expect(localChatState.checkProvider).toHaveBeenCalledTimes(2);
    });

    it('creates a local session on first send with explicit folder and assistant selection', async () => {
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        pickDirectoryMock.mockResolvedValue('/synthetic/work');
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        expect(screen.findByTestId('desktop-local-chat-setup')).not.toBeNull();
        await screen.pressByTestIdAsync('desktop-local-chat-pick-dir');
        const cwdInput = screen.findByTestId('desktop-local-chat-cwd-input');
        expect(cwdInput?.props.value).toBe('/synthetic/work');

        await screen.pressByTestIdAsync('desktop-local-chat-provider-codex');
        await flushHookEffects();
        expect(localChatState.checkProvider).toHaveBeenCalledWith('codex');
        expect(screen.findByTestId('desktop-local-chat-network-warning')).not.toBeNull();

        const input = screen.findByTestId('desktop-local-chat-input');
        input?.props.onChangeText?.('Investigate the bug');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-send');
        await flushHookEffects();

        expect(localChatState.createSession).toHaveBeenCalledWith({ provider: 'codex', cwd: '/synthetic/work' });
        expect(localChatState.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'lchat_1',
            text: 'Investigate the bug',
            requestId: expect.stringMatching(/^req_/),
        }));
    });

    it('keeps composer drafts separate for each local session and the new-session draft', async () => {
        localChatState.sessions = [
            createSession({ id: 'lchat_a', title: 'Session A', messages: [] }),
            createSession({ id: 'lchat_b', title: 'Session B', messages: [] }),
        ];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('New session draft');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_a');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('');
        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('Draft A');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_b');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('');
        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('Draft B');
        await flushHookEffects();

        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_a');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('Draft A');
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_b');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('Draft B');
        await screen.pressByTestIdAsync('desktop-local-chat-new');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('New session draft');
    });

    it('edits handoff notes, previews with source provenance, and sends handoff fields with replace semantics', async () => {
        localChatState.sessions = [createSession({
            handoffContext: {
                v: 1,
                goals: [{ text: 'Old goal', source: 'user' }],
                decisions: [{ text: 'Old confirmed choice', source: 'user', confirmed: true }],
            },
        })];
        localChatState.previewHandoff = vi.fn(async () => ({
            ok: true as const,
            currentProvider: 'codex' as const,
            targetProvider: 'claude-code' as const,
            requiresHandoff: true,
            sourceCutoffSeqInclusive: 2,
            nativeResume: { kind: 'fresh' as const },
            workspaceFacts: { v: 1 as const, status: 'not_git' as const },
            effectiveHandoffContext: {
                v: 1 as const,
                goals: [{ text: 'Ship local handoff', source: 'user' as const }],
                decisions: [
                    { text: 'Keep one session', source: 'user' as const, confirmed: true },
                    { text: 'Maybe add a toggle', source: 'user' as const, confirmed: false },
                ],
            },
            previewText: 'Preview seed text',
            hasHistory: true,
            previewToken: 'pt_seed_1',
        })) as any;
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-handoff-toggle');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-handoff-panel')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-handoff-notes-goals')?.props.value).toBe('Old goal');

        await screen.pressByTestIdAsync('desktop-local-chat-handoff-target-claude-code');
        screen.findByTestId('desktop-local-chat-handoff-notes-goals')?.props.onChangeText?.('Ship local handoff');
        screen.findByTestId('desktop-local-chat-handoff-notes-decisions')?.props.onChangeText?.('Keep one session');
        screen.findByTestId('desktop-local-chat-handoff-notes-proposedDecisions')?.props.onChangeText?.('Maybe add a toggle');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-handoff-preview-button');
        await flushHookEffects();

        expect(localChatState.previewHandoff).toHaveBeenCalledWith({
            sessionId: 'lchat_1',
            targetProvider: 'claude-code',
            handoffContextMode: 'replace',
            handoffContext: {
                v: 1,
                goals: [{ text: 'Ship local handoff', source: 'user' }],
                decisions: [
                    { text: 'Keep one session', source: 'user', confirmed: true },
                    { text: 'Maybe add a toggle', source: 'user', confirmed: false },
                ],
            },
        });
        expect(screen.findByTestId('desktop-local-chat-handoff-preview')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-handoff-preview-text')?.props.children).toBe('Preview seed text');
        expect(screen.findByTestId('desktop-local-chat-handoff-preview-note-goals-0')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-handoff-preview-native')).not.toBeNull();

        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('Continue with Claude');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-send');
        await flushHookEffects();
        expect(localChatState.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'lchat_1',
            text: 'Continue with Claude',
            targetProvider: 'claude-code',
            handoffContextMode: 'replace',
            previewToken: 'pt_seed_1',
            handoffContext: expect.objectContaining({
                v: 1,
                goals: [{ text: 'Ship local handoff', source: 'user' }],
            }),
        }));
    });

    it('sends an explicit empty replace context when the user clears carried handoff notes', async () => {
        localChatState.sessions = [createSession({
            handoffContext: { v: 1, constraints: [{ text: 'Old constraint', source: 'user' }] },
        })];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-handoff-toggle');
        await screen.pressByTestIdAsync('desktop-local-chat-handoff-target-claude-code');
        await screen.pressByTestIdAsync('desktop-local-chat-handoff-notes-clear');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-handoff-notes-constraints')?.props.value).toBe('');
        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('Hand off without notes');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-send');
        await flushHookEffects();
        expect(localChatState.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
            targetProvider: 'claude-code',
            handoffContext: { v: 1 },
            handoffContextMode: 'replace',
        }));
    });

    it('renders a divider and offers explicit new-session degradation after a resume failure without starting a provider', async () => {
        localChatState.sessions = [createSession({
            provider: 'opencode',
            status: 'error',
            errorCode: 'resume_failed',
            error: 'Could not resume the previous native session: rollout missing',
            messages: [
                { id: 'm1', role: 'user', text: 'Hello', createdAtMs: 1, state: 'complete', seq: 1 },
                { id: 'd1', role: 'divider', text: 'Handoff: Codex → OpenCode', createdAtMs: 2, state: 'complete', seq: 2, transitionId: 'tr_1' },
                { id: 'm2', role: 'assistant', text: 'Hi', createdAtMs: 3, state: 'complete', seq: 3 },
            ],
        })];
        localChatState.checkProvider = vi.fn(async (provider: any) => ({
            ok: true as const,
            provider,
            available: true,
            source: 'system' as const,
            envKey: 'HAPPIER_OPENCODE_PATH',
        }));
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-divider-tr_1')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-new-session-degrade')).not.toBeNull();
        await screen.pressByTestIdAsync('desktop-local-chat-new-session-degrade');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-setup')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-cwd-input')?.props.value).toBe('/synthetic/work');
        expect(localChatState.checkProvider).toHaveBeenCalledWith('opencode');
        expect(localChatState.createSession).not.toHaveBeenCalled();
    });

    it('does not clear unread while the window is hidden or unfocused and confirms only the presented run round when visible and focused', async () => {
        const doc = new EventTarget() as EventTarget & {
            visibilityState: string;
            hasFocus: () => boolean;
        };
        doc.visibilityState = 'hidden';
        doc.hasFocus = () => false;
        const hostWindow = new EventTarget();
        vi.stubGlobal('document', doc);
        vi.stubGlobal('window', hostWindow);
        try {
            localChatState.sessions = [createSession({
                unread: false,
                runSeq: 1,
                lastRun: {
                    provider: 'codex',
                    nativeSessionId: 'codex-thread-1',
                    runId: 'codex-turn-1',
                    sequence: 1,
                    state: 'completed',
                    startedAtMs: 1,
                    updatedAtMs: 1,
                },
            })];
            callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
            const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
            await flushHookEffects();
            await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
            await flushHookEffects();
            expect(localChatState.markRead).not.toHaveBeenCalled();

            // A newer round finishes while the window stays hidden on `/`.
            localChatState.sessions = [createSession({
                unread: true,
                updatedAtMs: 5,
                runSeq: 2,
                lastRun: {
                    provider: 'codex',
                    nativeSessionId: 'codex-thread-1',
                    runId: 'codex-turn-2',
                    sequence: 2,
                    state: 'completed',
                    startedAtMs: 4,
                    updatedAtMs: 5,
                },
            })];
            await act(async () => {
                await screen.update(<DesktopLocalWorkspaceHome />);
                await flushHookEffects();
            });
            expect(localChatState.markRead).not.toHaveBeenCalled();

            // Visible but still unfocused: still not viewed.
            doc.visibilityState = 'visible';
            doc.hasFocus = () => false;
            await act(async () => {
                doc.dispatchEvent(new Event('visibilitychange'));
                await flushHookEffects();
            });
            expect(localChatState.markRead).not.toHaveBeenCalled();

            // Back in front and focused: confirm only the run round actually presented.
            doc.hasFocus = () => true;
            await act(async () => {
                hostWindow.dispatchEvent(new Event('focus'));
                await flushHookEffects();
            });
            expect(localChatState.markRead).toHaveBeenCalledTimes(1);
            expect(localChatState.markRead).toHaveBeenCalledWith('lchat_1', 2);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps a fixed narrow sidebar beside a wide conversation across default and wide widths', async () => {
        expect(resolveDesktopLocalWorkspaceLayout(600)).toEqual({
            narrow: true,
            bodyDirection: 'column',
            sidebarWidth: '100%',
        });
        expect(resolveDesktopLocalWorkspaceLayout(800)).toEqual({
            narrow: false,
            bodyDirection: 'row',
            sidebarWidth: 224,
        });
        expect(resolveDesktopLocalWorkspaceLayout(1440)).toEqual({
            narrow: false,
            bodyDirection: 'row',
            sidebarWidth: 224,
        });
        expect(formatLocalFolderName('/Users/someone/projects/long-workspace-name')).toBe('long-workspace-name');
        expect(formatLocalFolderName('C:\\Users\\someone\\project')).toBe('project');
        expect(formatLocalFolderName('/')).toBe('/');
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-workspace-body')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-sidebar')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-main')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-hero')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-title')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-workspace-status')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-provider-options')).not.toBeNull();
    });

    it('shows the folder name in the conversation header and reveals the full path on demand', async () => {
        localChatState.sessions = [createSession({ cwd: '/Users/someone/very/long/workspace-path/project-folder' })];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-folder-path-text')?.props.children).toBe('project-folder');
        await screen.pressByTestIdAsync('desktop-local-chat-folder-path-toggle');
        await flushHookEffects();
        expect(screen.findByTestId('desktop-local-chat-folder-path-text')?.props.children).toBe('/Users/someone/very/long/workspace-path/project-folder');
    });

    it('retries the last user message without clearing an unrelated composer draft', async () => {
        localChatState.sessions = [createSession({
            status: 'error',
            errorCode: 'provider_unavailable',
            error: 'Synthetic provider failure',
            messages: [
                { id: 'm1', role: 'user' as const, text: 'Old request', createdAtMs: 1, state: 'complete' as const },
                { id: 'm2', role: 'assistant' as const, text: '', createdAtMs: 2, state: 'error' as const },
            ],
        })];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('Unsent draft');
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-retry');
        await flushHookEffects();
        expect(localChatState.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'lchat_1',
            text: 'Old request',
        }));
        expect(screen.findByTestId('desktop-local-chat-input')?.props.value).toBe('Unsent draft');
    });

    it('ignores Enter while IME composition is active or Shift is held, and sends only on a plain Enter', async () => {
        localChatState.sessions = [createSession()];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        screen.findByTestId('desktop-local-chat-input')?.props.onChangeText?.('继续发送');
        await flushHookEffects();
        const input = screen.findByTestId('desktop-local-chat-input');
        const preventDefault = vi.fn();
        for (const nativeEvent of [
            { key: 'Enter', isComposing: true },
            { key: 'Enter', keyCode: 229 },
            { key: 'Enter', shiftKey: true },
        ]) {
            input?.props.onKeyPress?.({ nativeEvent, preventDefault });
        }
        await flushHookEffects();
        expect(localChatState.sendMessage).not.toHaveBeenCalled();
        expect(preventDefault).not.toHaveBeenCalled();

        input?.props.onKeyPress?.({ preventDefault, nativeEvent: { key: 'Enter', shiftKey: false, isComposing: false } });
        await flushHookEffects();
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(localChatState.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'lchat_1',
            text: '继续发送',
        }));
    });

    it('shows local history, native permission actions and stop only for the active local session', async () => {
        localChatState.sessions = [createSession({
            status: 'waiting_permission',
            unread: true,
            pendingPermissions: [{
                id: 'tool-1',
                toolName: 'Bash',
                summary: 'echo hello',
                createdAtMs: 3,
            }],
        })];
        callExternalSourcesRpcMock.mockResolvedValue(createSnapshot({ sessions: [], stoppedSessions: [] }));
        const screen = await renderScreen(<DesktopLocalWorkspaceHome />);
        await flushHookEffects();

        await screen.pressByTestIdAsync('desktop-local-chat-session-lchat_1');
        await flushHookEffects();
        expect(localChatState.markRead).toHaveBeenCalledWith('lchat_1', 1);
        expect(screen.findByTestId('desktop-local-chat-messages')).not.toBeNull();
        expect(screen.findByTestId('desktop-local-chat-permission-tool-1')).not.toBeNull();

        await screen.pressByTestIdAsync('desktop-local-chat-permission-tool-1-approve');
        expect(localChatState.respondPermission).toHaveBeenCalledWith({
            sessionId: 'lchat_1',
            permissionId: 'tool-1',
            approved: true,
        });
        await screen.pressByTestIdAsync('desktop-local-chat-cancel');
        expect(localChatState.cancel).toHaveBeenCalledWith('lchat_1');
    });
});
