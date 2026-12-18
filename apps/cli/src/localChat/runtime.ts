import { lstat, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';

import {
  LOCAL_CHAT_RPC_METHODS,
  LocalChatCancelRequestV1Schema,
  LocalChatCheckProviderRequestV1Schema,
  LocalChatCreateSessionRequestV1Schema,
  LocalChatMarkReadRequestV1Schema,
  LocalChatPreviewHandoffRequestV1Schema,
  LocalChatRespondPermissionRequestV1Schema,
  LocalChatSaveProviderConfigRequestV1Schema,
  LocalChatSendMessageRequestV1Schema,
  type LocalChatCheckProviderResponseV1,
  type LocalChatErrorCodeV1,
  type LocalChatEventV1,
  type LocalChatMessageV1,
  type LocalChatPreviewHandoffResponseV1,
  type LocalChatProviderConfigsV1,
  type LocalChatProviderIdV1,
  type LocalChatSaveProviderConfigResponseV1,
  type LocalChatSendMessageResponseV1,
  type LocalChatSessionResponseV1,
  type LocalChatSessionV1,
  type LocalChatSnapshotResponseV1,
  type SessionHandoffContextV1,
} from '@happier-dev/protocol';

import { resolveCliHappyHomeDir } from '@/utils/path/resolveCliHappyHomeDir';
import type { AgentBackend, AgentPromptAcceptance } from '@/agent/core/AgentBackend';
import { captureWorkspaceGitBaseline, collectWorkspaceHandoffFacts } from '@/session/agentTransition/workspaceHandoffFacts';
import { resolveEffectiveSessionHandoffContext } from '@/session/agentTransition/sessionHandoffContextCarry';
import { LocalChatStore } from './store';
import {
  CancelledLocalTurnError,
  NativeSessionLoadUnsupportedError,
  ResumeNativeSessionError,
  classifyFailure,
  sanitizeErrorMessage,
} from './errors';
import {
  buildPromptForLocalTurn,
  handoffPlanToPreviewResponse,
  planLocalChatHandoff,
  type LocalChatHandoffPlan,
} from './handoff';
import { createLocalChatPermissionHandler } from './permissions';
import { handleLocalBackendMessage } from './backendEvents';
import {
  buildProviderEnv,
  checkProviderAvailability,
  defaultCreateBackend,
  isValidCliPathInput,
  normalizeCliPath,
  providerDisplayName,
  type LocalChatBackendFactory,
  type LocalChatBackendFactoryContext,
} from './providers';
import {
  cloneSession,
  insertLocalMessageBySeq,
  maxMessageSeq,
  normalizeSessionMessageSeqs,
  providerSessionsOf,
  readNativeSessionIdForProvider,
  setProviderNativeSessionId,
  type ActiveTurn,
  type PendingHandoffState,
  type SessionRuntime,
} from './sessionState';

export type { LocalChatBackendFactory, LocalChatBackendFactoryContext } from './providers';

const DEFAULT_SESSION_TITLE = 'New local session';

export type LocalChatRuntimeOptions = Readonly<{
  root?: string;
  env?: Readonly<Record<string, string | undefined>>;
  emitEvent?: (event: LocalChatEventV1) => void;
  createBackend?: LocalChatBackendFactory;
  now?: () => number;
  captureWorkspaceGitBaseline?: typeof captureWorkspaceGitBaseline;
  collectWorkspaceHandoffFacts?: typeof collectWorkspaceHandoffFacts;
}>;

function nowMsDefault(): number {
  return Date.now();
}

async function settleWithinTeardownBudget(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function asStringRecord(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function makeDefaultProviderConfigs(): LocalChatProviderConfigsV1 {
  return { codex: {}, 'claude-code': {}, opencode: {} };
}

function normalizeCwdForStorage(raw: string): string {
  return raw.trim();
}

function titleFromPrompt(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return DEFAULT_SESSION_TITLE;
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized;
}

function errorResponse(errorCode: LocalChatErrorCodeV1, error: string) {
  return { ok: false as const, errorCode, error };
}

export class LocalChatRuntime {
  private readonly store: LocalChatStore;
  private readonly baseEnv: Record<string, string>;
  private readonly emitEvent: (event: LocalChatEventV1) => void;
  private readonly createBackend: LocalChatBackendFactory;
  private readonly now: () => number;
  private readonly captureBaseline: typeof captureWorkspaceGitBaseline;
  private readonly collectWorkspaceFacts: typeof collectWorkspaceHandoffFacts;
  private readonly sessions = new Map<string, SessionRuntime>();
  private providerConfigs: LocalChatProviderConfigsV1 = makeDefaultProviderConfigs();
  private initialized: Promise<void> | null = null;
  private disposed = false;

  constructor(options: LocalChatRuntimeOptions = {}) {
    const root = options.root ?? join(resolveCliHappyHomeDir(process.env), 'local-chat');
    this.store = new LocalChatStore(root);
    this.baseEnv = options.env ? asStringRecord(options.env) : asStringRecord(process.env);
    this.emitEvent = options.emitEvent ?? (() => {});
    this.createBackend = options.createBackend ?? defaultCreateBackend;
    this.now = options.now ?? nowMsDefault;
    this.captureBaseline = options.captureWorkspaceGitBaseline ?? captureWorkspaceGitBaseline;
    this.collectWorkspaceFacts = options.collectWorkspaceHandoffFacts ?? collectWorkspaceHandoffFacts;
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      this.initialized = (async () => {
        await this.store.initialize();
        this.providerConfigs = await this.store.loadProviderConfigs();
        const loaded = await this.store.loadSessions();
        for (const entry of loaded) {
          const record = entry.session;
          let changed = normalizeSessionMessageSeqs(record);
          if (record.titleSource === undefined) {
            record.titleSource = record.title === DEFAULT_SESSION_TITLE ? 'default' : 'prompt';
            changed = true;
          }
          if (record.status === 'running' || record.status === 'waiting_permission') {
            record.status = 'interrupted';
            record.errorCode = 'interrupted';
            record.error = 'The previous local turn was interrupted when the app closed.';
            changed = true;
          }
          for (const message of record.messages) {
            if (message.role === 'user' && (message.deliveryState === 'pending' || (message.deliveryState === undefined && record.status === 'interrupted'))) {
              message.deliveryState = 'not_accepted';
              changed = true;
            }
          }
          if (record.lastRun && (record.lastRun.state === 'pending' || record.lastRun.state === 'running' || record.lastRun.state === 'waiting_permission')) {
            record.lastRun = {
              ...record.lastRun,
              state: 'failed',
              updatedAtMs: this.now(),
            };
            changed = true;
          }
          if (record.pendingPermissions.length > 0) {
            record.pendingPermissions = [];
            changed = true;
          }
          const streaming = record.messages.filter((message) => message.state === 'streaming');
          if (streaming.length > 0) {
            for (const message of streaming) {
              message.state = 'cancelled';
            }
            changed = true;
          }
          const runtime: SessionRuntime = {
            record,
            handledRequestIds: entry.handledRequestIds,
            backend: null,
            backendSessionId: null,
            backendProvider: null,
            backendGeneration: 0,
            activeTurn: null,
            pendingPermissions: new Map(),
            persistChain: Promise.resolve(),
            nextSeq: maxMessageSeq(record) + 1,
            baselineAttempted: false,
            streamingAnnounceTimer: null,
          };
          this.sessions.set(record.id, runtime);
          if (changed) void this.persist(runtime).catch(() => {});
        }
      })();
    }
    return this.initialized;
  }

  private sortedSessions(): LocalChatSessionV1[] {
    return Array.from(this.sessions.values())
      .map((runtime) => cloneSession(runtime.record))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  private async flushPendingWrites(): Promise<void> {
    const chains = Array.from(this.sessions.values()).map((runtime) => runtime.persistChain);
    await Promise.allSettled(chains);
  }

  private persist(runtime: SessionRuntime): Promise<void> {
    const next = runtime.persistChain
      .catch(() => {})
      .then(async () => {
        await this.store.saveSession(runtime.record, runtime.handledRequestIds);
      });
    runtime.persistChain = next;
    return next;
  }

  private emit(runtime: SessionRuntime): void {
    try {
      this.emitEvent({
        v: 1,
        type: 'session.updated',
        session: cloneSession(runtime.record),
      });
    } catch {
      // Listener failures must not break local session work.
    }
  }

  private announce(runtime: SessionRuntime): void {
    if (runtime.streamingAnnounceTimer) {
      clearTimeout(runtime.streamingAnnounceTimer);
      runtime.streamingAnnounceTimer = null;
    }
    runtime.record.updatedAtMs = this.now();
    this.emit(runtime);
    void this.persist(runtime).catch((error) => {
      this.reportPersistenceFailure(runtime, error);
    });
  }

  private announceSafe(runtime: SessionRuntime): void {
    this.announce(runtime);
  }

  private announceStreaming(runtime: SessionRuntime): void {
    if (runtime.streamingAnnounceTimer) return;
    runtime.streamingAnnounceTimer = setTimeout(() => {
      runtime.streamingAnnounceTimer = null;
      if (this.disposed) return;
      this.announceSafe(runtime);
    }, 50);
    runtime.streamingAnnounceTimer.unref?.();
  }

  private reportPersistenceFailure(runtime: SessionRuntime, error: unknown): void {
    if (runtime.record.errorCode === 'persistence_failed') return;
    runtime.record.status = 'error';
    runtime.record.errorCode = 'persistence_failed';
    runtime.record.error = `Local session data could not be saved: ${sanitizeErrorMessage(error)}`;
    this.emit(runtime);
  }

  private allocateSeq(runtime: SessionRuntime): number {
    const seq = runtime.nextSeq;
    runtime.nextSeq += 1;
    return seq;
  }

  private providerEnv(provider: LocalChatProviderIdV1): Record<string, string> {
    return buildProviderEnv(this.baseEnv, this.providerConfigs, provider);
  }

  async getSnapshot(raw: unknown): Promise<LocalChatSnapshotResponseV1> {
    await this.ensureInitialized();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw as Record<string, unknown>).length > 0) {
      return errorResponse('invalid_request', 'Invalid local chat snapshot request.');
    }
    for (const runtime of this.sessions.values()) {
      if (!runtime.streamingAnnounceTimer) continue;
      clearTimeout(runtime.streamingAnnounceTimer);
      runtime.streamingAnnounceTimer = null;
      void this.persist(runtime).catch((error) => {
        this.reportPersistenceFailure(runtime, error);
      });
    }
    await this.flushPendingWrites();
    return {
      ok: true,
      v: 1,
      generatedAtMs: this.now(),
      sessions: this.sortedSessions(),
      providerConfigs: JSON.parse(JSON.stringify(this.providerConfigs)) as LocalChatProviderConfigsV1,
    };
  }

  async checkProvider(raw: unknown): Promise<LocalChatCheckProviderResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatCheckProviderRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid provider check request.');
    return checkProviderAvailability(
      parsed.data.provider,
      this.providerConfigs,
      this.providerEnv(parsed.data.provider),
    );
  }

  async saveProviderConfig(raw: unknown): Promise<LocalChatSaveProviderConfigResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatSaveProviderConfigRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid provider configuration.');
    const { provider, cliPath } = parsed.data;
    const normalized = typeof cliPath === 'string' ? normalizeCliPath(cliPath) : null;
    if (typeof cliPath === 'string' && cliPath.trim().length > 0 && !normalized) {
      return errorResponse('invalid_request', 'Provider CLI path is invalid.');
    }
    if (normalized && !isValidCliPathInput(normalized)) {
      return errorResponse('invalid_request', 'Provider CLI path is invalid.');
    }
    const nextConfigs: LocalChatProviderConfigsV1 = {
      ...this.providerConfigs,
      [provider]: normalized ? { cliPath: normalized } : {},
    };
    this.providerConfigs = nextConfigs;
    await this.store.saveProviderConfigs(nextConfigs);
    return {
      ok: true,
      providerConfigs: JSON.parse(JSON.stringify(nextConfigs)) as LocalChatProviderConfigsV1,
    };
  }

  async createSession(raw: unknown): Promise<LocalChatSessionResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatCreateSessionRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local session request.');
    const cwd = normalizeCwdForStorage(parsed.data.cwd);
    if (!isAbsolute(cwd)) {
      return errorResponse('invalid_request', 'Choose an absolute working directory for the local session.');
    }
    let cwdIsDirectory = false;
    try {
      const info = await lstat(cwd);
      cwdIsDirectory = info.isDirectory();
    } catch {
      try {
        cwdIsDirectory = (await stat(cwd)).isDirectory();
      } catch {
        cwdIsDirectory = false;
      }
    }
    if (!cwdIsDirectory) {
      return errorResponse('invalid_request', 'The selected working directory does not exist or is not a directory.');
    }
    const timestamp = this.now();
    const titleRaw = typeof parsed.data.title === 'string' ? parsed.data.title.trim() : '';
    const record: LocalChatSessionV1 = {
      id: `lchat_${randomUUID()}`,
      title: titleRaw ? titleRaw.slice(0, 200) : DEFAULT_SESSION_TITLE,
      titleSource: titleRaw ? 'user' : 'default',
      provider: parsed.data.provider,
      cwd,
      createdAtMs: timestamp,
      updatedAtMs: timestamp,
      status: 'idle',
      unread: false,
      messages: [],
      pendingPermissions: [],
    };
    const runtime: SessionRuntime = {
      record,
      handledRequestIds: [],
      backend: null,
      backendSessionId: null,
      backendProvider: null,
      backendGeneration: 0,
      activeTurn: null,
      pendingPermissions: new Map(),
      persistChain: Promise.resolve(),
      nextSeq: 1,
      baselineAttempted: false,
      streamingAnnounceTimer: null,
    };
    // No backend process is created here; it starts only when the user sends the first message.
    this.sessions.set(record.id, runtime);
    try {
      await this.persist(runtime);
    } catch (error) {
      this.sessions.delete(record.id);
      return errorResponse('persistence_failed', `Local session data could not be saved: ${sanitizeErrorMessage(error)}`);
    }
    this.emit(runtime);
    return { ok: true, session: cloneSession(record) };
  }

  async sendMessage(raw: unknown): Promise<LocalChatSendMessageResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatSendMessageRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local message request.');
    const { sessionId, requestId, text, handoffContext, handoffContextMode, previewToken } = parsed.data;
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return errorResponse('not_found', 'Local session was not found.');
    if (!text.trim()) return errorResponse('invalid_request', 'Message text is required.');
    if (runtime.handledRequestIds.includes(requestId) || runtime.activeTurn?.requestId === requestId) {
      return {
        ok: true,
        accepted: true,
        duplicate: true,
        session: cloneSession(runtime.record),
      };
    }
    if (runtime.activeTurn && !runtime.activeTurn.settled) {
      return errorResponse('busy', 'This local session is already running. Wait for it to finish or stop it first.');
    }
    const targetProvider = parsed.data.targetProvider ?? runtime.record.provider;
    const requiresHandoff = targetProvider !== runtime.record.provider;
    const sourceCutoffSeqInclusive = maxMessageSeq(runtime.record);
    let preflightPlan: LocalChatHandoffPlan | null = null;
    if (previewToken !== undefined) {
      try {
        preflightPlan = await planLocalChatHandoff({
          session: cloneSession(runtime.record),
          targetProvider,
          ...(handoffContext !== undefined ? { handoffContext } : {}),
          ...(handoffContextMode !== undefined ? { handoffContextMode } : {}),
          sourceCutoffSeqInclusive,
          collectWorkspaceFacts: this.collectWorkspaceFacts,
        });
      } catch (error) {
        const failure = classifyFailure(targetProvider, error);
        return errorResponse(failure.errorCode, failure.error);
      }
      if (handoffPlanToPreviewResponse(preflightPlan).previewToken !== previewToken) {
        return errorResponse(
          'preview_stale',
          'The session or workspace changed after this handoff preview. Preview again before sending.',
        );
      }
    }
    const beforeSession = cloneSession(runtime.record);
    const beforeNextSeq = runtime.nextSeq;
    const beforeHandled = runtime.handledRequestIds.slice();
    const timestamp = this.now();
    const dividerSeq = requiresHandoff ? this.allocateSeq(runtime) : null;
    const userSeq = this.allocateSeq(runtime);
    const runSequence = (runtime.record.runSeq ?? 0) + 1;
    const userMessage: LocalChatMessageV1 = {
      id: `msg_${randomUUID()}`,
      role: 'user',
      text,
      createdAtMs: timestamp,
      state: 'complete',
      deliveryState: 'pending',
      seq: userSeq,
    };
    runtime.handledRequestIds.push(requestId);
    if (runtime.handledRequestIds.length > 100) {
      runtime.handledRequestIds.splice(0, runtime.handledRequestIds.length - 100);
    }
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const handoff: PendingHandoffState | null = requiresHandoff
      ? {
        targetProvider,
        fromProvider: runtime.record.provider,
        sourceCutoffSeqInclusive,
        dividerSeq: dividerSeq!,
        transitionId: `tr_${randomUUID()}`,
      }
      : null;
    const turn: ActiveTurn = {
      requestId,
      userMessageId: userMessage.id,
      assistantMessageId: null,
      runSequence,
      sentAtMs: timestamp,
      accepted: false,
      providerRunId: null,
      phase: 'preparing',
      cancelRequested: false,
      settled: false,
      done,
      resolveDone,
      targetProvider,
      handoff,
      ...(preflightPlan ? { preflightPlan } : {}),
      ...(handoffContext !== undefined ? { requestedHandoffContext: handoffContext } : {}),
      ...(handoffContextMode !== undefined ? { requestedHandoffContextMode: handoffContextMode } : {}),
    };
    runtime.activeTurn = turn;
    runtime.record.messages.push(userMessage);
    if (runtime.record.messages.length > 5000) {
      runtime.record.messages.splice(0, runtime.record.messages.length - 5000);
    }
    if (
      (runtime.record.titleSource ?? (runtime.record.title === DEFAULT_SESSION_TITLE ? 'default' : 'prompt')) === 'default'
      && runtime.record.title === DEFAULT_SESSION_TITLE
      && runtime.record.messages.filter((message) => message.role === 'user').length === 1
    ) {
      runtime.record.title = titleFromPrompt(text);
      runtime.record.titleSource = 'prompt';
    }
    runtime.record.runSeq = runSequence;
    runtime.record.lastRun = {
      provider: targetProvider,
      sequence: runSequence,
      state: 'pending',
      startedAtMs: timestamp,
      updatedAtMs: timestamp,
    };
    runtime.record.status = 'running';
    runtime.record.unread = false;
    delete runtime.record.errorCode;
    delete runtime.record.error;
    runtime.record.updatedAtMs = timestamp;
    try {
      await this.persist(runtime);
    } catch (error) {
      runtime.record = beforeSession;
      runtime.nextSeq = beforeNextSeq;
      runtime.handledRequestIds.splice(0, runtime.handledRequestIds.length, ...beforeHandled);
      runtime.activeTurn = null;
      turn.settled = true;
      turn.resolveDone();
      return errorResponse(
        'persistence_failed',
        `Local session data could not be saved: ${sanitizeErrorMessage(error)}`,
      );
    }
    this.emit(runtime);
    void this.runTurn(runtime, turn, text, preflightPlan);
    return {
      ok: true,
      accepted: true,
      session: cloneSession(runtime.record),
    };
  }

  async previewHandoff(raw: unknown): Promise<LocalChatPreviewHandoffResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatPreviewHandoffRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local handoff preview request.');
    const runtime = this.sessions.get(parsed.data.sessionId);
    if (!runtime) return errorResponse('not_found', 'Local session was not found.');
    try {
      const plan = await planLocalChatHandoff({
        session: cloneSession(runtime.record),
        targetProvider: parsed.data.targetProvider,
        ...(parsed.data.handoffContext !== undefined ? { handoffContext: parsed.data.handoffContext } : {}),
        ...(parsed.data.handoffContextMode !== undefined ? { handoffContextMode: parsed.data.handoffContextMode } : {}),
        collectWorkspaceFacts: this.collectWorkspaceFacts,
      });
      return handoffPlanToPreviewResponse(plan);
    } catch (error) {
      const failure = classifyFailure(parsed.data.targetProvider, error);
      return errorResponse(failure.errorCode, failure.error);
    }
  }

  private async dropBackendIfCurrent(
    runtime: SessionRuntime,
    backend: AgentBackend,
    generation: number,
  ): Promise<void> {
    if (runtime.backend !== backend || runtime.backendGeneration !== generation) return;
    runtime.backend = null;
    runtime.backendSessionId = null;
    runtime.backendProvider = null;
    runtime.backendGeneration += 1;
    try {
      await backend.dispose();
    } catch {
      // Best-effort cleanup; the provider process is owned by the backend.
    }
  }

  private settleTurn(
    runtime: SessionRuntime,
    turn: ActiveTurn,
    outcome: 'complete' | 'cancelled' | 'error' | 'interrupted',
    error?: unknown,
  ): void {
    if (turn.settled) return;
    turn.settled = true;
    const rejectAcceptance = turn.rejectAcceptance;
    turn.resolveAcceptance = undefined;
    turn.rejectAcceptance = undefined;
    if (rejectAcceptance) {
      try {
        rejectAcceptance(
          outcome === 'cancelled'
            ? new CancelledLocalTurnError()
            : error instanceof Error
              ? error
              : new Error(outcome === 'error' ? 'The local turn failed.' : 'The local turn settled.'),
        );
      } catch {
        // Acceptance waiters never block turn settlement.
      }
    }
    for (const permissionId of Array.from(runtime.pendingPermissions.keys())) {
      const pending = runtime.pendingPermissions.get(permissionId);
      if (!pending) continue;
      runtime.pendingPermissions.delete(permissionId);
      pending.resolve({ decision: 'abort' });
    }
    runtime.record.pendingPermissions = [];
    const now = this.now();
    const user = runtime.record.messages.find((message) => message.id === turn.userMessageId) ?? null;
    if (user && user.role === 'user' && user.deliveryState === 'pending') {
      user.deliveryState = turn.accepted ? 'accepted' : 'not_accepted';
    }
    const assistant = turn.assistantMessageId
      ? runtime.record.messages.find((message) => message.id === turn.assistantMessageId) ?? null
      : null;
    if (outcome === 'cancelled' && !assistant) {
      const cancelledMessage: LocalChatMessageV1 = {
        id: `msg_${randomUUID()}`,
        role: 'assistant',
        text: '',
        createdAtMs: now,
        state: 'cancelled',
        seq: this.allocateSeq(runtime),
      };
      runtime.record.messages.push(cancelledMessage);
      turn.assistantMessageId = cancelledMessage.id;
    }
    const settledAssistant = turn.assistantMessageId
      ? runtime.record.messages.find((message) => message.id === turn.assistantMessageId) ?? null
      : null;
    if (outcome === 'complete') {
      if (settledAssistant) settledAssistant.state = 'complete';
      runtime.record.status = 'idle';
      delete runtime.record.errorCode;
      delete runtime.record.error;
    } else if (outcome === 'cancelled') {
      if (settledAssistant) settledAssistant.state = 'cancelled';
      runtime.record.status = 'idle';
      delete runtime.record.errorCode;
      delete runtime.record.error;
    } else if (outcome === 'interrupted') {
      if (settledAssistant) settledAssistant.state = 'cancelled';
      runtime.record.status = 'interrupted';
      runtime.record.errorCode = 'interrupted';
      runtime.record.error = 'The previous local turn was interrupted when the app closed.';
    } else {
      if (settledAssistant) settledAssistant.state = 'error';
      const failure = classifyFailure(turn.targetProvider, error);
      runtime.record.status = 'error';
      runtime.record.errorCode = failure.errorCode;
      runtime.record.error = failure.error;
    }
    runtime.record.unread = outcome === 'interrupted'
      ? false
      : outcome === 'cancelled' && !turn.accepted
        ? false
        : true;
    const provider = turn.accepted ? runtime.record.provider : turn.targetProvider;
    const nativeSessionId = readNativeSessionIdForProvider(runtime.record, provider)
      ?? runtime.backendSessionId
      ?? runtime.record.lastRun?.nativeSessionId;
    runtime.record.lastRun = {
      provider,
      ...(nativeSessionId ? { nativeSessionId } : {}),
      ...(turn.providerRunId ? { runId: turn.providerRunId } : {}),
      sequence: turn.runSequence,
      state: outcome === 'complete' ? 'completed' : outcome === 'cancelled' ? 'cancelled' : 'failed',
      startedAtMs: turn.sentAtMs,
      updatedAtMs: now,
    };
    this.announce(runtime);
    if (runtime.activeTurn === turn) runtime.activeTurn = null;
    turn.resolveDone();
  }

  private async ensureWorkspaceBaseline(runtime: SessionRuntime): Promise<void> {
    if (runtime.record.workspaceGitBaseline || runtime.baselineAttempted) return;
    runtime.baselineAttempted = true;
    let baseline = null;
    try {
      baseline = await this.captureBaseline({ workspacePath: runtime.record.cwd });
    } catch {
      baseline = null;
    }
    if (!baseline) return;
    runtime.record.workspaceGitBaseline = baseline;
    await this.persist(runtime);
  }

  private isTurnInactive(turn: ActiveTurn): boolean {
    return turn.settled || turn.cancelRequested || this.disposed;
  }

  private async ensureBackendForTurn(
    runtime: SessionRuntime,
    turn: ActiveTurn,
    targetProvider: LocalChatProviderIdV1,
    isHandoff: boolean,
  ): Promise<{ backend: AgentBackend; backendSessionId: string; generation: number }> {
    if (runtime.backend && runtime.backendProvider !== targetProvider) {
      const oldBackend = runtime.backend;
      const oldGeneration = runtime.backendGeneration;
      await this.dropBackendIfCurrent(runtime, oldBackend, oldGeneration);
    }
    if (!runtime.backend) {
      const env = this.providerEnv(targetProvider);
      const configuredCliPath = typeof this.providerConfigs[targetProvider]?.cliPath === 'string'
        && this.providerConfigs[targetProvider].cliPath.trim().length > 0;
      if (configuredCliPath) {
        const availability = checkProviderAvailability(targetProvider, this.providerConfigs, env);
        if (!availability.ok || !availability.available) {
          throw new Error(
            `${providerDisplayName(targetProvider)} CLI path is invalid or not executable (not available on path).`,
          );
        }
      }
      const permissionHandler = createLocalChatPermissionHandler({
        runtime,
        now: () => this.now(),
        isDisposed: () => this.disposed,
        announce: () => this.announce(runtime),
        onProviderProgress: () => {
          const activeTurn = runtime.activeTurn;
          if (!activeTurn || activeTurn.settled || activeTurn.accepted) return;
          this.acceptTurn(runtime, activeTurn, { accepted: true, runId: null, basis: 'provider_progress' });
        },
      });
      const backend = this.createBackend({
        provider: targetProvider,
        cwd: runtime.record.cwd,
        env,
        permissionHandler,
      });
      const generation = runtime.backendGeneration + 1;
      runtime.backendGeneration = generation;
      runtime.backend = backend;
      runtime.backendSessionId = null;
      runtime.backendProvider = targetProvider;
      const backendHost = {
        isDisposed: () => this.disposed,
        now: () => this.now(),
        allocateSeq: () => this.allocateSeq(runtime),
        announce: () => this.announce(runtime),
        announceStreaming: () => this.announceStreaming(runtime),
        acceptTurn: (turn: ActiveTurn, acceptance: AgentPromptAcceptance) => {
          try {
            this.acceptTurn(runtime, turn, acceptance);
          } catch (error) {
            if (!turn.settled) this.settleTurn(runtime, turn, 'error', error);
          }
        },
        settleTurn: (turn: ActiveTurn, outcome: 'complete' | 'cancelled' | 'error', error?: unknown) => {
          this.settleTurn(runtime, turn, outcome, error);
        },
        dropBackend: () => this.dropBackendIfCurrent(runtime, backend, generation),
      };
      backend.onMessage((message) => handleLocalBackendMessage(backendHost, runtime, message, backend, generation));
      let existingNativeSessionId: string | undefined;
      if (isHandoff) {
        existingNativeSessionId = providerSessionsOf(runtime.record)[targetProvider]?.nativeSessionId;
      } else {
        existingNativeSessionId = readNativeSessionIdForProvider(runtime.record, targetProvider);
      }
      try {
        await this.ensureWorkspaceBaseline(runtime);
        if (this.isTurnInactive(turn)) {
          throw new CancelledLocalTurnError();
        }
        if (existingNativeSessionId) {
          if (typeof backend.loadSession !== 'function') {
            throw new NativeSessionLoadUnsupportedError();
          }
          try {
            const loaded = await backend.loadSession(existingNativeSessionId);
            if (runtime.backend !== backend || runtime.backendGeneration !== generation) {
              if (!this.isTurnInactive(turn)) throw new CancelledLocalTurnError();
              return Promise.reject(new CancelledLocalTurnError());
            }
            runtime.backendSessionId = loaded.sessionId;
          } catch (error) {
            throw error instanceof ResumeNativeSessionError || error instanceof NativeSessionLoadUnsupportedError || error instanceof CancelledLocalTurnError
              ? error
              : new ResumeNativeSessionError(error);
          }
        } else {
          const started = await backend.startSession();
          if (runtime.backend !== backend || runtime.backendGeneration !== generation) {
            return Promise.reject(new CancelledLocalTurnError());
          }
          runtime.backendSessionId = started.sessionId;
          if (!isHandoff) {
            setProviderNativeSessionId(runtime.record, targetProvider, started.sessionId);
            void this.persist(runtime);
          }
        }
      } catch (error) {
        await this.dropBackendIfCurrent(runtime, backend, generation);
        throw error;
      }
      if (this.isTurnInactive(turn)) {
        await this.dropBackendIfCurrent(runtime, backend, generation);
        throw new CancelledLocalTurnError();
      }
    }
    if (!runtime.backend || !runtime.backendSessionId) {
      throw new Error('The local agent backend did not provide a session identifier.');
    }
    if (runtime.backendProvider !== targetProvider) {
      throw new Error('The local agent backend did not match the selected provider.');
    }
    if (runtime.record.lastRun?.sequence === turn.runSequence && !runtime.record.lastRun.nativeSessionId) {
      const nativeSessionId = turn.handoff?.vendorSessionId
        ?? (!turn.handoff ? readNativeSessionIdForProvider(runtime.record, targetProvider) : undefined)
        ?? runtime.backendSessionId;
      if (nativeSessionId) {
        runtime.record.lastRun = { ...runtime.record.lastRun, nativeSessionId, updatedAtMs: this.now() };
      }
    }
    return {
      backend: runtime.backend,
      backendSessionId: runtime.backendSessionId,
      generation: runtime.backendGeneration,
    };
  }

  private commitAcceptedTurn(
    runtime: SessionRuntime,
    turn: ActiveTurn,
    plan: LocalChatHandoffPlan | null,
    backendSessionId: string,
  ): void {
    if (turn.handoff && plan && plan.requiresHandoff) {
      const handoff = turn.handoff;
      if (runtime.record.provider !== handoff.fromProvider) return;
      const targetNativeSessionId = handoff.vendorSessionId ?? runtime.backendSessionId ?? backendSessionId;
      if (!targetNativeSessionId) {
        throw new Error('The local agent backend did not provide a session identifier.');
      }
      const oldNativeSessionId = readNativeSessionIdForProvider(runtime.record, handoff.fromProvider);
      const sessions = { ...providerSessionsOf(runtime.record) };
      if (oldNativeSessionId) {
        sessions[handoff.fromProvider] = {
          nativeSessionId: oldNativeSessionId,
          departureSeqInclusive: plan.sourceCutoffSeqInclusive,
        };
      }
      sessions[handoff.targetProvider] = { nativeSessionId: targetNativeSessionId };
      const transition = {
        v: 1 as const,
        id: handoff.transitionId,
        fromProvider: handoff.fromProvider,
        toProvider: handoff.targetProvider,
        sourceCutoffSeqInclusive: plan.sourceCutoffSeqInclusive,
        ...(plan.returningAgentLastSeenSeqInclusive !== undefined
          ? { returningAgentLastSeenSeqInclusive: plan.returningAgentLastSeenSeqInclusive }
          : {}),
        ...(plan.effectiveHandoffContext ? { handoffContext: plan.effectiveHandoffContext } : {}),
        ...(plan.workspaceFacts ? { workspaceFacts: plan.workspaceFacts } : {}),
        ...(oldNativeSessionId ? { fromNativeSessionId: oldNativeSessionId } : {}),
        toNativeSessionId: targetNativeSessionId,
        createdAtMs: this.now(),
      };
      const divider: LocalChatMessageV1 = {
        id: `msg_${randomUUID()}`,
        role: 'divider',
        text: `Handoff: ${providerDisplayName(handoff.fromProvider)} → ${providerDisplayName(handoff.targetProvider)}`,
        createdAtMs: this.now(),
        state: 'complete',
        seq: handoff.dividerSeq,
        transitionId: handoff.transitionId,
      };
      insertLocalMessageBySeq(runtime.record, divider);
      runtime.record.provider = handoff.targetProvider;
      runtime.record.nativeSessionId = targetNativeSessionId;
      runtime.record.providerSessions = sessions;
      runtime.record.transitions = [...(runtime.record.transitions ?? []), transition].slice(-200);
      if (plan.effectiveHandoffContext) {
        runtime.record.handoffContext = plan.effectiveHandoffContext;
      } else {
        delete runtime.record.handoffContext;
      }
      return;
    }
    if (turn.requestedHandoffContext !== undefined) {
      const effective = resolveEffectiveSessionHandoffContext({
        previous: runtime.record.handoffContext,
        request: turn.requestedHandoffContext,
        mode: turn.requestedHandoffContextMode,
      });
      if (effective) runtime.record.handoffContext = effective;
      else delete runtime.record.handoffContext;
    }
  }

  private acceptTurn(
    runtime: SessionRuntime,
    turn: ActiveTurn,
    acceptance: AgentPromptAcceptance,
  ): void {
    if (turn.settled || turn.accepted) return;
    if (runtime.activeTurn !== turn) return;
    if (!acceptance || acceptance.accepted !== true) {
      throw new Error('The local agent did not accept the request.');
    }
    turn.accepted = true;
    turn.phase = 'submitted';
    const runId = typeof acceptance.runId === 'string' ? acceptance.runId.trim() : '';
    turn.providerRunId = runId.length > 0 && runId.length <= 1024 ? runId : null;
    const user = runtime.record.messages.find((message) => message.id === turn.userMessageId) ?? null;
    if (user && user.role === 'user' && (user.deliveryState === 'pending' || user.deliveryState === undefined)) {
      user.deliveryState = 'accepted';
    }
    this.commitAcceptedTurn(runtime, turn, turn.preflightPlan ?? null, runtime.backendSessionId ?? '');
    const titleSource = runtime.record.titleSource ?? (runtime.record.title === DEFAULT_SESSION_TITLE ? 'default' : 'prompt');
    const acceptedUserMessages = runtime.record.messages.filter((message) => (
      message.role === 'user'
      && (message.deliveryState === undefined || message.deliveryState === 'accepted')
    ));
    if (runtime.record.title === DEFAULT_SESSION_TITLE && titleSource === 'default' && acceptedUserMessages.length === 1) {
      const firstAccepted = acceptedUserMessages[0]!;
      runtime.record.title = titleFromPrompt(firstAccepted.text);
      runtime.record.titleSource = 'prompt';
    }
    const now = this.now();
    const provider = runtime.record.provider;
    const nativeSessionId = readNativeSessionIdForProvider(runtime.record, provider) ?? runtime.backendSessionId ?? undefined;
    runtime.record.lastRun = {
      provider,
      ...(nativeSessionId ? { nativeSessionId } : {}),
      ...(turn.providerRunId ? { runId: turn.providerRunId } : {}),
      sequence: turn.runSequence,
      state: runtime.record.pendingPermissions.length > 0 ? 'waiting_permission' : 'running',
      startedAtMs: turn.sentAtMs,
      updatedAtMs: now,
    };
    const resolveAcceptance = turn.resolveAcceptance;
    turn.resolveAcceptance = undefined;
    turn.rejectAcceptance = undefined;
    resolveAcceptance?.(acceptance);
    this.announce(runtime);
  }

  private async runTurn(
    runtime: SessionRuntime,
    turn: ActiveTurn,
    text: string,
    preflightPlan: LocalChatHandoffPlan | null = null,
  ): Promise<void> {
    let activeBackend: AgentBackend | null = null;
    let activeGeneration = -1;
    try {
      let plan = preflightPlan;
      if (!plan && turn.handoff) {
        plan = await planLocalChatHandoff({
          session: cloneSession(runtime.record),
          targetProvider: turn.targetProvider,
          ...(turn.requestedHandoffContext !== undefined ? { handoffContext: turn.requestedHandoffContext } : {}),
          ...(turn.requestedHandoffContextMode !== undefined ? { handoffContextMode: turn.requestedHandoffContextMode } : {}),
          sourceCutoffSeqInclusive: turn.handoff.sourceCutoffSeqInclusive,
          collectWorkspaceFacts: this.collectWorkspaceFacts,
        });
      }
      turn.preflightPlan = plan;
      if (this.isTurnInactive(turn)) {
        if (!turn.settled) this.settleTurn(runtime, turn, 'cancelled');
        return;
      }
      const ensured = await this.ensureBackendForTurn(runtime, turn, turn.targetProvider, turn.handoff !== null);
      activeBackend = ensured.backend;
      activeGeneration = ensured.generation;
      if (this.isTurnInactive(turn)) {
        if (!turn.settled) this.settleTurn(runtime, turn, 'cancelled');
        return;
      }
      let resolveAcceptancePromise!: (value: AgentPromptAcceptance) => void;
      let rejectAcceptancePromise!: (error: Error) => void;
      let acceptanceSettled = false;
      const acceptancePromise = new Promise<AgentPromptAcceptance>((resolve, reject) => {
        resolveAcceptancePromise = resolve;
        rejectAcceptancePromise = reject;
      });
      turn.resolveAcceptance = (value) => {
        if (acceptanceSettled) return;
        acceptanceSettled = true;
        resolveAcceptancePromise(value);
      };
      turn.rejectAcceptance = (error) => {
        if (acceptanceSettled) return;
        acceptanceSettled = true;
        rejectAcceptancePromise(error);
      };
      turn.phase = 'submitting';
      const prompt = buildPromptForLocalTurn(plan, text);
      const sendPromise: Promise<unknown> = typeof ensured.backend.sendPromptWithAcceptance === 'function'
        ? ensured.backend.sendPromptWithAcceptance(ensured.backendSessionId, prompt).then((receipt) => {
          this.acceptTurn(runtime, turn, receipt);
          return receipt;
        })
        : ensured.backend.sendPrompt(ensured.backendSessionId, prompt).then(() => null);
      const sendOutcome = sendPromise.then(
        () => ({ kind: 'send_resolved' as const }),
        (error: unknown) => ({ kind: 'error' as const, error }),
      );
      const firstOutcome = await Promise.race([
        acceptancePromise.then((receipt) => ({ kind: 'accepted' as const, receipt })),
        sendOutcome,
      ]);
      if (firstOutcome.kind === 'error') throw firstOutcome.error;
      if (firstOutcome.kind === 'send_resolved' && !turn.accepted) {
        const secondOutcome = await Promise.race([
          acceptancePromise.then((receipt) => ({ kind: 'accepted' as const, receipt })),
          turn.done.then(() => ({ kind: 'settled' as const })),
        ]);
        if (secondOutcome.kind === 'settled') return;
      }
      if (turn.cancelRequested || this.disposed) {
        if (!turn.settled) this.settleTurn(runtime, turn, 'cancelled');
        return;
      }
      if (runtime.backend !== ensured.backend || runtime.backendGeneration !== ensured.generation) {
        return;
      }
      if (!turn.accepted) {
        throw new Error('The local agent did not accept the request.');
      }
      if (turn.settled) return;
      if (typeof ensured.backend.waitForResponseComplete === 'function') {
        const wait = ensured.backend.waitForResponseComplete();
        await Promise.race([wait, turn.done]);
      } else {
        await turn.done;
      }
      if (!turn.settled) {
        this.settleTurn(runtime, turn, turn.cancelRequested ? 'cancelled' : 'complete');
      }
    } catch (error) {
      if (!turn.settled) {
        if (turn.cancelRequested || error instanceof CancelledLocalTurnError || (error instanceof Error && error.name === 'AbortError')) {
          this.settleTurn(runtime, turn, 'cancelled');
        } else {
          this.settleTurn(runtime, turn, 'error', error);
        }
      }
      if (activeBackend) {
        await this.dropBackendIfCurrent(runtime, activeBackend, activeGeneration);
      }
    }
  }

  async cancel(raw: unknown): Promise<LocalChatSessionResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatCancelRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local cancel request.');
    const runtime = this.sessions.get(parsed.data.sessionId);
    if (!runtime) return errorResponse('not_found', 'Local session was not found.');
    const turn = runtime.activeTurn;
    if (!turn || turn.settled) {
      return { ok: true, session: cloneSession(runtime.record) };
    }
    turn.cancelRequested = true;
    for (const permissionId of Array.from(runtime.pendingPermissions.keys())) {
      const pending = runtime.pendingPermissions.get(permissionId);
      if (!pending) continue;
      runtime.pendingPermissions.delete(permissionId);
      pending.resolve({ decision: 'abort' });
    }
    runtime.record.pendingPermissions = [];
    const backend = runtime.backend;
    const backendGeneration = runtime.backendGeneration;
    const backendSessionId = runtime.backendSessionId;
    if (backend) {
      try {
        if (backendSessionId) {
          await backend.cancel(backendSessionId);
        }
      } catch {
        // Cancellation still settles the local turn even if provider cancellation reports an error.
      }
      await this.dropBackendIfCurrent(runtime, backend, backendGeneration);
    }
    if (!turn.settled) {
      this.settleTurn(runtime, turn, 'cancelled');
    }
    try {
      await runtime.persistChain;
    } catch (error) {
      return errorResponse(
        'persistence_failed',
        `Local session data could not be saved: ${sanitizeErrorMessage(error)}`,
      );
    }
    return { ok: true, session: cloneSession(runtime.record) };
  }

  async respondPermission(raw: unknown): Promise<LocalChatSessionResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatRespondPermissionRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local permission response.');
    const runtime = this.sessions.get(parsed.data.sessionId);
    if (!runtime) return errorResponse('not_found', 'Local session was not found.');
    const pending = runtime.pendingPermissions.get(parsed.data.permissionId);
    if (!pending) return errorResponse('not_found', 'This permission request is no longer pending.');
    const previousRecord = cloneSession(runtime.record);
    runtime.pendingPermissions.delete(parsed.data.permissionId);
    runtime.record.pendingPermissions = runtime.record.pendingPermissions.filter((entry) => entry.id !== parsed.data.permissionId);
    if (runtime.activeTurn && !runtime.activeTurn.settled) {
      runtime.record.status = runtime.record.pendingPermissions.length > 0 ? 'waiting_permission' : 'running';
    }
    runtime.record.updatedAtMs = this.now();
    try {
      await this.persist(runtime);
    } catch (error) {
      runtime.record = previousRecord;
      runtime.pendingPermissions.set(parsed.data.permissionId, pending);
      return errorResponse('persistence_failed', `Local session data could not be saved: ${sanitizeErrorMessage(error)}`);
    }
    this.emit(runtime);
    pending.resolve({ decision: parsed.data.approved ? 'approved' : 'denied' });
    return { ok: true, session: cloneSession(runtime.record) };
  }

  async markRead(raw: unknown): Promise<LocalChatSessionResponseV1> {
    await this.ensureInitialized();
    const parsed = LocalChatMarkReadRequestV1Schema.safeParse(raw);
    if (!parsed.success) return errorResponse('invalid_request', 'Invalid local mark-read request.');
    const runtime = this.sessions.get(parsed.data.sessionId);
    if (!runtime) return errorResponse('not_found', 'Local session was not found.');
    const currentRunSequence = Math.max(1, runtime.record.lastRun?.sequence ?? runtime.record.runSeq ?? 1);
    if (parsed.data.expectedRunSequence !== currentRunSequence) {
      return errorResponse(
        'stale_read',
        'The local session changed before this read confirmation; the newer round stays unread.',
      );
    }
    if (runtime.record.unread) {
      const previousRecord = cloneSession(runtime.record);
      runtime.record.unread = false;
      runtime.record.updatedAtMs = this.now();
      try {
        await this.persist(runtime);
      } catch (error) {
        runtime.record = previousRecord;
        return errorResponse('persistence_failed', `Local session data could not be saved: ${sanitizeErrorMessage(error)}`);
      }
      this.emit(runtime);
    }
    return { ok: true, session: cloneSession(runtime.record) };
  }

  handlerFor(method: string): ((raw: unknown) => Promise<unknown>) | null {
    switch (method) {
      case LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT:
        return (raw) => this.getSnapshot(raw);
      case LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER:
        return (raw) => this.checkProvider(raw);
      case LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG:
        return (raw) => this.saveProviderConfig(raw);
      case LOCAL_CHAT_RPC_METHODS.CREATE_SESSION:
        return (raw) => this.createSession(raw);
      case LOCAL_CHAT_RPC_METHODS.SEND_MESSAGE:
        return (raw) => this.sendMessage(raw);
      case LOCAL_CHAT_RPC_METHODS.PREVIEW_HANDOFF:
        return (raw) => this.previewHandoff(raw);
      case LOCAL_CHAT_RPC_METHODS.CANCEL:
        return (raw) => this.cancel(raw);
      case LOCAL_CHAT_RPC_METHODS.RESPOND_PERMISSION:
        return (raw) => this.respondPermission(raw);
      case LOCAL_CHAT_RPC_METHODS.MARK_READ:
        return (raw) => this.markRead(raw);
      default:
        return null;
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const runtime of this.sessions.values()) {
      if (runtime.streamingAnnounceTimer) {
        clearTimeout(runtime.streamingAnnounceTimer);
        runtime.streamingAnnounceTimer = null;
      }
      const turn = runtime.activeTurn;
      if (turn && !turn.settled) {
        turn.cancelRequested = true;
        this.settleTurn(runtime, turn, 'interrupted');
      }
      for (const pending of runtime.pendingPermissions.values()) {
        pending.resolve({ decision: 'abort' });
      }
      runtime.pendingPermissions.clear();
      runtime.record.pendingPermissions = [];
      const backend = runtime.backend;
      const backendSessionId = runtime.backendSessionId;
      runtime.backend = null;
      runtime.backendSessionId = null;
      runtime.backendProvider = null;
      if (backend) {
        if (backendSessionId) {
          await settleWithinTeardownBudget(
            Promise.resolve().then(() => backend.cancel(backendSessionId, { sessionEnding: true })),
            600,
          );
        }
        await settleWithinTeardownBudget(Promise.resolve().then(() => backend.dispose()), 2_500);
      }
      await runtime.persistChain.catch(() => {});
    }
    await this.flushPendingWrites();
  }
}
