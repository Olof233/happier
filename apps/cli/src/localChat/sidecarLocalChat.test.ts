import { PassThrough } from 'node:stream';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AgentBackend, AgentMessage, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import {
  EXTERNAL_SOURCES_RPC_METHODS,
  LOCAL_CHAT_RPC_METHODS,
  LocalChatEventV1Schema,
  LocalChatSnapshotResponseV1Schema,
} from '@happier-dev/protocol';

import {
  createSourcePetLocalSidecarHandlers,
  runSourcePetLocalSidecar,
} from '@/sourcepetLocalSidecar';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

class HeldBackend implements AgentBackend {
  handlers = new Set<AgentMessageHandler>();
  promptStarted = false;
  canceled = false;
  disposed = false;
  resolvePrompt: (() => void) | null = null;
  async startSession(): Promise<{ sessionId: SessionId }> { return { sessionId: 'native-held-1' }; }
  async sendPrompt(): Promise<void> {
    this.promptStarted = true;
    this.emit({ type: 'status', status: 'running' });
    await new Promise<void>((resolve) => { this.resolvePrompt = resolve; });
  }
  async waitForResponseComplete(): Promise<void> {}
  async cancel(): Promise<void> {
    this.canceled = true;
    this.emit({ type: 'status', status: 'idle', turnCancelled: true });
    this.resolvePrompt?.();
  }
  async dispose(): Promise<void> { this.disposed = true; this.resolvePrompt?.(); }
  onMessage(handler: AgentMessageHandler): void { this.handlers.add(handler); }
  offMessage(handler: AgentMessageHandler): void { this.handlers.delete(handler); }
  emit(message: AgentMessage): void { for (const handler of this.handlers) handler(message); }
  complete(text: string): void {
    this.emit({ type: 'model-output', fullText: text });
    this.emit({ type: 'status', status: 'idle', turnFinished: true });
    this.resolvePrompt?.();
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out');
}

describe('desktop local chat sidecar integration', () => {
  it('registers every allowlisted local chat method and keeps local chat out of external-source state', async () => {
    const base = await tempDir('happier-sidecar-localchat-');
    const handlers = createSourcePetLocalSidecarHandlers({
      localChat: { root: join(base, 'local-chat') },
      externalSources: { root: join(base, 'external') },
      pet: { rateLimiter: { tryConsume: () => true } },
    });
    for (const method of Object.values(LOCAL_CHAT_RPC_METHODS)) {
      expect(handlers.has(method)).toBe(true);
    }
    expect(handlers.has(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT)).toBe(true);
  });

  it('serves long-running chat without blocking snapshots or external-source polling and emits update events', async () => {
    const base = await tempDir('happier-sidecar-localchat-stream-');
    const work = join(base, 'work');
    const localRoot = join(base, 'local-chat');
    const externalRoot = join(base, 'external');
    await mkdir(work, { recursive: true });
    const backend = new HeldBackend();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    let buffered = '';
    output.on('data', (chunk) => {
      buffered += chunk.toString();
      for (;;) {
        const idx = buffered.indexOf('\n');
        if (idx < 0) break;
        lines.push(buffered.slice(0, idx));
        buffered = buffered.slice(idx + 1);
      }
    });
    const completion = runSourcePetLocalSidecar({
      input,
      output,
      options: {
        localChat: {
          root: localRoot,
          createBackend: () => backend,
        },
        externalSources: { root: externalRoot },
        pet: { rateLimiter: { tryConsume: () => true } },
      },
    });
    let seq = 0;
    const request = (method: string, payload: unknown = {}) => {
      const id = ++seq;
      input.write(`${JSON.stringify({ id, method, payload })}\n`);
      return id;
    };
    const response = async (id: number) => {
      await waitFor(() => lines.some((line) => {
        const parsed = JSON.parse(line) as { id?: number };
        return parsed.id === id;
      }));
      const line = lines.find((entry) => (JSON.parse(entry) as { id?: number }).id === id)!;
      return JSON.parse(line) as { ok: boolean; result: any; error?: any };
    };

    const createId = request(LOCAL_CHAT_RPC_METHODS.CREATE_SESSION, { provider: 'codex', cwd: work });
    const created = await response(createId);
    expect(created.ok).toBe(true);
    const sessionId = created.result.session.id as string;
    expect(backend.promptStarted).toBe(false);

    const sendId = request(LOCAL_CHAT_RPC_METHODS.SEND_MESSAGE, {
      sessionId,
      requestId: 'req-long',
      text: 'long running local task',
    });
    const sent = await response(sendId);
    expect(sent.ok).toBe(true);
    await waitFor(() => backend.promptStarted);

    // While the prompt is still running, snapshots and external-source polling must still answer.
    const snapshotId = request(LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT);
    const snapshotResponse = await response(snapshotId);
    expect(snapshotResponse.ok).toBe(true);
    const snapshot = LocalChatSnapshotResponseV1Schema.parse(snapshotResponse.result);
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) {
      expect(snapshot.sessions[0]!.status).toBe('running');
      expect(snapshot.sessions[0]!.messages.at(-1)?.text).toBe('long running local task');
    }
    const externalId = request(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
    const externalResponse = await response(externalId);
    expect(externalResponse.ok).toBe(true);
    expect(externalResponse.result.ok).toBe(true);

    backend.complete('final local answer');
    await waitFor(() => lines.some((line) => {
      const parsed = JSON.parse(line) as { event?: string };
      return parsed.event === 'localChat';
    }));
    const eventLine = lines.find((line) => (JSON.parse(line) as { event?: string }).event === 'localChat')!;
    const eventEnvelope = JSON.parse(eventLine) as { payload: unknown };
    const event = LocalChatEventV1Schema.parse(eventEnvelope.payload);
    expect(event.type).toBe('session.updated');
    expect(event.session.status).toBe('idle');

    const finalId = request(LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT);
    const finalResponse = await response(finalId);
    const finalState = LocalChatSnapshotResponseV1Schema.parse(finalResponse.result);
    expect(finalState.ok).toBe(true);
    if (finalState.ok) {
      expect(finalState.sessions[0]!.messages.at(-1)).toMatchObject({
        role: 'assistant',
        text: 'final local answer',
        state: 'complete',
      });
      expect(finalState.sessions[0]!.nativeSessionId).toBe('native-held-1');
    }

    const localFiles = await readdir(join(localRoot, 'sessions'));
    expect(localFiles).toHaveLength(1);
    const externalEntries = await readdir(externalRoot).catch(() => []);
    expect(externalEntries).not.toContain('local-chat');
    expect(externalEntries).not.toContain('sessions');

    input.end();
    await completion;
    expect(backend.disposed).toBe(true);
  });

  it('keeps hidden local chat private data inside the isolated hidden root', async () => {
    const base = await tempDir('happier-sidecar-localchat-hidden-');
    const work = join(base, 'work');
    await mkdir(work, { recursive: true });
    const previousRoot = process.env.SOURCEPET_DATA_ROOT;
    process.env.SOURCEPET_DATA_ROOT = base;
    try {
      const handlers = createSourcePetLocalSidecarHandlers({
        pet: { rateLimiter: { tryConsume: () => true } },
        localChat: {
          env: {
            PATH: '',
            HOME: join(base, 'home'),
            HAPPIER_HOME_DIR: join(base, 'home', '.happier'),
          },
          createBackend: () => new HeldBackend(),
        },
      });
      const create = handlers.get(LOCAL_CHAT_RPC_METHODS.CREATE_SESSION)!;
      const result = await create({ provider: 'opencode', cwd: work }) as { ok: boolean; session: { id: string; cwd: string } };
      expect(result.ok).toBe(true);
      expect(result.session.cwd).toBe(work);
      const sessionsDir = join(base, 'home', '.happier', 'local-chat', 'sessions');
      expect(await readdir(sessionsDir)).toHaveLength(1);
      if (process.platform !== 'win32') {
        expect((await stat(join(sessionsDir, `${result.session.id}.json`))).mode & 0o777).toBe(0o600);
      }
    } finally {
      if (previousRoot === undefined) delete process.env.SOURCEPET_DATA_ROOT;
      else process.env.SOURCEPET_DATA_ROOT = previousRoot;
    }
  });

  it('discovers an explicit local CLI path only when the user checks that provider', async () => {
    const base = await tempDir('happier-sidecar-localchat-provider-');
    const bin = join(base, 'bin');
    await mkdir(bin, { recursive: true });
    const fakeCli = join(bin, 'claude');
    await writeFile(fakeCli, '#!/bin/sh\nexit 0\n');
    await chmod(fakeCli, 0o755);
    const handlers = createSourcePetLocalSidecarHandlers({
      localChat: { root: join(base, 'local-chat'), env: { PATH: '' } },
      pet: { rateLimiter: { tryConsume: () => true } },
    });
    const check = handlers.get(LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER)!;
    const before = await check({ provider: 'claude-code' }) as { ok: boolean; available: boolean };
    expect(before).toMatchObject({ ok: true, available: false });
    const save = handlers.get(LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG)!;
    expect(await save({ provider: 'claude-code', cliPath: fakeCli })).toMatchObject({ ok: true });
    const after = await check({ provider: 'claude-code' }) as { ok: boolean; available: boolean; source: string };
    expect(after).toMatchObject({ ok: true, available: true, source: 'override' });
  });
});
