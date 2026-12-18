import type { SourceConfig, SessionState, PetEvent } from './types';
import type { MonitoringSettings } from './monitoringTypes';
import { profileFor } from './monitoring';
import { receiptConfirmsRead, type SourceReceipt } from './experience';
import { writeEvent } from './eventStore';
import { sanitizeTitle } from './title';
import {
  readCodexConversationMetadata,
  type CodexConversationMetadata,
  type CodexReadReceipt,
} from './codexArchives';
import {
  ClaudeDesktopLiveReader,
  type ClaudeDesktopHealth,
  type ClaudeDesktopLiveOptions,
  type ClaudeDesktopSession,
} from './claudeDesktopLive';
import {
  OpenCodeLiveReader,
  type LiveHealth,
  type OpenCodeLiveOptions,
} from './opencodeLive';
import { claudeDesktopScope, mergeRuntimeSessionViews } from './runtimeSessionViews';
import { SourceFocusTracker, type SourceFocusTrackerOptions } from './sourceFocus';

export interface ClaudeLiveReaderLike {
  poll(): void | Promise<void>;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export interface OpenCodeLiveReaderLike {
  poll(): void | Promise<void>;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export type SourceObservationOptions = Readonly<{
  /** Parent home whose `.codex` directory holds Codex-owned metadata. */
  codexHome?: string;
  /** Parent home whose `.claude/sessions` directory holds status-only Codex/Desktop records. */
  claudeHome?: string;
  claudeDesktopSessionsRoot?: string;
  claudeCoworkSessionsRoot?: string;
  inspectClaudeProcess?: ClaudeDesktopLiveOptions['inspectProcess'];
  focus?: Readonly<{
    enabled: boolean;
    frontmostApplicationPath?: () => Promise<string | undefined>;
    resolveApplicationPath?: SourceFocusTrackerOptions['resolveApplicationPath'];
  }>;
  readCodexMetadata?: typeof readCodexConversationMetadata;
  createClaudeReader?: (options: ClaudeDesktopLiveOptions) => ClaudeLiveReaderLike;
  createOpenCodeReader?: (options: OpenCodeLiveOptions) => OpenCodeLiveReaderLike;
  writeEvent?: typeof writeEvent;
  codexMetadataIntervalMs?: number;
}>;

export type SourceMonitorOptions = Readonly<{
  root: string;
  nowMs: () => number;
  getSessionIds: (sourceId: string) => string[];
  observation?: SourceObservationOptions;
}>;

type ClaudeEntry = {
  reader: ClaudeLiveReaderLike;
  metadata: ClaudeDesktopSession[];
  observed: Map<string, number>;
  runtime: SessionState[];
  health?: ClaudeDesktopHealth & { recognizedSessions?: number };
};

type OpenCodeEntry = {
  binary: string;
  reader: OpenCodeLiveReaderLike;
  health?: LiveHealth;
};

type MonitorConfig = Readonly<{
  sources: readonly SourceConfig[];
  monitoring: MonitoringSettings;
  inboxes: Readonly<Record<string, string>>;
}>;

type ReceiptBaseline = Readonly<{ runId: string; sequence: number; receipt: SourceReceipt }>;

function inboxConfigured(inboxes: Readonly<Record<string, string>>, sourceId: string): boolean {
  const value = inboxes[sourceId];
  return typeof value === 'string' && value.length > 0;
}

function isDisposedError(error: unknown): boolean {
  return error instanceof Error && /paused|disposed/i.test(error.message);
}

/**
 * Owns all read-only source observation for the local sidecar: Codex display/archive/read metadata,
 * Claude Desktop Code status reconnect, OpenCode loopback metadata + event stream, and focus-watch
 * read acknowledgements. It never writes to a source-owned directory; the only files it writes are
 * event files inside the Happier-owned external-sources inbox.
 */
export class ExternalSourceMonitor {
  private sources: readonly SourceConfig[] = [];
  private monitoring: MonitoringSettings = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
  private inboxes: Readonly<Record<string, string>> = {};
  private readonly sourceAdapters = new Map<string, string>();
  private readonly claude = new Map<string, ClaudeEntry>();
  private readonly openCode = new Map<string, OpenCodeEntry>();
  private titles: Record<string, string> = {};
  private archives: Record<string, boolean> = {};
  private codexReceipts: Record<string, CodexReadReceipt> = {};
  private readonly receiptBaselines = new Map<string, ReceiptBaseline>();
  private pendingViewed: Record<string, Record<string, number>> = {};
  private nextCodexMetadataAt = 0;
  private notificationRebaseline = false;
  private paused = false;
  private disposed = false;
  private epoch = 0;
  private readonly focus: SourceFocusTracker | null;

  constructor(private readonly options: SourceMonitorOptions) {
    const observation = options.observation;
    this.focus = observation?.focus
      ? new SourceFocusTracker({
        enabled: observation.focus.enabled,
        nowMs: options.nowMs,
        ...(observation.focus.frontmostApplicationPath ? { frontmostApplicationPath: observation.focus.frontmostApplicationPath } : {}),
        resolveApplicationPath: observation.focus.resolveApplicationPath ?? (async () => undefined),
      })
      : null;
  }

  private get observation(): SourceObservationOptions | undefined {
    return this.options.observation;
  }

  private clearSourceState(sourceId: string): void {
    const claude = this.claude.get(sourceId);
    if (claude) {
      claude.reader.dispose();
      this.claude.delete(sourceId);
    }
    const openCode = this.openCode.get(sourceId);
    if (openCode) {
      openCode.reader.dispose();
      this.openCode.delete(sourceId);
    }
    const prefix = `${sourceId}\0`;
    if (Object.keys(this.titles).some((key) => key.startsWith(prefix))) {
      this.titles = Object.fromEntries(Object.entries(this.titles).filter(([key]) => !key.startsWith(prefix)));
    }
    // Keep last-known archive flags when a source is disabled or removed so archived history
    // stays excluded; reset() clears all source metadata on explicit reset/restore.
    if (Object.keys(this.codexReceipts).some((key) => key.startsWith(prefix))) {
      this.codexReceipts = Object.fromEntries(Object.entries(this.codexReceipts).filter(([key]) => !key.startsWith(prefix)));
    }
    for (const key of [...this.receiptBaselines.keys()]) {
      if (key.startsWith(prefix)) this.receiptBaselines.delete(key);
    }
    if (Object.hasOwn(this.pendingViewed, sourceId)) {
      const next = { ...this.pendingViewed };
      delete next[sourceId];
      this.pendingViewed = next;
    }
  }

  private claudeObservationAllowed(sourceId: string): boolean {
    if (!this.observation?.claudeHome) return false;
    if (inboxConfigured(this.inboxes, sourceId)) return false;
    return this.sources.some((source) => source.id === sourceId && source.enabled && source.adapter === 'claude-code');
  }

  private openCodeBinaryFor(sourceId: string): string | undefined {
    if (inboxConfigured(this.inboxes, sourceId)) return undefined;
    const source = this.sources.find((candidate) => candidate.id === sourceId && candidate.enabled && candidate.adapter === 'opencode');
    if (!source) return undefined;
    const profile = profileFor(this.monitoring, source.id);
    if (profile.entrypoint !== 'desktop') return undefined;
    return typeof profile.cliPath === 'string' && profile.cliPath.length > 0 ? profile.cliPath : undefined;
  }

  /** Reconciles active readers with the current source settings. Disposes readers that are no longer allowed. */
  sync(config: MonitorConfig): void {
    if (this.disposed) return;
    const previousAdapters = new Map(this.sourceAdapters);
    const currentAdapters = new Map(config.sources.map((source) => [source.id, source.adapter]));
    for (const [id, adapter] of previousAdapters) {
      if (!currentAdapters.has(id) || currentAdapters.get(id) !== adapter) this.clearSourceState(id);
    }
    this.sourceAdapters.clear();
    for (const [id, adapter] of currentAdapters) this.sourceAdapters.set(id, adapter);
    this.sources = config.sources;
    this.monitoring = config.monitoring;
    this.inboxes = config.inboxes;

    const enabledIds = new Set(config.sources.filter((source) => source.enabled).map((source) => source.id));
    for (const source of config.sources) {
      if (!source.enabled) {
        this.clearSourceState(source.id);
      }
    }
    for (const source of config.sources) {
      if (!enabledIds.has(source.id)) continue;
      const claudeAllowed = this.claudeObservationAllowed(source.id);
      if (source.adapter === 'claude-code' && !claudeAllowed
        && (this.claude.has(source.id) || Object.keys(this.titles).some((key) => key.startsWith(`${source.id}\0`)))) {
        const hadReader = this.claude.has(source.id);
        if (hadReader) {
          this.clearSourceState(source.id);
        } else {
          const prefix = `${source.id}\0`;
          this.titles = Object.fromEntries(Object.entries(this.titles).filter(([key]) => !key.startsWith(prefix)));
        }
      }
      const openCodeBinary = this.openCodeBinaryFor(source.id);
      const existingOpenCode = this.openCode.get(source.id);
      if (!openCodeBinary && existingOpenCode) {
        this.clearSourceState(source.id);
      } else if (openCodeBinary && existingOpenCode && existingOpenCode.binary !== openCodeBinary) {
        this.clearSourceState(source.id);
      }
    }

    if (!this.observation) return;
    for (const source of config.sources) {
      if (!enabledIds.has(source.id)) continue;
      if (this.claudeObservationAllowed(source.id) && !this.claude.has(source.id)) {
        this.startClaudeReader(source);
      }
      const binary = this.openCodeBinaryFor(source.id);
      if (binary && !this.openCode.has(source.id)) {
        this.startOpenCodeReader(source, binary);
      }
    }
  }

  private startClaudeReader(source: SourceConfig): void {
    const observation = this.observation!;
    const sourceId = source.id;
    const entry: ClaudeEntry = {
      reader: undefined as unknown as ClaudeLiveReaderLike,
      metadata: [],
      observed: new Map(),
      runtime: [],
    };
    const current = (reader: ClaudeLiveReaderLike): boolean => (
      !this.disposed
      && !this.paused
      && this.claude.get(sourceId)?.reader === reader
      && this.claudeObservationAllowed(sourceId)
    );
    const reader = (observation.createClaudeReader ?? ((options) => new ClaudeDesktopLiveReader(options)))({
      home: observation.claudeHome!,
      sourceId,
      ...(observation.inspectClaudeProcess ? { inspectProcess: observation.inspectClaudeProcess } : {}),
      onSessions: (metadata) => {
        if (!current(reader)) return;
        entry.metadata = metadata;
        for (const item of metadata) entry.observed.set(item.sessionId, item.statusUpdatedAt);
        while (entry.observed.size > 1000) {
          const oldest = entry.observed.keys().next().value;
          if (oldest === undefined) break;
          entry.observed.delete(oldest);
        }
        const active = new Set(metadata.filter((item) => item.status !== 'idle').map((item) => item.sessionId));
        entry.runtime = entry.runtime.filter((item) => active.has(item.sessionId));
      },
      onEvents: async (events) => {
        if (!current(reader)) return;
        const rows = new Map(entry.runtime.map((item) => [item.id, item]));
        for (const event of events) {
          const id = `${sourceId}\0${event.sessionId}`;
          rows.set(id, {
            id,
            sourceId,
            sessionId: event.sessionId,
            runId: event.runId,
            sequence: event.sequence,
            kind: event.kind,
            updatedAt: Number(event.occurredAt),
            eventIds: [],
            retiredRuns: [],
            ...(event.title ? { title: event.title } : {}),
          });
        }
        entry.runtime = [...rows.values()];
      },
      onTitles: (titles) => {
        if (!current(reader)) return;
        let changed = false;
        for (const [id, title] of Object.entries(titles)) {
          const clean = sanitizeTitle(title);
          if (!clean) continue;
          const key = `${sourceId}\0${id}`;
          if (this.titles[key] !== clean) {
            this.titles[key] = clean;
            changed = true;
          }
        }
        void changed;
      },
      onHealth: (health) => {
        if (!current(reader)) return;
        const count = entry.metadata.length;
        entry.health = {
          ...health,
          state: health.state === 'connected' && count > 0 ? 'connected' : 'unavailable',
          recognizedSessions: count,
        };
      },
    });
    entry.reader = reader;
    if (this.paused) reader.pause();
    this.claude.set(sourceId, entry);
  }

  private startOpenCodeReader(source: SourceConfig, binary: string): void {
    const observation = this.observation!;
    const sourceId = source.id;
    const entry: OpenCodeEntry = {
      binary,
      reader: undefined as unknown as OpenCodeLiveReaderLike,
    };
    const current = (reader: OpenCodeLiveReaderLike): boolean => (
      !this.disposed
      && !this.paused
      && this.openCode.get(sourceId)?.reader === reader
      && this.openCodeBinaryFor(sourceId) === binary
    );
    const reader = (observation.createOpenCodeReader ?? ((options) => new OpenCodeLiveReader(options)))({
      binary,
      sourceId,
      onTitles: (titles) => {
        if (!current(reader)) return;
        for (const [id, title] of Object.entries(titles)) {
          const clean = sanitizeTitle(title);
          if (clean) this.titles[`${sourceId}\0${id}`] = clean;
        }
      },
      getSessionIds: () => this.options.getSessionIds(sourceId),
      onViewed: (viewed) => {
        if (!current(reader)) return;
        this.pendingViewed = {
          ...this.pendingViewed,
          [sourceId]: { ...(this.pendingViewed[sourceId] ?? {}), ...viewed },
        };
      },
      onArchives: (flags) => {
        if (!current(reader)) return;
        for (const [id, archived] of Object.entries(flags)) {
          this.archives[`${sourceId}\0${id}`] = archived;
        }
      },
      onEvents: async (events: PetEvent[], baseline) => {
        if (!current(reader)) throw new Error('Connection paused');
        if (baseline) this.notificationRebaseline = true;
        const publish = observation.writeEvent ?? writeEvent;
        for (const event of events) {
          if (!current(reader)) throw new Error('Connection paused');
          await publish(this.options.root, event);
        }
      },
      onHealth: (health) => {
        if (!current(reader)) return;
        entry.health = health;
      },
    });
    entry.reader = reader;
    if (this.paused) reader.pause();
    this.openCode.set(sourceId, entry);
  }

  /** Starts queued polls for all active readers; readers own throttling and stale-response checks. */
  poll(): void {
    if (this.disposed || this.paused) return;
    for (const entry of this.claude.values()) {
      entry.reader.resume();
      try {
        const pending = entry.reader.poll();
        if (pending && typeof (pending as Promise<void>).catch === 'function') {
          void (pending as Promise<void>).catch((error) => {
            if (!isDisposedError(error)) void error;
          });
        }
      } catch {
        // A failed poll degrades health inside the reader and never changes session facts.
      }
    }
    for (const entry of this.openCode.values()) {
      entry.reader.resume();
      try {
        const pending = entry.reader.poll();
        if (pending && typeof (pending as Promise<void>).catch === 'function') {
          void (pending as Promise<void>).catch((error) => {
            if (!isDisposedError(error)) void error;
          });
        }
      } catch {
        // A failed poll degrades health inside the reader and never changes session facts.
      }
    }
  }

  /** Reads explicit Codex title/archive/read metadata. Never opens transcripts or mutates source files. */
  async refreshCodexMetadata(sessions: readonly SessionState[], nowMs: number): Promise<boolean> {
    const observation = this.observation;
    if (this.disposed || !observation?.codexHome) return false;
    const interval = observation.codexMetadataIntervalMs ?? 2000;
    if (nowMs < this.nextCodexMetadataAt) return false;
    this.nextCodexMetadataAt = nowMs + interval;
    const codexSources = new Set(this.sources.filter((source) => source.adapter === 'codex').map((source) => source.id));
    const configuredSources = new Set(this.sources.map((source) => source.id));
    // Disabled and removed sources can still own non-archived history; read last-known
    // archive/title metadata for their sessions without starting any live reader. Clean
    // installs have no sessions, so this still performs no reads until a source has run.
    const targets = sessions.filter((session) => (
      codexSources.has(session.sourceId) || !configuredSources.has(session.sourceId)
    ));
    if (targets.length === 0) {
      this.codexReceipts = {};
      this.receiptBaselines.clear();
      return true;
    }
    const epoch = this.epoch;
    let metadata: CodexConversationMetadata;
    try {
      metadata = await (observation.readCodexMetadata ?? readCodexConversationMetadata)(
        observation.codexHome,
        targets.map((session) => session.sessionId),
      );
    } catch {
      metadata = { archives: {}, titles: {} };
    }
    if (this.disposed || epoch !== this.epoch) return false;
    const nextTitles = { ...this.titles };
    for (const session of targets) {
      const title = sanitizeTitle(metadata.titles[session.sessionId]);
      if (title) nextTitles[session.id] = title;
    }
    this.titles = nextTitles;
    const nextArchives = { ...this.archives };
    for (const session of targets) {
      if (Object.hasOwn(metadata.archives, session.sessionId)) {
        nextArchives[session.id] = metadata.archives[session.sessionId] === true;
      }
    }
    this.archives = nextArchives;
    const receipts: Record<string, CodexReadReceipt> = {};
    for (const session of targets) {
      const receipt = metadata.receipts?.[session.sessionId];
      if (receipt) receipts[session.id] = receipt;
    }
    this.codexReceipts = receipts;
    return true;
  }

  /** Returns terminal sessions whose source receipt changed after the unread baseline was observed. */
  consumeCodexReceipts(sessions: readonly SessionState[]): SessionState[] {
    if (this.disposed) return [];
    const confirmed: SessionState[] = [];
    const tracked = new Set<string>();
    for (const session of sessions) {
      const receipt = this.codexReceipts[session.id];
      if (!receipt) continue;
      tracked.add(session.id);
      const baseline = this.receiptBaselines.get(session.id);
      if (!baseline || baseline.runId !== session.runId || baseline.sequence !== session.sequence) {
        this.receiptBaselines.set(session.id, { runId: session.runId, sequence: session.sequence, receipt });
        continue;
      }
      if (receiptConfirmsRead(baseline.receipt, receipt)) {
        confirmed.push(session);
        this.receiptBaselines.delete(session.id);
      }
    }
    for (const key of [...this.receiptBaselines.keys()]) {
      if (!tracked.has(key)) this.receiptBaselines.delete(key);
    }
    return confirmed;
  }

  takeViewed(): Record<string, Record<string, number>> {
    const current = this.pendingViewed;
    this.pendingViewed = {};
    return current;
  }

  consumeNotificationRebaseline(): boolean {
    const value = this.notificationRebaseline;
    this.notificationRebaseline = false;
    return value;
  }

  archivesSnapshot(): Record<string, boolean> {
    return { ...this.archives };
  }

  /** Merges ephemeral runtime-only view rows and source-owned display titles over durable sessions. */
  sessionViews(stored: readonly SessionState[]): SessionState[] {
    let rows: SessionState[] = [...stored];
    for (const [sourceId, entry] of this.claude) {
      if (!this.claudeObservationAllowed(sourceId)) continue;
      rows = mergeRuntimeSessionViews(rows, sourceId, entry.metadata, entry.runtime);
    }
    return rows.map((session) => {
      const title = Object.hasOwn(this.titles, session.id) ? this.titles[session.id] : undefined;
      return title ? { ...session, title } : session;
    });
  }

  sourceLive(source: SourceConfig, storedSessions: readonly SessionState[]) {
    if (!this.observation || !source.enabled) return undefined;
    if (source.adapter === 'claude-code') {
      if (!this.claudeObservationAllowed(source.id)) return undefined;
      const entry = this.claude.get(source.id);
      if (!entry?.health) return undefined;
      return {
        ...entry.health,
        observedSessionIds: claudeDesktopScope(storedSessions, source.id, entry.metadata, entry.observed),
      };
    }
    if (source.adapter === 'opencode') {
      const entry = this.openCode.get(source.id);
      return entry?.health;
    }
    return undefined;
  }

  observeFocus(
    sessions: readonly SessionState[],
    sources: readonly SourceConfig[],
    archives: Readonly<Record<string, boolean>>,
  ): SessionState[] {
    if (this.disposed || this.paused || !this.focus) return [];
    return this.focus.observe(sessions, sources, archives);
  }

  interruptFocus(): void {
    this.focus?.interrupt();
  }

  pause(): void {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.epoch++;
    for (const entry of this.claude.values()) entry.reader.pause();
    for (const entry of this.openCode.values()) entry.reader.pause();
  }

  resume(): void {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    this.epoch++;
    for (const entry of this.claude.values()) entry.reader.resume();
    for (const entry of this.openCode.values()) entry.reader.resume();
  }

  reset(): void {
    this.epoch++;
    for (const id of [...this.claude.keys()]) this.clearSourceState(id);
    for (const id of [...this.openCode.keys()]) this.clearSourceState(id);
    for (const id of [...this.sourceAdapters.keys()]) this.clearSourceState(id);
    this.sourceAdapters.clear();
    this.titles = {};
    this.archives = {};
    this.codexReceipts = {};
    this.receiptBaselines.clear();
    this.pendingViewed = {};
    this.nextCodexMetadataAt = 0;
    this.notificationRebaseline = false;
    this.focus?.reset();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch++;
    for (const entry of this.claude.values()) entry.reader.dispose();
    for (const entry of this.openCode.values()) entry.reader.dispose();
    this.claude.clear();
    this.openCode.clear();
    this.focus?.dispose();
  }
}
