import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type {
  ExternalSourceConfigV1,
  ExternalSourcesTakeNoticesResponseV1,
  ExternalSourceSessionActionRequestV1,
  ExternalSourceSessionActionResponseV1,
  ExternalSourceSessionOpenResponseV1,
  ExternalSourceSessionV1,
  ExternalSourcesSnapshotResponseV1,
  LocalChatSessionV1,
  ExternalSourcesDiagnosticsResponseV1,
  ExternalSourcesExportDiagnosticsResponseV1,
  ExternalSourcesBackupsResponseV1,
  ExternalSourcesConfigMutationResponseV1,
  ExternalSourcesExportSourceConfigResponseV1,
  ExternalSourcesLegacyMigrationApplyResponseV1,
  ExternalSourcesLegacyMigrationPreviewResponseV1,
  ExternalSourcesLegacyMigrationRollbackResponseV1,
  ExternalSourcesLegacyMigrationStateResponseV1,
  ExternalSourcesLegacyHookMigrationResponseV1,
} from '@happier-dev/protocol';

import {
  ConfigRepository,
  type ConfigurationIssue,
} from './configuration';
import {
  CoreStore,
  capsuleConversations,
  displayTitle,
  establishBaseline,
  isConversationUnread,
  isUnread,
  needsAttention,
  normalizeAppPath,
  presentation,
  validateExperience,
  validateMonitoring,
  withManualEnd,
  withRead,
  withSourceViewed,
  withoutManualEnd,
  type ExperienceSettings,
  type MonitoringSettings,
  profileFor,
  transportHealth,
  withAlias,
  validateSources,
  type AuthReport,
  type SessionState,
  type SourceConfig,
  type SourceConnection,
  type SourceProfile,
} from './index';
import { importInbox } from './importInbox';
import { NotificationLedger, type Notice } from './notifications';
import { NoticeOutbox } from './noticeOutbox';
import { sanitizeTitle } from './title';
import { createDiagnostics } from './diagnostics';
import {
  createDiagnosticsExportPreview,
  writeDiagnosticsExport,
  type DiagnosticsExportPreview,
} from './diagnosticsExport';
import { validateNotifications } from './notificationPreferences';
import {
  codexSessionURL,
  inspectApplication,
  launchCapability,
  resolveInstalledApplication,
  verifiedApplication,
  verifiedSession,
  type LaunchProfile,
} from './launch';
import { authForProfile, inspectAuthentication } from './health';
import { writePrivateFile } from './privateFile';
import { buildSourceAccessExport } from './sourceExport';
import { ExternalSourceMonitor, type SourceObservationOptions } from './sourceMonitor';
import { findClaudeDesktopSession, claudeSessionURL } from './claudeDesktopSessions';
import { findClaudeCoworkSession, claudeCoworkSessionURL } from './claudeCoworkSessions';
import { LegacyS0Migrator, type LegacyMigrationServiceDeps } from './legacyMigration';
import { buildLegacyHookMigration } from './legacyHookMigration';
import {
  DEFAULT_EXTERNAL_SOURCE_PRESETS,
  defaultExternalSourcePresetSources,
} from './sourcePresets';

export { DEFAULT_EXTERNAL_SOURCE_PRESETS } from './sourcePresets';

export type ExternalSourcesServiceDeps = Readonly<{
  nowMs?: () => number;
  deliverNotice?: (notice: Notice) => Promise<boolean>;
  importIntervalMs?: number;
  importInbox?: typeof importInbox;
  openExternal?: (target: Readonly<{ url?: string; appPath?: string }>) => Promise<boolean>;
  resolveInstalledApplication?: typeof resolveInstalledApplication;
  inspectApplication?: typeof inspectApplication;
  inspectAuthentication?: typeof inspectAuthentication;
  bridgeExecutablePath?: string;
  version?: string;
  platform?: string;
  arch?: string;
  sourceObservation?: SourceObservationOptions;
  legacyMigration?: LegacyMigrationServiceDeps;
}>;

type PreferencesRecord = Record<string, unknown>;

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function defaultPreferences(): PreferencesRecord {
  return {};
}

const SOURCE_COLOR = /^#[0-9a-f]{6}$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const FALLBACK_HISTORY_SOURCE_COLOR = '#8C9AAE';

function fallbackHistorySourceName(sourceId: string): string {
  const sanitized = sourceId.replace(CONTROL_CHARS, ' ').trim() || 'unknown';
  const bounded = Array.from(sanitized).slice(0, 200).join('').slice(0, 200);
  return bounded || 'unknown';
}

function parseSourcesForSave(raw: unknown): SourceConfig[] | null {
  if (!Array.isArray(raw) || raw.length > 1000) return null;
  const ids = new Set<string>();
  const result: SourceConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some((key) => !['id', 'name', 'color', 'adapter', 'enabled'].includes(key))) return null;
    if (
      typeof record.id !== 'string' || !record.id || record.id.length > 1024
      || record.id.includes('\0') || ids.has(record.id)
    ) return null;
    if (
      typeof record.name !== 'string' || !record.name.trim() || record.name.trim().length > 200
      || CONTROL_CHARS.test(record.name)
    ) return null;
    if (typeof record.color !== 'string' || !SOURCE_COLOR.test(record.color)) return null;
    if (
      typeof record.adapter !== 'string' || !record.adapter.trim() || record.adapter.length > 200
      || CONTROL_CHARS.test(record.adapter)
    ) return null;
    if (typeof record.enabled !== 'boolean') return null;
    ids.add(record.id);
    result.push({
      id: record.id,
      name: record.name.trim(),
      color: record.color,
      adapter: record.adapter.trim(),
      enabled: record.enabled,
    });
  }
  try {
    return validateSources(result);
  } catch {
    return null;
  }
}

function parseSourceProfile(raw: unknown): SourceProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['entrypoint', 'cliPath'].includes(key))) return null;
  if (record.entrypoint !== 'desktop' && record.entrypoint !== 'cli') return null;
  if (record.cliPath === undefined) return { entrypoint: record.entrypoint };
  if (
    typeof record.cliPath !== 'string' || !record.cliPath || record.cliPath.length > 4096
    || CONTROL_CHARS.test(record.cliPath)
  ) return null;
  return { entrypoint: record.entrypoint, cliPath: record.cliPath };
}

function parseAliasRequest(raw: unknown): { request: ExternalSourceSessionActionRequestV1; title: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['sourceId', 'sessionId', 'runId', 'title'].includes(key))) return null;
  if (typeof record.title !== 'string' || record.title.length > 4096 || record.title.includes('\0')) return null;
  const request = validateActionRequest({
    sourceId: record.sourceId,
    sessionId: record.sessionId,
    ...(record.runId === undefined ? {} : { runId: record.runId }),
  });
  if (!request) return null;
  return { request, title: record.title };
}

async function defaultOpenExternal(target: Readonly<{ url?: string; appPath?: string }>): Promise<boolean> {
  const value = target.url ?? target.appPath;
  if (!value) return false;
  const command = process.platform === 'darwin'
    ? { file: 'open', args: [value] }
    : process.platform === 'win32'
      ? { file: 'cmd.exe', args: ['/d', '/s', '/c', `start "" "${value.replaceAll('"', '""')}"`] }
      : { file: 'xdg-open', args: [value] };
  return await new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawn(command.file, command.args, {
        shell: false,
        detached: false,
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(false);
    }, 1500);
    timer.unref?.();
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

export class ExternalSourcesService {
  private readonly config: ConfigRepository;
  private readonly store: CoreStore;
  private readonly ledger: NotificationLedger;
  private readonly noticeOutbox: NoticeOutbox;
  private readonly monitor: ExternalSourceMonitor;
  private readonly legacyMigration: LegacyS0Migrator;
  private readonly watchedResults = new Set<string>();
  private paused = false;
  private disposed = false;
  private notificationRebaseline = false;
  private readonly inboxCursors = new Map<string, string>();
  private readonly localChatSessions = new Map<string, LocalChatSessionV1>();
  private localChatNoticeBaselineEpochMs: number | null = null;
  private pendingLocalChatBaseline = false;
  private readonly directoryErrors = new Set<string>();
  private readonly authReports = new Map<string, AuthReport>();
  private diagnosticsExportPreview: DiagnosticsExportPreview | null = null;
  private readonly pendingLaunchTests = new Map<string, Readonly<{
    token: string;
    key: string;
    sessionId: string;
    adapter: string;
    expiresAtMs: number;
  }>>();
  private preferences: PreferencesRecord = defaultPreferences();
  private sources: SourceConfig[] = [];
  private sourcesConfigured = false;
  private monitoring: MonitoringSettings = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
  private experience: ExperienceSettings = validateExperience({});
  private configurationIssues: ConfigurationIssue[] = [];
  private initialized = false;
  private initializedBaseline = false;
  private queue: Promise<unknown> = Promise.resolve();
  private lastImportAtMs = 0;

  constructor(
    readonly root: string,
    private readonly deps: ExternalSourcesServiceDeps = {},
  ) {
    this.config = new ConfigRepository(root);
    this.store = new CoreStore(root);
    this.ledger = new NotificationLedger(join(root, 'notifications.json'));
    this.noticeOutbox = new NoticeOutbox(root);
    this.legacyMigration = new LegacyS0Migrator(root, this.config, this.store, this.ledger, {
      nowMs: () => this.nowMs(),
      ...(deps.legacyMigration ?? {}),
    });
    const observation = deps.sourceObservation;
    this.monitor = new ExternalSourceMonitor({
      root,
      nowMs: () => this.nowMs(),
      getSessionIds: (sourceId) => this.store.sessions
        .filter((session) => session.sourceId === sourceId && (
          ['started', 'resumed', 'waiting'].includes(session.kind)
          || isConversationUnread(session, this.experience, this.monitoring, this.nowMs() / 1000)
        ))
        .slice(0, 200)
        .map((session) => session.sessionId),
      observation: observation
        ? {
          ...observation,
          ...(observation.focus
            ? {
              focus: {
                ...observation.focus,
                resolveApplicationPath: observation.focus.resolveApplicationPath ?? (async (source) => {
                  const profile = this.launchProfileFor(source.id);
                  const discover = this.deps.resolveInstalledApplication ?? resolveInstalledApplication;
                  const evidence = await discover(
                    source.adapter,
                    typeof profile.appPath === 'string' && profile.appPath ? profile.appPath : undefined,
                  ).catch(() => undefined);
                  return evidence?.appPath ? normalizeAppPath(evidence.appPath) : undefined;
                }),
              },
            }
            : {}),
        }
        : undefined,
    });
  }

  private inboxes(): Record<string, string> {
    return this.inboxPreferences();
  }

  private inboxPreferences(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(readRecord(this.preferences.inboxes))
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  }

  private syncMonitor(): void {
    this.monitor.sync({
      sources: this.sources,
      monitoring: this.monitoring,
      inboxes: this.inboxPreferences(),
    });
  }

  /** Pause source observation without discarding persisted tasks or unread facts. */
  pause(): void {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.monitor.pause();
    this.monitor.interruptFocus();
  }

  /** Resume observations; readers reconnect read-only and re-baseline reminders instead of replaying old completions. */
  resume(): void {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    this.notificationRebaseline = true;
    this.monitor.resume();
  }

  /** Release reader processes, streams, timers and cached source metadata for sidecar shutdown. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.monitor.dispose();
    this.watchedResults.clear();
  }

  private nowMs(): number {
    return (this.deps.nowMs ?? Date.now)();
  }

  private nowSec(): number {
    return this.nowMs() / 1000;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work);
    this.queue = task.catch(() => undefined);
    return task;
  }

  private applyLoadedSources(loaded: Readonly<{
    sources: SourceConfig[] | undefined;
    issues: readonly ConfigurationIssue[];
  }>): void {
    if (loaded.sources !== undefined) {
      this.sources = loaded.sources;
      this.sourcesConfigured = true;
      return;
    }
    if (loaded.issues.some((issue) => issue.file === 'sources')) {
      // Damaged or future source files remain read-only; never synthesize editable presets over them.
      this.sources = [];
      this.sourcesConfigured = true;
      return;
    }
    // Clean-install presets are virtual defaults: visible and disabled, but not user configuration
    // until the person explicitly saves sources. Reading settings never makes them "modified".
    this.sources = defaultExternalSourcePresetSources();
    this.sourcesConfigured = false;
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    const loaded = await this.config.initialize();
    this.preferences = { ...loaded.preferences };
    this.configurationIssues = loaded.issues;
    this.applyLoadedSources(loaded);
    try {
      this.monitoring = validateMonitoring(this.preferences.monitoring ?? {});
    } catch {
      this.monitoring = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
    }
    try {
      this.experience = validateExperience(this.preferences.experience ?? {});
    } catch {
      this.experience = validateExperience({});
    }
    try {
      const recovered = await this.legacyMigration.recoverInterrupted({
        preferences: this.preferences,
        sources: this.sources,
        monitoring: this.monitoring,
        experience: this.experience,
        configurationIssues: this.configurationIssues.map((issue) => `${issue.file}:${issue.code}`),
      });
      if (recovered.restored) {
        this.preferences = { ...recovered.preferences };
        this.sources = recovered.sources.map((source) => ({ ...source }));
        this.sourcesConfigured = recovered.sourcesConfigured;
        this.monitoring = recovered.monitoring;
        this.experience = recovered.experience;
        this.configurationIssues = [];
        this.notificationRebaseline = true;
      }
    } catch {
      // A broken migration transaction stays on disk; normal source operations continue.
    }
    this.initialized = true;
  }

  private persistPreferences(): Promise<void> {
    return this.config.savePreferences(this.preferences);
  }

  private launchProfileFor(sourceId: string): LaunchProfile {
    const launches = readRecord(this.preferences.launches);
    const record = launches[sourceId];
    return record && typeof record === 'object' && !Array.isArray(record)
      ? record as LaunchProfile
      : {};
  }

  private async persistLaunchProfile(sourceId: string, profile: LaunchProfile): Promise<boolean> {
    const previousPreferences = this.preferences;
    const launches = { ...readRecord(this.preferences.launches), [sourceId]: profile };
    this.preferences = { ...this.preferences, launches };
    try {
      await this.persistPreferences();
      return true;
    } catch {
      this.preferences = previousPreferences;
      return false;
    }
  }

  private prunePendingLaunchTests(): void {
    const nowMs = this.nowMs();
    for (const [sourceId, pending] of this.pendingLaunchTests) {
      if (pending.expiresAtMs <= nowMs) this.pendingLaunchTests.delete(sourceId);
    }
  }

  private async pollInboxes(nowMs: number): Promise<void> {
    const nowSec = nowMs / 1000;
    const inboxes = readRecord(this.preferences.inboxes);
    const intervalMs = this.deps.importIntervalMs ?? 0;
    if (intervalMs > 0 && nowMs - this.lastImportAtMs < intervalMs) return;
    this.lastImportAtMs = nowMs;
    for (const [sourceId, rawRoot] of Object.entries(inboxes)) {
      if (typeof rawRoot !== 'string' || !isAbsolute(rawRoot)) {
        this.directoryErrors.add(sourceId);
        continue;
      }
      if (!this.sources.some((source) => source.id === sourceId && source.enabled)) continue;
      const key = `${sourceId}\0${rawRoot}`;
      try {
        let cursor = this.inboxCursors.get(key) ?? '';
        const importer = this.deps.importInbox ?? importInbox;
        for (let pass = 0; pass < 4; pass += 1) {
          const result = await importer(rawRoot, sourceId, this.root, cursor || undefined);
          cursor = result.nextCursor ?? '';
          if (!result.nextCursor) break;
        }
        this.inboxCursors.set(key, cursor);
        this.directoryErrors.delete(sourceId);
      } catch {
        this.directoryErrors.add(sourceId);
      }
    }
    // A source removed from configuration should not keep its stale error forever.
    for (const sourceId of [...this.directoryErrors]) {
      if (!this.sources.some((source) => source.id === sourceId)) this.directoryErrors.delete(sourceId);
    }
    void nowSec;
  }

  private connections(): Record<string, SourceConnection> {
    return Object.fromEntries(this.sources.map((source) => {
      const live = this.monitor.sourceLive(source, this.store.sessions);
      const auth = this.authReports.get(source.id)
        ?? authForProfile(source.adapter, profileFor(this.monitoring, source.id));
      return [
        source.id,
        {
          directoryError: this.directoryErrors.has(source.id),
          ...(live ? { live } : {}),
          auth,
        },
      ];
    }));
  }

  private async refresh(nowMs: number): Promise<void> {
    await this.initialize();
    if (this.paused || this.disposed) return;
    this.syncMonitor();
    this.monitor.poll();
    await this.pollInboxes(nowMs);
    await this.store.consumeEvents(this.sources);
    if (!this.experience.baselineEstablished) {
      this.experience = establishBaseline(this.experience, this.store.sessions);
      this.preferences = { ...this.preferences, experience: this.experience };
      if (!this.initializedBaseline) {
        this.initializedBaseline = true;
        await this.persistPreferences().catch(() => undefined);
      }
    }
    const nowSec = nowMs / 1000;
    const metadataUpdated = await this.monitor.refreshCodexMetadata(this.store.sessions, nowMs);
    const connections = this.connections();
    let nextExperience = this.experience;

    // OpenCode server-side viewed timestamps acknowledge only terminal results viewed after completion.
    for (const [sourceId, entries] of Object.entries(this.monitor.takeViewed())) {
      const keyed = Object.fromEntries(Object.entries(entries).map(([id, at]) => [`${sourceId}\0${id}`, at]));
      const sessions = this.monitor.sessionViews(this.store.sessions).filter((session) => session.sourceId === sourceId);
      nextExperience = withSourceViewed(nextExperience, sessions, keyed, this.monitoring, nowSec, connections);
    }

    // Codex read receipts only confirm a read when the receipt changes after the unread baseline.
    if (metadataUpdated) {
      const unreadTerminal = this.monitor.sessionViews(this.store.sessions).filter((session) => (
        ['completed', 'failed', 'cancelled'].includes(session.kind)
        && isConversationUnread(session, nextExperience, this.monitoring, nowSec, connections[session.sourceId])
      ));
      for (const session of this.monitor.consumeCodexReceipts(unreadTerminal)) {
        if (isConversationUnread(session, nextExperience, this.monitoring, nowSec, connections[session.sourceId])) {
          nextExperience = withRead(nextExperience, session);
        }
      }
    }

    // Focus is sampled only on the supported desktop path and never invented when unavailable.
    const viewSessions = this.monitor.sessionViews(this.store.sessions);
    const archives = this.monitor.archivesSnapshot();
    const watched = this.monitor.observeFocus(viewSessions, this.sources, archives);
    for (const session of watched) {
      const key = `${session.id}\0${session.runId}`;
      this.watchedResults.add(key);
      while (this.watchedResults.size > 500) {
        const oldest = this.watchedResults.values().next().value;
        if (oldest === undefined) break;
        this.watchedResults.delete(oldest);
      }
      if (isConversationUnread(session, nextExperience, this.monitoring, nowSec, connections[session.sourceId])) {
        nextExperience = withRead(nextExperience, session);
      }
    }
    if (nextExperience !== this.experience) {
      const previousExperience = this.experience;
      const previousPreferences = this.preferences;
      this.experience = nextExperience;
      this.preferences = { ...this.preferences, experience: nextExperience };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previousExperience;
        this.preferences = previousPreferences;
      }
    }

    if (this.monitor.consumeNotificationRebaseline()) this.notificationRebaseline = true;
    const preferences = this.experience.notifications;
    const ledgerArchives = this.monitor.archivesSnapshot();
    const ledgerSessions = this.monitor.sessionViews(this.store.sessions).filter((session) => !ledgerArchives[session.id]);
    const ledgerTransitions = this.store.acceptedTransitions.filter((session) => !ledgerArchives[session.id]);
    const baseline = this.notificationRebaseline;
    const allLocalNotices = this.localChatNoticeCandidates(preferences);
    const localBaselineEpochMs = this.pendingLocalChatBaseline ? this.localChatNoticeBaselineEpochMs : null;
    const extraNotices = localBaselineEpochMs !== null
      ? allLocalNotices.filter((notice) => this.localChatNoticeEventAtMs(notice) <= localBaselineEpochMs)
      : allLocalNotices;
    const result = await this.ledger.observe({
      sources: this.sources,
      sessions: ledgerSessions,
      transitions: ledgerTransitions,
      monitoring: this.monitoring,
      connections,
      preferences,
      aliases: this.experience.aliases,
      nowSec,
      extraNotices,
      ...(baseline ? { baseline: true } : {}),
    }, async (notice) => {
      if (!this.deps.deliverNotice) return false;
      if (['completed', 'failed', 'cancelled'].includes(notice.kind)
        && this.watchedResults.has(`${notice.sessionKey}\0${notice.runId}`)) return false;
      return await this.deps.deliverNotice(notice);
    }).catch(() => undefined);
    if (result && !result.storageError) {
      this.notificationRebaseline = false;
      if (this.pendingLocalChatBaseline) {
        this.pendingLocalChatBaseline = false;
        this.localChatNoticeBaselineEpochMs = null;
      }
    }
    await this.store.acknowledgeNotificationTransitions(this.store.notificationTransitions).catch(() => undefined);
  }

  async enqueueNotice(notice: Notice): Promise<boolean> {
    try {
      await this.noticeOutbox.append(notice);
      return true;
    } catch {
      return false;
    }
  }

  /** Track the latest local-chat session snapshot emitted by the sidecar runtime. */
  observeLocalChatSession(session: LocalChatSessionV1): void {
    if (!session || typeof session !== 'object') return;
    this.localChatSessions.set(session.id, session);
    while (this.localChatSessions.size > 1000) {
      const oldest = this.localChatSessions.keys().next().value;
      if (oldest === undefined) break;
      this.localChatSessions.delete(oldest);
    }
  }

  private localChatSourceName(provider: LocalChatSessionV1['provider']): string {
    if (provider === 'codex') return 'Codex';
    if (provider === 'claude-code') return 'Claude Code';
    return 'OpenCode';
  }

  private localChatNoticeKind(session: LocalChatSessionV1): Notice['kind'] | null {
    if (session.status === 'waiting_permission' && session.pendingPermissions.length > 0) return 'waiting';
    if (!session.unread) return null;
    if (session.status === 'error' || session.status === 'interrupted') return 'failed';
    if (session.status !== 'idle') return null;
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index]!;
      if (message.role !== 'assistant') continue;
      return message.state === 'cancelled' ? 'cancelled' : 'completed';
    }
    return 'completed';
  }

  private localChatNoticeCandidates(preferences: ReturnType<typeof validateNotifications>): Notice[] {
    const notices: Notice[] = [];
    for (const session of this.localChatSessions.values()) {
      const kind = this.localChatNoticeKind(session);
      if (!kind) continue;
      const terminalKind = kind === 'completed' || kind === 'failed' || kind === 'cancelled';
      if (terminalKind ? !preferences.terminal : !preferences.attention) continue;
      const rawNativeSessionId = session.providerSessions?.[session.provider]?.nativeSessionId
        ?? session.nativeSessionId
        ?? session.id;
      const nativeSessionId = rawNativeSessionId.length > 0
        && rawNativeSessionId.length <= 1024
        && !rawNativeSessionId.includes('\0')
        ? rawNativeSessionId
        : session.id;
      const runSequence = Math.max(1, session.lastRun?.sequence ?? session.runSeq ?? 1);
      const runId = session.lastRun?.runId
        ?? `local:${session.id}:${runSequence}`;
      const sequence = kind === 'waiting'
        ? Math.max(1, runSequence * 100 + Math.min(session.pendingPermissions.length, 99))
        : runSequence;
      const key = terminalKind
        ? JSON.stringify([session.provider, nativeSessionId, runId, kind])
        : JSON.stringify([session.provider, nativeSessionId, runId, kind, sequence]);
      const title = preferences.showTitles && session.titleSource === 'user'
        ? sanitizeTitle(session.title)
        : undefined;
      notices.push({
        key,
        sourceId: session.provider,
        sourceAdapter: session.provider,
        sessionId: nativeSessionId,
        sessionKey: session.id,
        runId,
        kind,
        sequence,
        sourceName: this.localChatSourceName(session.provider),
        ...(title === undefined ? {} : { title }),
        localChatSessionId: session.id,
        localChatRunSequence: runSequence,
      });
    }
    return notices;
  }

  private localChatNoticeEventAtMs(notice: Notice): number {
    const session = notice.localChatSessionId
      ? this.localChatSessions.get(notice.localChatSessionId)
      : undefined;
    return session?.lastRun?.updatedAtMs ?? session?.updatedAtMs ?? Number.POSITIVE_INFINITY;
  }

  private shouldDeliverLocalChatNotice(notice: Notice, preferences: ReturnType<typeof validateNotifications>): boolean {
    if (!notice.localChatSessionId) return false;
    const session = this.localChatSessions.get(notice.localChatSessionId);
    if (!session || !session.unread) return false;
    const candidates = this.localChatNoticeCandidates(preferences);
    return candidates.some((candidate) => candidate.key === notice.key && candidate.kind === notice.kind);
  }

  private shouldDeliverNotice(notice: Notice, nowMs: number): boolean {
    const preferences = this.experience.notifications;
    if (!preferences.enabled) return false;
    if (notice.localChatSessionId) return this.shouldDeliverLocalChatNotice(notice, preferences);
    const terminalNotice = notice.kind === 'completed' || notice.kind === 'failed' || notice.kind === 'cancelled';
    if (terminalNotice ? !preferences.terminal : !preferences.attention) return false;
    const source = this.sources.find((candidate) => candidate.id === notice.sourceId);
    if (!source?.enabled) return false;
    const session = this.monitor
      .sessionViews(this.store.sessions)
      .find((candidate) => candidate.id === notice.sessionKey);
    if (
      !session
      || session.sourceId !== notice.sourceId
      || session.sessionId !== notice.sessionId
      || session.runId !== notice.runId
    ) return false;
    if (this.monitor.archivesSnapshot()[session.id] === true) return false;
    const connection = this.connections()[session.sourceId];
    const nowSec = nowMs / 1000;
    const view = presentation(session, this.monitoring, nowSec, connection);
    if (view.kind !== notice.kind) return false;
    if (!terminalNotice && session.sequence !== notice.sequence) return false;
    return isConversationUnread(session, this.experience, this.monitoring, nowSec, connection);
  }

  async takeNotices(): Promise<ExternalSourcesTakeNoticesResponseV1> {
    return this.serial(async () => {
      try {
        const nowMs = this.nowMs();
        if (!this.initialized) {
          // Polling notices must not initialize the service or start readers when the user has
          // neither enabled a source nor opted into external reminders on a fresh install.
          const loaded = await this.config.initialize();
          let notificationsEnabled = false;
          try {
            notificationsEnabled = validateExperience(loaded.preferences.experience ?? {}).notifications.enabled;
          } catch {
            notificationsEnabled = false;
          }
          const hasEnabledSource = Array.isArray(loaded.sources)
            && loaded.sources.some((source) => source.enabled === true);
          if (!notificationsEnabled && !hasEnabledSource) {
            await this.noticeOutbox.clear().catch(() => undefined);
            return { ok: true as const, v: 1 as const, notices: [] };
          }
        }
        await this.refresh(nowMs);
        if (!this.experience.notifications.enabled) {
          await this.noticeOutbox.clear().catch(() => undefined);
          return { ok: true as const, v: 1 as const, notices: [] };
        }
        const notices = await this.noticeOutbox.take();
        const deliverable = notices.filter((notice) => this.shouldDeliverNotice(notice, nowMs));
        const sessions = this.monitor.sessionViews(this.store.sessions);
        return {
          ok: true as const,
          v: 1 as const,
          notices: deliverable.map((notice) => {
            const session = sessions.find((candidate) => (
              candidate.id === notice.sessionKey
              && candidate.sourceId === notice.sourceId
              && candidate.sessionId === notice.sessionId
              && candidate.runId === notice.runId
            ));
            // Always resolve titles from the current privacy preference and current session/alias
            // rather than trusting a title captured before a privacy change or logout.
            const localSession = notice.localChatSessionId
              ? this.localChatSessions.get(notice.localChatSessionId)
              : undefined;
            const title = localSession
              ? (this.experience.notifications.showTitles && localSession.titleSource === 'user'
                ? sanitizeTitle(localSession.title)
                : undefined)
              : (this.experience.notifications.showTitles && session
                && Object.hasOwn(this.experience.aliases, session.id)
                ? sanitizeTitle(this.experience.aliases[session.id])
                : undefined);
            return {
              key: notice.key,
              sourceId: notice.sourceId,
              sourceAdapter: notice.sourceAdapter,
              sessionId: notice.sessionId,
              sessionKey: notice.sessionKey,
              runId: notice.runId,
              kind: notice.kind,
              sequence: notice.sequence,
              sourceName: notice.sourceName,
              ...(title === undefined ? {} : { title }),
              ...(notice.localChatSessionId ? { localChatSessionId: notice.localChatSessionId } : {}),
              ...(notice.localChatRunSequence ? { localChatRunSequence: notice.localChatRunSequence } : {}),
            };
          }),
        };
      } catch {
        return { ok: false as const, errorCode: 'internal_error' as const, error: 'External source notices could not be read.' };
      }
    });
  }

  async getSnapshot(): Promise<ExternalSourcesSnapshotResponseV1> {
    return this.serial(async () => {
      const nowMs = this.nowMs();
      try {
        await this.refresh(nowMs);
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'External sources snapshot failed.' };
      }
      const nowSec = nowMs / 1000;
      const connections = this.connections();
      const archives = this.monitor.archivesSnapshot();
      const viewSessions = this.monitor.sessionViews(this.store.sessions);
      const sourceById = new Map(this.sources.map((source) => [source.id, source]));
      const toDto = (session: SessionState): ExternalSourceSessionV1 | null => {
        const source = sourceById.get(session.sourceId);
        if (!source || !source.enabled) return null;
        const connection = connections[session.sourceId];
        const view = presentation(session, this.monitoring, nowSec, connection);
        const waiting = needsAttention(session, this.monitoring, nowSec, connection) || view.kind === 'unconfirmed';
        const unread = isUnread(session, this.experience, this.monitoring, nowSec, connection);
        return {
          id: session.id,
          sourceId: session.sourceId,
          sourceName: source.name,
          sourceColor: source.color,
          sourceAdapter: source.adapter,
          sessionId: session.sessionId,
          runId: session.runId,
          sequence: session.sequence,
          kind: session.kind,
          presentation: view.kind,
          ...(view.reason ? { presentationReason: view.reason } : {}),
          updatedAtMs: Math.max(0, Number.isFinite(view.lastUpdatedAt) ? view.lastUpdatedAt * 1000 : nowMs),
          title: displayTitle(session, this.experience.aliases),
          unread,
          waiting,
        };
      };
      const sessions: ExternalSourceSessionV1[] = capsuleConversations(
        this.sources,
        viewSessions,
        this.monitoring,
        nowSec,
        connections,
        archives,
        this.experience,
      ).map(toDto).filter((session): session is ExternalSourceSessionV1 => session !== null);
      const toHistoryDto = (session: SessionState): ExternalSourceSessionV1 => {
        const source = sourceById.get(session.sourceId);
        const connection = connections[session.sourceId];
        const view = presentation(session, this.monitoring, nowSec, connection);
        const waiting = needsAttention(session, this.monitoring, nowSec, connection) || view.kind === 'unconfirmed';
        const unread = isUnread(session, this.experience, this.monitoring, nowSec, connection);
        return {
          id: session.id,
          sourceId: session.sourceId,
          sourceName: source?.name ?? fallbackHistorySourceName(session.sourceId),
          sourceColor: source?.color ?? FALLBACK_HISTORY_SOURCE_COLOR,
          sourceAdapter: source?.adapter ?? 'unknown',
          sessionId: session.sessionId,
          runId: session.runId,
          sequence: session.sequence,
          kind: session.kind,
          presentation: view.kind,
          ...(view.reason ? { presentationReason: view.reason } : {}),
          updatedAtMs: Math.max(0, Number.isFinite(view.lastUpdatedAt) ? view.lastUpdatedAt * 1000 : nowMs),
          title: displayTitle(session, this.experience.aliases),
          unread,
          waiting,
        };
      };
      const historySessions = viewSessions
        .filter((session) => !(Object.hasOwn(archives, session.id) && archives[session.id] === true))
        .map(toHistoryDto)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id))
        .slice(0, 1000);
      const stoppedSessions: ExternalSourceSessionV1[] = [];
      for (const session of viewSessions) {
        if (Object.hasOwn(archives, session.id) && archives[session.id]) continue;
        const source = sourceById.get(session.sourceId);
        if (!source || !source.enabled) continue;
        const view = presentation(session, this.monitoring, nowSec, connections[session.sourceId]);
        if (view.kind !== 'tracking-ended') continue;
        const dto = toDto(session);
        if (dto) stoppedSessions.push(dto);
      }
      sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
      stoppedSessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
      const launches = readRecord(this.preferences.launches);
      const profiles = Object.fromEntries(this.sources.map((source) => [
        source.id,
        profileFor(this.monitoring, source.id),
      ]));
      const launchSettings = Object.fromEntries(this.sources.flatMap((source) => {
        const rawProfile = launches[source.id];
        if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) return [];
        const launchProfile = rawProfile as LaunchProfile;
        if (typeof launchProfile.appPath !== 'string' || !launchProfile.appPath) return [];
        const verifiedSessionIds = Object.keys(launchProfile.sessionKeys ?? {}).filter((id) => id.length > 0).slice(0, 1000);
        return [[source.id, {
          appPath: launchProfile.appPath,
          verified: typeof launchProfile.appKey === 'string' && launchProfile.appKey.length === 64,
          verifiedSessionIds,
        }]];
      }));
      const sourceHealth = Object.fromEntries(this.sources.map((source) => {
        const profile = profileFor(this.monitoring, source.id);
        const auth = this.authReports.get(source.id) ?? authForProfile(source.adapter, profile);
        const launchProfile = launches[source.id] as LaunchProfile | undefined;
        return [source.id, {
          transport: transportHealth(source, this.store.sessions, this.monitoring, connections[source.id], nowSec),
          auth,
          launch: {
            level: launchProfile && typeof launchProfile.appPath === 'string'
              && typeof launchProfile.appKey === 'string' && launchProfile.appKey.length === 64
              ? 'application' as const
              : 'unsupported' as const,
          },
        }];
      }));
      const inboxes = Object.fromEntries(
        Object.entries(readRecord(this.preferences.inboxes))
          .filter(([, value]) => typeof value === 'string'),
      ) as Record<string, string>;
      return {
        ok: true,
        v: 1,
        generatedAtMs: nowMs,
        sources: this.sources.map((source): ExternalSourceConfigV1 => ({
          id: source.id,
          name: source.name,
          color: source.color,
          adapter: source.adapter,
          enabled: source.enabled,
        })),
        sessions,
        stoppedSessions,
        historySessions,
        notifications: { ...this.experience.notifications },
        configurationIssues: this.configurationIssues.map((issue) => ({
          file: issue.file,
          code: issue.code,
          backups: [...issue.backups],
        })),
        settings: {
          staleAfterSeconds: this.monitoring.staleAfterSeconds,
          inboxes,
          profiles,
          launches: launchSettings,
        },
        aliases: { ...this.experience.aliases },
        sourceHealth,
      };
    });
  }

  private findSession(request: ExternalSourceSessionActionRequestV1): SessionState | null {
    return this.monitor.sessionViews(this.store.sessions).find((session) => (
      session.sourceId === request.sourceId
      && session.sessionId === request.sessionId
      && (request.runId === undefined || session.runId === request.runId)
    )) ?? null;
  }

  private async claudeConversationURL(adapter: string, sessionId: string): Promise<string | undefined> {
    if (adapter === 'claude-code') {
      const root = this.deps.sourceObservation?.claudeDesktopSessionsRoot;
      if (!root) return undefined;
      const local = await findClaudeDesktopSession(root, sessionId);
      return local ? claudeSessionURL(local) : undefined;
    }
    if (adapter === 'claude-cowork') {
      const direct = claudeCoworkSessionURL(sessionId);
      if (direct) return direct;
      const root = this.deps.sourceObservation?.claudeCoworkSessionsRoot;
      if (!root) return undefined;
      const local = await findClaudeCoworkSession(root, sessionId);
      return local ? claudeCoworkSessionURL(local) : undefined;
    }
    return undefined;
  }

  async openSession(raw: unknown): Promise<ExternalSourceSessionOpenResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const source = this.sources.find((candidate) => candidate.id === session.sourceId);
      if (!source || !source.enabled) {
        return { ok: false, errorCode: 'unsupported', error: 'Source is not enabled.' };
      }
      const launches = readRecord(this.preferences.launches);
      const profileRecord = launches[source.id];
      const profile: LaunchProfile = profileRecord && typeof profileRecord === 'object' && !Array.isArray(profileRecord)
        ? profileRecord as LaunchProfile
        : {};
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const discover = this.deps.resolveInstalledApplication ?? resolveInstalledApplication;
      const evidence = profile.appPath
        ? await inspect(source.adapter, profile.appPath).catch(() => undefined)
        : await discover(source.adapter).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter) {
        return { ok: false, errorCode: 'unsupported', error: 'No verified application is configured.' };
      }
      if (profile.appKey && profile.appKey !== evidence.key) {
        return { ok: false, errorCode: 'unsupported', error: 'Configured application verification failed.' };
      }
      const capability = launchCapability(source.adapter, session.sessionId, profile, evidence);
      const indexedURL = await this.claudeConversationURL(source.adapter, session.sessionId).catch(() => undefined);
      let target: Readonly<{ url?: string; appPath?: string }>;
      let opened: ExternalSourceSessionOpenResponseV1 & { ok: true };
      if (indexedURL) {
        target = { url: indexedURL };
        opened = { ok: true, opened: 'session' };
      } else if (capability.level === 'session' && capability.url) {
        target = { url: capability.url };
        opened = { ok: true, opened: 'session' };
      } else if (capability.level === 'application' && capability.path) {
        target = { appPath: capability.path };
        opened = { ok: true, opened: 'application' };
      } else if (!profile.appPath && !profile.appKey) {
        // No configured launch profile: use the verified installed host as an
        // application-level fallback, never as a precise session jump.
        target = { appPath: evidence.appPath };
        opened = { ok: true, opened: 'application' };
      } else {
        return { ok: false, errorCode: 'unsupported', error: 'Configured application verification failed.' };
      }
      const open = this.deps.openExternal ?? defaultOpenExternal;
      const success = await open(target).catch(() => false);
      if (!success) {
        return { ok: false, errorCode: 'launch_failed', error: 'Unable to open the external application.' };
      }
      // Opening succeeded: only now acknowledge unread state. A launch failure
      // above returns without clearing the capsule's unread marker.
      const next = withRead(this.experience, session);
      const previous = this.experience;
      const previousPreferences = this.preferences;
      this.experience = next;
      this.preferences = { ...this.preferences, experience: next };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previous;
        this.preferences = previousPreferences;
      }
      return opened;
    });
  }

  async markRead(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const next = withRead(this.experience, session);
      const previous = this.experience;
      this.experience = next;
      this.preferences = { ...this.preferences, experience: next };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previous;
        this.preferences = { ...this.preferences, experience: previous };
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist read state.' };
      }
      return { ok: true };
    });
  }

  async manualEnd(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const nextMonitoring = withManualEnd(this.monitoring, session, this.nowSec());
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist tracking state.' };
      }
      return { ok: true };
    });
  }

  async clearManualEnd(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const nextMonitoring = withoutManualEnd(this.monitoring, session.id);
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist tracking state.' };
      }
      return { ok: true };
    });
  }

  async getDiagnostics(): Promise<ExternalSourcesDiagnosticsResponseV1> {
    return this.serial(async () => {
      try {
        await this.refresh(this.nowMs());
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'External sources diagnostics failed.' };
      }
      const connections = this.connections();
      const launches = readRecord(this.preferences.launches);
      const applicationLaunches = Object.fromEntries(this.sources.flatMap((source) => {
        const rawProfile = launches[source.id];
        if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) return [];
        const launchProfile = rawProfile as LaunchProfile;
        const verified = typeof launchProfile.appPath === 'string'
          && typeof launchProfile.appKey === 'string'
          && launchProfile.appKey.length === 64;
        return [[source.id, { level: verified ? 'application' : 'unsupported' }]];
      }));
      const report = createDiagnostics({
        version: this.deps.version ?? process.env.HAPPIER_CLI_VERSION ?? 'unknown',
        platform: this.deps.platform ?? process.platform,
        arch: this.deps.arch ?? process.arch,
        sources: this.sources,
        sessions: this.store.sessions,
        connections,
        applicationLaunches,
        errors: this.configurationIssues.map((issue) => `config-${issue.code}`),
      });
      const safeReport = {
        schemaVersion: 1 as const,
        generatedAt: report.generatedAt,
        version: report.version,
        platform: report.platform,
        arch: report.arch,
        sources: report.sources as unknown as Array<Record<string, unknown>>,
        sessions: report.sessions as unknown as Array<Record<string, unknown>>,
        counts: report.counts as Record<string, number>,
        errors: report.errors,
      };
      const preview = createDiagnosticsExportPreview(safeReport);
      this.diagnosticsExportPreview = preview;
      return {
        ok: true,
        report: safeReport,
        exportToken: preview.token,
      };
    });
  }

  async exportDiagnostics(raw: unknown): Promise<ExternalSourcesExportDiagnosticsResponseV1> {
    return this.serial(async () => {
      const result = await writeDiagnosticsExport(this.diagnosticsExportPreview, raw);
      if (result.ok) this.diagnosticsExportPreview = null;
      return result;
    });
  }

  async listBackups(): Promise<ExternalSourcesBackupsResponseV1> {
    return this.serial(async () => {
      try {
        await this.initialize();
        const [preferences, sources] = await Promise.all([
          this.config.listBackups('preferences'),
          this.config.listBackups('sources'),
        ]);
        return { ok: true, preferences, sources };
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'Unable to list configuration backups.' };
      }
    });
  }

  async restoreBackup(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if ((record.file !== 'preferences' && record.file !== 'sources')
        || typeof record.id !== 'string' || !record.id || record.id.length > 1000
        || Object.keys(record).some((key) => !['file', 'id'].includes(key))) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      try {
        await this.initialize();
        await this.config.restore(record.file, record.id);
        const loaded = await this.config.initialize();
        this.preferences = { ...loaded.preferences };
        this.configurationIssues = loaded.issues;
        this.applyLoadedSources(loaded);
        try {
          this.monitoring = validateMonitoring(this.preferences.monitoring ?? {});
        } catch {
          this.monitoring = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
        }
        try {
          this.experience = validateExperience(this.preferences.experience ?? {});
        } catch {
          this.experience = validateExperience({});
        }
        this.authReports.clear();
        this.pendingLaunchTests.clear();
        this.watchedResults.clear();
        this.notificationRebaseline = true;
        this.monitor.reset();
        this.syncMonitor();
        return { ok: true };
      } catch (error) {
        const code = (error as Error).message;
        if (code === 'Unknown backup' || code === 'Invalid backup ID' || code === 'Invalid backup') {
          return { ok: false, errorCode: 'not_found', error: 'Configuration backup was not found.' };
        }
        return { ok: false, errorCode: 'internal_error', error: 'Unable to restore configuration backup.' };
      }
    });
  }

  async saveNotifications(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (!record.notifications || typeof record.notifications !== 'object' || Array.isArray(record.notifications)
        || Object.keys(record).some((key) => key !== 'notifications')) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      let notifications;
      try {
        notifications = validateNotifications(record.notifications);
      } catch {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      const previousNotifications = this.experience.notifications;
      const nextExperience = { ...this.experience, notifications };
      const previousExperience = this.experience;
      const previousPreferences = this.preferences;
      this.experience = nextExperience;
      this.preferences = { ...this.preferences, experience: nextExperience };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previousExperience;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save notification preferences.' };
      }
      if (
        previousNotifications.enabled !== notifications.enabled
        || previousNotifications.attention !== notifications.attention
        || previousNotifications.terminal !== notifications.terminal
        || previousNotifications.showTitles !== notifications.showTitles
      ) {
        await this.noticeOutbox.clear().catch(() => undefined);
        this.localChatNoticeBaselineEpochMs = this.nowMs();
        this.pendingLocalChatBaseline = true;
      }
      return { ok: true };
    });
  }

  async saveSources(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (Object.keys(record).some((key) => key !== 'sources')) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const nextSources = parseSourcesForSave(record.sources);
      if (!nextSources) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      const changed = this.sources.filter((source) => !nextSources.some((item) => (
        item.id === source.id && item.adapter === source.adapter
      )));
      const changedIds = new Set(changed.map((source) => source.id));
      const previousSources = this.sources;
      const previousSourcesConfigured = this.sourcesConfigured;
      const previousPreferences = this.preferences;
      const launches = readRecord(this.preferences.launches);
      const nextLaunches = changed.length > 0
        ? Object.fromEntries(Object.entries(launches).filter(([id]) => !changedIds.has(id)))
        : launches;
      try {
        if (changed.length > 0) {
          this.preferences = { ...this.preferences, launches: nextLaunches };
          await this.persistPreferences();
        }
        await this.config.saveSources(nextSources);
        this.sources = nextSources;
        this.sourcesConfigured = true;
        for (const id of changedIds) {
          this.authReports.delete(id);
          this.pendingLaunchTests.delete(id);
          this.directoryErrors.delete(id);
          for (const key of [...this.inboxCursors.keys()]) {
            if (key.startsWith(`${id}\0`)) this.inboxCursors.delete(key);
          }
        }
        this.syncMonitor();
        return { ok: true };
      } catch {
        this.sources = previousSources;
        this.sourcesConfigured = previousSourcesConfigured;
        this.preferences = previousPreferences;
        this.syncMonitor();
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save source configuration.' };
      }
    });
  }

  async saveSourceInbox(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (
        Object.keys(record).some((key) => !['sourceId', 'directory'].includes(key))
        || typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      let directory: string | null;
      if (record.directory === null || record.directory === '') {
        directory = null;
      } else {
        if (
          typeof record.directory !== 'string' || record.directory.length > 4096
          || CONTROL_CHARS.test(record.directory) || !isAbsolute(record.directory)
        ) {
          return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
        }
        directory = record.directory;
      }
      await this.initialize();
      if (!this.sources.some((source) => source.id === record.sourceId)) {
        return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      }
      if (directory !== null) {
        try {
          const info = await lstat(directory);
          if (!info.isDirectory() || info.isSymbolicLink()) {
            return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
          }
        } catch {
          return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
        }
      }
      const inboxes = Object.fromEntries(
        Object.entries(readRecord(this.preferences.inboxes))
          .filter(([, value]) => typeof value === 'string'),
      ) as Record<string, string>;
      if (directory === null) delete inboxes[record.sourceId];
      else inboxes[record.sourceId] = directory;
      const previousPreferences = this.preferences;
      this.preferences = { ...this.preferences, inboxes };
      try {
        await this.persistPreferences();
      } catch {
        this.preferences = previousPreferences;
        this.syncMonitor();
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save source inbox.' };
      }
      this.directoryErrors.delete(record.sourceId);
      for (const key of [...this.inboxCursors.keys()]) {
        if (key.startsWith(`${record.sourceId}\0`)) this.inboxCursors.delete(key);
      }
      this.syncMonitor();
      return { ok: true };
    });
  }

  async saveStaleAfter(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (
        Object.keys(record).some((key) => key !== 'seconds')
        || typeof record.seconds !== 'number' || !Number.isInteger(record.seconds)
        || record.seconds < 30 || record.seconds > 86400
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      let nextMonitoring: MonitoringSettings;
      try {
        nextMonitoring = validateMonitoring({ ...this.monitoring, staleAfterSeconds: record.seconds });
      } catch {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save stale threshold.' };
      }
      this.syncMonitor();
      return { ok: true };
    });
  }

  async saveSourceProfile(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (
        Object.keys(record).some((key) => !['sourceId', 'profile'].includes(key))
        || typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const profile = parseSourceProfile(record.profile);
      if (!profile) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      if (!this.sources.some((source) => source.id === record.sourceId)) {
        return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      }
      const oldProfile = profileFor(this.monitoring, record.sourceId);
      let nextMonitoring: MonitoringSettings;
      try {
        nextMonitoring = validateMonitoring({
          ...this.monitoring,
          profiles: { ...this.monitoring.profiles, [record.sourceId]: profile },
        });
      } catch {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        this.syncMonitor();
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save source profile.' };
      }
      if (JSON.stringify(oldProfile) !== JSON.stringify(profileFor(nextMonitoring, record.sourceId))) {
        this.authReports.delete(record.sourceId);
      }
      this.syncMonitor();
      return { ok: true };
    });
  }

  async setAlias(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      const parsed = parseAliasRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed.request);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      let nextExperience: ExperienceSettings;
      try {
        nextExperience = validateExperience(withAlias(this.experience, session.id, parsed.title));
      } catch {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const previousExperience = this.experience;
      const previousPreferences = this.preferences;
      this.experience = nextExperience;
      this.preferences = { ...this.preferences, experience: nextExperience };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previousExperience;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save session alias.' };
      }
      return { ok: true };
    });
  }

  private async resolveLaunchLevel(source: SourceConfig): Promise<'unsupported' | 'application'> {
    const profile = this.launchProfileFor(source.id);
    if (typeof profile.appPath !== 'string' || !profile.appPath || typeof profile.appKey !== 'string') {
      return 'unsupported';
    }
    const inspect = this.deps.inspectApplication ?? inspectApplication;
    const evidence = await inspect(source.adapter, profile.appPath).catch(() => undefined);
    if (!evidence || evidence.adapter !== source.adapter) return 'unsupported';
    return launchCapability(source.adapter, '', profile, evidence).level === 'unsupported'
      ? 'unsupported'
      : 'application';
  }

  async checkSource(raw: unknown): Promise<import('@happier-dev/protocol').ExternalSourcesCheckSourceResponseV1> {
    return this.serial(async () => {
      if (
        !raw || typeof raw !== 'object' || Array.isArray(raw)
        || Object.keys(raw as Record<string, unknown>).some((key) => key !== 'sourceId')
        || typeof (raw as Record<string, unknown>).sourceId !== 'string'
        || !(raw as Record<string, unknown>).sourceId
        || ((raw as Record<string, unknown>).sourceId as string).length > 1024
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const sourceId = (raw as { sourceId: string }).sourceId;
      await this.initialize();
      await this.refresh(this.nowMs());
      const source = this.sources.find((candidate) => candidate.id === sourceId);
      if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      const profile = profileFor(this.monitoring, source.id);
      const checkAuth = this.deps.inspectAuthentication ?? inspectAuthentication;
      let auth: AuthReport;
      try {
        auth = await checkAuth(source.adapter, profile);
      } catch {
        auth = { ...authForProfile(source.adapter, profile), state: 'error', code: 'spawn-error' };
      }
      this.authReports.set(source.id, auth);
      const nowMs = this.nowMs();
      const transport = transportHealth(
        source,
        this.store.sessions,
        this.monitoring,
        this.connections()[source.id],
        nowMs / 1000,
      );
      const launch = { level: await this.resolveLaunchLevel(source) };
      return {
        ok: true,
        report: {
          sourceId: source.id,
          adapter: source.adapter,
          transport,
          auth,
          launch,
        },
      };
    });
  }

  async setLaunchApp(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (
        Object.keys(record).some((key) => !['sourceId', 'appPath'].includes(key))
        || typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024
        || typeof record.appPath !== 'string' || !record.appPath || record.appPath.length > 4096
        || CONTROL_CHARS.test(record.appPath)
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      const source = this.sources.find((candidate) => candidate.id === record.sourceId);
      if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      if (!isAbsolute(record.appPath)) {
        return { ok: false, errorCode: 'unsupported', error: 'Application verification failed.' };
      }
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const evidence = await inspect(source.adapter, record.appPath).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter) {
        return { ok: false, errorCode: 'unsupported', error: 'Application verification failed.' };
      }
      this.pendingLaunchTests.delete(source.id);
      const saved = await this.persistLaunchProfile(source.id, { appPath: evidence.appPath });
      return saved
        ? { ok: true }
        : { ok: false, errorCode: 'internal_error', error: 'Unable to save launch application.' };
    });
  }

  async verifyLaunchApp(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (
        !raw || typeof raw !== 'object' || Array.isArray(raw)
        || Object.keys(raw as Record<string, unknown>).some((key) => key !== 'sourceId')
        || typeof (raw as Record<string, unknown>).sourceId !== 'string'
        || !(raw as Record<string, unknown>).sourceId
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const sourceId = (raw as { sourceId: string }).sourceId;
      await this.initialize();
      const source = this.sources.find((candidate) => candidate.id === sourceId);
      if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      const profile = this.launchProfileFor(source.id);
      if (typeof profile.appPath !== 'string' || !profile.appPath) {
        return { ok: false, errorCode: 'unsupported', error: 'No application is configured.' };
      }
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const evidence = await inspect(source.adapter, profile.appPath).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter) {
        return { ok: false, errorCode: 'unsupported', error: 'Application verification failed.' };
      }
      const open = this.deps.openExternal ?? defaultOpenExternal;
      const opened = await open({ appPath: evidence.appPath }).catch(() => false);
      if (!opened) {
        return { ok: false, errorCode: 'launch_failed', error: 'Unable to open the external application.' };
      }
      const fresh = await inspect(source.adapter, evidence.appPath).catch(() => undefined);
      if (!fresh || fresh.key !== evidence.key) {
        return { ok: false, errorCode: 'unsupported', error: 'Application changed during verification.' };
      }
      let verified: LaunchProfile;
      try {
        verified = verifiedApplication(profile, fresh);
      } catch {
        return { ok: false, errorCode: 'unsupported', error: 'Application verification failed.' };
      }
      this.pendingLaunchTests.delete(source.id);
      const saved = await this.persistLaunchProfile(source.id, verified);
      return saved
        ? { ok: true }
        : { ok: false, errorCode: 'internal_error', error: 'Unable to save launch application.' };
    });
  }

  async prepareSessionJump(raw: unknown): Promise<import('@happier-dev/protocol').ExternalSourceSessionJumpPrepareResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const source = this.sources.find((candidate) => candidate.id === session.sourceId);
      if (!source || !source.enabled) {
        return { ok: false, errorCode: 'unsupported', error: 'Source is not enabled.' };
      }
      const url = codexSessionURL(source.adapter, session.sessionId);
      if (!url) {
        return { ok: false, errorCode: 'unsupported', error: 'This source has no verified exact session link.' };
      }
      const profile = this.launchProfileFor(source.id);
      if (typeof profile.appPath !== 'string' || !profile.appPath || typeof profile.appKey !== 'string') {
        return { ok: false, errorCode: 'unsupported', error: 'Configured application verification failed.' };
      }
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const evidence = await inspect(source.adapter, profile.appPath).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter
        || launchCapability(source.adapter, session.sessionId, profile, evidence).level === 'unsupported') {
        return { ok: false, errorCode: 'unsupported', error: 'Configured application verification failed.' };
      }
      const open = this.deps.openExternal ?? defaultOpenExternal;
      const opened = await open({ url }).catch(() => false);
      if (!opened) {
        return { ok: false, errorCode: 'launch_failed', error: 'Unable to open the external application.' };
      }
      this.prunePendingLaunchTests();
      const token = randomUUID();
      this.pendingLaunchTests.set(source.id, {
        token,
        key: evidence.key,
        sessionId: session.sessionId,
        adapter: source.adapter,
        expiresAtMs: this.nowMs() + 10 * 60 * 1000,
      });
      return { ok: true, token };
    });
  }

  async confirmSessionJump(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (
        Object.keys(record).some((key) => !['sourceId', 'token'].includes(key))
        || typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024
        || typeof record.token !== 'string' || !record.token || record.token.length > 200
      ) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      const source = this.sources.find((candidate) => candidate.id === record.sourceId);
      if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      this.prunePendingLaunchTests();
      const pending = this.pendingLaunchTests.get(source.id);
      if (!pending || pending.token !== record.token || pending.adapter !== source.adapter) {
        return { ok: false, errorCode: 'stale_target', error: 'Session jump confirmation has expired.' };
      }
      const profile = this.launchProfileFor(source.id);
      if (typeof profile.appPath !== 'string' || !profile.appPath) {
        return { ok: false, errorCode: 'unsupported', error: 'No application is configured.' };
      }
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const evidence = await inspect(source.adapter, profile.appPath).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter || evidence.key !== pending.key) {
        return { ok: false, errorCode: 'stale_target', error: 'Application changed during verification.' };
      }
      let verified: LaunchProfile;
      try {
        verified = verifiedSession(profile, evidence, pending.sessionId);
      } catch {
        return { ok: false, errorCode: 'unsupported', error: 'Session verification failed.' };
      }
      this.pendingLaunchTests.delete(source.id);
      const saved = await this.persistLaunchProfile(source.id, verified);
      return saved
        ? { ok: true }
        : { ok: false, errorCode: 'internal_error', error: 'Unable to save session jump.' };
    });
  }

  private legacyMigrationCurrentState() {
    return {
      preferences: this.preferences,
      sources: this.sources,
      sourcesConfigured: this.sourcesConfigured,
      monitoring: this.monitoring,
      experience: this.experience,
      configurationIssues: this.configurationIssues.map((issue) => `${issue.file}:${issue.code}`),
    };
  }

  private async reloadConfigAfterMigration(): Promise<void> {
    const loaded = await this.config.initialize();
    this.preferences = { ...loaded.preferences };
    this.configurationIssues = loaded.issues;
    this.applyLoadedSources(loaded);
    try { this.monitoring = validateMonitoring(this.preferences.monitoring ?? {}); }
    catch { this.monitoring = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} }; }
    try { this.experience = validateExperience(this.preferences.experience ?? {}); }
    catch { this.experience = validateExperience({}); }
  }

  async previewLegacyMigration(raw: unknown): Promise<ExternalSourcesLegacyMigrationPreviewResponseV1> {
    return this.serial(async () => {
      await this.initialize();
      return await this.legacyMigration.preview(raw, this.legacyMigrationCurrentState());
    });
  }

  async applyLegacyMigration(raw: unknown): Promise<ExternalSourcesLegacyMigrationApplyResponseV1> {
    return this.serial(async () => {
      await this.initialize();
      const result = await this.legacyMigration.apply(raw, this.legacyMigrationCurrentState());
      if (result.ok && result.changed) {
        try {
          await this.reloadConfigAfterMigration();
          this.notificationRebaseline = true;
        } catch {
          return { ok: false, errorCode: 'internal_error', error: 'Legacy migration applied but state reload failed.' };
        }
      }
      return result;
    });
  }

  async getLegacyMigrationState(raw: unknown): Promise<ExternalSourcesLegacyMigrationStateResponseV1> {
    if (raw !== undefined && raw !== null) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw as Record<string, unknown>).length > 0) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
    }
    return this.serial(async () => {
      await this.initialize();
      return await this.legacyMigration.getState();
    });
  }

  async rollbackLegacyMigration(raw: unknown): Promise<ExternalSourcesLegacyMigrationRollbackResponseV1> {
    return this.serial(async () => {
      await this.initialize();
      const result = await this.legacyMigration.rollback(raw, this.legacyMigrationCurrentState());
      if (result.ok) {
        try {
          await this.reloadConfigAfterMigration();
          this.notificationRebaseline = true;
        } catch {
          return { ok: false, errorCode: 'internal_error', error: 'Legacy migration rolled back but state reload failed.' };
        }
      } else if (result.errorCode === 'internal_error') {
        try {
          await this.reloadConfigAfterMigration();
        } catch {
          // Keep the original error; a restart can re-read the idempotent rollback state.
        }
      }
      return result;
    });
  }

  async migrateLegacyHookConfig(raw: unknown): Promise<ExternalSourcesLegacyHookMigrationResponseV1> {
    return this.serial(async () => {
      await this.initialize();
      return await buildLegacyHookMigration(raw, {
        source: (sourceId) => this.sources.find((candidate) => candidate.id === sourceId),
        bridgeExecutablePath: this.deps.bridgeExecutablePath ?? process.execPath,
        resolveRoot: async (sourceId) => {
          const inboxes = this.inboxes();
          const configured = inboxes[sourceId];
          if (configured) return configured;
          return this.root;
        },
        platform: (this.deps.platform as NodeJS.Platform | undefined) ?? process.platform,
        root: this.root,
      });
    });
  }

  async exportSourceConfig(raw: unknown): Promise<ExternalSourcesExportSourceConfigResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (Object.keys(record).some((key) => !['sourceId', 'variant', 'directory'].includes(key))) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      if (typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      if (record.variant !== undefined && record.variant !== 'v1' && record.variant !== 'v2') {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      let outputDirectory: string | null = null;
      if (record.directory !== undefined) {
        if (
          typeof record.directory !== 'string' || !record.directory.trim()
          || record.directory.length > 4096 || CONTROL_CHARS.test(record.directory)
          || !isAbsolute(record.directory)
        ) {
          return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
        }
        outputDirectory = record.directory;
      }
      await this.initialize();
      const source = this.sources.find((candidate) => candidate.id === record.sourceId);
      if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
      if (!['codex', 'claude-code', 'claude-cowork', 'opencode'].includes(source.adapter)) {
        return { ok: false, errorCode: 'unsupported', error: 'This source has no local access export.' };
      }
      if (source.adapter !== 'opencode' && record.variant !== undefined) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }

      const bridgePath = this.deps.bridgeExecutablePath ?? process.execPath;
      if (
        typeof bridgePath !== 'string' || !bridgePath || bridgePath.length > 4096
        || CONTROL_CHARS.test(bridgePath) || !isAbsolute(bridgePath)
      ) {
        return { ok: false, errorCode: 'bridge_unavailable', error: 'Bridge executable path is unavailable.' };
      }
      try {
        const info = await lstat(bridgePath);
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('not_file');
        await access(bridgePath, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      } catch {
        return { ok: false, errorCode: 'bridge_unavailable', error: 'Bridge executable path is unavailable.' };
      }

      const inboxes = Object.fromEntries(
        Object.entries(readRecord(this.preferences.inboxes))
          .filter(([, value]) => typeof value === 'string'),
      ) as Record<string, string>;
      const configuredInbox = typeof inboxes[source.id] === 'string' ? inboxes[source.id]!.trim() : '';
      let root: string;
      if (configuredInbox) {
        if (
          configuredInbox.length > 4096 || CONTROL_CHARS.test(configuredInbox)
          || !isAbsolute(configuredInbox)
        ) {
          return { ok: false, errorCode: 'inbox_unavailable', error: 'Configured inbox directory is unavailable.' };
        }
        try {
          const info = await lstat(configuredInbox);
          if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
        } catch {
          return { ok: false, errorCode: 'inbox_unavailable', error: 'Configured inbox directory is unavailable.' };
        }
        root = configuredInbox;
      } else {
        root = this.root;
        try {
          const info = await lstat(root);
          if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
        } catch {
          try {
            await mkdir(root, { recursive: true, mode: 0o700 });
            const info = await lstat(root);
            if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
          } catch {
            return { ok: false, errorCode: 'inbox_unavailable', error: 'Default inbox directory is unavailable.' };
          }
        }
      }

      let artifact;
      try {
        artifact = buildSourceAccessExport({
          sourceId: source.id,
          adapter: source.adapter,
          bridgePath,
          root,
          platform: (this.deps.platform as NodeJS.Platform | undefined) ?? process.platform,
          ...(source.adapter === 'opencode' ? { opencodeVariant: record.variant === 'v1' ? 'v1' as const : 'v2' as const } : {}),
        });
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'Unable to generate source access files.' };
      }
      if (!artifact) {
        return { ok: false, errorCode: 'unsupported', error: 'This source has no local access export.' };
      }

      let saved = false;
      if (outputDirectory !== null) {
        try {
          const outputInfo = await lstat(outputDirectory);
          if (!outputInfo.isDirectory() || outputInfo.isSymbolicLink()) throw new Error('not_directory');
        } catch {
          return { ok: false, errorCode: 'output_unavailable', error: 'Export directory is unavailable.' };
        }
        try {
          const bytes = artifact.encoding === 'base64'
            ? Buffer.from(artifact.content, 'base64')
            : Buffer.from(artifact.content, 'utf8');
          await writePrivateFile(join(outputDirectory, artifact.fileName), bytes);
          saved = true;
        } catch {
          return { ok: false, errorCode: 'output_unavailable', error: 'Unable to write export file.' };
        }
      }
      return { ok: true, artifact, saved };
    });
  }
}

function validateActionRequest(raw: unknown): ExternalSourceSessionActionRequestV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['sourceId', 'sessionId', 'runId'].includes(key))) return null;
  if (typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024) return null;
  if (typeof record.sessionId !== 'string' || !record.sessionId || record.sessionId.length > 1024) return null;
  if (record.runId !== undefined && (typeof record.runId !== 'string' || !record.runId || record.runId.length > 1024)) {
    return null;
  }
  return {
    sourceId: record.sourceId,
    sessionId: record.sessionId,
    ...(typeof record.runId === 'string' ? { runId: record.runId } : {}),
  };
}

export function defaultExternalSourcesRoot(happyHomeDir: string): string {
  return join(happyHomeDir, 'external-sources');
}
