import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AgentBackend, AgentMessage, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import type { PermissionResult } from '@/agent/permissions/permissionResult';
import type { LocalChatEventV1, LocalChatSessionV1, LocalChatSnapshotResponseV1 } from '@happier-dev/protocol';
import { LOCAL_CHAT_RPC_METHODS } from '@happier-dev/protocol';

import { buildProviderEnv } from './providers';
import type { LocalChatBackendFactoryContext } from './runtime';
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

class FakeBackend implements AgentBackend {
  readonly handlers = new Set<AgentMessageHandler>();
  readonly prompts: Array<{ sessionId: string; prompt: string }> = [];
  readonly loadedSessionIds: string[] = [];
  started = false;
  canceled = false;
  cancelSessionEnding = false;
  disposed = false;
  waitPromise: Promise<void> = Promise.resolve();
  resolveWait: () => void = () => {};
  failLoad: Error | null = null;
  failSend: Error | null = null;
  disableAcceptance = false;
  nativeSessionId = 'native-session-1';

  constructor(readonly context: LocalChatBackendFactoryContext) {}

  emit(message: AgentMessage): void {
    for (const handler of this.handlers) handler(message);
  }

  async startSession(): Promise<{ sessionId: SessionId }> {
    this.started = true;
    return { sessionId: this.nativeSessionId };
  }

  async loadSession(sessionId: SessionId): Promise<{ sessionId: SessionId }> {
    this.loadedSessionIds.push(sessionId);
    if (this.failLoad) throw this.failLoad;
    return { sessionId };
  }

  async sendPrompt(sessionId: SessionId, prompt: string): Promise<void> {
    this.prompts.push({ sessionId, prompt });
    if (this.failSend) throw this.failSend;
    this.emit({ type: 'status', status: 'running' });
  }

  async sendPromptWithAcceptance(sessionId: SessionId, prompt: string) {
    await this.sendPrompt(sessionId, prompt);
    if (this.disableAcceptance) {
      return await new Promise<never>(() => {});
    }
    return { accepted: true as const, runId: `run-${this.prompts.length}`, basis: 'provider_ack' as const };
  }

  cancel(_sessionId?: SessionId, options?: Readonly<{ sessionEnding?: boolean }>): Promise<void> {
    this.canceled = true;
    this.cancelSessionEnding = options?.sessionEnding === true;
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

  completeTurn(text = 'done'): void {
    if (text) this.emit({ type: 'model-output', fullText: text });
    this.emit({ type: 'status', status: 'idle', turnFinished: true });
    this.resolveWait();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.resolveWait?.();
  }
}

function setup(root: string, options: Readonly<{
  env?: Record<string, string>;
  now?: () => number;
}> = {}) {
  const backends: FakeBackend[] = [];
  const events: LocalChatEventV1[] = [];
  let backendFailure: Error | null = null;
  let backendHook: ((backend: FakeBackend) => void) | null = null;
  const runtime = new LocalChatRuntime({
    root,
    env: options.env ?? { PATH: '' },
    ...(options.now ? { now: options.now } : {}),
    emitEvent: (event) => { events.push(event); },
    createBackend: (context) => {
      if (backendFailure) throw backendFailure;
      const backend = new FakeBackend(context);
      backend.resetWait();
      backendHook?.(backend);
      backends.push(backend);
      return backend;
    },
  });
  return {
    runtime,
    backends,
    events,
    setBackendFailure: (error: Error | null) => { backendFailure = error; },
    setBackendHook: (hook: ((backend: FakeBackend) => void) | null) => { backendHook = hook; },
  };
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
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

describe('LocalChatRuntime', () => {
  it('persists a real local session, streams deltas, protects request re-entry and never creates a backend before send', async () => {
    const base = await tempDir('happier-local-chat-');
    const work = await tempDir('happier-local-chat-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'));
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('expected created');
    expect(backends).toHaveLength(0);
    expect(created.session.status).toBe('idle');

    const sent = await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-1', text: 'Explain this project' });
    expect(sent.ok).toBe(true);
    if (!sent.ok) throw new Error('expected accepted');
    expect(sent.session.status).toBe('running');
    expect(sent.session.title).toBe('Explain this project');
    expect(backends).toHaveLength(1);
    expect(backends[0]!.context.provider).toBe('codex');
    expect(backends[0]!.context.cwd).toBe(work);
    await waitFor(() => backends[0]!.prompts.length === 1);
    expect(backends[0]!.started).toBe(true);
    expect(backends[0]!.prompts).toEqual([{ sessionId: 'native-session-1', prompt: 'Explain this project' }]);

    const duplicate = await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-1', text: 'Explain this project' });
    expect(duplicate).toMatchObject({ ok: true, accepted: true, duplicate: true });
    expect(backends[0]!.prompts).toHaveLength(1);
    const busy = await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-2', text: 'Another message' });
    expect(busy).toMatchObject({ ok: false, errorCode: 'busy' });

    backends[0]!.emit({ type: 'model-output', textDelta: 'Hel' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.messages.at(-1)?.text === 'Hel');
    backends[0]!.emit({ type: 'model-output', fullText: 'Hello world' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.messages.at(-1)?.text === 'Hello world');
    backends[0]!.completeTurn('Hello world');

    await waitFor(async () => {
      const state = await snapshot(runtime);
      return state.sessions[0]!.status === 'idle' && state.sessions[0]!.messages.at(-1)?.state === 'complete';
    });
    const state = await snapshot(runtime);
    const session = state.sessions[0]!;
    expect(session.nativeSessionId).toBe('native-session-1');
    expect(session.unread).toBe(true);
    expect(session.messages.map((message) => [message.role, message.text, message.state])).toEqual([
      ['user', 'Explain this project', 'complete'],
      ['assistant', 'Hello world', 'complete'],
    ]);
    const sessionFile = join(base, 'local-chat', 'sessions', `${session.id}.json`);
    const persisted = JSON.parse(await readFile(sessionFile, 'utf8')) as { v: number; session: LocalChatSessionV1; handledRequestIds: string[] };
    expect(persisted.session.messages.at(-1)?.text).toBe('Hello world');
    expect(persisted.handledRequestIds).toContain('req-1');
    if (process.platform !== 'win32') {
      expect((await stat(sessionFile)).mode & 0o777).toBe(0o600);
      expect((await stat(join(base, 'local-chat'))).mode & 0o777).toBe(0o700);
    }
    await runtime.dispose();
    expect(backends[0]!.disposed).toBe(true);
  });

  it('holds every native permission request pending until approved or denied and redacts sensitive fields', async () => {
    const base = await tempDir('happier-local-chat-perm-');
    const work = await tempDir('happier-local-chat-perm-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'));
    const created = await runtime.createSession({ provider: 'claude-code', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-perm', text: 'Use a tool' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    const backend = backends[0]!;

    const permissionPromise = backend.context.permissionHandler.handleToolCall('tool-1', 'Bash', {
      command: 'echo hello',
      token: 'super-secret-token',
    });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.pendingPermissions.length === 1);
    const pendingState = (await snapshot(runtime)).sessions[0]!;
    expect(pendingState.status).toBe('waiting_permission');
    expect(pendingState.pendingPermissions[0]).toMatchObject({ id: 'tool-1', toolName: 'Bash' });
    expect(pendingState.pendingPermissions[0]!.summary).toContain('echo hello');
    expect(pendingState.pendingPermissions[0]!.summary).not.toContain('super-secret-token');
    expect(pendingState.pendingPermissions[0]!.summary).toContain('[redacted]');

    const approved = await runtime.respondPermission({
      sessionId: created.session.id,
      permissionId: 'tool-1',
      approved: true,
    });
    expect(approved).toMatchObject({ ok: true, session: { status: 'running', pendingPermissions: [] } });
    await expect(permissionPromise).resolves.toEqual({ decision: 'approved' });

    const deniedPromise = backend.context.permissionHandler.handleToolCall('tool-2', 'read', { file_path: 'README.md' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.pendingPermissions.length === 1);
    await runtime.respondPermission({ sessionId: created.session.id, permissionId: 'tool-2', approved: false });
    await expect(deniedPromise).resolves.toEqual({ decision: 'denied' });

    backend.completeTurn('finished');
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'idle');
    await runtime.dispose();
  });

  it('cancels only the active turn and reflects backend cancellation', async () => {
    const base = await tempDir('happier-local-chat-cancel-');
    const work = await tempDir('happier-local-chat-cancel-work-');
    const { runtime, backends } = setup(join(base, 'local-chat'));
    const created = await runtime.createSession({ provider: 'opencode', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-cancel', text: 'Long task' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    const backend = backends[0]!;
    backend.emit({ type: 'model-output', textDelta: 'partial' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.messages.at(-1)?.text === 'partial');

    const canceled = await runtime.cancel({ sessionId: created.session.id });
    expect(canceled).toMatchObject({ ok: true, session: { status: 'idle' } });
    expect(backend.canceled).toBe(true);
    const state = (await snapshot(runtime)).sessions[0]!;
    expect(state.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'partial', state: 'cancelled' });
    await runtime.dispose();
  });

  it('surfaces backend failures, provider-unavailable hints and supports a later retry', async () => {
    const base = await tempDir('happier-local-chat-error-');
    const work = await tempDir('happier-local-chat-error-work-');
    const { runtime, backends, setBackendFailure, setBackendHook } = setup(join(base, 'local-chat'));
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');

    setBackendFailure(new Error('Codex CLI is not found on PATH'));
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-unavailable', text: 'hello' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'error');
    const unavailable = (await snapshot(runtime)).sessions[0]!;
    expect(unavailable.errorCode).toBe('provider_unavailable');
    expect(unavailable.error).toContain('Codex CLI is not available or not ready on this computer');
    expect(backends).toHaveLength(0);

    setBackendFailure(null);
    setBackendHook((backend) => { backend.failSend = new Error('provider crashed'); });
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-retry', text: 'hello again' });
    await waitFor(async () => {
      const current = (await snapshot(runtime)).sessions[0]!;
      return current.messages.filter((m) => m.role === 'user').length === 2 && current.status === 'error';
    });
    const failed = (await snapshot(runtime)).sessions[0]!;
    expect(failed.errorCode).toBe('backend_error');
    expect(failed.error).toContain('provider crashed');
    expect(backends[0]!.disposed).toBe(true);

    setBackendHook(null);
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'req-works', text: 'works now' });
    await waitFor(async () => backends.length === 2);
    backends[1]!.completeTurn('ok');
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'idle');
    await runtime.dispose();
  });

  it('persists native identity, restores history on restart and surfaces a concrete resume degradation without starting a replacement session', async () => {
    const base = await tempDir('happier-local-chat-restart-');
    const work = await tempDir('happier-local-chat-restart-work-');
    const root = join(base, 'local-chat');
    const first = setup(root);
    const created = await first.runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await first.runtime.sendMessage({ sessionId: created.session.id, requestId: 'r1', text: 'first' });
    await waitFor(() => first.backends.length === 1 && first.backends[0]!.prompts.length === 1);
    first.backends[0]!.completeTurn('first answer');
    await waitFor(async () => (await snapshot(first.runtime)).sessions[0]!.status === 'idle');
    await first.runtime.dispose();

    const second = setup(root);
    const restored = await snapshot(second.runtime);
    expect(restored.sessions).toHaveLength(1);
    expect(restored.sessions[0]!.messages.map((m) => m.text)).toEqual(['first', 'first answer']);
    expect(restored.sessions[0]!.nativeSessionId).toBe('native-session-1');

    const duplicate = await second.runtime.sendMessage({ sessionId: created.session.id, requestId: 'r1', text: 'first' });
    expect(duplicate).toMatchObject({ ok: true, accepted: true, duplicate: true });
    expect(second.backends).toHaveLength(0);

    const resumed = await second.runtime.sendMessage({ sessionId: created.session.id, requestId: 'r2', text: 'continue' });
    await waitFor(() => second.backends.length === 1 && second.backends[0]!.prompts.length === 1);
    expect(resumed.ok).toBe(true);
    expect(second.backends[0]!.started).toBe(false);
    expect(second.backends[0]!.loadedSessionIds).toEqual(['native-session-1']);
    expect(second.backends[0]!.prompts).toEqual([{ sessionId: 'native-session-1', prompt: 'continue' }]);
    second.backends[0]!.completeTurn('continued answer');
    await waitFor(async () => (await snapshot(second.runtime)).sessions[0]!.status === 'idle');
    await second.runtime.dispose();

    const failing = setup(root);
    failing.setBackendHook((backend) => { backend.failLoad = new Error('native session missing'); });
    await failing.runtime.sendMessage({ sessionId: created.session.id, requestId: 'r3', text: 'resume now' });
    await waitFor(async () => {
      const current = (await snapshot(failing.runtime)).sessions[0]!;
      return current.messages.filter((m) => m.role === 'user').length === 3 && current.status === 'error';
    });
    const failed = (await snapshot(failing.runtime)).sessions[0]!;
    expect(failed.errorCode).toBe('resume_failed');
    expect(failed.error).toContain('Could not resume the previous native session: native session missing');
    expect(failed.error).toContain('create a new local session');
    expect(failing.backends[0]!.started).toBe(false);
    expect(failing.backends[0]!.prompts).toHaveLength(0);
    await failing.runtime.dispose();
  });

  it('does not mark a turn accepted or committed when sendPrompt resolves without provider evidence', async () => {
    const base = await tempDir('happier-local-chat-no-ack-');
    const work = await tempDir('happier-local-chat-no-ack-work-');
    const { runtime, backends, setBackendHook } = setup(join(base, 'local-chat'));
    setBackendHook((backend) => { backend.disableAcceptance = true; });
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'no-ack', text: 'must not be accepted' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.emit({ type: 'status', status: 'idle', turnFinished: true });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'error');
    const state = (await snapshot(runtime)).sessions[0]!;
    expect(state.errorCode).toBe('backend_error');
    expect(state.messages.filter((message) => message.role === 'assistant')).toHaveLength(0);
    expect(state.messages.find((message) => message.role === 'user')).toMatchObject({
      text: 'must not be accepted',
      deliveryState: 'not_accepted',
    });
    await runtime.dispose();
  });

  it('coalesces streaming updates and writes the final history once instead of per delta', async () => {
    const base = await tempDir('happier-local-chat-stream-');
    const work = await tempDir('happier-local-chat-stream-work-');
    const { runtime, backends, events } = setup(join(base, 'local-chat'));
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'stream', text: 'stream please' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    const eventsBeforeStream = events.length;
    let assembled = '';
    for (let index = 0; index < 120; index += 1) {
      assembled += `t${index} `;
      backends[0]!.emit({ type: 'model-output', textDelta: `t${index} ` });
    }
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.messages.at(-1)?.text === assembled);
    backends[0]!.completeTurn(assembled);
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'idle');
    const streamEvents = events.length - eventsBeforeStream;
    expect(streamEvents).toBeLessThan(10);
    const persisted = JSON.parse(await readFile(join(base, 'local-chat', 'sessions', `${created.session.id}.json`), 'utf8'));
    expect(persisted.session.messages.at(-1)).toMatchObject({ role: 'assistant', text: assembled, state: 'complete' });
    await runtime.dispose();
  });

  it('refuses to report persistence success when the session file cannot be saved', async () => {
    const base = await tempDir('happier-local-chat-persist-');
    const work = await tempDir('happier-local-chat-persist-work-');
    const root = join(base, 'local-chat');
    const { runtime, backends } = setup(root);
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    const sessionFile = join(root, 'sessions', `${created.session.id}.json`);
    const externalFile = join(base, 'external.json');
    await writeFile(externalFile, '{}', 'utf8');
    await unlink(sessionFile);
    await symlink(externalFile, sessionFile);
    const sent = await runtime.sendMessage({ sessionId: created.session.id, requestId: 'persist-fail', text: 'cannot save' });
    expect(sent).toMatchObject({ ok: false, errorCode: 'persistence_failed' });
    expect(backends).toHaveLength(0);
    const state = (await snapshot(runtime)).sessions[0]!;
    expect(state.messages.filter((message) => message.role === 'user')).toHaveLength(0);
    await expect(readFile(externalFile, 'utf8')).resolves.toBe('{}');
    await runtime.dispose();
  });

  it('keeps unread state and reports failure when markRead cannot be persisted', async () => {
    const base = await tempDir('happier-local-chat-read-persist-');
    const work = await tempDir('happier-local-chat-read-persist-work-');
    const root = join(base, 'local-chat');
    const { runtime, backends } = setup(root);
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'read-persist', text: 'complete me' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.completeTurn('done');
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.unread === true);
    const sessionFile = join(root, 'sessions', `${created.session.id}.json`);
    const externalFile = join(base, 'external-read.json');
    await writeFile(externalFile, '{}', 'utf8');
    await unlink(sessionFile);
    await symlink(externalFile, sessionFile);
    const marked = await runtime.markRead({ sessionId: created.session.id, expectedRunSequence: 1 });
    expect(marked).toMatchObject({ ok: false, errorCode: 'persistence_failed' });
    expect((await snapshot(runtime)).sessions[0]!.unread).toBe(true);
    await runtime.dispose();
  });

  it('rejects a stale markRead confirmation and keeps the newer unread round intact', async () => {
    const base = await tempDir('happier-local-chat-read-stale-');
    const work = await tempDir('happier-local-chat-read-stale-work-');
    const root = join(base, 'local-chat');
    const { runtime, backends } = setup(root);
    const created = await runtime.createSession({ provider: 'codex', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'stale-1', text: 'first' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.completeTurn('first done');
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'idle' && (await snapshot(runtime)).sessions[0]!.unread === true);
    const stale = await runtime.markRead({ sessionId: created.session.id, expectedRunSequence: 1 });
    expect(stale).toMatchObject({ ok: true });
    expect((await snapshot(runtime)).sessions[0]!.unread).toBe(false);

    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'stale-2', text: 'second' });
    await waitFor(() => backends[0]!.prompts.length === 2);
    backends[0]!.completeTurn('second done');
    await waitFor(async () => {
      const session = (await snapshot(runtime)).sessions[0]!;
      return session.status === 'idle' && session.unread === true && session.lastRun?.sequence === 2;
    });
    const rejected = await runtime.markRead({ sessionId: created.session.id, expectedRunSequence: 1 });
    expect(rejected).toMatchObject({ ok: false, errorCode: 'stale_read' });
    expect((await snapshot(runtime)).sessions[0]!.unread).toBe(true);
    const accepted = await runtime.markRead({ sessionId: created.session.id, expectedRunSequence: 2 });
    expect(accepted).toMatchObject({ ok: true });
    expect((await snapshot(runtime)).sessions[0]!.unread).toBe(false);
    await runtime.dispose();
  });

  it('marks a turn interrupted on restart when the process stopped while it was running', async () => {
    const base = await tempDir('happier-local-chat-interrupt-');
    const work = await tempDir('happier-local-chat-interrupt-work-');
    const root = join(base, 'local-chat');
    const first = setup(root);
    const created = await first.runtime.createSession({ provider: 'opencode', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await first.runtime.sendMessage({ sessionId: created.session.id, requestId: 'r-int', text: 'hang' });
    await waitFor(() => first.backends.length === 1 && first.backends[0]!.prompts.length === 1);
    first.backends[0]!.emit({ type: 'model-output', textDelta: 'partial' });
    await waitFor(async () => (await snapshot(first.runtime)).sessions[0]!.messages.at(-1)?.text === 'partial');
    const second = setup(root);
    const state = await snapshot(second.runtime);
    expect(state.sessions[0]!.status).toBe('interrupted');
    expect(state.sessions[0]!.errorCode).toBe('interrupted');
    expect(state.sessions[0]!.messages.at(-1)).toMatchObject({ text: 'partial', state: 'cancelled' });
    await first.runtime.dispose();
    await second.runtime.dispose();
  });

  it('interrupts running and waiting-permission turns on dispose and never reports success after restart', async () => {
    const base = await tempDir('happier-local-chat-dispose-interrupt-');
    const work = await tempDir('happier-local-chat-dispose-work-');
    const root = join(base, 'local-chat');
    const first = setup(root);
    const running = await first.runtime.createSession({ provider: 'codex', cwd: work });
    if (!running.ok) throw new Error('expected running session');
    await first.runtime.sendMessage({ sessionId: running.session.id, requestId: 'dispose-running', text: 'hold running' });
    await waitFor(() => first.backends.length === 1 && first.backends[0]!.prompts.length === 1);
    first.backends[0]!.emit({ type: 'model-output', textDelta: 'partial answer' });
    await waitFor(async () => (await snapshot(first.runtime)).sessions.find((session) => session.id === running.session.id)?.messages.at(-1)?.text === 'partial answer');

    const waiting = await first.runtime.createSession({ provider: 'claude-code', cwd: work });
    if (!waiting.ok) throw new Error('expected waiting session');
    await first.runtime.sendMessage({ sessionId: waiting.session.id, requestId: 'dispose-waiting', text: 'wait for approval' });
    await waitFor(() => first.backends.length === 2 && first.backends[1]!.prompts.length === 1);
    const pendingPermission = first.backends[1]!.context.permissionHandler.handleToolCall('tool-exit', 'Bash', { command: 'sleep 30' });
    await waitFor(async () => {
      const session = (await snapshot(first.runtime)).sessions.find((entry) => entry.id === waiting.session.id);
      return session?.status === 'waiting_permission' && session.pendingPermissions.length === 1;
    });

    await first.runtime.dispose();
    expect(first.backends.every((backend) => backend.canceled && backend.cancelSessionEnding)).toBe(true);
    expect(first.backends.every((backend) => backend.disposed)).toBe(true);
    await expect(pendingPermission).resolves.toEqual({ decision: 'abort' });

    const second = setup(root);
    const restarted = await snapshot(second.runtime);
    for (const sessionId of [running.session.id, waiting.session.id]) {
      const session = restarted.sessions.find((entry) => entry.id === sessionId);
      expect(session).toMatchObject({
        status: 'interrupted',
        errorCode: 'interrupted',
        pendingPermissions: [],
        lastRun: { state: 'failed' },
      });
      expect(session?.messages.some((message) => message.role === 'assistant' && message.state === 'complete')).toBe(false);
    }
    expect(restarted.sessions.find((entry) => entry.id === running.session.id)?.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'partial answer',
      state: 'cancelled',
    });
    await second.runtime.dispose();
  });

  it('settles concurrent snapshot and dispose calls when session persistence fails without reporting success', async () => {
    const base = await tempDir('happier-local-chat-dispose-persist-fail-');
    const work = await tempDir('happier-local-chat-dispose-persist-work-');
    const root = join(base, 'local-chat');
    const { runtime, backends } = setup(root);
    const created = await runtime.createSession({ provider: 'opencode', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'dispose-persist', text: 'cannot finish' });
    await waitFor(() => backends.length === 1 && backends[0]!.prompts.length === 1);
    backends[0]!.emit({ type: 'model-output', textDelta: 'partial' });
    await waitFor(async () => (await snapshot(runtime)).sessions[0]!.messages.at(-1)?.text === 'partial');

    const sessionFile = join(root, 'sessions', `${created.session.id}.json`);
    const externalFile = join(base, 'external-dispose.json');
    await writeFile(externalFile, '{}', 'utf8');
    await unlink(sessionFile);
    await symlink(externalFile, sessionFile);
    const outcomes = await Promise.allSettled([
      runtime.getSnapshot({}),
      runtime.dispose(),
      runtime.getSnapshot({}),
    ]);
    expect(outcomes.every((outcome) => outcome.status === 'fulfilled')).toBe(true);
    expect(backends[0]!.disposed).toBe(true);
    await expect(readFile(externalFile, 'utf8')).resolves.toBe('{}');

    const restarted = setup(root);
    const state = await snapshot(restarted.runtime);
    expect(state.sessions.some((session) => session.status === 'idle' || session.messages.some((message) => message.state === 'complete'))).toBe(false);
    await restarted.runtime.dispose();
  });

  it('drops relative and malformed provider path env overrides without mutating process.env', () => {
    const before = process.env.HAPPIER_CLAUDE_PATH;
    const env = buildProviderEnv(
      {
        PATH: '',
        HAPPIER_CLAUDE_PATH: './claude',
        HAPPY_CLAUDE_PATH: 'claude',
        HAPPIER_CODEX_PATH: '/tmp/codex\n--evil',
      },
      { codex: {}, 'claude-code': {}, opencode: {} },
      'claude-code',
    );
    expect(env.HAPPIER_CLAUDE_PATH).toBeUndefined();
    expect(env.HAPPY_CLAUDE_PATH).toBeUndefined();
    expect(env.HAPPIER_CODEX_PATH).toBeUndefined();
    expect(process.env.HAPPIER_CLAUDE_PATH).toBe(before);
  });

  it('checks provider configuration only on request and passes explicit overrides without account credentials', async () => {
    const base = await tempDir('happier-local-chat-provider-');
    const work = await tempDir('happier-local-chat-provider-work-');
    const bin = join(base, 'bin');
    await mkdir(bin, { recursive: true });
    const fakeCli = join(bin, 'claude');
    await writeFile(fakeCli, '#!/bin/sh\nexit 0\n');
    await chmod(fakeCli, 0o755);
    const { runtime, backends } = setup(join(base, 'local-chat'));
    const before = await runtime.checkProvider({ provider: 'claude-code' });
    expect(before).toMatchObject({ ok: true, available: false, source: 'none' });
    const saved = await runtime.saveProviderConfig({ provider: 'claude-code', cliPath: fakeCli });
    expect(saved).toMatchObject({ ok: true, providerConfigs: { 'claude-code': { cliPath: fakeCli } } });
    const after = await runtime.checkProvider({ provider: 'claude-code' });
    expect(after).toMatchObject({ ok: true, available: true, source: 'override' });
    const created = await runtime.createSession({ provider: 'opencode', cwd: work });
    if (!created.ok) throw new Error('expected created');
    await runtime.sendMessage({ sessionId: created.session.id, requestId: 'r-env', text: 'hello' });
    expect(backends[0]!.context.env.HAPPIER_OPENCODE_BACKEND_MODE).toBe('acp');
    expect(backends[0]!.context.env.HAPPIER_LOCAL_CHAT_NO_RUNTIME_DOWNLOAD).toBe('1');
    await runtime.dispose();
  });

  it('rejects relative CLI paths and fails closed for invalid explicit overrides without fallback', async () => {
    const base = await tempDir('happier-local-chat-provider-safe-');
    const work = join(base, 'work');
    const bin = join(base, 'bin');
    await mkdir(work, { recursive: true });
    await mkdir(bin, { recursive: true });
    const fakeFallback = join(bin, 'codex');
    await writeFile(fakeFallback, '#!/bin/sh\nexit 0\n');
    await chmod(fakeFallback, 0o755);
    const sameNamedInWork = join(work, 'codex');
    await writeFile(sameNamedInWork, '#!/bin/sh\nexit 0\n');
    await chmod(sameNamedInWork, 0o755);

    const backends: FakeBackend[] = [];
    const runtime = new LocalChatRuntime({
      root: join(base, 'local-chat'),
      env: { PATH: bin, HOME: join(base, 'home') },
      createBackend: (context) => {
        if (context.provider === 'codex' && context.env.HAPPIER_CODEX_PATH === sameNamedInWork) {
          throw new Error('chat cwd executable must never run');
        }
        const backend = new FakeBackend(context);
        backends.push(backend);
        return backend;
      },
    });
    try {
      expect(await runtime.saveProviderConfig({ provider: 'codex', cliPath: 'codex' })).toMatchObject({
        ok: false,
        errorCode: 'invalid_request',
      });
      expect(await runtime.saveProviderConfig({ provider: 'codex', cliPath: './codex' })).toMatchObject({
        ok: false,
        errorCode: 'invalid_request',
      });
      expect(await runtime.saveProviderConfig({ provider: 'codex', cliPath: '/tmp/codex\n--evil' })).toMatchObject({
        ok: false,
        errorCode: 'invalid_request',
      });
      const missing = join(base, 'missing-codex');
      expect(await runtime.saveProviderConfig({ provider: 'codex', cliPath: missing })).toMatchObject({ ok: true });
      const checked = await runtime.checkProvider({ provider: 'codex' });
      expect(checked).toMatchObject({ ok: true, available: false, source: 'none' });
      const created = await runtime.createSession({ provider: 'codex', cwd: work });
      if (!created.ok) throw new Error('expected created');
      await runtime.sendMessage({ sessionId: created.session.id, requestId: 'bad-override', text: 'hello' });
      await waitFor(async () => (await snapshot(runtime)).sessions[0]!.status === 'error');
      const failed = (await snapshot(runtime)).sessions[0]!;
      expect(failed.errorCode).toBe('provider_unavailable');
      expect(backends).toHaveLength(0);
    } finally {
      await runtime.dispose();
    }
  });

  it('keeps concurrently configured Claude CLI paths isolated per session without mutating process.env', async () => {
    const base = await tempDir('happier-local-chat-provider-concurrency-');
    const workA = await tempDir('happier-local-chat-provider-work-a-');
    const workB = await tempDir('happier-local-chat-provider-work-b-');
    const claudeA = join(base, 'claude-a');
    const claudeB = join(base, 'claude-b');
    for (const path of [claudeA, claudeB]) {
      await writeFile(path, '#!/bin/sh\nexit 0\n');
      await chmod(path, 0o755);
    }
    const processEnvBefore = process.env.HAPPIER_CLAUDE_PATH;
    const contexts = new Map<string, LocalChatBackendFactoryContext>();
    const makeRuntime = (name: string, claudePath: string) => new LocalChatRuntime({
      root: join(base, `local-chat-${name}`),
      env: { PATH: '', HOME: join(base, 'home') },
      createBackend: (context) => {
        const backend = new FakeBackend(context);
        backend.resetWait();
        contexts.set(`${name}:${context.provider}`, context);
        return backend;
      },
    });
    const runtimeA = makeRuntime('a', claudeA);
    const runtimeB = makeRuntime('b', claudeB);
    try {
      await runtimeA.saveProviderConfig({ provider: 'claude-code', cliPath: claudeA });
      await runtimeB.saveProviderConfig({ provider: 'claude-code', cliPath: claudeB });
      const sessionA = await runtimeA.createSession({ provider: 'claude-code', cwd: workA });
      const sessionB = await runtimeB.createSession({ provider: 'claude-code', cwd: workB });
      if (!sessionA.ok || !sessionB.ok) throw new Error('expected created');
      await Promise.all([
        runtimeA.sendMessage({ sessionId: sessionA.session.id, requestId: 'a-1', text: 'alpha' }),
        runtimeB.sendMessage({ sessionId: sessionB.session.id, requestId: 'b-1', text: 'beta' }),
      ]);
      await waitFor(() => contexts.has('a:claude-code') && contexts.has('b:claude-code'));
      expect(contexts.get('a:claude-code')!.env.HAPPIER_CLAUDE_PATH).toBe(claudeA);
      expect(contexts.get('b:claude-code')!.env.HAPPIER_CLAUDE_PATH).toBe(claudeB);
      expect(contexts.get('a:claude-code')!.env.HAPPIER_CLAUDE_PATH).not.toBe(contexts.get('b:claude-code')!.env.HAPPIER_CLAUDE_PATH);
      expect(process.env.HAPPIER_CLAUDE_PATH).toBe(processEnvBefore);
    } finally {
      await Promise.all([runtimeA.dispose(), runtimeB.dispose()]);
    }
  });

  it('handles all local chat RPC methods by name and rejects unknown methods', async () => {
    const base = await tempDir('happier-local-chat-rpc-');
    const { runtime } = setup(join(base, 'local-chat'));
    expect(runtime.handlerFor(LOCAL_CHAT_RPC_METHODS.CREATE_SESSION)).toBeTypeOf('function');
    expect(runtime.handlerFor(LOCAL_CHAT_RPC_METHODS.SEND_MESSAGE)).toBeTypeOf('function');
    expect(runtime.handlerFor('localChat.unknown')).toBeNull();
    await runtime.dispose();
  });
});
