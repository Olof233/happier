import * as React from 'react';
import { View, type LayoutChangeEvent, type ScrollView } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesBackupsResponseV1Schema,
    ExternalSourcesCheckSourceResponseV1Schema,
    ExternalSourcesConfigMutationResponseV1Schema,
    ExternalSourcesDiagnosticsResponseV1Schema,
    ExternalSourcesExportDiagnosticsResponseV1Schema,
    ExternalSourcesSnapshotResponseV1Schema,
    ExternalSourceSessionActionResponseV1Schema,
    ExternalSourceSessionJumpPrepareResponseV1Schema,
    ExternalSourceSessionOpenResponseV1Schema,
    type ExternalSourceConfigV1,
    type ExternalSourceSessionV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { Text, TextInput } from '@/components/ui/text/Text';
import { useDesktopLocalSourcePetAssociation } from '@/components/pets/external/desktopLocalSourcePetAssociation';
import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';
import { getPreferredLanguage, t } from '@/text';
import { getCachedIntlDateTimeFormat } from '@/utils/datetime/cachedIntlFormatters';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import {
    createExternalSourceSessionPin,
    isSameExternalSourceSessionIdentity,
} from '@/sync/domains/pets/externalSourceSessionPin';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import {
    confirmDesktopExternalSourceFocus,
    getPendingDesktopExternalSourceFocus,
    rejectDesktopExternalSourceFocus,
    usePendingDesktopExternalSourceFocus,
} from '@/desktop/externalSources/desktopExternalSourceFocus';
import {
    boundExternalSourceIdentity,
    filterExternalSourceHistory,
    mergeExternalSourceHistory,
    type ExternalSourceHistoryStatusFilter,
} from './externalSourcesHistory';

import { pickDesktopPetDirectory } from './pickDesktopPetDirectory';
import { pickDesktopProviderExecutable } from '@/desktop/local/pickDesktopProviderExecutable';
import { ExternalSourceAccessExportSection } from './externalSourcesExport/ExternalSourceAccessExportSection';
import { LegacyS0MigrationSection } from './legacyMigration/LegacyS0MigrationSection';
import { LegacyHookMigrationSection } from './legacyMigration/LegacyHookMigrationSection';

type Snapshot = Extract<ReturnType<typeof ExternalSourcesSnapshotResponseV1Schema.parse>, { ok: true }>;
type Backups = Extract<ReturnType<typeof ExternalSourcesBackupsResponseV1Schema.parse>, { ok: true }>;
type DiagnosticsReport = Extract<ReturnType<typeof ExternalSourcesDiagnosticsResponseV1Schema.parse>, { ok: true }>['report'];
type CheckReport = Extract<ReturnType<typeof ExternalSourcesCheckSourceResponseV1Schema.parse>, { ok: true }>['report'];

function resolveSessionTestId(session: ExternalSourceSessionV1): string {
    return toTestIdSafeValue(`${session.sourceId}-${session.sessionId}`);
}

function externalSessionFocusKey(session: Pick<ExternalSourceSessionV1, 'sourceId' | 'sessionId' | 'runId'>): string {
    return `${session.sourceId}\u0000${session.sessionId}\u0000${session.runId}`;
}

function createSourceId(): string {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (typeof cryptoApi?.randomUUID === 'function') {
        return `source-${cryptoApi.randomUUID().slice(0, 8)}`;
    }
    return `source-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function parseIntegerInput(value: string): number | null {
    if (!/^\d+$/.test(value.trim())) return null;
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

const inputStyle = { fontSize: 14, padding: 8 } as const;

function formatHistoryUpdatedAt(updatedAtMs: number): string {
    const date = new Date(updatedAtMs);
    if (!Number.isFinite(date.getTime())) return '';
    try {
        return getCachedIntlDateTimeFormat(getPreferredLanguage(), {
            dateStyle: 'short',
            timeStyle: 'short',
        }).format(date);
    } catch {
        return date.toISOString();
    }
}

function resolveHistoryStatusLabel(session: ExternalSourceSessionV1): string {
    switch (session.presentation) {
        case 'started':
            return t('settingsExternalSources.statusStarted');
        case 'resumed':
            return t('settingsExternalSources.statusResumed');
        case 'waiting':
            return t('settingsExternalSources.statusWaiting');
        case 'completed':
            return t('settingsExternalSources.statusCompleted');
        case 'failed':
            return t('settingsExternalSources.statusFailed');
        case 'cancelled':
            return t('settingsExternalSources.statusCancelled');
        case 'unconfirmed':
            return t('settingsExternalSources.statusUnconfirmed');
        case 'tracking-ended':
            return t('settingsExternalSources.statusManuallyEnded');
    }
}

type ExternalSourcesSection = 'sources' | 'notifications' | 'backups' | 'diagnostics' | 'legacy-migration';
const EXTERNAL_SOURCES_SECTIONS = new Set<ExternalSourcesSection>([
    'sources',
    'notifications',
    'backups',
    'diagnostics',
    'legacy-migration',
]);

function resolveExternalSourcesSection(value: string | string[] | undefined): ExternalSourcesSection | null {
    const raw = Array.isArray(value) ? value[0] : value;
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return EXTERNAL_SOURCES_SECTIONS.has(normalized as ExternalSourcesSection)
        ? normalized as ExternalSourcesSection
        : null;
}

type ScrollableDomNode = Readonly<{
    getBoundingClientRect?: () => { top: number; height: number };
    scrollTop?: number;
}>;

type SectionDomNode = Readonly<{
    getBoundingClientRect?: () => { top: number; height: number };
}>;

function resolveScrollableDomNode(ref: ScrollView | null): ScrollableDomNode | null {
    if (!ref) return null;
    const candidate = ref as unknown as {
        getScrollableNode?: () => unknown;
        getNode?: () => unknown;
        getBoundingClientRect?: () => { top: number; height: number };
        scrollTop?: number;
    };
    const unwrap = (value: unknown): ScrollableDomNode | null => {
        if (!value || typeof value !== 'object') return null;
        const node = value as { getBoundingClientRect?: () => { top: number; height: number }; scrollTop?: number };
        return typeof node.getBoundingClientRect === 'function' ? node : null;
    };
    if (typeof candidate.getScrollableNode === 'function') {
        const resolved = unwrap(candidate.getScrollableNode());
        if (resolved) return resolved;
    }
    if (typeof candidate.getNode === 'function') {
        const resolved = unwrap(candidate.getNode());
        if (resolved) return resolved;
    }
    return unwrap(candidate);
}

function resolveSectionDomNode(ref: View | null | undefined): SectionDomNode | null {
    if (!ref) return null;
    const candidate = ref as unknown as {
        getBoundingClientRect?: () => { top: number; height: number };
        getNode?: () => unknown;
    };
    if (typeof candidate.getBoundingClientRect === 'function') return candidate;
    if (typeof candidate.getNode === 'function') {
        const node = candidate.getNode();
        if (node && typeof node === 'object'
            && typeof (node as SectionDomNode).getBoundingClientRect === 'function') {
            return node as SectionDomNode;
        }
    }
    return null;
}

export function ExternalSourcesSettingsView(): React.ReactElement {
    const router = useRouter();
    const searchParams = useLocalSearchParams<{ section?: string | string[] }>();
    const requestedSection = resolveExternalSourcesSection(searchParams.section);
    const itemListRef = React.useRef<ScrollView>(null);
    const sectionOffsetsRef = React.useRef<Partial<Record<ExternalSourcesSection, number>>>({});
    const sectionRefs = React.useRef<Partial<Record<ExternalSourcesSection, View | null>>>({});
    const pendingScrollSectionRef = React.useRef<ExternalSourcesSection | null>(requestedSection);
    const viewStateRef = React.useRef<'loading' | 'ready' | 'unavailable'>('loading');
    const measureSectionOffset = React.useCallback((section: ExternalSourcesSection): number | null => {
        const pageNode = resolveScrollableDomNode(itemListRef.current);
        const sectionNode = resolveSectionDomNode(sectionRefs.current[section]);
        if (pageNode && sectionNode) {
            const sectionRect = sectionNode.getBoundingClientRect?.();
            const pageRect = pageNode.getBoundingClientRect?.();
            if (sectionRect && pageRect && sectionRect.height > 0 && pageRect.height > 0) {
                const scrollTop = typeof pageNode.scrollTop === 'number' ? pageNode.scrollTop : 0;
                return Math.max(0, scrollTop + sectionRect.top - pageRect.top);
            }
        }
        const offset = sectionOffsetsRef.current[section];
        return typeof offset === 'number' && Number.isFinite(offset) ? offset : null;
    }, []);
    const tryScrollToRequestedSection = React.useCallback(() => {
        const section = pendingScrollSectionRef.current;
        if (!section || viewStateRef.current !== 'ready') return;
        const offset = measureSectionOffset(section);
        if (offset === null) return;
        pendingScrollSectionRef.current = null;
        itemListRef.current?.scrollTo({
            y: Math.max(0, offset - 12),
            animated: true,
        });
    }, [measureSectionOffset]);
    const recordSectionOffset = React.useCallback((section: ExternalSourcesSection, event: LayoutChangeEvent) => {
        const y = event.nativeEvent.layout.y;
        if (Number.isFinite(y)) sectionOffsetsRef.current[section] = y;
        tryScrollToRequestedSection();
    }, [tryScrollToRequestedSection]);
    const cancelPendingSectionScroll = React.useCallback(() => {
        pendingScrollSectionRef.current = null;
    }, []);
    const sectionRefCallbacks = React.useMemo(() => ({
        'legacy-migration': (node: View | null) => {
            sectionRefs.current['legacy-migration'] = node;
        },
        sources: (node: View | null) => {
            sectionRefs.current.sources = node;
        },
        notifications: (node: View | null) => {
            sectionRefs.current.notifications = node;
        },
        diagnostics: (node: View | null) => {
            sectionRefs.current.diagnostics = node;
        },
        backups: (node: View | null) => {
            sectionRefs.current.backups = node;
        },
    }), []);
    const localDesktop = isDesktopLocalSourcePetTarget();
    const association = useDesktopLocalSourcePetAssociation();
    const machineId = DESKTOP_LOCAL_SCOPE_MACHINE_ID;
    const serverId = DESKTOP_LOCAL_SCOPE_SERVER_ID;
    const hasTarget = localDesktop;
    const scopeKey = localDesktop ? association.scopeKey : 'unavailable';

    const [dataScopeKey, setDataScopeKey] = React.useState(scopeKey);
    const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
    const [backups, setBackups] = React.useState<Backups | null>(null);
    const [diagnostics, setDiagnostics] = React.useState<DiagnosticsReport | null>(null);
    const [state, setState] = React.useState<'loading' | 'ready' | 'unavailable'>('loading');
    const [busy, setBusy] = React.useState(false);
    const [draft, setDraft] = React.useState<ExternalSourceConfigV1 | null>(null);
    const [selectedSourceId, setSelectedSourceId] = React.useState<string | null>(null);
    const [inboxDraft, setInboxDraft] = React.useState('');
    const [staleDraft, setStaleDraft] = React.useState('120');
    const [profileEntrypoint, setProfileEntrypoint] = React.useState<'desktop' | 'cli'>('desktop');
    const [cliPathDraft, setCliPathDraft] = React.useState('');
    const [aliasEditingId, setAliasEditingId] = React.useState<string | null>(null);
    const [aliasDraft, setAliasDraft] = React.useState('');
    const [launchAppPathDraft, setLaunchAppPathDraft] = React.useState('');
    const [pendingJump, setPendingJump] = React.useState<Readonly<{ sourceId: string; token: string }> | null>(null);
    const [checkReports, setCheckReports] = React.useState<Record<string, CheckReport>>({});
    const [pinnedExternalSession, setPinnedExternalSession] = useLocalSettingMutable('petsExternalSourcePinnedSession');
    const [desktopLocalNotificationsEnabled, setDesktopLocalNotificationsEnabled] = useLocalSettingMutable('desktopLocalNotificationsEnabled');
    const [reminderError, setReminderError] = React.useState(false);
    const [historySourceFilter, setHistorySourceFilter] = React.useState('all');
    const [historyStatusFilter, setHistoryStatusFilter] = React.useState<ExternalSourceHistoryStatusFilter>('all');
    const [diagnosticsExportToken, setDiagnosticsExportToken] = React.useState<string | null>(null);
    const [diagnosticsExportDirectoryDraft, setDiagnosticsExportDirectoryDraft] = React.useState('');
    const [diagnosticsExportFileName, setDiagnosticsExportFileName] = React.useState<string | null>(null);
    const [diagnosticsExportError, setDiagnosticsExportError] = React.useState<string | null>(null);
    const [focusedExternalSessionKey, setFocusedExternalSessionKey] = React.useState<string | null>(null);
    const [focusCandidate, setFocusCandidate] = React.useState<Readonly<{ requestId: number; sessionKey: string }> | null>(null);
    const handledFocusRequestRef = React.useRef<number | null>(null);
    const sessionRowRefs = React.useRef<Record<string, View | null>>({});
    const pendingExternalSourceFocus = usePendingDesktopExternalSourceFocus();
    const mountedRef = React.useRef(true);
    const activeScopeKeyRef = React.useRef(scopeKey);
    activeScopeKeyRef.current = scopeKey;
    const requestSeqRef = React.useRef(0);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const call = React.useCallback(async <T,>(method: string, payload: unknown): Promise<T | null> => {
        if (!localDesktop) return null;
        try {
            return await callExternalSourcesRpc<unknown>(method, payload, {
                machineId,
                serverId,
            }) as T;
        } catch {
            return null;
        }
    }, [localDesktop, machineId, serverId]);

    const applySnapshot = React.useCallback((next: Snapshot) => {
        setSnapshot(next);
        setSelectedSourceId((current) => {
            if (current && next.sources.some((source) => source.id === current)) return current;
            return next.sources[0]?.id ?? null;
        });
        setDraft((current) => {
            if (current) {
                const saved = next.sources.find((source) => source.id === current.id);
                if (saved) return current;
                if (!next.sources.some((source) => source.id === current.id) && current.name === 'New source' && current.adapter === 'custom') {
                    return current;
                }
            }
            const first = next.sources[0];
            return first ? { ...first } : null;
        });
    }, []);

    const load = React.useCallback(async () => {
        const requestScopeKey = scopeKey;
        const requestSeq = ++requestSeqRef.current;
        if (!hasTarget) {
            if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) {
                setDataScopeKey(requestScopeKey);
                setSnapshot(null);
                setBackups(null);
                setDiagnostics(null);
                setBusy(false);
                setState('unavailable');
            }
            return;
        }
        if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) {
            setDataScopeKey(requestScopeKey);
            setBusy(true);
        }
        const [snapshotRaw, backupsRaw] = await Promise.all([
            call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, {}),
            call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS, {}),
        ]);
        if (
            !mountedRef.current
            || activeScopeKeyRef.current !== requestScopeKey
            || requestSeqRef.current !== requestSeq
        ) return;
        const parsedSnapshot = ExternalSourcesSnapshotResponseV1Schema.safeParse(snapshotRaw);
        const parsedBackups = ExternalSourcesBackupsResponseV1Schema.safeParse(backupsRaw);
        setDataScopeKey(requestScopeKey);
        if (parsedSnapshot.success && parsedSnapshot.data.ok) {
            applySnapshot(parsedSnapshot.data);
            setState('ready');
        } else {
            setSnapshot(null);
            setState('unavailable');
        }
        if (parsedBackups.success && parsedBackups.data.ok) {
            setBackups(parsedBackups.data);
        } else {
            setBackups(null);
        }
        setBusy(false);
    }, [applySnapshot, call, hasTarget, scopeKey]);

    React.useEffect(() => {
        requestSeqRef.current += 1;
        setBusy(false);
        setSnapshot(null);
        setBackups(null);
        setDiagnostics(null);
        setDiagnosticsExportToken(null);
        setDiagnosticsExportDirectoryDraft('');
        setDiagnosticsExportFileName(null);
        setDiagnosticsExportError(null);
        setFocusedExternalSessionKey(null);
        setFocusCandidate(null);
        handledFocusRequestRef.current = null;
        setReminderError(false);
        setDraft(null);
        setSelectedSourceId(null);
        setAliasEditingId(null);
        setPendingJump(null);
        setCheckReports({});
        setHistorySourceFilter('all');
        setHistoryStatusFilter('all');
        setState(hasTarget ? 'loading' : 'unavailable');
        setDataScopeKey(scopeKey);
        void load();
    }, [hasTarget, load, scopeKey]);

    const activeSnapshot = dataScopeKey === scopeKey ? snapshot : null;
    const selectedSource = activeSnapshot?.sources.find((source) => source.id === selectedSourceId) ?? null;

    React.useEffect(() => {
        if (!selectedSourceId) {
            setInboxDraft('');
            setCliPathDraft('');
            setProfileEntrypoint('desktop');
            setLaunchAppPathDraft('');
            return;
        }
        setInboxDraft(activeSnapshot?.settings?.inboxes?.[selectedSourceId] ?? '');
        setCliPathDraft(activeSnapshot?.settings?.profiles?.[selectedSourceId]?.cliPath ?? '');
        setProfileEntrypoint(activeSnapshot?.settings?.profiles?.[selectedSourceId]?.entrypoint ?? 'desktop');
        setLaunchAppPathDraft(activeSnapshot?.settings?.launches?.[selectedSourceId]?.appPath ?? '');
        setPendingJump(null);
    }, [activeSnapshot?.settings, selectedSourceId]);

    React.useEffect(() => {
        if (activeSnapshot?.settings?.staleAfterSeconds !== undefined) {
            setStaleDraft(String(activeSnapshot.settings.staleAfterSeconds));
        }
    }, [activeSnapshot?.settings?.staleAfterSeconds]);

    const mutate = React.useCallback(async (method: string, payload: unknown): Promise<boolean> => {
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return false;
        setBusy(true);
        const raw = await call<unknown>(method, payload);
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return false;
        const parsed = ExternalSourcesConfigMutationResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            await load();
            return true;
        }
        setBusy(false);
        return false;
    }, [call, load, scopeKey]);

    const sessionAction = React.useCallback(async (method: string, session: ExternalSourceSessionV1) => {
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        const raw = await call<unknown>(method, {
            sourceId: session.sourceId,
            sessionId: session.sessionId,
            runId: session.runId,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourceSessionActionResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) await load();
        else setBusy(false);
    }, [call, load, scopeKey]);

    const openSession = React.useCallback(async (session: ExternalSourceSessionV1) => {
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, {
            sourceId: session.sourceId,
            sessionId: session.sessionId,
            runId: session.runId,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourceSessionOpenResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            // The sidecar acknowledges unread only after a successful OS launch.
            await load();
            return;
        }
        // Failures never optimistically clear unread or hide the history row.
        setBusy(false);
    }, [call, load, scopeKey]);

    const togglePinnedSession = React.useCallback((session: ExternalSourceSessionV1) => {
        if (isSameExternalSourceSessionIdentity(pinnedExternalSession, session)) {
            setPinnedExternalSession(null);
            return;
        }
        setPinnedExternalSession(createExternalSourceSessionPin(session));
    }, [pinnedExternalSession, setPinnedExternalSession]);

    const saveNotifications = React.useCallback(async (patch: Partial<{
        enabled: boolean;
        attention: boolean;
        terminal: boolean;
        showTitles: boolean;
    }>) => {
        if (!activeSnapshot || busy) return;
        if (patch.enabled !== undefined) {
            setReminderError(false);
            if (!patch.enabled) setDesktopLocalNotificationsEnabled(false);
        }
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
            notifications: { ...activeSnapshot.notifications, ...patch },
        });
        if (patch.enabled !== undefined) {
            if (!ok) {
                setDesktopLocalNotificationsEnabled(false);
                setReminderError(true);
            } else if (patch.enabled) {
                setDesktopLocalNotificationsEnabled(true);
            }
        }
    }, [activeSnapshot, busy, mutate, setDesktopLocalNotificationsEnabled]);

    const restoreBackup = React.useCallback(async (file: 'preferences' | 'sources', id: string) => {
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP, { file, id });
    }, [mutate]);

    const loadDiagnostics = React.useCallback(async () => {
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS, {});
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesDiagnosticsResponseV1Schema.safeParse(raw);
        setDataScopeKey(requestScopeKey);
        setDiagnostics(parsed.success && parsed.data.ok ? parsed.data.report : null);
        setDiagnosticsExportToken(parsed.success && parsed.data.ok ? parsed.data.exportToken ?? null : null);
        setDiagnosticsExportFileName(null);
        setDiagnosticsExportError(null);
        setBusy(false);
    }, [call, scopeKey]);

    const chooseDiagnosticsDirectory = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopPetDirectory();
            if (picked) setDiagnosticsExportDirectoryDraft(picked);
        } catch {
            // The absolute folder path can still be entered directly.
        }
    }, [busy]);

    const exportDiagnostics = React.useCallback(async () => {
        if (busy) return;
        const directory = diagnosticsExportDirectoryDraft.trim();
        if (!directory) {
            setDiagnosticsExportError(t('settingsExternalSources.diagnosticsExportErrorInvalid'));
            return;
        }
        if (!diagnosticsExportToken) {
            setDiagnosticsExportError(t('settingsExternalSources.diagnosticsExportExpired'));
            return;
        }
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        setDiagnosticsExportError(null);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS, {
            token: diagnosticsExportToken,
            directory,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesExportDiagnosticsResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            setDiagnosticsExportFileName(parsed.data.fileName);
            setDiagnosticsExportToken(null);
        } else {
            const errorCode = parsed.success && !parsed.data.ok ? parsed.data.errorCode : 'internal_error';
            if (errorCode === 'not_found' || errorCode === 'invalid_request') setDiagnosticsExportToken(null);
            setDiagnosticsExportError(
                errorCode === 'not_found'
                    ? t('settingsExternalSources.diagnosticsExportExpired')
                    : errorCode === 'output_unavailable'
                        ? t('settingsExternalSources.diagnosticsExportErrorOutput')
                        : errorCode === 'invalid_request'
                            ? t('settingsExternalSources.diagnosticsExportErrorInvalid')
                            : t('settingsExternalSources.exportErrorFailed'),
            );
        }
        setBusy(false);
    }, [busy, call, diagnosticsExportDirectoryDraft, diagnosticsExportToken, scopeKey]);

    const addSource = React.useCallback(() => {
        setSelectedSourceId(null);
        setAliasEditingId(null);
        setPendingJump(null);
        setDraft({
            id: createSourceId(),
            name: 'New source',
            color: '#689DC2',
            adapter: 'custom',
            enabled: true,
        });
    }, []);

    const saveSource = React.useCallback(async () => {
        if (!draft || !activeSnapshot || busy) return;
        const saving = { ...draft, name: draft.name.trim(), adapter: draft.adapter.trim(), color: draft.color.trim() };
        const exists = activeSnapshot.sources.some((source) => source.id === saving.id);
        const nextSources = exists
            ? activeSnapshot.sources.map((source) => source.id === saving.id ? saving : source)
            : [...activeSnapshot.sources, saving];
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, { sources: nextSources });
        if (ok) {
            setSelectedSourceId(saving.id);
            setDraft(saving);
        }
    }, [activeSnapshot, busy, draft, mutate]);

    const deleteSource = React.useCallback(async () => {
        if (!draft || !activeSnapshot || busy) return;
        const remaining = activeSnapshot.sources.filter((source) => source.id !== draft.id);
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, { sources: remaining });
        if (ok) {
            const first = remaining[0] ?? null;
            setSelectedSourceId(first?.id ?? null);
            setDraft(first ? { ...first } : null);
            setAliasEditingId(null);
            setPendingJump(null);
        }
    }, [activeSnapshot, busy, draft, mutate]);

    const toggleSourceEnabled = React.useCallback(async (source: ExternalSourceConfigV1, enabled: boolean) => {
        if (!activeSnapshot || busy) return;
        const nextSources = activeSnapshot.sources.map((candidate) => (
            candidate.id === source.id ? { ...candidate, enabled } : candidate
        ));
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, { sources: nextSources });
        if (ok) {
            setDraft((current) => current && current.id === source.id ? { ...current, enabled } : current);
        }
    }, [activeSnapshot, busy, mutate]);

    const sourceIdSafe = selectedSourceId ? toTestIdSafeValue(selectedSourceId) : '';
    const selectedLaunch = selectedSourceId ? activeSnapshot?.settings?.launches?.[selectedSourceId] : undefined;

    const saveInbox = React.useCallback(async () => {
        if (!draft || !selectedSourceId || busy) return;
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, {
            sourceId: selectedSourceId,
            directory: inboxDraft.trim() || null,
        });
    }, [busy, draft, inboxDraft, mutate, selectedSourceId]);

    const chooseInbox = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopPetDirectory();
            if (picked) setInboxDraft(picked);
        } catch {
            // Picker unavailable; typing the path remains possible.
        }
    }, [busy]);

    const chooseCliPath = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopProviderExecutable();
            if (picked) setCliPathDraft(picked);
        } catch {
            // Picker unavailable; typing the path remains possible.
        }
    }, [busy]);

    const chooseLaunchApplication = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopProviderExecutable();
            if (picked) setLaunchAppPathDraft(picked);
        } catch {
            // Picker unavailable; typing the path remains possible.
        }
    }, [busy]);

    const clearInbox = React.useCallback(async () => {
        if (!selectedSourceId || busy) return;
        setInboxDraft('');
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, {
            sourceId: selectedSourceId,
            directory: null,
        });
    }, [busy, mutate, selectedSourceId]);

    const saveStaleAfter = React.useCallback(async () => {
        if (busy) return;
        const seconds = parseIntegerInput(staleDraft);
        if (seconds === null) return;
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_STALE_AFTER, { seconds });
    }, [busy, mutate, staleDraft]);

    const saveProfile = React.useCallback(async () => {
        if (!selectedSourceId || busy) return;
        const cliPath = cliPathDraft.trim();
        const profile = profileEntrypoint === 'cli'
            ? { entrypoint: 'cli' as const, ...(cliPath ? { cliPath } : {}) }
            : {
                entrypoint: 'desktop' as const,
                ...(selectedSource?.adapter === 'opencode' && cliPath ? { cliPath } : {}),
            };
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_PROFILE, {
            sourceId: selectedSourceId,
            profile,
        });
    }, [busy, cliPathDraft, mutate, profileEntrypoint, selectedSource?.adapter, selectedSourceId]);

    const checkSource = React.useCallback(async () => {
        if (!selectedSourceId || busy) return;
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.CHECK_SOURCE, {
            sourceId: selectedSourceId,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesCheckSourceResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            const report = parsed.data.report;
            setCheckReports((current) => ({ ...current, [selectedSourceId]: report }));
        }
        setBusy(false);
        await load();
    }, [busy, call, load, scopeKey, selectedSourceId]);

    const saveAlias = React.useCallback(async (session: ExternalSourceSessionV1) => {
        if (!activeSnapshot || busy) return;
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS, {
            sourceId: session.sourceId,
            sessionId: session.sessionId,
            runId: session.runId,
            title: aliasDraft,
        });
        if (ok) setAliasEditingId(null);
    }, [activeSnapshot, aliasDraft, busy, mutate]);

    const saveLaunchApp = React.useCallback(async () => {
        if (!selectedSourceId || busy) return;
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.SET_LAUNCH_APP, {
            sourceId: selectedSourceId,
            appPath: launchAppPathDraft.trim(),
        });
    }, [busy, launchAppPathDraft, mutate, selectedSourceId]);

    const verifyLaunchApp = React.useCallback(async () => {
        if (!selectedSourceId || busy) return;
        await mutate(EXTERNAL_SOURCES_RPC_METHODS.VERIFY_LAUNCH_APP, {
            sourceId: selectedSourceId,
        });
    }, [busy, mutate, selectedSourceId]);

    const prepareSessionJump = React.useCallback(async (session: ExternalSourceSessionV1) => {
        const requestScopeKey = scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey || busy) return;
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.PREPARE_SESSION_JUMP, {
            sourceId: session.sourceId,
            sessionId: session.sessionId,
            runId: session.runId,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourceSessionJumpPrepareResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) {
            setPendingJump({ sourceId: session.sourceId, token: parsed.data.token });
        }
        setBusy(false);
    }, [busy, call, scopeKey]);

    const confirmSessionJump = React.useCallback(async () => {
        if (!pendingJump || busy) return;
        const ok = await mutate(EXTERNAL_SOURCES_RPC_METHODS.CONFIRM_SESSION_JUMP, {
            sourceId: pendingJump.sourceId,
            token: pendingJump.token,
        });
        if (ok) setPendingJump(null);
    }, [busy, mutate, pendingJump]);

    React.useEffect(() => {
        pendingScrollSectionRef.current = requestedSection;
        if (!requestedSection) return;
        tryScrollToRequestedSection();
    }, [requestedSection, tryScrollToRequestedSection]);

    const viewState = dataScopeKey === scopeKey ? state : (hasTarget ? 'loading' : 'unavailable');
    viewStateRef.current = viewState;
    React.useEffect(() => {
        if (viewState === 'ready') tryScrollToRequestedSection();
    }, [tryScrollToRequestedSection, viewState]);

    React.useEffect(() => {
        if (!pendingExternalSourceFocus || viewState !== 'ready' || !activeSnapshot) return;
        if (handledFocusRequestRef.current === pendingExternalSourceFocus.requestId) return;
        handledFocusRequestRef.current = pendingExternalSourceFocus.requestId;
        const target = pendingExternalSourceFocus.target;
        const currentHistory = mergeExternalSourceHistory({
            historySessions: activeSnapshot.historySessions,
            sessions: activeSnapshot.sessions,
            stoppedSessions: activeSnapshot.stoppedSessions,
        });
        const match = currentHistory.find((session) => (
            session.sourceId === target.sourceId
            && session.sessionId === target.sessionId
            && session.runId === target.runId
        ));
        if (!match) {
            setFocusCandidate(null);
            setFocusedExternalSessionKey(null);
            rejectDesktopExternalSourceFocus(pendingExternalSourceFocus.requestId);
            return;
        }
        setHistorySourceFilter('all');
        setHistoryStatusFilter('all');
        setFocusedExternalSessionKey(externalSessionFocusKey(match));
        setFocusCandidate({
            requestId: pendingExternalSourceFocus.requestId,
            sessionKey: externalSessionFocusKey(match),
        });
        // The exact-row scroll below owns positioning; cancel any generic section scroll.
        pendingScrollSectionRef.current = null;
    }, [activeSnapshot, pendingExternalSourceFocus, viewState]);

    React.useEffect(() => {
        if (!focusCandidate || viewState !== 'ready' || !activeSnapshot) return;
        if (historySourceFilter !== 'all' || historyStatusFilter !== 'all') return;
        const currentHistory = mergeExternalSourceHistory({
            historySessions: activeSnapshot.historySessions,
            sessions: activeSnapshot.sessions,
            stoppedSessions: activeSnapshot.stoppedSessions,
        });
        const session = currentHistory.find((candidate) => (
            externalSessionFocusKey(candidate) === focusCandidate.sessionKey
        ));
        if (!session) return;
        const pageNode = resolveScrollableDomNode(itemListRef.current);
        const rowNode = resolveSectionDomNode(sessionRowRefs.current[focusCandidate.sessionKey]);
        const pageRect = pageNode?.getBoundingClientRect?.();
        const rowRect = rowNode?.getBoundingClientRect?.();
        let scrolled = false;
        if (
            pageNode && pageRect && pageRect.height > 0
            && rowNode && rowRect && rowRect.height > 0
        ) {
            const scrollTop = typeof pageNode.scrollTop === 'number' ? pageNode.scrollTop : 0;
            const y = Math.max(0, scrollTop + rowRect.top - pageRect.top - 12);
            itemListRef.current?.scrollTo({ y, animated: false });
            scrolled = true;
        }
        const confirmPresented = () => {
            if (!confirmDesktopExternalSourceFocus(focusCandidate.requestId)) return;
            setFocusCandidate(null);
        };
        if (scrolled) {
            // Confirm only after the exact row was rendered and brought into the viewport.
            Promise.resolve().then(confirmPresented);
        } else {
            // Test renderers and environments without DOM geometry still expose the rendered row.
            confirmPresented();
        }
    }, [activeSnapshot, focusCandidate, historySourceFilter, historyStatusFilter, viewState]);

    React.useEffect(() => () => {
        const pending = getPendingDesktopExternalSourceFocus();
        if (pending) rejectDesktopExternalSourceFocus(pending.requestId);
    }, []);

    if (viewState === 'unavailable') {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                <ItemGroup>
                    <Item
                        testID="settings-external-sources-unavailable"
                        title={t('settingsExternalSources.title')}
                        subtitle={t('settingsExternalSources.unavailable')}
                        icon={<Icon name="warning" size={24} color="#D28B66" />}
                        mode="info"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    const activeBackups = dataScopeKey === scopeKey ? backups : null;
    const activeDiagnostics = dataScopeKey === scopeKey ? diagnostics : null;
    const activeCheckReport = selectedSourceId
        ? checkReports[selectedSourceId] ?? activeSnapshot?.sourceHealth?.[selectedSourceId] ?? null
        : null;
    const activeSessions = activeSnapshot?.sessions ?? [];
    const historySessions = mergeExternalSourceHistory({
        historySessions: activeSnapshot?.historySessions,
        sessions: activeSnapshot?.sessions,
        stoppedSessions: activeSnapshot?.stoppedSessions,
    });
    const configuredSourceById = new Map((activeSnapshot?.sources ?? []).map((source) => [source.id, source]));
    const historySourceTabIds: string[] = ['all'];
    for (const source of activeSnapshot?.sources ?? []) {
        if (!historySourceTabIds.includes(source.id)) historySourceTabIds.push(source.id);
    }
    for (const session of historySessions) {
        if (!historySourceTabIds.includes(session.sourceId)) historySourceTabIds.push(session.sourceId);
    }
    const historySourceTabs: readonly SegmentedTab<string>[] = historySourceTabIds.map((sourceId) => {
        if (sourceId === 'all') {
            return { id: 'all', label: t('settingsExternalSources.filterAllSources') };
        }
        const configured = configuredSourceById.get(sourceId);
        const historyMatch = historySessions.find((session) => session.sourceId === sourceId);
        return {
            id: sourceId,
            label: configured?.name ?? historyMatch?.sourceName ?? boundExternalSourceIdentity(sourceId, 24),
        };
    });
    const historyStatusTabs: readonly SegmentedTab<ExternalSourceHistoryStatusFilter>[] = [
        { id: 'all', label: t('settingsExternalSources.statusAll') },
        { id: 'running', label: t('settingsExternalSources.statusRunning') },
        { id: 'attention', label: t('settingsExternalSources.statusAttention') },
        { id: 'ended', label: t('settingsExternalSources.statusEnded') },
        { id: 'unread', label: t('settingsExternalSources.statusUnread') },
    ];
    const filteredHistorySessions = filterExternalSourceHistory(historySessions, {
        sourceId: historySourceFilter,
        status: historyStatusFilter,
    });
    const pinnedSessionAvailable = Boolean(pinnedExternalSession) && historySessions.some((session) => (
        isSameExternalSourceSessionIdentity(pinnedExternalSession, session)
    ));
    const backupItems = activeBackups;
    const sourceIssues = activeSnapshot?.configurationIssues ?? [];
    const selectedSourceExists = Boolean(selectedSource && draft && selectedSource.id === draft.id);

    const renderSession = (session: ExternalSourceSessionV1) => {
        const safe = resolveSessionTestId(session);
        const stopped = session.presentation === 'tracking-ended';
        const configuredSource = configuredSourceById.get(session.sourceId);
        const sourceStateSuffix = configuredSource
            ? (configuredSource.enabled ? '' : ` · ${t('settingsExternalSources.sourceDisabled')}`)
            : ` · ${t('settingsExternalSources.sourceRemoved')}`;
        const pinned = isSameExternalSourceSessionIdentity(pinnedExternalSession, session);
        const statusLabel = resolveHistoryStatusLabel(session);
        const sessionIdentity = t('settingsExternalSources.sessionIdentity', {
            sessionId: boundExternalSourceIdentity(session.sessionId),
            runId: boundExternalSourceIdentity(session.runId),
        });
        const subtitle = [
            `${statusLabel} · ${session.sourceName}${sourceStateSuffix}${pinned ? ` · ${t('settingsExternalSources.pinned')}` : ''} · ${formatHistoryUpdatedAt(session.updatedAtMs)}`,
            sessionIdentity,
        ].join('\n');
        return (
            <React.Fragment key={session.id}>
                <View
                    testID={`settings-external-sources-session-row-${safe}`}
                    ref={(node) => {
                        const key = externalSessionFocusKey(session);
                        if (node) sessionRowRefs.current[key] = node;
                        else delete sessionRowRefs.current[key];
                    }}
                >
                <Item
                    testID={`settings-external-sources-session-${safe}`}
                    title={session.title}
                    subtitle={subtitle}
                    subtitleTestID={`settings-external-sources-session-${safe}-subtitle`}
                    icon={<Icon name="folder" size={24} color={session.sourceColor} />}
                    rightElement={(
                        <ItemRowActions
                            title={session.title}
                            compactActionIds={stopped ? ['restore-tracking', 'pin-session'] : ['mark-read', 'stop-tracking', 'open', 'pin-session']}
                            actions={[
                                {
                                    id: 'alias',
                                    title: t('settingsExternalSources.setAlias'),
                                    icon: 'pencil' as const,
                                    inlineTestID: `settings-external-sources-alias-${safe}`,
                                    onPress: () => {
                                        setAliasEditingId(session.id);
                                        setAliasDraft(activeSnapshot?.aliases?.[session.id] ?? '');
                                    },
                                },
                                {
                                    id: 'pin-session',
                                    title: pinned
                                        ? t('settingsExternalSources.unpinSession')
                                        : t('settingsExternalSources.pinSession'),
                                    icon: 'link' as const,
                                    inlineTestID: `settings-external-sources-pin-${safe}`,
                                    onPress: () => togglePinnedSession(session),
                                },
                                {
                                    id: 'open',
                                    title: t('settingsExternalSources.openSession'),
                                    icon: 'folder-open' as const,
                                    inlineTestID: `settings-external-sources-open-${safe}`,
                                    onPress: () => void openSession(session),
                                },
                                ...(!stopped && session.unread ? [{
                                    id: 'mark-read',
                                    title: t('settingsExternalSources.markRead'),
                                    icon: 'check' as const,
                                    inlineTestID: `settings-external-sources-mark-read-${safe}`,
                                    onPress: () => void sessionAction(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, session),
                                }] : []),
                                ...(!stopped ? [{
                                    id: 'stop-tracking',
                                    title: t('settingsExternalSources.stopTracking'),
                                    icon: 'x' as const,
                                    inlineTestID: `settings-external-sources-stop-tracking-${safe}`,
                                    onPress: () => void sessionAction(EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END, session),
                                }] : [{
                                    id: 'restore-tracking',
                                    title: t('settingsExternalSources.restoreTracking'),
                                    icon: 'arrow-clockwise' as const,
                                    inlineTestID: `settings-external-sources-restore-tracking-${safe}`,
                                    onPress: () => void sessionAction(EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END, session),
                                }]),
                                ...(session.sourceAdapter === 'codex' ? [{
                                    id: 'test-jump',
                                    title: t('settingsExternalSources.testSessionJump'),
                                    icon: 'link' as const,
                                    inlineTestID: `settings-external-sources-test-jump-${safe}`,
                                    onPress: () => void prepareSessionJump(session),
                                }] : []),
                            ]}
                        />
                    )}
                    mode="info"
                    style={focusedExternalSessionKey === externalSessionFocusKey(session)
                        ? { backgroundColor: '#689DC22A' }
                        : undefined}
                />
                </View>
                {aliasEditingId === session.id ? (
                    <View testID={`settings-external-sources-alias-editor-${safe}`} style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.aliasLabel')}</Text>
                        <TextInput
                            testID={`settings-external-sources-alias-input-${safe}`}
                            value={aliasDraft}
                            onChangeText={setAliasDraft}
                            placeholder={t('settingsExternalSources.aliasPlaceholder')}
                            style={inputStyle}
                        />
                        <Item
                            testID={`settings-external-sources-alias-save-${safe}`}
                            title={t('settingsExternalSources.saveAlias')}
                            icon={<Icon name="check" size={20} color="#68A879" />}
                            onPress={() => void saveAlias(session)}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-alias-cancel-${safe}`}
                            title={t('common.cancel')}
                            icon={<Icon name="x" size={20} color="#8C9AAE" />}
                            onPress={() => setAliasEditingId(null)}
                        />
                    </View>
                ) : null}
            </React.Fragment>
        );
    };

    return (
        <ItemList
            ref={itemListRef}
            style={{ paddingTop: 0 }}
            testID="settings-external-sources-screen"
            onLayout={tryScrollToRequestedSection}
            onContentSizeChange={tryScrollToRequestedSection}
            onScrollBeginDrag={cancelPendingSectionScroll}
            onWheel={cancelPendingSectionScroll}
        >
            <ItemGroup>
                <Item
                    testID="settings-external-sources-refresh"
                    title={t('settingsExternalSources.refresh')}
                    subtitle={t('settingsExternalSources.title')}
                    icon={<Icon name="arrow-clockwise" size={24} color="#689DC2" />}
                    loading={busy && viewState === 'loading'}
                    onPress={() => void load()}
                />
            </ItemGroup>

            {sourceIssues.length > 0 ? (
                <ItemGroup title={t('settingsExternalSources.configurationIssuesTitle')}>
                    {sourceIssues.map((issue, index) => (
                        <Item
                            key={`${issue.file}-${issue.code}-${index}`}
                            testID={`settings-external-sources-config-issue-${index}`}
                            title={`${issue.file}: ${issue.code}`}
                            subtitle={t('settingsExternalSources.configurationIssueReadOnly')}
                            icon={<Icon name="warning" size={24} color="#D28B66" />}
                            mode="info"
                        />
                    ))}
                </ItemGroup>
            ) : null}

            <View
                ref={sectionRefCallbacks['legacy-migration']}
                testID="settings-external-sources-section-legacy-migration"
                onLayout={(event) => recordSectionOffset('legacy-migration', event)}
            >
                <LegacyS0MigrationSection
                    machineId={machineId}
                    serverId={serverId}
                    scopeKey={scopeKey}
                    onChanged={load}
                />
            </View>

            <View
                ref={sectionRefCallbacks['sources']}
                testID="settings-external-sources-section-sources"
                onLayout={(event) => recordSectionOffset('sources', event)}
            >
            <ItemGroup title={t('settingsExternalSources.sourcesTitle')}>
                {(activeSnapshot?.sources ?? []).map((source) => {
                    const safe = toTestIdSafeValue(source.id);
                    return (
                        <Item
                            key={source.id}
                            testID={`settings-external-sources-source-${safe}`}
                            title={source.name}
                            subtitle={`${source.adapter}${source.enabled ? '' : ` · ${t('settingsExternalSources.disabled')}`}`}
                            icon={<Icon name="circle" size={20} color={source.color} />}
                            onPress={() => {
                                setSelectedSourceId(source.id);
                                setDraft({ ...source });
                                setAliasEditingId(null);
                                setPendingJump(null);
                            }}
                            rightElement={(
                                <Switch
                                    testID={`settings-external-sources-source-enabled-${safe}`}
                                    value={source.enabled}
                                    disabled={busy}
                                    onValueChange={(value) => void toggleSourceEnabled(source, value)}
                                />
                            )}
                        />
                    );
                })}
                <Item
                    testID="settings-external-sources-add"
                    title={t('settingsExternalSources.addSource')}
                    subtitle={t('settingsExternalSources.addSourceSubtitle')}
                    icon={<Icon name="plus" size={24} color="#689DC2" />}
                    onPress={addSource}
                />
            </ItemGroup>
            </View>

            {draft ? (
                <ItemGroup title={selectedSourceExists ? t('settingsExternalSources.editSourceTitle') : t('settingsExternalSources.newSourceTitle')}>
                    <View style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.sourceIdLabel')}</Text>
                        <TextInput
                            testID="settings-external-sources-editor-id"
                            value={draft.id}
                            editable={!selectedSourceExists}
                            onChangeText={(text) => setDraft({ ...draft, id: text })}
                            style={inputStyle}
                        />
                        <Text>{t('settingsExternalSources.sourceNameLabel')}</Text>
                        <TextInput
                            testID="settings-external-sources-editor-name"
                            value={draft.name}
                            onChangeText={(text) => setDraft({ ...draft, name: text })}
                            style={inputStyle}
                        />
                        <Text>{t('settingsExternalSources.sourceColorLabel')}</Text>
                        <TextInput
                            testID="settings-external-sources-editor-color"
                            value={draft.color}
                            onChangeText={(text) => setDraft({ ...draft, color: text })}
                            style={inputStyle}
                        />
                        <Text>{t('settingsExternalSources.sourceAdapterLabel')}</Text>
                        <TextInput
                            testID="settings-external-sources-editor-adapter"
                            value={draft.adapter}
                            onChangeText={(text) => setDraft({ ...draft, adapter: text })}
                            style={inputStyle}
                        />
                    </View>
                    <Item
                        testID="settings-external-sources-editor-enabled"
                        title={t('settingsExternalSources.sourceEnabledLabel')}
                        icon={<Icon name="circle" size={20} color={draft.color} />}
                        rightElement={(
                            <Switch
                                testID="settings-external-sources-editor-enabled-switch"
                                value={draft.enabled}
                                disabled={busy}
                                onValueChange={(value) => setDraft({ ...draft, enabled: value })}
                            />
                        )}
                        showChevron={false}
                    />
                    <Item
                        testID="settings-external-sources-editor-save"
                        title={t('settingsExternalSources.saveSource')}
                        icon={<Icon name="check" size={24} color="#68A879" />}
                        onPress={() => void saveSource()}
                        disabled={busy}
                    />
                    {selectedSourceExists ? (
                        <Item
                            testID="settings-external-sources-editor-delete"
                            title={t('settingsExternalSources.removeSource')}
                            icon={<Icon name="trash" size={24} color="#D28B66" />}
                            onPress={() => void deleteSource()}
                            disabled={busy}
                        />
                    ) : null}
                </ItemGroup>
            ) : null}

            {selectedSourceExists && selectedSourceId ? (
                <ItemGroup title={t('settingsExternalSources.sourceConfigurationTitle')}>
                    <View style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.inboxLabel')}</Text>
                        <TextInput
                            testID={`settings-external-sources-inbox-input-${sourceIdSafe}`}
                            value={inboxDraft}
                            onChangeText={setInboxDraft}
                            placeholder={t('settingsExternalSources.inboxPlaceholder')}
                            style={inputStyle}
                        />
                        <Item
                            testID={`settings-external-sources-inbox-save-${sourceIdSafe}`}
                            title={t('settingsExternalSources.saveInbox')}
                            icon={<Icon name="folder" size={20} color="#689DC2" />}
                            onPress={() => void saveInbox()}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-inbox-choose-${sourceIdSafe}`}
                            title={t('settingsExternalSources.chooseInbox')}
                            icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                            onPress={() => void chooseInbox()}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-inbox-clear-${sourceIdSafe}`}
                            title={t('settingsExternalSources.clearInbox')}
                            icon={<Icon name="x" size={20} color="#8C9AAE" />}
                            onPress={() => void clearInbox()}
                            disabled={busy}
                        />
                    </View>

                    <View style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.healthTitle')}</Text>
                        <Item
                            testID={`settings-external-sources-profile-desktop-${sourceIdSafe}`}
                            title={t('settingsExternalSources.entrypointDesktop')}
                            subtitle={profileEntrypoint === 'desktop' ? t('settingsExternalSources.selected') : undefined}
                            icon={<Icon name="circle" size={18} color={profileEntrypoint === 'desktop' ? '#68A879' : '#8C9AAE'} />}
                            onPress={() => setProfileEntrypoint('desktop')}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-profile-cli-${sourceIdSafe}`}
                            title={t('settingsExternalSources.entrypointCli')}
                            subtitle={profileEntrypoint === 'cli' ? t('settingsExternalSources.selected') : undefined}
                            icon={<Icon name="circle" size={18} color={profileEntrypoint === 'cli' ? '#68A879' : '#8C9AAE'} />}
                            onPress={() => setProfileEntrypoint('cli')}
                            disabled={busy}
                        />
                        {profileEntrypoint === 'cli' || selectedSource?.adapter === 'opencode' ? (
                            <>
                                <Text>{t('settingsExternalSources.cliPathLabel')}</Text>
                                <TextInput
                                    testID={`settings-external-sources-profile-cli-path-${sourceIdSafe}`}
                                    value={cliPathDraft}
                                    onChangeText={setCliPathDraft}
                                    placeholder={t('settingsExternalSources.cliPathPlaceholder')}
                                    style={inputStyle}
                                />
                                <Item
                                    testID={`settings-external-sources-profile-cli-path-choose-${sourceIdSafe}`}
                                    title={t('settingsExternalSources.chooseCliExecutable')}
                                    icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                                    onPress={() => void chooseCliPath()}
                                    disabled={busy}
                                />
                            </>
                        ) : null}
                        <Item
                            testID={`settings-external-sources-profile-save-${sourceIdSafe}`}
                            title={t('settingsExternalSources.saveProfile')}
                            icon={<Icon name="check" size={20} color="#68A879" />}
                            onPress={() => void saveProfile()}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-check-source-${sourceIdSafe}`}
                            title={t('settingsExternalSources.checkSource')}
                            icon={<Icon name="shield-check" size={20} color="#68A879" />}
                            onPress={() => void checkSource()}
                            disabled={busy}
                        />
                        {activeCheckReport ? (
                            <View testID={`settings-external-sources-check-result-${sourceIdSafe}`}>
                                <Text selectable style={{ fontSize: 12 }}>
                                    {JSON.stringify(activeCheckReport, null, 2)}
                                </Text>
                            </View>
                        ) : null}
                    </View>

                    <View style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.staleAfterLabel')}</Text>
                        <TextInput
                            testID="settings-external-sources-stale-input"
                            value={staleDraft}
                            onChangeText={setStaleDraft}
                            keyboardType="numeric"
                            style={inputStyle}
                        />
                        <Item
                            testID="settings-external-sources-stale-save"
                            title={t('settingsExternalSources.saveStaleAfter')}
                            icon={<Icon name="check" size={20} color="#68A879" />}
                            onPress={() => void saveStaleAfter()}
                            disabled={busy}
                        />
                    </View>

                    <View style={{ padding: 12, gap: 8 }}>
                        <Text>{t('settingsExternalSources.launchTitle')}</Text>
                        <Text>
                            {selectedLaunch?.verified
                                ? t('settingsExternalSources.launchVerified')
                                : t('settingsExternalSources.launchUnverified')}
                        </Text>
                        <TextInput
                            testID={`settings-external-sources-launch-app-path-${sourceIdSafe}`}
                            value={launchAppPathDraft}
                            onChangeText={setLaunchAppPathDraft}
                            placeholder={t('settingsExternalSources.launchAppPathPlaceholder')}
                            style={inputStyle}
                        />
                        <Item
                            testID={`settings-external-sources-launch-choose-app-${sourceIdSafe}`}
                            title={t('settingsExternalSources.chooseApplication')}
                            icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                            onPress={() => void chooseLaunchApplication()}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-launch-save-app-${sourceIdSafe}`}
                            title={t('settingsExternalSources.saveLaunchApp')}
                            icon={<Icon name="folder" size={20} color="#689DC2" />}
                            onPress={() => void saveLaunchApp()}
                            disabled={busy}
                        />
                        <Item
                            testID={`settings-external-sources-launch-verify-app-${sourceIdSafe}`}
                            title={t('settingsExternalSources.verifyLaunchApp')}
                            icon={<Icon name="shield-check" size={20} color="#68A879" />}
                            onPress={() => void verifyLaunchApp()}
                            disabled={busy}
                        />
                        {selectedLaunch?.verified && selectedSource?.adapter === 'codex' && activeSessions.length > 0
                            ? <Text>{t('settingsExternalSources.sessionJumpHint')}</Text>
                            : null}
                        {pendingJump?.sourceId === selectedSourceId ? (
                            <>
                                <Item
                                    testID={`settings-external-sources-confirm-jump-${sourceIdSafe}`}
                                    title={t('settingsExternalSources.confirmSessionJump')}
                                    icon={<Icon name="check-circle" size={20} color="#68A879" />}
                                    onPress={() => void confirmSessionJump()}
                                    disabled={busy}
                                />
                                <Item
                                    testID={`settings-external-sources-cancel-jump-${sourceIdSafe}`}
                                    title={t('common.cancel')}
                                    icon={<Icon name="x" size={20} color="#8C9AAE" />}
                                    onPress={() => setPendingJump(null)}
                                />
                            </>
                        ) : null}
                    </View>
                </ItemGroup>
            ) : null}

            {selectedSourceExists && selectedSource ? (
                <ItemGroup title={t('settingsExternalSources.accessExportTitle')}>
                    <ExternalSourceAccessExportSection
                        sourceId={selectedSource.id}
                        sourceAdapter={selectedSource.adapter}
                        sourceEnabled={selectedSource.enabled}
                        machineId={machineId}
                        serverId={serverId}
                        scopeKey={scopeKey}
                    />
                </ItemGroup>
            ) : null}

            {selectedSourceExists && selectedSource ? (
                <LegacyHookMigrationSection
                    sourceId={selectedSource.id}
                    sourceAdapter={selectedSource.adapter}
                    machineId={machineId}
                    serverId={serverId}
                    scopeKey={scopeKey}
                />
            ) : null}

            <ItemGroup title={t('settingsExternalSources.sessionsTitle')}>
                <View testID="settings-external-sources-history-filters" style={{ paddingHorizontal: 12, paddingTop: 8, gap: 8 }}>
                    <Text>{t('settingsExternalSources.historySourceFilterLabel')}</Text>
                    <SegmentedTabBar
                        tabs={historySourceTabs}
                        activeTabId={historySourceFilter}
                        onSelectTab={setHistorySourceFilter}
                        testIDPrefix="settings-external-sources-source-filter"
                        compact
                    />
                    <Text>{t('settingsExternalSources.historyStatusFilterLabel')}</Text>
                    <SegmentedTabBar
                        tabs={historyStatusTabs}
                        activeTabId={historyStatusFilter}
                        onSelectTab={setHistoryStatusFilter}
                        testIDPrefix="settings-external-sources-status-filter"
                        compact
                    />
                </View>
                <Item
                    testID="settings-external-sources-history-archived-note"
                    title={t('settingsExternalSources.historyArchivedExcluded')}
                    icon={<Icon name="archive" size={20} color="#8C9AAE" />}
                    mode="info"
                />
                {pinnedExternalSession && !pinnedSessionAvailable ? (
                    <>
                        <Item
                            testID="settings-external-sources-pin-unavailable"
                            title={t('settingsExternalSources.pinnedSessionUnavailable')}
                            icon={<Icon name="warning" size={20} color="#D28B66" />}
                            mode="info"
                        />
                        <Item
                            testID="settings-external-sources-clear-stale-pin"
                            title={t('settingsExternalSources.clearStalePin')}
                            icon={<Icon name="x" size={20} color="#8C9AAE" />}
                            onPress={() => setPinnedExternalSession(null)}
                        />
                    </>
                ) : null}
                {filteredHistorySessions.length === 0 ? (
                    <Item
                        testID="settings-external-sources-sessions-empty"
                        title={historySessions.length === 0
                            ? t('settingsExternalSources.noHistorySessions')
                            : t('settingsExternalSources.noHistoryMatches')}
                        icon={<Icon name="tray" size={24} color="#8C9AAE" />}
                        mode="info"
                    />
                ) : filteredHistorySessions.map(renderSession)}
            </ItemGroup>

            <View
                ref={sectionRefCallbacks['notifications']}
                testID="settings-external-sources-section-notifications"
                onLayout={(event) => recordSectionOffset('notifications', event)}
            >
                <ItemGroup title={t('settingsExternalSources.notificationsTitle')}>
                    <Item
                        testID="settings-external-sources-notifications-enabled"
                        title={t('settings.notifications')}
                        subtitle={activeSnapshot?.notifications.enabled
                            ? t('settingsExternalSources.notificationsEnabledSubtitle')
                            : t('settingsExternalSources.notificationsDisabledSubtitle')}
                        icon={<Icon name="bell" size={24} color="#D28B66" />}
                        rightElement={(
                            <Switch
                                testID="settings-external-sources-notifications-switch"
                                value={activeSnapshot?.notifications.enabled === true && desktopLocalNotificationsEnabled === true}
                                disabled={!activeSnapshot || busy}
                                onValueChange={(value) => void saveNotifications({ enabled: value })}
                            />
                        )}
                        showChevron={false}
                    />
                    <Item
                        testID="settings-external-sources-notifications-system-permission"
                        title={t('settingsNotifications.desktop.permission.title')}
                        subtitle={t('settingsExternalSources.notificationsSystemPermissionSubtitle')}
                        icon={<Icon name="desktop" size={24} color="#9A84BC" />}
                        onPress={() => router.push('/settings/notifications' as never)}
                    />
                    <Item
                        testID="settings-external-sources-notifications-attention"
                        title={t('settingsExternalSources.notificationsAttentionTitle')}
                        subtitle={t('settingsExternalSources.notificationsAttentionSubtitle')}
                        icon={<Icon name="clock" size={24} color="#D28B66" />}
                        rightElement={(
                            <Switch
                                testID="settings-external-sources-notifications-attention-switch"
                                value={activeSnapshot?.notifications.attention === true}
                                disabled={!activeSnapshot?.notifications.enabled || busy}
                                onValueChange={(value) => void saveNotifications({ attention: value })}
                            />
                        )}
                        showChevron={false}
                    />
                    <Item
                        testID="settings-external-sources-notifications-terminal"
                        title={t('settingsExternalSources.notificationsTerminalTitle')}
                        subtitle={t('settingsExternalSources.notificationsTerminalSubtitle')}
                        icon={<Icon name="check-circle" size={24} color="#68A879" />}
                        rightElement={(
                            <Switch
                                testID="settings-external-sources-notifications-terminal-switch"
                                value={activeSnapshot?.notifications.terminal === true}
                                disabled={!activeSnapshot?.notifications.enabled || busy}
                                onValueChange={(value) => void saveNotifications({ terminal: value })}
                            />
                        )}
                        showChevron={false}
                    />
                    <Item
                        testID="settings-external-sources-notifications-show-titles"
                        title={t('settingsExternalSources.notificationsShowTitlesTitle')}
                        subtitle={t('settingsExternalSources.notificationsShowTitlesSubtitle')}
                        icon={<Icon name="list" size={24} color="#689DC2" />}
                        rightElement={(
                            <Switch
                                testID="settings-external-sources-notifications-show-titles-switch"
                                value={activeSnapshot?.notifications.showTitles === true}
                                disabled={!activeSnapshot?.notifications.enabled || busy}
                                onValueChange={(value) => void saveNotifications({ showTitles: value })}
                            />
                        )}
                        showChevron={false}
                    />
                    {reminderError ? (
                        <Item
                            testID="settings-external-sources-notifications-save-error"
                            title={t('settingsExternalSources.unavailable')}
                            icon={<Icon name="warning" size={24} color="#D28B66" />}
                            mode="info"
                        />
                    ) : null}
                </ItemGroup>
            </View>

            <View
                ref={sectionRefCallbacks['diagnostics']}
                testID="settings-external-sources-section-diagnostics"
                onLayout={(event) => recordSectionOffset('diagnostics', event)}
            >
                <ItemGroup title={t('settingsExternalSources.diagnosticsTitle')}>
                    <Item
                        testID="settings-external-sources-diagnostics-load"
                        title={t('settingsExternalSources.diagnosticsPreviewTitle')}
                        subtitle={t('settingsExternalSources.diagnosticsSubtitle')}
                        icon={<Icon name="shield" size={24} color="#68A879" />}
                        onPress={() => void loadDiagnostics()}
                    />
                    {activeDiagnostics ? (
                        <View testID="settings-external-sources-diagnostics-preview">
                            <Text selectable style={{ fontSize: 12, padding: 12 }}>
                                {JSON.stringify(activeDiagnostics, null, 2)}
                            </Text>
                            <View testID="settings-external-sources-diagnostics-export" style={{ padding: 12, gap: 8 }}>
                                <Text>{t('settingsExternalSources.diagnosticsExportDirectoryLabel')}</Text>
                                <TextInput
                                    testID="settings-external-sources-diagnostics-export-dir"
                                    value={diagnosticsExportDirectoryDraft}
                                    onChangeText={setDiagnosticsExportDirectoryDraft}
                                    placeholder={t('settingsExternalSources.diagnosticsExportDirectoryPlaceholder')}
                                    style={inputStyle}
                                />
                                <Item
                                    testID="settings-external-sources-diagnostics-choose-dir"
                                    title={t('settingsExternalSources.diagnosticsExportChooseDirectory')}
                                    icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                                    onPress={() => void chooseDiagnosticsDirectory()}
                                    disabled={busy}
                                />
                                <Item
                                    testID="settings-external-sources-diagnostics-save"
                                    title={t('settingsExternalSources.diagnosticsExportSaveAction')}
                                    icon={<Icon name="download" size={20} color="#68A879" />}
                                    onPress={() => void exportDiagnostics()}
                                    disabled={busy || !diagnosticsExportToken}
                                />
                                {diagnosticsExportError ? (
                                    <Text testID="settings-external-sources-diagnostics-export-error">
                                        {diagnosticsExportError}
                                    </Text>
                                ) : null}
                                {diagnosticsExportFileName ? (
                                    <Text testID="settings-external-sources-diagnostics-export-saved">
                                        {t('settingsExternalSources.diagnosticsExportSaved', { fileName: diagnosticsExportFileName })}
                                    </Text>
                                ) : null}
                            </View>
                        </View>
                    ) : null}
                </ItemGroup>
            </View>

            <View
                ref={sectionRefCallbacks['backups']}
                testID="settings-external-sources-section-backups"
                onLayout={(event) => recordSectionOffset('backups', event)}
            >
                <View testID="settings-external-sources-backups">
                    <ItemGroup title={t('settingsExternalSources.backupsTitle')}>
                        {(backupItems?.preferences?.length ?? 0) === 0 && (backupItems?.sources?.length ?? 0) === 0 ? (
                            <Item
                                testID="settings-external-sources-backups-empty"
                                title={t('settingsExternalSources.backupsEmpty')}
                                icon={<Icon name="archive" size={24} color="#8C9AAE" />}
                                mode="info"
                            />
                        ) : null}
                        {(['preferences', 'sources'] as const).flatMap((file) => (
                            (backupItems?.[file] ?? []).map((backup, index) => (
                                <Item
                                    key={`${file}-${backup.id}`}
                                    testID={`settings-external-sources-restore-${file}-${index}`}
                                    title={`${file} · ${backup.createdAt}`}
                                    subtitle={t('settingsExternalSources.restore')}
                                    icon={<Icon name="archive" size={24} color="#9A84BC" />}
                                    onPress={() => void restoreBackup(file, backup.id)}
                                />
                            ))
                        ))}
                    </ItemGroup>
                </View>
            </View>
        </ItemList>
    );
}
