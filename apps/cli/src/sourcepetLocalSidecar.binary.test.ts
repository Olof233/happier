import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  EXTERNAL_SOURCES_RPC_METHODS,
  LOCAL_CHAT_RPC_METHODS,
} from '@happier-dev/protocol';

import { ConfigRepository } from './externalSources/configuration';

const repoRoot = resolve(__dirname, '..', '..', '..');
const compiledSidecar = join(repoRoot, 'apps', 'cli', 'dist-bin', 'sourcepet-local-sidecar');
const hasCompiledSidecar = existsSync(compiledSidecar);

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function fakeCodexSource(requestLogPath: string): string {
  return `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const requestLogPath = ${JSON.stringify(requestLogPath)};
if (process.argv.includes('--help') || process.argv.includes('--version')) {
  process.stdout.write('codex-cli 0.0.0\\n');
  process.exit(0);
}
let turnCounter = 0;
const activeThreadId = 'codex-isolated-thread-1';
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try { fs.appendFileSync(requestLogPath, JSON.stringify({ method: msg.method, params: msg.params ?? null }) + '\\n'); } catch {}
  const id = msg.id;
  const params = msg.params ?? {};
  if (msg.method === 'initialize') { send({ id, result: { serverInfo: { name: 'fake-isolated-codex', version: '0.0.0' } } }); return; }
  if (msg.method === 'initialized') return;
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    send({ id, result: { threadId: activeThreadId, model: 'gpt-5.4', serviceTier: null, activePermissionProfile: null } });
    return;
  }
  if (msg.method === 'thread/read') { send({ id, result: { thread: { id: params.threadId ?? activeThreadId, turns: [] } } }); return; }
  if (msg.method === 'thread/goal/get') { send({ id, result: { goal: null } }); return; }
  if (msg.method === 'thread/goal/set' || msg.method === 'thread/goal/clear' || msg.method === 'thread/name/set') { send({ id, result: { ok: true } }); return; }
  if (msg.method === 'account/read') { send({ id, result: { account: null } }); return; }
  if (msg.method === 'collaborationMode/list' || msg.method === 'model/list') { send({ id, result: [] }); return; }
  if (msg.method === 'plugin/list') { send({ id, result: { marketplaces: [] } }); return; }
  if (msg.method === 'skills/list') { send({ id, result: { data: [] } }); return; }
  if (msg.method === 'turn/interrupt') { send({ id, result: {} }); return; }
  if (msg.method === 'turn/start') {
    turnCounter += 1;
    const turnId = 'turn-isolated-' + turnCounter;
    send({ id, result: { turn: { id: turnId }, threadId: params.threadId ?? activeThreadId } });
    setTimeout(() => {
      const reply = 'Regular Codex CLI reply.';
      send({ method: 'turn/started', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId } } });
      send({ method: 'item/agentMessage/delta', params: { threadId: params.threadId ?? activeThreadId, turnId, itemId: 'isolated-item-1', delta: reply } });
      send({ method: 'item/completed', params: { threadId: params.threadId ?? activeThreadId, turnId, item: { id: 'isolated-item-1', type: 'agentMessage', text: reply } } });
      send({ method: 'turn/completed', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId, status: 'completed' } } });
    }, 10);
    return;
  }
  if (id !== undefined) send({ id, result: {} });
});
`;
}

function buildIsolatedEnv(input: Readonly<{
  home: string;
  tmp: string;
  happyHomeDir?: string;
}>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) {
    const value = process.env[key];
    if (typeof value === 'string') env[key] = value;
  }
  env.HOME = input.home;
  env.TMPDIR = input.tmp;
  env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  if (input.happyHomeDir) env.HAPPIER_HOME_DIR = input.happyHomeDir;
  return env;
}

function createProtocolClient(child: ChildProcessWithoutNullStreams) {
  let buffer = '';
  let seq = 0;
  let stderr = '';
  const pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let parsed: { id?: number; ok?: boolean; result?: unknown; error?: unknown };
      try { parsed = JSON.parse(line); } catch { continue; }
      if (typeof parsed.id !== 'number') continue;
      const waiter = pending.get(parsed.id);
      if (!waiter) continue;
      pending.delete(parsed.id);
      clearTimeout(waiter.timer);
      if (parsed.ok === true) waiter.resolve(parsed.result);
      else waiter.reject(new Error(`local helper request failed: ${JSON.stringify(parsed.error ?? null)}`));
    }
  });
  const rejectAll = (message: string) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${message}${stderr ? `: ${stderr}` : ''}`));
    }
    pending.clear();
  };
  child.once('exit', (code, signal) => {
    rejectAll(`local helper exited before responding (code=${String(code)}, signal=${String(signal)})`);
  });
  return {
    request(method: string, payload: unknown = {}): Promise<any> {
      const id = ++seq;
      return new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          rejectPromise(new Error(`local helper request timed out: ${method}${stderr ? `: ${stderr}` : ''}`));
        }, 15_000);
        timer.unref?.();
        pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
        child.stdin.write(`${JSON.stringify({ id, method, payload })}\n`);
      });
    },
    close(): Promise<number | null> {
      return new Promise((resolvePromise, rejectPromise) => {
        if (child.exitCode != null || child.signalCode != null) {
          resolvePromise(child.exitCode);
          return;
        }
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          rejectPromise(new Error(`local helper did not exit after stdin closed${stderr ? `: ${stderr}` : ''}`));
        }, 8_000);
        child.once('exit', (code) => {
          clearTimeout(timer);
          resolvePromise(code);
        });
        child.stdin.end();
      });
    },
  };
}

async function runBridgeHook(input: Readonly<{
  cwd: string;
  env: NodeJS.ProcessEnv;
  root: string;
  payload: Record<string, unknown>;
}>): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(compiledSidecar, [
      '--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex', '--root', input.root,
    ], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(new Error(`bridge hook timed out${stderr ? `: ${stderr}` : ''}`));
    }, 8_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`bridge hook failed with code ${String(code)}${stderr ? `: ${stderr}` : ''}`));
    });
    child.stdin.end(JSON.stringify(input.payload));
  });
}

async function snapshotOldFiles(files: ReadonlyArray<{ path: string; content: string; mode: number; mtimeMs: number }>) {
  for (const file of files) {
    const info = await stat(file.path);
    expect(await readFile(file.path, 'utf8'), `legacy file content must remain untouched: ${file.path}`).toBe(file.content);
    if (process.platform !== 'win32') {
      expect(info.mode & 0o777, `legacy file mode must remain untouched: ${file.path}`).toBe(file.mode);
    }
    expect(info.mtimeMs, `legacy file mtime must remain untouched: ${file.path}`).toBe(file.mtimeMs);
  }
}

async function waitForChatCompletion(client: ReturnType<typeof createProtocolClient>, sessionId: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastSnapshot: unknown = null;
  while (Date.now() < deadline) {
    const snapshot = await client.request(LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT, {});
    lastSnapshot = snapshot;
    if (!snapshot?.ok) throw new Error('local chat snapshot failed');
    const session = snapshot.sessions.find((entry: { id: string }) => entry.id === sessionId);
    if (
      session?.status === 'idle'
      && session.messages.some((message: { role: string; state: string; text: string }) => (
        message.role === 'assistant' && message.state === 'complete' && message.text.includes('Regular Codex CLI reply.')
      ))
    ) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error(`local helper chat did not complete: ${JSON.stringify(lastSnapshot)}`);
}

async function exerciseCompiledHelper(input: Readonly<{
  label: string;
  syntheticOldAccount: boolean;
}>): Promise<void> {
  const base = await tempDir(`happier-compiled-helper-${input.label}-`);
  const home = join(base, 'home');
  const tmp = join(base, 'tmp');
  const work = join(base, 'work');
  const bin = join(base, 'bin');
  const requestLog = join(base, 'codex-requests.jsonl');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(tmp, { recursive: true }),
    mkdir(work, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);
  const fakeCodexBody = join(base, 'fake-codex.cjs');
  await writeFile(fakeCodexBody, fakeCodexSource(requestLog), 'utf8');
  const fakeCodex = join(bin, 'codex');
  await writeFile(fakeCodex, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeCodexBody)} "$@"\n`, 'utf8');
  await chmod(fakeCodex, 0o755);

  const happyHome = join(home, '.happier');
  const legacyFiles: Array<{ path: string; content: string; mode: number; mtimeMs: number }> = [];
  const sentinelFiles: string[] = [];
  if (input.syntheticOldAccount) {
    const oldServers = join(happyHome, 'servers', 'legacy');
    const oldLogs = join(happyHome, 'logs');
    await mkdir(oldServers, { recursive: true });
    await mkdir(oldLogs, { recursive: true });
    const specs: Array<[string, string]> = [
      [join(happyHome, 'settings.json'), JSON.stringify({
        activeServerId: 'legacy',
        servers: {
          legacy: {
            id: 'legacy',
            serverUrl: 'https://legacy-relay.invalid',
            apiServerUrl: 'https://legacy-relay.invalid',
            webappUrl: 'https://legacy-relay.invalid',
          },
        },
      }, null, 2)],
      [join(happyHome, 'access.key'), 'synthetic-legacy-access-key'],
      [join(oldServers, 'access.key'), 'synthetic-legacy-scoped-key'],
      [join(happyHome, 'installation-identity.json'), JSON.stringify({ id: 'legacy-installation' })],
      [join(happyHome, 'daemon.state.json'), JSON.stringify({ pid: 999999 })],
      [join(oldLogs, 'legacy.log'), 'legacy-log'],
    ];
    for (const [path, content] of specs) {
      await writeFile(path, content, 'utf8');
      await chmod(path, 0o644);
      const info = await stat(path);
      legacyFiles.push({ path, content, mode: info.mode & 0o777, mtimeMs: info.mtimeMs });
    }
    const hostInboxes: Record<string, string> = {};
    for (const sourceId of ['codex', 'claude-code', 'claude-cowork', 'opencode']) {
      const inbox = join(base, 'host-inboxes', sourceId);
      await mkdir(join(inbox, 'inbox'), { recursive: true });
      const marker = join(inbox, 'inbox', 'marker.json');
      await writeFile(marker, JSON.stringify({ marker: sourceId }), 'utf8');
      sentinelFiles.push(marker);
      hostInboxes[sourceId] = inbox;
    }
    const externalRoot = join(happyHome, 'external-sources');
    const repo = new ConfigRepository(externalRoot);
    await repo.initialize();
    await repo.saveSources([
      { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false },
      { id: 'claude-code', name: 'Claude Code', color: '#D97757', adapter: 'claude-code', enabled: false },
      { id: 'claude-cowork', name: 'Claude Cowork', color: '#B07CFF', adapter: 'claude-cowork', enabled: false },
      { id: 'opencode', name: 'OpenCode', color: '#55B8FF', adapter: 'opencode', enabled: false },
    ]);
    await repo.savePreferences({ inboxes: hostInboxes });
  } else {
    const hostCodex = join(home, '.codex');
    const hostClaude = join(home, '.claude');
    await mkdir(join(hostCodex, 'sessions'), { recursive: true });
    await mkdir(hostClaude, { recursive: true });
    const codexSentinel = join(hostCodex, 'sessions', 'sentinel.json');
    const claudeSentinel = join(hostClaude, 'sentinel.json');
    await writeFile(codexSentinel, '{"host":"codex"}', 'utf8');
    await writeFile(claudeSentinel, '{"host":"claude"}', 'utf8');
    sentinelFiles.push(codexSentinel, claudeSentinel);
  }
  const sentinelSnapshots = await Promise.all(sentinelFiles.map(async (path) => {
    const info = await stat(path);
    return { path, content: await readFile(path, 'utf8'), mode: info.mode & 0o777, mtimeMs: info.mtimeMs };
  }));

  const env = buildIsolatedEnv({
    home,
    tmp,
    ...(input.syntheticOldAccount ? { happyHomeDir: happyHome } : {}),
  });
  const child = spawn(compiledSidecar, [], {
    cwd: base,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = createProtocolClient(child);
  try {
    const external = await client.request(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, {});
    expect(external).toMatchObject({ ok: true, sessions: [] });
    expect(external.sources.map((source: { id: string; enabled: boolean }) => [source.id, source.enabled])).toEqual([
      ['codex', false],
      ['claude-code', false],
      ['claude-cowork', false],
      ['opencode', false],
    ]);

    expect(await client.request(LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG, {
      provider: 'codex',
      cliPath: fakeCodex,
    })).toMatchObject({ ok: true });
    expect(await client.request(LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER, { provider: 'codex' }))
      .toMatchObject({ ok: true, available: true, source: 'override' });
    const created = await client.request(LOCAL_CHAT_RPC_METHODS.CREATE_SESSION, {
      provider: 'codex',
      cwd: work,
    });
    expect(created).toMatchObject({ ok: true });
    const sessionId = created.session.id as string;
    const sent = await client.request(LOCAL_CHAT_RPC_METHODS.SEND_MESSAGE, {
      sessionId,
      requestId: `${input.label}-chat-1`,
      text: `Hello from ${input.label} helper`,
    });
    expect(sent).toMatchObject({ ok: true, accepted: true });
    await waitForChatCompletion(client, sessionId);
    const requestRows = (await readFile(requestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as {
      method?: string;
      params?: { input?: Array<{ text?: string }> };
    });
    const turnStart = requestRows.find((entry) => entry.method === 'turn/start');
    expect(turnStart?.params?.input?.[0]?.text).toBe(`Hello from ${input.label} helper`);
  } finally {
    expect(await client.close()).toBe(0);
  }

  const hookRoot = join(base, 'hook-root');
  await runBridgeHook({
    cwd: base,
    env,
    root: hookRoot,
    payload: {
      session_id: `synthetic-${input.label}-session`,
      hook_event_name: 'UserPromptSubmit',
      turn_id: `synthetic-${input.label}-turn`,
      prompt: 'must never be persisted',
    },
  });
  const hookFiles = await readdir(join(hookRoot, 'inbox'));
  expect(hookFiles).toHaveLength(1);
  const hookEvent = JSON.parse(await readFile(join(hookRoot, 'inbox', hookFiles[0]!), 'utf8'));
  expect(hookEvent).toMatchObject({
    sourceId: 'codex',
    sessionId: `synthetic-${input.label}-session`,
    runId: `synthetic-${input.label}-turn`,
    sequence: 1,
    kind: 'started',
  });
  expect(JSON.stringify(hookEvent)).not.toContain('must never be persisted');

  await snapshotOldFiles(legacyFiles);
  await snapshotOldFiles(sentinelSnapshots);
  if (input.syntheticOldAccount) {
    expect((await readdir(join(happyHome, 'servers'))).sort()).toEqual(['legacy']);
    await expect(stat(join(happyHome, 'servers', 'cloud'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(happyHome, 'servers', 'local'))).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    for (const legacyPath of [
      join(happyHome, 'settings.json'),
      join(happyHome, 'access.key'),
      join(happyHome, 'installation-identity.json'),
      join(happyHome, 'servers'),
      join(happyHome, 'logs'),
    ]) {
      await expect(stat(legacyPath), `pure home must not create legacy path ${legacyPath}`).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await stat(join(happyHome, 'local-chat'))).isDirectory()).toBe(true);
  }
}

describe.skipIf(!hasCompiledSidecar)('compiled desktop-local helper isolation', () => {
  it('runs with a synthetic legacy account home without touching old server/settings/identity/key files or relay directories', async () => {
    await exerciseCompiledHelper({ label: 'legacy', syntheticOldAccount: true });
  }, 45_000);

  it('runs with a clean account-free home and creates no legacy account or relay state', async () => {
    await exerciseCompiledHelper({ label: 'clean', syntheticOldAccount: false });
  }, 45_000);
});
