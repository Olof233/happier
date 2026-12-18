import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AgentBackend, AgentMessage, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import type {
  LocalChatEventV1,
  LocalChatPreviewHandoffResponseV1,
  LocalChatSessionV1,
  LocalChatSnapshotResponseV1,
  WorkspaceGitBaselineV1,
  WorkspaceHandoffFactsV1,
} from '@happier-dev/protocol';
import { LOCAL_CHAT_RPC_METHODS } from '@happier-dev/protocol';

import type { LocalChatBackendFactoryContext, LocalChatRuntimeOptions } from './runtime';
import { LocalChatRuntime } from './runtime';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

type FakeBehavior = {
  nativeSessionId?: string;
  loadSessionId?: string;
  startGate?: Promise<void>;
  loadGate?: Promise<void>;
  sendGate?: Promise<void>;
  failStart?: Error;
  failLoad?: Error;
  failSend?: Error;
  emitVendorSessionIdOnSend?: string;
  autoComplete?: boolean;
  responseText?: string;
  acceptanceGate?: Promise<void>;
  deferAcceptanceFailure?: Error;
  providerRunId?: string;
};

class FakeBackend implements AgentBackend {
  readonly handlers = new Set<AgentMessageHandler>();
  readonly prompts: Array<{ sessionId: string; prompt: string }> = [];
  readonly loadedSessionIds: string[] = [];
  started = false;
  canceled = false;
  disposed = false;
  cancelCalls: string[] = [];
  waitPromise: Promise<void> = Promise.resolve();
  resolveWait: () => void = () => {};
  private generation = 0;

  constructor(readonly context: LocalChatBackendFactoryContext, readonly behavior: FakeBehavior) {}

  emit(message: AgentMessage): void {
    for (const handler of this.handlers) handler(message);
  }

  async startSession(): Promise<{ sessionId: SessionId }> {
    this.started = true;
    if (this.behavior.startGate) await this.behavior.startGate;
    if (this.behavior.failStart) throw this.behavior.failStart;
    return { sessionId: this.behavior.nativeSessionId ?? `native-${this.context.provider}-${++this.generation}` };
  }

  async loadSession(sessionId: SessionId): Promise<{ sessionId: SessionId }> {
    this.loadedSessionIds.push(sessionId);
    if (this.behavior.loadGate) await this.behavior.loadGate;
    if (this.behavior.failLoad) throw this.behavior.failLoad;
    return { sessionId: this.behavior.loadSessionId ?? sessionId };
  }

  async sendPrompt(sessionId: SessionId, prompt: string): Promise<void> {
    this.prompts.push({ sessionId, prompt });
    if (this.behavior.failSend) throw this.behavior.failSend;
    if (this.behavior.emitVendorSessionIdOnSend) {
      this.emit({ type: 'event', name: 'vendor_session_id', payload: { sessionId: this.behavior.emitVendorSessionIdOnSend } });
    }
    this.emit({ type: 'status', status: 'running' });
    if (this.behavior.sendGate) await this.behavior.sendGate;
    if (this.behavior.autoComplete) this.complete(this.behavior.responseText ?? `${this.context.provider} reply`);
  }

  async sendPromptWithAcceptance(sessionId: SessionId, prompt: string) {
    await this.sendPrompt(sessionId, prompt);
    if (this.behavior.acceptanceGate) await this.behavior.acceptanceGate;
    if (this.behavior.deferAcceptanceFailure) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw this.behavior.deferAcceptanceFailure;
    }
    return {
      accepted: true as const,
      runId: this.behavior.providerRunId ?? `${this.context.provider}-run-${this.prompts.length}`,
      basis: 'provider_ack' as const,
    };
  }

  cancel(sessionId: SessionId): Promise<void> {
    this.canceled = true;
    this.cancelCalls.push(sessionId);
    this.emit({ type: 'status', status: 'idle', turnCancelled: true });
    this.resolveWait();
    return Promise.resolve();
  }

  onMessage(handler: AgentMessageHandler): void {
    this.handlers.add(handler);
  }

  offMessage(handler: AgentMessageHandler): void {
    this.handlers.delete(handler);
  }

  waitForResponseComplete(): Promise<void> {
    return this.waitPromise;
  }

  resetWait(): void {
    this.waitPromise = new Promise<void>((resolve) => { this.resolveWait = resolve; });
  }

  completeTurn(text = `${this.context.provider} answer`): void {
    this.complete(text);
  }

  complete(text: string): void {
    if (text) this.emit({ type: 'model-output', fullText: text });
    this.emit({ type: 'status', status: 'idle', turnFinished: true });
    this.resolveWait();
  }

  crash(detail: string): void {
    this.emit({ type: 'status', status: 'error', detail });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.resolveWait();
  }
}

function setup(root: string, options: Readonly<{
  env?: Record<string, string>;
  now?: () => number;
  behavior?: (context: LocalChatBackendFactoryContext, index: number) => FakeBehavior;
  runtime?: Partial<Pick<LocalChatRuntimeOptions,
    'captureWorkspaceGitBaseline' | 'collectWorkspaceHandoffFacts'
  >>;
}> = {}) {
  const backends: FakeBackend[] = [];
  const events: LocalChatEventV1[] = [];
  let backendIndex = 0;
  const runtime = new LocalChatRuntime({
    root,
    env: options.env ?? { PATH: '' },
    ...(options.now ? { now: options.now } : {}),
    ...(options.runtime?.captureWorkspaceGitBaseline ? { captureWorkspaceGitBaseline: options.runtime.captureWorkspaceGitBaseline } : {}),
    ...(options.runtime?.collectWorkspaceHandoffFacts ? { collectWorkspaceHandoffFacts: options.runtime.collectWorkspaceHandoffFacts } : {}),
    emitEvent: (event) => { events.push(event); },
    createBackend: (context) => {
      const behavior = options.behavior?.(context, backendIndex) ?? {};
      backendIndex += 1;
      const backend = new FakeBackend(context, behavior);
      backend.resetWait();
      backends.push(backend);
      return backend;
    },
  });
  return { runtime, backends, events };
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for condition');
}

async function snapshot(runtime: LocalChatRuntime): Promise<Extract<LocalChatSnapshotResponseV1, { ok: true }>> {
  const result = await runtime.getSnapshot({});
  if (!result.ok) throw new Error(result.error);
  return result;
}

async function getSession(runtime: LocalChatRuntime, sessionId: string): Promise<LocalChatSessionV1> {
  const state = await snapshot(runtime);
  const found = state.sessions.find((session) => session.id === sessionId);
  if (!found) throw new Error(`missing session ${sessionId}`);
  return found;
}

async function preview(runtime: LocalChatRuntime, payload: unknown): Promise<Extract<LocalChatPreviewHandoffResponseV1, { ok: true }>> {
  const result = await runtime.previewHandoff(payload);
  if (!result.ok) throw new Error(result.error);
  return result;
}

const NOT_GIT_FACTS: WorkspaceHandoffFactsV1 = { v: 1, status: 'not_git' };

function fixedFacts(): WorkspaceHandoffFactsV1 {
  return {
    v: 1,
    status: 'ok',
    head: 'abc123',
    staged: { count: 1, files: ['staged.txt'] },
    unstaged: { count: 0, files: [] },
    untracked: { count: 0, files: [] },
    truncated: false,
    baseline: { available: true, headBefore: 'abc123', headChanged: false },
  };
}

describe('LocalChatRuntime handoff', () => {
  it('previews without starting a provider, preserves note sources and clear/replace semantics, and sends only on user send', async () => {
    const base = await tempDir('happier-handoff-preview-');
    const work = await tempDir('happier-handoff-preview-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;

    // Carry structured notes with distinct user/agent/confirmed provenance on a normal send.
    await runtime.sendMessage({
      sessionId,
      requestId: 'r-1',
      text: 'First user request',
      handoffContext: {
        v: 1,
        goals: [
          { text: 'Ship local handoff', source: 'user' },
          { text: 'Agent suggested goal', source: 'agent' },
        ],
        decisions: [
          { text: 'Use the same session', source: 'user', confirmed: true },
          { text: 'Maybe add a toggle', source: 'user', confirmed: false },
        ],
      },
      handoffContextMode: 'replace',
    });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.completeTurn('First answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    expect(backends[0]!.prompts[0]!.prompt).toBe('First user request');

    const previewResult = await preview(runtime, {
      sessionId,
      targetProvider: 'claude-code',
      handoffContext: {
        v: 1,
        goals: [{ text: 'Ship local handoff', source: 'user' }],
        decisions: [{ text: 'Use the same session', source: 'user', confirmed: true }],
      },
      handoffContextMode: 'replace',
    });
    expect(backends).toHaveLength(1);
    expect(backends[0]!.prompts).toHaveLength(1);
    expect(previewResult.requiresHandoff).toBe(true);
    expect(previewResult.nativeResume).toEqual({ kind: 'fresh' });
    expect(previewResult.workspaceFacts).toEqual(NOT_GIT_FACTS);
    expect(previewResult.effectiveHandoffContext).toMatchObject({
      v: 1,
      goals: [{ text: 'Ship local handoff', source: 'user' }],
      decisions: [{ text: 'Use the same session', source: 'user', confirmed: true }],
    });
    expect(previewResult.effectiveHandoffContext?.goals).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'agent' }),
    ]));
    expect(previewResult.previewText).toContain('First user request');
    expect(previewResult.previewText).toContain('First answer');
    expect(previewResult.previewText).toContain('Ship local handoff');

    const cleared = await preview(runtime, {
      sessionId,
      targetProvider: 'claude-code',
      handoffContext: { v: 1 },
      handoffContextMode: 'replace',
    });
    expect(cleared.effectiveHandoffContext).toBeNull();
    expect(cleared.previewText).not.toContain('Ship local handoff');

    const merged = await preview(runtime, {
      sessionId,
      targetProvider: 'claude-code',
      handoffContext: {
        v: 1,
        constraints: [{ text: 'Keep offline', source: 'user' }],
      },
      handoffContextMode: 'merge',
    });
    expect(merged.effectiveHandoffContext?.goals?.[0]).toEqual({ text: 'Ship local handoff', source: 'user' });
    expect(merged.effectiveHandoffContext?.constraints).toEqual([{ text: 'Keep offline', source: 'user' }]);

    const carried = await preview(runtime, { sessionId, targetProvider: 'claude-code' });
    expect(carried.effectiveHandoffContext?.decisions).toHaveLength(2);
    expect(carried.effectiveHandoffContext?.decisions?.[1]).toMatchObject({ confirmed: false, source: 'user' });
    expect(backends).toHaveLength(1);
    await runtime.dispose();
  });

  it('captures a read-only workspace Git baseline before the first provider start and reports pre-existing vs new changes honestly', async () => {
    const base = await tempDir('happier-handoff-git-');
    const work = join(base, 'repo');
    await mkdir(work, { recursive: true });
    const gitEnv = {
      ...process.env,
      HOME: join(base, 'git-home'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Synthetic Test',
      GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
      GIT_COMMITTER_NAME: 'Synthetic Test',
      GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
    };
    await mkdir(gitEnv.HOME, { recursive: true });
    await writeFile(join(work, 'tracked.txt'), 'tracked\n', 'utf8');
    execFileSync('git', ['init', '-q'], { cwd: work, env: gitEnv });
    execFileSync('git', ['add', 'tracked.txt'], { cwd: work, env: gitEnv });
    execFileSync('git', ['commit', '-qm', 'initial'], { cwd: work, env: gitEnv });
    await writeFile(join(work, 'pre-existing.txt'), 'dirty before first run\n', 'utf8');

    const { runtime, backends } = setup(join(base, 'local-chat'), {
      behavior: (context) => ({ nativeSessionId: `${context.provider}-native`, responseText: `${context.provider} answer` }),
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: 'git-1', text: 'first git turn' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    const afterFirstStart = await getSession(runtime, sessionId);
    expect(afterFirstStart.workspaceGitBaseline).toMatchObject({
      v: 1,
      workspacePath: work,
      untracked: ['pre-existing.txt'],
    });
    backends[0]!.completeTurn('first git answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    await writeFile(join(work, 'changed-since-baseline.txt'), 'created later\n', 'utf8');
    const gitPreview = await preview(runtime, { sessionId, targetProvider: 'claude-code' });
    expect(gitPreview.workspaceFacts).toMatchObject({
      v: 1,
      status: 'ok',
      baseline: {
        available: true,
        preExisting: { untracked: { count: 1, files: ['pre-existing.txt'] } },
        changedSinceBaseline: { untracked: { count: 1, files: ['changed-since-baseline.txt'] } },
      },
    });
    const gitFacts = gitPreview.workspaceFacts;
    await runtime.sendMessage({ sessionId, requestId: 'git-2', text: 'handoff with baseline', targetProvider: 'claude-code' });
    await waitFor(() => backends.length === 2 && backends[1]?.prompts.length === 1);
    backends[1]!.completeTurn('claude answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const afterHandoff = await getSession(runtime, sessionId);
    expect(afterHandoff.transitions?.[0]?.workspaceFacts).toEqual(gitFacts);
    await runtime.dispose();
  });

  it('keeps native session identity across A→B→C→A, includes late Claude vendor ids, returns only the away delta, and never stores the raw brief', async () => {
    const base = await tempDir('happier-handoff-chain-');
    const work = await tempDir('happier-handoff-chain-work-');
    const baseline: WorkspaceGitBaselineV1 = {
      v: 1,
      head: 'abc123',
      staged: [],
      unstaged: ['dirty.txt'],
      untracked: [],
      workspacePath: work,
    };
    let capturedBeforeStart: boolean | null = null;
    let baselineCaptured = false;
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: {
        captureWorkspaceGitBaseline: async () => {
          baselineCaptured = true;
          return baseline;
        },
        collectWorkspaceHandoffFacts: async ({ baseline: provided }) => {
          capturedBeforeStart = backends.length === 0;
          expect(provided).toEqual(baseline);
          return fixedFacts();
        },
      },
      behavior: (context, index) => {
        if (context.provider === 'codex') {
          return {
            nativeSessionId: index === 0 ? 'codex-native-1' : 'codex-native-should-not-start',
            loadSessionId: 'codex-native-1',
          };
        }
        if (context.provider === 'claude-code') {
          return {
            nativeSessionId: 'claude-local-placeholder',
            responseText: 'Claude answer',
          };
        }
        return {
          nativeSessionId: 'opencode-native-1',
          responseText: 'OpenCode answer',
        };
      },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;

    await runtime.sendMessage({ sessionId, requestId: 'a-1', text: 'Codex first request' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    expect(baselineCaptured).toBe(true);
    backends[0]!.completeTurn('Codex first answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    // A (Codex) → B (Claude): fresh native session, notes + workspace facts carried.
    await runtime.sendMessage({
      sessionId,
      requestId: 'b-1',
      text: 'Claude continue',
      targetProvider: 'claude-code',
      handoffContext: {
        v: 1,
        goals: [{ text: 'Keep the same session', source: 'user' }],
      },
      handoffContextMode: 'replace',
    });
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    expect(capturedBeforeStart).toBe(false);
    const claudeBackend = backends[1]!;
    const claudePrompt = claudeBackend.prompts[0]!.prompt;
    expect(claudePrompt).toContain('Recording of past messages in this session');
    expect(claudePrompt).toContain('Codex first request');
    expect(claudePrompt).toContain('Codex first answer');
    expect(claudePrompt).toContain('Keep the same session');
    expect(claudePrompt).toContain('<workspace_facts>');
    expect(claudePrompt).toContain('HEAD commit: abc123');
    expect(claudePrompt.endsWith('Claude continue')).toBe(true);
    expect(claudeBackend.context.env).toMatchObject({ HAPPIER_LOCAL_CHAT_NO_RUNTIME_DOWNLOAD: '1' });
    // Claude reports its real vendor session id late, while still running.
    claudeBackend.emit({ type: 'event', name: 'vendor_session_id', payload: { sessionId: 'claude-vendor-real-1' } });
    await waitFor(async () => (await getSession(runtime, sessionId)).nativeSessionId === 'claude-vendor-real-1');
    claudeBackend.completeTurn('Claude answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const afterB = await getSession(runtime, sessionId);
    expect(afterB.provider).toBe('claude-code');
    expect(afterB.providerSessions).toEqual({
      codex: { nativeSessionId: 'codex-native-1', departureSeqInclusive: 2 },
      'claude-code': { nativeSessionId: 'claude-vendor-real-1' },
    });
    expect(afterB.transitions).toHaveLength(1);
    expect(afterB.transitions?.[0]).toMatchObject({
      fromProvider: 'codex',
      toProvider: 'claude-code',
      sourceCutoffSeqInclusive: 2,
      fromNativeSessionId: 'codex-native-1',
      toNativeSessionId: 'claude-vendor-real-1',
      handoffContext: { v: 1, goals: [{ text: 'Keep the same session', source: 'user' }] },
      workspaceFacts: fixedFacts(),
    });
    expect(afterB.messages.some((message) => message.role === 'divider' && message.text.includes('Codex'))).toBe(true);

    // B (Claude) → C (OpenCode): Claude departed with its late vendor id attached.
    await runtime.sendMessage({ sessionId, requestId: 'c-1', text: 'OpenCode continue', targetProvider: 'opencode' });
    await waitFor(() => backends.length === 3 && backends[2]!.prompts.length === 1);
    const openCodeBackend = backends[2]!;
    expect(openCodeBackend.context.env.HAPPIER_OPENCODE_BACKEND_MODE).toBe('acp');
    expect(openCodeBackend.prompts[0]!.prompt).toContain('Claude answer');
    expect(openCodeBackend.prompts[0]!.prompt).toContain('Claude continue');
    openCodeBackend.completeTurn('OpenCode answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const afterC = await getSession(runtime, sessionId);
    expect(afterC.provider).toBe('opencode');
    expect(afterC.providerSessions).toMatchObject({
      codex: { nativeSessionId: 'codex-native-1' },
      'claude-code': { nativeSessionId: 'claude-vendor-real-1', departureSeqInclusive: 5 },
      opencode: { nativeSessionId: 'opencode-native-1' },
    });
    expect(afterC.transitions?.[1]?.fromNativeSessionId).toBe('claude-vendor-real-1');

    // Returning C (OpenCode) → A (Codex): preview is the away delta and resumes the original native session.
    const returnPreview = await preview(runtime, { sessionId, targetProvider: 'codex' });
    expect(returnPreview.requiresHandoff).toBe(true);
    expect(returnPreview.nativeResume).toEqual({ kind: 'resume_native', nativeSessionId: 'codex-native-1' });
    expect(returnPreview.returningAgentLastSeenSeqInclusive).toBe(2);
    expect(returnPreview.previewText).toContain('Claude continue');
    expect(returnPreview.previewText).toContain('OpenCode continue');
    expect(returnPreview.previewText).toContain('OpenCode answer');
    expect(returnPreview.previewText).not.toContain('User: Codex first request');

    await runtime.sendMessage({ sessionId, requestId: 'a-2', text: 'Back to Codex', targetProvider: 'codex' });
    await waitFor(() => backends.length === 4 && backends[3]!.prompts.length === 1);
    const returningCodex = backends[3]!;
    expect(returningCodex.started).toBe(false);
    expect(returningCodex.loadedSessionIds).toEqual(['codex-native-1']);
    expect(returningCodex.prompts[0]!.prompt).toBe(`${returnPreview.previewText}\n\nBack to Codex`);
    returningCodex.completeTurn('Codex returned answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const finalSession = await getSession(runtime, sessionId);
    expect(finalSession.provider).toBe('codex');
    expect(finalSession.nativeSessionId).toBe('codex-native-1');
    expect(finalSession.providerSessions).toMatchObject({
      codex: { nativeSessionId: 'codex-native-1' },
      'claude-code': { nativeSessionId: 'claude-vendor-real-1' },
      opencode: { nativeSessionId: 'opencode-native-1', departureSeqInclusive: finalSession.transitions?.[2]?.sourceCutoffSeqInclusive },
    });
    expect(finalSession.transitions).toHaveLength(3);
    expect(finalSession.transitions?.[2]).toMatchObject({
      fromProvider: 'opencode',
      toProvider: 'codex',
      returningAgentLastSeenSeqInclusive: 2,
      fromNativeSessionId: 'opencode-native-1',
      toNativeSessionId: 'codex-native-1',
    });
    // No raw brief copy is ever stored in the persisted session.
    const sessionFile = join(base, 'local-chat', 'sessions', `${sessionId}.json`);
    const rawPersisted = await readFile(sessionFile, 'utf8');
    expect(rawPersisted).not.toContain('previewText');
    expect(rawPersisted).not.toContain('Recording of past messages in this session');
    const persisted = JSON.parse(rawPersisted) as { session: LocalChatSessionV1 };
    expect(persisted.session.messages.filter((message) => message.role === 'divider')).toHaveLength(3);
    const sentPrompts = backends.flatMap((backend) => backend.prompts.map((entry) => entry.prompt));
    expect(sentPrompts.filter((prompt) => prompt.includes('Recording of past messages')).length).toBe(3);
    await runtime.dispose();
  });

  it('commits a fresh target native id reported before prompt acceptance', async () => {
    const base = await tempDir('happier-handoff-vendor-early-');
    const work = await tempDir('happier-handoff-vendor-early-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context) => context.provider === 'claude-code'
        ? { nativeSessionId: 'claude-start-id', emitVendorSessionIdOnSend: 'claude-vendor-early', responseText: 'hi' }
        : { nativeSessionId: 'codex-native', responseText: 'code' },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'hello' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.completeTurn('code');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    await runtime.sendMessage({ sessionId, requestId: '2', text: 'next', targetProvider: 'claude-code' });
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    await waitFor(async () => (await getSession(runtime, sessionId)).provider === 'claude-code');
    const after = await getSession(runtime, sessionId);
    expect(after.nativeSessionId).toBe('claude-vendor-early');
    expect(after.providerSessions?.['claude-code']).toEqual({ nativeSessionId: 'claude-vendor-early' });
    expect(after.transitions?.[0]?.toNativeSessionId).toBe('claude-vendor-early');
    await runtime.dispose();
  });

  it('does not commit a handoff when sendPrompt enqueues successfully and the awaited acceptance fails', async () => {
    const base = await tempDir('happier-handoff-async-fail-');
    const work = await tempDir('happier-handoff-async-fail-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context, index) => {
        if (context.provider === 'codex') return { nativeSessionId: 'codex-native', responseText: 'code answer' };
        if (index === 1) return { nativeSessionId: 'claude-native', deferAcceptanceFailure: new Error('429 Too Many Requests') };
        return { nativeSessionId: 'codex-native', responseText: 'code again' };
      },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    await runtime.sendMessage({
      sessionId,
      requestId: '2',
      text: 'target rejects later',
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'Do not commit', source: 'user' }] },
      handoffContextMode: 'replace',
    });
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'error');
    const failed = await getSession(runtime, sessionId);
    expect(failed.provider).toBe('codex');
    expect(failed.nativeSessionId).toBe('codex-native');
    expect(failed.transitions ?? []).toHaveLength(0);
    expect(failed.messages.some((message) => message.role === 'divider')).toBe(false);
    expect(failed.handoffContext).toBeUndefined();
    expect(failed.errorCode).toBe('backend_error');
    expect(failed.error).toContain('429');
    expect(failed.messages.find((message) => message.role === 'user' && message.text === 'target rejects later')).toMatchObject({
      deliveryState: 'not_accepted',
    });
    expect(failed.lastRun).toMatchObject({ provider: 'claude-code', state: 'failed' });

    await runtime.sendMessage({ sessionId, requestId: '3', text: 'retry old provider' });
    await waitFor(() => backends.length === 3 && backends[2]!.prompts.length === 1);
    expect(backends[2]!.context.provider).toBe('codex');
    expect(backends[2]!.loadedSessionIds).toEqual(['codex-native']);
    backends[2]!.completeTurn('code again');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    await runtime.dispose();
  });

  it('cancels before provider acceptance without committing the handoff and marks the user input not accepted', async () => {
    const base = await tempDir('happier-handoff-cancel-before-ack-');
    const work = await tempDir('happier-handoff-cancel-before-ack-work-');
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context, index) => {
        if (context.provider === 'codex') return { nativeSessionId: 'codex-native', responseText: 'code answer' };
        return { nativeSessionId: 'claude-native', acceptanceGate: gate };
      },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    await runtime.sendMessage({
      sessionId,
      requestId: '2',
      text: 'cancel before ack',
      targetProvider: 'claude-code',
    });
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    const canceled = await runtime.cancel({ sessionId });
    expect(canceled).toMatchObject({ ok: true, session: { status: 'idle' } });
    releaseGate();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const state = await getSession(runtime, sessionId);
    expect(state.provider).toBe('codex');
    expect(state.nativeSessionId).toBe('codex-native');
    expect(state.transitions ?? []).toHaveLength(0);
    expect(state.messages.some((message) => message.role === 'divider')).toBe(false);
    expect(state.messages.find((message) => message.role === 'user' && message.text === 'cancel before ack')).toMatchObject({
      deliveryState: 'not_accepted',
    });
    expect(backends[1]!.disposed).toBe(true);
    await runtime.dispose();
  });

  it('rejects a stale handoff preview token when workspace facts change and accepts only a fresh preview', async () => {
    const base = await tempDir('happier-handoff-stale-preview-');
    const work = await tempDir('happier-handoff-stale-preview-work-');
    let facts = fixedFacts();
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => facts },
      behavior: (context, index) => context.provider === 'codex'
        ? { nativeSessionId: 'codex-native', responseText: 'code done' }
        : { nativeSessionId: 'claude-native', responseText: 'claude done', providerRunId: 'claude-run-1' },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    backends[0]!.completeTurn('code done');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    const stalePreview = await preview(runtime, {
      sessionId,
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'Carry me', source: 'user' }] },
      handoffContextMode: 'replace',
    });
    expect(stalePreview.previewToken).toBeTruthy();
    const changedFacts = fixedFacts();
    if (changedFacts.status !== 'ok') throw new Error('expected ok facts');
    facts = { ...changedFacts, head: 'def456' };
    const staleSend = await runtime.sendMessage({
      sessionId,
      requestId: '2',
      text: 'send stale preview',
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'Carry me', source: 'user' }] },
      handoffContextMode: 'replace',
      previewToken: stalePreview.previewToken,
    });
    expect(staleSend).toMatchObject({ ok: false, errorCode: 'preview_stale' });
    expect(backends).toHaveLength(1);
    const afterStale = await getSession(runtime, sessionId);
    expect(afterStale.messages.some((message) => message.role === 'user' && message.text === 'send stale preview')).toBe(false);

    const freshPreview = await preview(runtime, {
      sessionId,
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'Carry me', source: 'user' }] },
      handoffContextMode: 'replace',
    });
    expect(freshPreview.previewToken).not.toBe(stalePreview.previewToken);
    const sent = await runtime.sendMessage({
      sessionId,
      requestId: '3',
      text: 'send fresh preview',
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'Carry me', source: 'user' }] },
      handoffContextMode: 'replace',
      previewToken: freshPreview.previewToken,
    });
    expect(sent.ok).toBe(true);
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    expect(backends[1]!.prompts[0]!.prompt).toContain(freshPreview.previewText);
    expect(backends[1]!.prompts[0]!.prompt.endsWith('send fresh preview')).toBe(true);
    backends[1]!.completeTurn('claude done');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const committed = await getSession(runtime, sessionId);
    expect(committed.provider).toBe('claude-code');
    expect(committed.lastRun).toMatchObject({
      provider: 'claude-code',
      nativeSessionId: 'claude-native',
      runId: 'claude-run-1',
      state: 'completed',
    });
    await runtime.dispose();
  });

  it('does not commit when target prompt fails or native resume fails, retains the request, and resumes the old provider', async () => {
    const base = await tempDir('happier-handoff-fail-');
    const work = await tempDir('happier-handoff-fail-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context, index) => {
        if (context.provider === 'codex') return { nativeSessionId: 'codex-native', responseText: 'code answer' };
        if (index === 1) return { nativeSessionId: 'claude-native', failSend: new Error('usage limit reached; api_key=sk-secret-123456') };
        return { nativeSessionId: 'claude-native', responseText: 'claude answer' };
      },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    await runtime.sendMessage({
      sessionId,
      requestId: '2',
      text: 'switch but fails',
      targetProvider: 'claude-code',
      handoffContext: { v: 1, goals: [{ text: 'New note should not commit', source: 'user' }] },
      handoffContextMode: 'replace',
    });
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'error');
    const failed = await getSession(runtime, sessionId);
    expect(failed.provider).toBe('codex');
    expect(failed.nativeSessionId).toBe('codex-native');
    expect(failed.transitions ?? []).toHaveLength(0);
    expect(failed.providerSessions).toEqual({ codex: { nativeSessionId: 'codex-native' } });
    expect(failed.handoffContext).toBeUndefined();
    expect(failed.messages.some((message) => message.role === 'divider')).toBe(false);
    expect(failed.messages.find((message) => message.role === 'user' && message.text === 'switch but fails')).toMatchObject({
      deliveryState: 'not_accepted',
    });
    expect(failed.errorCode).toBe('backend_error');
    expect(failed.error).not.toContain('sk-secret-123456');
    expect(failed.error).not.toContain('api_key=sk');
    expect(backends[1]!.disposed).toBe(true);

    // The old provider remains active; the next message resumes its native session and succeeds.
    await runtime.sendMessage({ sessionId, requestId: '3', text: 'stay on codex' });
    await waitFor(() => backends.length === 3 && backends[2]!.prompts.length === 1);
    expect(backends[2]!.context.provider).toBe('codex');
    expect(backends[2]!.started).toBe(false);
    expect(backends[2]!.loadedSessionIds).toEqual(['codex-native']);
    expect(backends[2]!.prompts[0]!.prompt).toBe('stay on codex');
    backends[2]!.completeTurn('still codex');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    await runtime.dispose();
  });

  it('surfaces resume failure with explicit degradation and does not advance the boundary', async () => {
    const base = await tempDir('happier-handoff-resume-error-');
    const work = await tempDir('happier-handoff-resume-error-work-');
    const root = join(base, 'local-chat');
    const first = setup(root, {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context) => ({ nativeSessionId: `${context.provider}-native`, responseText: `${context.provider} answer` }),
    });
    const created = await first.runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await first.runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => first.backends[0]?.prompts.length === 1);
    first.backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(first.runtime, sessionId)).status === 'idle');
    await first.runtime.sendMessage({ sessionId, requestId: '2', text: 'switch', targetProvider: 'claude-code' });
    await waitFor(() => first.backends[1]?.prompts.length === 1);
    first.backends[1]!.completeTurn('claude answer');
    await waitFor(async () => (await getSession(first.runtime, sessionId)).status === 'idle');
    await first.runtime.sendMessage({ sessionId, requestId: '3', text: 'switch again', targetProvider: 'opencode' });
    await waitFor(() => first.backends[2]?.prompts.length === 1);
    first.backends[2]!.completeTurn('opencode answer');
    await waitFor(async () => (await getSession(first.runtime, sessionId)).status === 'idle');
    await first.runtime.dispose();

    const reader = setup(root);
    const before = await getSession(reader.runtime, sessionId);
    expect(before.provider).toBe('opencode');
    expect(before.transitions).toHaveLength(2);
    await reader.runtime.dispose();

    const second = setup(root, {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context) => context.provider === 'codex'
        ? { failLoad: new Error('rollout missing') }
        : { nativeSessionId: `${context.provider}-native` },
    });
    await second.runtime.sendMessage({ sessionId, requestId: '4', text: 'return but fails', targetProvider: 'codex' });
    await waitFor(async () => (await getSession(second.runtime, sessionId)).status === 'error');
    const failed = await getSession(second.runtime, sessionId);
    expect(failed.provider).toBe('opencode');
    expect(failed.transitions).toHaveLength(2);
    expect(failed.nativeSessionId).toBe('opencode-native');
    expect(failed.errorCode).toBe('resume_failed');
    expect(failed.error).toContain('Could not resume the previous native session: rollout missing');
    expect(failed.error).toContain('create a new local session');
    expect(failed.messages.filter((message) => message.role === 'divider')).toHaveLength(before.messages.filter((message) => message.role === 'divider').length);
    expect(failed.messages.at(-1)).toMatchObject({ role: 'user', text: 'return but fails' });
    expect(second.backends[0]!.started).toBe(false);
    expect(second.backends[0]!.prompts).toHaveLength(0);
    expect(second.backends[0]!.disposed).toBe(true);
    await second.runtime.dispose();
  });

  it('cancels a handoff while the target is starting, disposes it, ignores late completion and keeps the old provider', async () => {
    const base = await tempDir('happier-handoff-cancel-start-');
    const work = await tempDir('happier-handoff-cancel-start-work-');
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve; });
    let targetStarted = false;
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context, index) => {
        if (context.provider === 'codex' && index === 0) return { nativeSessionId: 'codex-native', responseText: 'code answer' };
        if (context.provider === 'claude-code') return { nativeSessionId: 'claude-native', startGate };
        return { nativeSessionId: 'codex-resumed', loadSessionId: 'codex-native', responseText: 'resumed' };
      },
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => backends[0]?.prompts.length === 1);
    backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');

    await runtime.sendMessage({
      sessionId,
      requestId: '2',
      text: 'handoff that will cancel',
      targetProvider: 'claude-code',
    });
    await waitFor(() => backends.length === 2 && backends[1]!.started);
    targetStarted = true;
    const target = backends[1]!;
    const cancelled = await runtime.cancel({ sessionId });
    expect(cancelled).toMatchObject({ ok: true, session: { status: 'idle' } });
    expect(target.disposed).toBe(true);
    expect(target.prompts).toHaveLength(0);
    expect(targetStarted).toBe(true);
    releaseStart();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Late start resolution must not send the prompt or mutate the boundary.
    expect(target.prompts).toHaveLength(0);
    const afterCancel = await getSession(runtime, sessionId);
    expect(afterCancel.provider).toBe('codex');
    expect(afterCancel.nativeSessionId).toBe('codex-native');
    expect(afterCancel.transitions ?? []).toHaveLength(0);
    expect(afterCancel.messages.some((message) => message.role === 'user' && message.text === 'handoff that will cancel')).toBe(true);
    expect(afterCancel.messages.some((message) => message.state === 'cancelled')).toBe(true);

    // Old backend late events are ignored and the same session can be re-entered immediately.
    target.emit({ type: 'model-output', fullText: 'late stale output' });
    target.emit({ type: 'status', status: 'error', detail: 'late stale failure' });
    await runtime.sendMessage({ sessionId, requestId: '3', text: 'new after cancel' });
    await waitFor(() => backends.length === 3 && backends[2]!.prompts.length === 1);
    expect(backends[2]!.context.provider).toBe('codex');
    expect(backends[2]!.loadedSessionIds).toEqual(['codex-native']);
    expect(backends[2]!.prompts[0]!.prompt).toBe('new after cancel');
    const current = await getSession(runtime, sessionId);
    expect(current.messages.some((message) => message.text === 'late stale output')).toBe(false);
    expect(current.status).toBe('running');
    backends[2]!.completeTurn('resumed');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    await runtime.dispose();
  });

  it('cancels consecutive turns with real backend cancellation and clean same-session re-entry', async () => {
    const base = await tempDir('happier-consecutive-cancel-');
    const work = await tempDir('happier-consecutive-cancel-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'), {
      behavior: () => ({ nativeSessionId: 'codex-native' }),
    });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;

    await runtime.sendMessage({ sessionId, requestId: 'cancel-1', text: 'first long task' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.emit({ type: 'model-output', textDelta: 'partial one' });
    await waitFor(async () => (await getSession(runtime, sessionId)).messages.at(-1)?.text === 'partial one');
    await runtime.cancel({ sessionId });
    expect(backends[0]!.cancelCalls).toEqual(['codex-native']);
    expect(backends[0]!.disposed).toBe(true);
    expect((await getSession(runtime, sessionId)).status).toBe('idle');

    await runtime.sendMessage({ sessionId, requestId: 'cancel-2', text: 'second long task' });
    await waitFor(() => backends.length === 2 && backends[1]!.prompts.length === 1);
    expect(backends[1]!.loadedSessionIds).toEqual(['codex-native']);
    backends[1]!.emit({ type: 'model-output', textDelta: 'partial two' });
    await waitFor(async () => (await getSession(runtime, sessionId)).messages.at(-1)?.text === 'partial two');
    await runtime.cancel({ sessionId });
    expect(backends[1]!.cancelCalls).toEqual(['codex-native']);
    expect(backends[1]!.disposed).toBe(true);

    // Late events from both cancelled backends must not touch the re-entered turn.
    backends[0]!.emit({ type: 'model-output', fullText: 'stale one' });
    backends[1]!.emit({ type: 'model-output', fullText: 'stale two' });
    await runtime.sendMessage({ sessionId, requestId: 'cancel-3', text: 'third task works' });
    await waitFor(() => backends.length === 3 && backends[2]!.prompts.length === 1);
    expect(backends[2]!.loadedSessionIds).toEqual(['codex-native']);
    backends[2]!.completeTurn('third answer');
    await waitFor(async () => (await getSession(runtime, sessionId)).status === 'idle');
    const final = await getSession(runtime, sessionId);
    expect(final.messages.some((message) => message.text === 'stale one' || message.text === 'stale two')).toBe(false);
    expect(final.messages.filter((message) => message.role === 'user').map((message) => message.text)).toEqual([
      'first long task',
      'second long task',
      'third task works',
    ]);
    expect(final.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'third answer', state: 'complete' });
    await runtime.dispose();
  });

  it('keeps the old provider on provider crash/stopped mid-handoff and preserves persisted mappings across restart', async () => {
    const base = await tempDir('happier-handoff-crash-restart-');
    const work = await tempDir('happier-handoff-crash-restart-work-');
    const root = join(base, 'local-chat');
    const first = setup(root, {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context) => context.provider === 'opencode'
        ? { nativeSessionId: 'opencode-native', sendGate: new Promise(() => {}) }
        : { nativeSessionId: 'codex-native', responseText: 'code answer' },
    });
    const created = await first.runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionId = created.session.id;
    await first.runtime.sendMessage({ sessionId, requestId: '1', text: 'first' });
    await waitFor(() => first.backends[0]?.prompts.length === 1);
    first.backends[0]!.completeTurn('code answer');
    await waitFor(async () => (await getSession(first.runtime, sessionId)).status === 'idle');

    await first.runtime.sendMessage({ sessionId, requestId: '2', text: 'crash handoff', targetProvider: 'opencode' });
    await waitFor(() => first.backends[1]?.prompts.length === 1);
    first.backends[1]!.emit({ type: 'status', status: 'stopped' });
    await waitFor(async () => (await getSession(first.runtime, sessionId)).status === 'error');
    const crashed = await getSession(first.runtime, sessionId);
    expect(crashed.provider).toBe('codex');
    expect(crashed.transitions ?? []).toHaveLength(0);
    expect(crashed.messages.at(-1)).toMatchObject({ role: 'user', text: 'crash handoff' });
    await first.runtime.dispose();

    // Restart restores provider mappings and can complete a handoff after a prior successful boundary.
    const second = setup(root, {
      runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS },
      behavior: (context) => ({ nativeSessionId: `${context.provider}-native`, responseText: `${context.provider} answer` }),
    });
    await second.runtime.sendMessage({ sessionId, requestId: '3', text: 'switch now', targetProvider: 'opencode' });
    await waitFor(() => second.backends[0]?.prompts.length === 1);
    second.backends[0]!.completeTurn('opencode answer');
    await waitFor(async () => (await getSession(second.runtime, sessionId)).status === 'idle');
    const switched = await getSession(second.runtime, sessionId);
    expect(switched.provider).toBe('opencode');
    expect(switched.transitions).toHaveLength(1);
    await second.runtime.dispose();

    const third = setup(root, { runtime: { collectWorkspaceHandoffFacts: async () => NOT_GIT_FACTS } });
    const restored = await getSession(third.runtime, sessionId);
    expect(restored.provider).toBe('opencode');
    expect(restored.providerSessions).toMatchObject({
      codex: { nativeSessionId: 'codex-native' },
      opencode: { nativeSessionId: 'opencode-native' },
    });
    expect(restored.transitions).toHaveLength(1);
    await third.runtime.dispose();
  });
});
