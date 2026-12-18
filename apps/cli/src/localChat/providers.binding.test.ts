import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import type {
  LocalChatSessionV1,
  LocalChatSnapshotResponseV1,
} from '@happier-dev/protocol';

import { startAnthropicSseBoundary } from '@/backends/claude/sdk/anthropicSseBoundary.testkit';
import { resolveBundledClaudeAgentSdkExecutable } from './claudeAgentSdkExecutable.testkit';
import { LocalChatRuntime } from './runtime';

const roots: string[] = [];
const claudePath = resolveBundledClaudeAgentSdkExecutable();
const SCOPED_AMBIENT_ENV_KEYS = [
  'HAPPIER_CLAUDE_PATH',
  'HAPPIER_HOME_DIR',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDECODE',
  'CLAUDE_CONFIG_DIR',
] as const;
const originalAmbientEnv = new Map<string, string | undefined>();
for (const key of SCOPED_AMBIENT_ENV_KEYS) {
  originalAmbientEnv.set(key, process.env[key]);
  delete process.env[key];
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});
afterAll(() => {
  for (const key of SCOPED_AMBIENT_ENV_KEYS) {
    const value = originalAmbientEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writeExecutableScript(dir: string, name: string, source: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, source, 'utf8');
  await chmod(path, 0o755);
  return path;
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 12_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for condition');
}

async function snapshot(runtime: LocalChatRuntime): Promise<Extract<LocalChatSnapshotResponseV1, { ok: true }>> {
  const result = await runtime.getSnapshot({});
  if (!result.ok) throw new Error(result.error);
  return result;
}

async function sessionById(runtime: LocalChatRuntime, sessionId: string): Promise<LocalChatSessionV1> {
  const state = await snapshot(runtime);
  const found = state.sessions.find((session) => session.id === sessionId);
  if (!found) throw new Error(`missing session ${sessionId}`);
  return found;
}

function fakeRegularCodexSource(requestLogPath: string): string {
  return `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const requestLogPath = ${JSON.stringify(requestLogPath)};
if (args.includes('--help') || args.includes('--version')) {
  process.stdout.write('codex-cli 0.0.0\\n');
  process.exit(0);
}
let activeThreadId = 'codex-regular-thread-1';
let turnCounter = 0;
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try { fs.appendFileSync(requestLogPath, JSON.stringify({ method: msg.method, params: msg.params ?? null }) + '\\n'); } catch {}
  const id = msg.id;
  const params = msg.params ?? {};
  if (msg.method === 'initialize') {
    send({ id, result: { serverInfo: { name: 'fake-regular-codex', version: '0.0.0' } } });
    return;
  }
  if (msg.method === 'initialized') return;
  if (msg.method === 'thread/start') {
    activeThreadId = 'codex-regular-thread-1';
    send({ id, result: { threadId: activeThreadId, model: 'gpt-5.4', serviceTier: null, activePermissionProfile: null } });
    return;
  }
  if (msg.method === 'thread/resume') {
    activeThreadId = typeof params.threadId === 'string' && params.threadId ? params.threadId : activeThreadId;
    send({ id, result: { threadId: activeThreadId, model: 'gpt-5.4', serviceTier: null, activePermissionProfile: null } });
    return;
  }
  if (msg.method === 'thread/read') {
    send({ id, result: { thread: { id: params.threadId ?? activeThreadId, turns: [] } } });
    return;
  }
  if (msg.method === 'thread/goal/get') { send({ id, result: { goal: null } }); return; }
  if (msg.method === 'thread/goal/set' || msg.method === 'thread/goal/clear' || msg.method === 'thread/name/set') { send({ id, result: { ok: true } }); return; }
  if (msg.method === 'account/read') { send({ id, result: { account: null } }); return; }
  if (msg.method === 'collaborationMode/list' || msg.method === 'model/list') { send({ id, result: [] }); return; }
  if (msg.method === 'plugin/list') { send({ id, result: { marketplaces: [] } }); return; }
  if (msg.method === 'skills/list') { send({ id, result: { data: [] } }); return; }
  if (msg.method === 'turn/interrupt') {
    send({ id, result: {} });
    return;
  }
  if (msg.method === 'turn/start') {
    turnCounter += 1;
    const turnId = 'turn-regular-' + turnCounter;
    const input = Array.isArray(params.input) ? params.input : [];
    const text = input.map((item) => typeof item?.text === 'string' ? item.text : '').join('\\n');
    const reply = 'Regular Codex CLI reply. Prompt chars: ' + String(text.length) + '.';
    send({ id, result: { turn: { id: turnId }, threadId: params.threadId ?? activeThreadId } });
    setTimeout(() => {
      send({ method: 'turn/started', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId } } });
      send({ method: 'item/agentMessage/delta', params: { threadId: params.threadId ?? activeThreadId, turnId, itemId: 'regular-item-1', delta: reply } });
      send({ method: 'item/completed', params: { threadId: params.threadId ?? activeThreadId, turnId, item: { id: 'regular-item-1', type: 'agentMessage', text: reply } } });
      send({ method: 'turn/completed', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId, status: 'completed' } } });
    }, 15);
    return;
  }
  if (id !== undefined) send({ id, result: {} });
});
`;
}

function fakeOpenCodeAcpSource(promptLogPath: string): string {
  return `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const promptLogPath = ${JSON.stringify(promptLogPath)};
const sessionId = 'opencode-acp-native-1';
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const id = msg.id;
  const params = msg.params ?? {};
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id, result: { sessionId } });
    return;
  }
  if (msg.method === 'session/load') {
    send({ jsonrpc: '2.0', id, result: { sessionId: typeof params.sessionId === 'string' ? params.sessionId : sessionId } });
    return;
  }
  if (msg.method === 'session/prompt') {
    const prompt = Array.isArray(params.prompt)
      ? params.prompt.map((block) => typeof block?.text === 'string' ? block.text : '').join('\\n')
      : '';
    try { fs.appendFileSync(promptLogPath, prompt + '\\n---\\n'); } catch {}
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'OpenCode ACP reply.' },
        },
      },
    });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'session/cancel') return;
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
});
`;
}

describe('LocalChatRuntime real provider backend bindings (isolated synthetic peers)', () => {
  it('binds the default regular Codex CLI path through its app-server protocol', async () => {
    const base = await tempDir('happier-binding-codex-');
    const work = join(base, 'work');
    const bin = join(base, 'bin');
    await mkdir(work, { recursive: true });
    await mkdir(bin, { recursive: true });
    const requestLog = join(base, 'codex-requests.jsonl');
    const codexPath = await writeExecutableScript(bin, 'codex', fakeRegularCodexSource(requestLog));
    const runtime = new LocalChatRuntime({
      root: join(base, 'local-chat'),
      env: {
        PATH: bin,
        HOME: join(base, 'home'),
        HAPPIER_HOME_DIR: join(base, 'happy-home'),
        CODEX_HOME: join(base, 'codex-home'),
      },
    });
    try {
      expect(await runtime.saveProviderConfig({ provider: 'codex', cliPath: codexPath })).toMatchObject({ ok: true });
      const check = await runtime.checkProvider({ provider: 'codex' });
      expect(check).toMatchObject({ ok: true, available: true, source: 'override', envKey: 'HAPPIER_CODEX_PATH' });
      const created = await runtime.createSession({ provider: 'codex', cwd: work });
      if (!created.ok) throw new Error('expected created');
      const sent = await runtime.sendMessage({
        sessionId: created.session.id,
        requestId: 'codex-binding-1',
        text: 'Hello regular Codex CLI',
      });
      expect(sent.ok).toBe(true);
      await waitFor(async () => {
        const session = await sessionById(runtime, created.session.id);
        return session.status === 'idle' && session.messages.some((message) => message.role === 'assistant' && message.state === 'complete');
      }, 20_000);
      const session = await sessionById(runtime, created.session.id);
      expect(session.messages.at(-1)).toMatchObject({
        role: 'assistant',
        state: 'complete',
      });
      expect(session.messages.at(-1)?.text).toContain('Regular Codex CLI reply.');
      expect(session.nativeSessionId).toBe('codex-regular-thread-1');
      const requests = (await readFile(requestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method: string; params: any });
      expect(requests.some((entry) => entry.method === 'thread/start')).toBe(true);
      const turnStart = requests.find((entry) => entry.method === 'turn/start');
      expect(turnStart?.params?.input?.[0]?.text).toBe('Hello regular Codex CLI');
    } finally {
      await runtime.dispose();
    }
  });

  it('binds OpenCode through its native ACP stdio backend', async () => {
    const base = await tempDir('happier-binding-opencode-');
    const work = join(base, 'work');
    const bin = join(base, 'bin');
    await mkdir(work, { recursive: true });
    await mkdir(bin, { recursive: true });
    const promptLog = join(base, 'opencode-prompts.txt');
    const openCodePath = await writeExecutableScript(bin, 'opencode', fakeOpenCodeAcpSource(promptLog));
    const runtime = new LocalChatRuntime({
      root: join(base, 'local-chat'),
      env: {
        PATH: bin,
        HOME: join(base, 'home'),
        HAPPIER_HOME_DIR: join(base, 'happy-home'),
      },
    });
    try {
      expect(await runtime.saveProviderConfig({ provider: 'opencode', cliPath: openCodePath })).toMatchObject({ ok: true });
      const created = await runtime.createSession({ provider: 'opencode', cwd: work });
      if (!created.ok) throw new Error('expected created');
      await runtime.sendMessage({
        sessionId: created.session.id,
        requestId: 'opencode-binding-1',
        text: 'Hello OpenCode ACP',
      });
      await waitFor(async () => {
        const session = await sessionById(runtime, created.session.id);
        return session.status === 'idle' && session.messages.some((message) => message.role === 'assistant' && message.state === 'complete');
      }, 20_000);
      const session = await sessionById(runtime, created.session.id);
      expect(session.messages.at(-1)).toMatchObject({ role: 'assistant', state: 'complete' });
      expect(session.messages.at(-1)?.text).toContain('OpenCode ACP reply.');
      expect(session.nativeSessionId).toBe('opencode-acp-native-1');
      const log = await readFile(promptLog, 'utf8');
      expect(log).toContain('Hello OpenCode ACP');
    } finally {
      await runtime.dispose();
    }
  });

  it.skipIf(claudePath === null)('marks a native Claude prompt not accepted when the loopback synthetic SSE endpoint returns 429', async () => {
    const base = await tempDir('happier-binding-claude-429-');
    const work = join(base, 'work');
    const home = join(base, 'home');
    const claudeConfig = join(base, 'claude-config');
    await mkdir(work, { recursive: true });
    await mkdir(home, { recursive: true });
    await mkdir(claudeConfig, { recursive: true });
    if (!claudePath) throw new Error('missing repository native Claude Agent SDK binary');
    let requests = 0;
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) {}
      if (request.url?.includes('count_tokens')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      requests += 1;
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0', 'x-should-retry': 'false' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: '429 Too Many Requests' } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    const runtime = new LocalChatRuntime({
      root: join(base, 'local-chat'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        HAPPIER_HOME_DIR: join(base, 'happy-home'),
        CLAUDE_CONFIG_DIR: claudeConfig,
        SOURCEPET_DATA_ROOT: base,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
        ANTHROPIC_API_KEY: 'local-test-key',
        ANTHROPIC_AUTH_TOKEN: undefined,
        CLAUDE_CODE_OAUTH_TOKEN: undefined,
        CLAUDECODE: undefined,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
      },
    });
    try {
      expect(await runtime.saveProviderConfig({ provider: 'claude-code', cliPath: claudePath })).toMatchObject({ ok: true });
      const created = await runtime.createSession({ provider: 'claude-code', cwd: work });
      if (!created.ok) throw new Error('expected created');
      await runtime.sendMessage({ sessionId: created.session.id, requestId: 'claude-429', text: 'Hello native Claude Code' });
      await waitFor(async () => {
        const session = await sessionById(runtime, created.session.id);
        return session.status === 'error';
      }, 45_000);
      const session = await sessionById(runtime, created.session.id);
      expect(requests).toBeGreaterThan(0);
      expect(session.errorCode).toBe('backend_error');
      expect(session.messages.find((message) => message.role === 'user')).toMatchObject({
        deliveryState: 'not_accepted',
      });
      expect(session.lastRun).toMatchObject({ provider: 'claude-code', state: 'failed' });
      expect(session.lastRun?.runId).toBeUndefined();
    } finally {
      await runtime.dispose();
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }, 60_000);

  it.skipIf(claudePath === null)('binds Claude Code through the native SDK executable and a loopback-only synthetic SSE endpoint', async () => {
    const base = await tempDir('happier-binding-claude-');
    const work = join(base, 'work');
    const home = join(base, 'home');
    const claudeConfig = join(base, 'claude-config');
    await mkdir(work, { recursive: true });
    await mkdir(home, { recursive: true });
    await mkdir(claudeConfig, { recursive: true });
    if (!claudePath) throw new Error('missing repository native Claude Agent SDK binary');
    const boundary = await startAnthropicSseBoundary();
    const runtime = new LocalChatRuntime({
      root: join(base, 'local-chat'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        HAPPIER_HOME_DIR: join(base, 'happy-home'),
        CLAUDE_CONFIG_DIR: claudeConfig,
        SOURCEPET_DATA_ROOT: base,
        ANTHROPIC_BASE_URL: boundary.url,
        ANTHROPIC_API_KEY: 'local-test-key',
        ANTHROPIC_AUTH_TOKEN: undefined,
        CLAUDE_CODE_OAUTH_TOKEN: undefined,
        CLAUDECODE: undefined,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
      },
    });
    try {
      expect(await runtime.saveProviderConfig({ provider: 'claude-code', cliPath: claudePath })).toMatchObject({ ok: true });
      const created = await runtime.createSession({ provider: 'claude-code', cwd: work });
      if (!created.ok) throw new Error('expected created');
      await runtime.sendMessage({
        sessionId: created.session.id,
        requestId: 'claude-binding-1',
        text: 'Hello native Claude Code',
      });
      await waitFor(async () => {
        const session = await sessionById(runtime, created.session.id);
        return (session.status === 'idle' || session.status === 'error') && session.messages.some((message) => message.role === 'assistant' && message.state === 'complete');
      }, 30_000);
      const session = await sessionById(runtime, created.session.id);
      expect(session.status).toBe('idle');
      expect(session.messages.at(-1)).toMatchObject({ role: 'assistant', state: 'complete' });
      expect(session.messages.at(-1)?.text).toContain('Local native test response.');
      expect(session.nativeSessionId).toBeTruthy();
      expect(session.nativeSessionId?.startsWith('voice-agent-claude-')).not.toBe(true);
      expect(session.providerSessions?.['claude-code']?.nativeSessionId).toBe(session.nativeSessionId);
    } finally {
      await runtime.dispose();
      await boundary.close();
    }
  }, 45_000);
});
