import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';

import { buildSourceAccessExport } from './sourceExport';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

type LoggedBridgeArgs = {
  args: string[];
  sessionId: string | null;
  runId: string | null;
  sequence: number | null;
  kind: string | null;
  root: string | null;
};

function parseBridgeArgs(line: string): LoggedBridgeArgs {
  const args = JSON.parse(line) as string[];
  const read = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 && index + 1 < args.length ? args[index + 1]! : null;
  };
  const sequence = read('--sequence');
  return {
    args,
    sessionId: read('--session'),
    runId: read('--run'),
    sequence: sequence === null ? null : Number(sequence),
    kind: read('--kind'),
    root: read('--root'),
  };
}

async function readLoggedEvents(logPath: string): Promise<LoggedBridgeArgs[]> {
  try {
    const text = await readFile(logPath, 'utf8');
    return text.trim().split('\n').filter(Boolean).map(parseBridgeArgs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function waitForLoggedEvents(logPath: string, count: number, timeoutMs = 5000): Promise<LoggedBridgeArgs[]> {
  const deadline = Date.now() + timeoutMs;
  let events: LoggedBridgeArgs[] = [];
  while (Date.now() < deadline) {
    events = await readLoggedEvents(logPath);
    if (events.length >= count) return events;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${count} bridge events; saw ${events.length}: ${JSON.stringify(events)}`);
}

async function createFakeBridge(root: string, logPath: string): Promise<string> {
  const scriptPath = join(root, 'fake bridge 中文.mjs');
  await writeFile(scriptPath, [
    "import { appendFileSync } from 'node:fs';",
    `const logPath = ${JSON.stringify(logPath)};`,
    "appendFileSync(logPath, JSON.stringify(process.argv.slice(2)) + '\\n');",
    '',
  ].join('\n'));
  return scriptPath;
}

async function extractVariant(
  base: string,
  variant: 'v1' | 'v2',
  bridgePath: string,
  stateRoot: string,
): Promise<{ dir: string; files: Record<string, Uint8Array> }> {
  const artifact = buildSourceAccessExport({
    sourceId: 'opencode-work 中文',
    adapter: 'opencode',
    bridgePath,
    root: stateRoot,
    platform: process.platform,
    opencodeVariant: variant,
  });
  if (!artifact) throw new Error('expected OpenCode export');
  const files = unzipSync(Buffer.from(artifact.content, 'base64'));
  const dir = join(base, variant === 'v1' ? 'opencode v1 中文' : 'opencode v2 中文');
  await mkdir(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) {
    const target = join(dir, name);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, bytes);
  }
  return { dir, files };
}

describe('exported OpenCode plugin files', () => {
  it('v1 exported package enforces native terminal evidence, permission recovery, workspace and child isolation', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-opencode-v1-export-中文 '));
    roots.push(base);
    const workspace = join(base, 'workspace current 中文');
    const otherWorkspace = join(base, 'workspace other 中文');
    const stateRoot = join(base, 'state root 中文');
    await mkdir(workspace, { recursive: true });
    await mkdir(otherWorkspace, { recursive: true });
    const logPath = join(base, 'bridge log 中文.jsonl');
    const fakeScript = await createFakeBridge(base, logPath);
    const configuredBridge = join(base, 'Source Pet 中文', 'sidecar with spaces');
    const { dir, files } = await extractVariant(base, 'v1', configuredBridge, stateRoot);
    const pluginSource = strFromU8(files['source-pet.mjs']!);
    assert.ok(pluginSource.includes(JSON.stringify(configuredBridge)));
    assert.ok(pluginSource.includes(JSON.stringify(stateRoot)));
    assert.ok(!pluginSource.includes('__DEFAULT_OPTIONS__'));
    assert.ok(strFromU8(files['mapper.mjs']!).includes('createHooks'));

    const pluginModule = await import(pathToFileURL(join(dir, 'source-pet.mjs')).href) as {
      default: (input: unknown, options?: Record<string, unknown>) => Promise<{
        'chat.message': (input: { sessionID?: string; messageID?: string }, output?: unknown) => Promise<void>;
        event: (input: { event: { type?: string; properties?: Record<string, unknown> } }) => Promise<void>;
      }>;
      bridgeInvocation: (options: Record<string, unknown>, event: Record<string, unknown>) => { file: string; args: string[] };
    };
    const secret = 'SYNTHETIC_OPENCODE_BODY_SECRET_V1';
    const sessions = new Map<string, { id: string; parentID: string | null; directory: string }>([
      ['ses_root', { id: 'ses_root', parentID: null, directory: workspace }],
      ['ses_child', { id: 'ses_child', parentID: 'ses_root', directory: workspace }],
      ['ses_foreign', { id: 'ses_foreign', parentID: null, directory: otherWorkspace }],
    ]);
    let metadataCalls = 0;
    const hooks = await pluginModule.default({
      directory: workspace,
      worktree: workspace,
      client: {
        session: {
          get: async ({ path: inputPath }: { path: { id: string } }) => {
            metadataCalls += 1;
            return { data: sessions.get(inputPath.id) ?? null };
          },
        },
      },
    }, {
      bridge: process.execPath,
      bridgeArgs: [fakeScript],
      source: 'opencode',
      root: stateRoot,
    });

    await hooks['chat.message']({ sessionID: 'ses_root', messageID: 'u-root' }, { message: { text: secret } });
    await hooks['chat.message']({ sessionID: 'ses_root', messageID: 'u-root' }, { message: { text: secret } });
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_root' } } });
    await hooks.event({ event: { type: 'session.status', properties: { sessionID: 'ses_root', status: { type: 'idle' } } } });
    await hooks.event({ event: { type: 'session.deleted', properties: { info: { id: 'ses_root' } } } });
    await hooks.event({ event: { type: 'permission.updated', properties: { sessionID: 'ses_root', id: 'p1' } } });
    await hooks.event({ event: { type: 'permission.asked', properties: { sessionID: 'ses_root', id: 'p1' } } });
    await hooks.event({ event: { type: 'permission.updated', properties: { sessionID: 'ses_root', id: 'p2' } } });
    await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: 'ses_root', permissionID: 'p1' } } });
    await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: 'ses_root', permissionID: 'p1' } } });
    await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: 'ses_root', permissionID: 'p2' } } });
    await hooks['chat.message']({ sessionID: 'ses_child', messageID: 'u-child' }, { message: { text: secret } });
    await hooks.event({ event: { type: 'permission.updated', properties: { sessionID: 'ses_child', id: 'child-p1' } } });
    await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: 'ses_child', permissionID: 'child-p1' } } });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'child-final', sessionID: 'ses_child', role: 'assistant', finish: 'stop',
            time: { created: 1, completed: 2 }, text: secret,
          },
        },
      },
    });
    await hooks['chat.message']({ sessionID: 'ses_foreign', messageID: 'u-foreign' }, { message: { text: secret } });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'foreign-final', sessionID: 'ses_foreign', role: 'assistant', finish: 'stop',
            time: { created: 1, completed: 2 }, path: { cwd: otherWorkspace }, text: secret,
          },
        },
      },
    });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'root-nonterminal', sessionID: 'ses_root', role: 'assistant', finish: 'tool-calls',
            time: { created: 1, completed: 2 }, path: { cwd: workspace }, text: secret,
          },
        },
      },
    });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'root-incomplete', sessionID: 'ses_root', role: 'assistant', finish: 'stop',
            time: { created: 1 }, path: { cwd: workspace }, text: secret,
          },
        },
      },
    });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'root-final', sessionID: 'ses_root', role: 'assistant', finish: 'stop',
            time: { created: 1, completed: 2 }, path: { cwd: workspace }, text: secret,
          },
        },
      },
    });
    await hooks.event({
      event: {
        type: 'message.updated',
        properties: {
          info: {
            id: 'root-final', sessionID: 'ses_root', role: 'assistant', finish: 'stop',
            time: { created: 1, completed: 2 }, path: { cwd: workspace }, text: secret,
          },
        },
      },
    });
    // A second run is cancelled by a native abort error; a third fails by another session error.
    await hooks['chat.message']({ sessionID: 'ses_root', messageID: 'u-root-2' }, { message: { text: secret } });
    await hooks.event({ event: { type: 'session.error', properties: { sessionID: 'ses_root', error: { name: 'MessageAbortedError' } } } });
    await hooks['chat.message']({ sessionID: 'ses_root', messageID: 'u-root-3' }, { message: { text: secret } });
    await hooks.event({ event: { type: 'session.error', properties: { sessionID: 'ses_root', error: { name: 'UnknownError' } } } });

    const events = await readLoggedEvents(logPath);
    assert.deepEqual(events.map((entry) => entry.kind), [
      'started', 'waiting', 'waiting', 'resumed',
      'waiting', 'resumed',
      'completed',
      'started', 'cancelled',
      'started', 'failed',
    ]);
    assert.ok(events.every((entry) => entry.sessionId === 'ses_root'));
    assert.ok(events.every((entry) => entry.root === stateRoot));
    assert.ok(events.every((entry) => entry.sequence !== null && Number.isInteger(entry.sequence) && entry.sequence >= 1));
    // Run 1 reaches sequence 7; later runs reset sequences and receive distinct run ids.
    assert.deepEqual(events.slice(0, 7).map((entry) => entry.sequence), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(new Set(events.slice(0, 7).map((entry) => entry.runId)).size, 1);
    assert.deepEqual(events.slice(7, 9).map((entry) => entry.sequence), [1, 2]);
    assert.deepEqual(events.slice(9, 11).map((entry) => entry.sequence), [1, 2]);
    assert.notEqual(events[7]?.runId, events[0]?.runId);
    assert.notEqual(events[9]?.runId, events[7]?.runId);
    assert.ok(!JSON.stringify(events).includes(secret));
    assert.ok(metadataCalls >= 1);

    const invocation = pluginModule.bridgeInvocation({
      bridge: configuredBridge,
      bridgeArgs: ['--bridge'],
      source: 'opencode',
      root: stateRoot,
    }, { sessionId: 'ses_root', runId: 'r', sequence: 1, kind: 'started' });
    assert.equal(invocation.file, configuredBridge);
    assert.deepEqual(invocation.args.slice(0, 4), ['--bridge', 'emit', '--source', 'opencode']);
    assert.deepEqual(invocation.args.slice(-2), ['--root', stateRoot]);
  });

  it('v2 exported package filters other workspaces and sub-sessions and never fabricates terminal states', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-opencode-v2-export-中文 '));
    roots.push(base);
    const workspace = join(base, 'workspace current 中文');
    const otherWorkspace = join(base, 'workspace other 中文');
    const stateRoot = join(base, 'state root 中文');
    await mkdir(workspace, { recursive: true });
    await mkdir(otherWorkspace, { recursive: true });
    const logPath = join(base, 'bridge log 中文.jsonl');
    const fakeScript = await createFakeBridge(base, logPath);
    const configuredBridge = join(base, 'Source Pet 中文', 'sidecar with spaces');
    const { dir, files } = await extractVariant(base, 'v2', configuredBridge, stateRoot);
    const pluginSource = strFromU8(files['v2-plugin.mjs']!);
    assert.ok(pluginSource.includes(JSON.stringify(configuredBridge)));
    assert.ok(pluginSource.includes(JSON.stringify(stateRoot)));
    assert.ok(!pluginSource.includes('__DEFAULT_OPTIONS__'));

    const entry = await import(pathToFileURL(join(dir, 'v2', 'index.mjs')).href) as {
      default: {
        setup: (ctx: Record<string, unknown>) => () => void;
      };
    };
    const pluginModule = await import(pathToFileURL(join(dir, 'v2-plugin.mjs')).href) as {
      createLocationFilter: (
        directory: string,
        getSession: (sessionId: string) => Promise<unknown>,
      ) => (event: Record<string, unknown>) => Promise<boolean>;
    };
    const sessions = new Map<string, { id: string; parentID: string | null; location: { directory: string } }>([
      ['ses_root', { id: 'ses_root', parentID: null, location: { directory: workspace } }],
      ['ses_child', { id: 'ses_child', parentID: 'ses_root', location: { directory: workspace } }],
      ['ses_other', { id: 'ses_other', parentID: null, location: { directory: otherWorkspace } }],
    ]);
    let filterCalls = 0;
    const filter = pluginModule.createLocationFilter(workspace, async (sessionId) => {
      filterCalls += 1;
      return { data: sessions.get(sessionId) ?? null };
    });
    assert.equal(await filter({ type: 'session.execution.started', id: 'r', data: { sessionID: 'ses_root' } }), true);
    assert.equal(await filter({ type: 'session.execution.succeeded', id: 'e', data: { sessionID: 'ses_root' } }), true);
    assert.equal(filterCalls, 1, 'metadata must be resolved once per session');
    assert.equal(await filter({
      type: 'session.execution.succeeded', id: 'other', data: { sessionID: 'ses_other' },
      location: { directory: otherWorkspace },
    }), false);
    assert.equal(filterCalls, 1, 'explicit other workspace is rejected without metadata lookup');
    assert.equal(await filter({
      type: 'session.execution.succeeded', id: 'child', data: { sessionID: 'ses_child' },
      location: { directory: workspace },
    }), false);
    assert.equal(await filter({ type: 'session.execution.succeeded', id: 'child2', data: { sessionID: 'ses_child' } }), false);
    assert.equal(filterCalls, 2, 'child metadata is cached');

    const secret = 'SYNTHETIC_OPENCODE_BODY_SECRET_V2';
    let metadataCalls = 0;
    let subscribedTypes: readonly string[] = [];
    const seenEvents: Record<string, unknown>[] = [
      { type: 'session.idle', id: 'evt-idle', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.status', id: 'evt-status', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.started', id: 'run-root-1', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.started', id: 'run-root-1', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'permission.asked', id: 'ask-1', location: { directory: workspace }, data: { sessionID: 'ses_root', id: 'p1', text: secret } },
      { type: 'permission.asked', id: 'ask-1-duplicate', location: { directory: workspace }, data: { sessionID: 'ses_root', id: 'p1', text: secret } },
      { type: 'permission.asked', id: 'ask-2', location: { directory: workspace }, data: { sessionID: 'ses_root', id: 'p2', text: secret } },
      { type: 'permission.replied', id: 'reply-1', location: { directory: workspace }, data: { sessionID: 'ses_root', requestID: 'p1', text: secret } },
      { type: 'permission.replied', id: 'reply-1', location: { directory: workspace }, data: { sessionID: 'ses_root', requestID: 'p1', text: secret } },
      { type: 'permission.replied', id: 'reply-2', location: { directory: workspace }, data: { sessionID: 'ses_root', requestID: 'p2', text: secret } },
      { type: 'permission.replied', id: 'reply-2', location: { directory: workspace }, data: { sessionID: 'ses_root', requestID: 'p2', text: secret } },
      { type: 'session.execution.started', id: 'child-run', location: { directory: workspace }, data: { sessionID: 'ses_child', text: secret } },
      { type: 'session.execution.succeeded', id: 'child-end', location: { directory: workspace }, data: { sessionID: 'ses_child', text: secret } },
      { type: 'session.execution.succeeded', id: 'other-end', location: { directory: otherWorkspace }, data: { sessionID: 'ses_other', text: secret } },
      { type: 'session.execution.failed', id: 'unknown-terminal', location: { directory: workspace }, data: { sessionID: 'ses_unknown', text: secret } },
      { type: 'session.execution.succeeded', id: 'root-end-1', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.succeeded', id: 'root-end-1', location: { directory: workspace }, data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.started', id: 'run-root-2', data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.interrupted', id: 'root-interrupt-2', data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.started', id: 'run-root-3', data: { sessionID: 'ses_root', text: secret } },
      { type: 'session.execution.failed', id: 'root-fail-3', data: { sessionID: 'ses_root', text: secret } },
    ];
    const setupController = new AbortController();
    const dispose = entry.default.setup({
      options: {
        bridge: process.execPath,
        bridgeArgs: [fakeScript],
        source: 'opencode',
        root: stateRoot,
      },
      location: { directory: workspace },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          metadataCalls += 1;
          return { data: sessions.get(sessionID) ?? null };
        },
      },
      event: {
        async *subscribe({ signal, types }: { signal: AbortSignal; types: readonly string[] }) {
          subscribedTypes = types;
          for (const event of seenEvents) yield event;
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener('abort', () => resolve(), { once: true });
          });
        },
      },
    });
    try {
      const waited = await waitForLoggedEvents(logPath, 9);
      assert.ok(subscribedTypes.includes('session.execution.succeeded'));
      assert.ok(subscribedTypes.includes('permission.asked'));
      assert.ok(!subscribedTypes.includes('session.idle'));
      assert.deepEqual(waited.map((entry) => entry.kind), [
        'started', 'waiting', 'waiting', 'resumed', 'completed',
        'started', 'cancelled',
        'started', 'failed',
      ]);
      assert.ok(waited.every((entry) => entry.sessionId === 'ses_root'));
      assert.ok(waited.every((entry) => entry.root === stateRoot));
      assert.deepEqual(waited.slice(0, 5).map((entry) => entry.sequence), [1, 2, 3, 4, 5]);
      assert.deepEqual(waited.slice(5, 7).map((entry) => entry.sequence), [1, 2]);
      assert.deepEqual(waited.slice(7, 9).map((entry) => entry.sequence), [1, 2]);
      assert.equal(new Set(waited.slice(0, 5).map((entry) => entry.runId)).size, 1);
      assert.notEqual(waited[5]?.runId, waited[0]?.runId);
      assert.notEqual(waited[7]?.runId, waited[5]?.runId);
      assert.ok(!JSON.stringify(waited).includes(secret));
      // Root was resolved once through the cached metadata lookup; child once; other never.
      assert.ok(metadataCalls >= 2 && metadataCalls <= 3);
    } finally {
      dispose();
      setupController.abort();
    }
  });

  it('exported v1 and v2 packages run outside the repository from spaced non-ASCII directories', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-opencode-standalone-中文 '));
    roots.push(base);
    for (const variant of ['v1', 'v2'] as const) {
      const artifact = buildSourceAccessExport({
        sourceId: 'opencode-中文',
        adapter: 'opencode',
        bridgePath: join(base, 'bin with spaces 中文', process.platform === 'win32' ? 'sidecar.exe' : 'sidecar'),
        root: join(base, 'state with spaces 中文'),
        platform: process.platform,
        opencodeVariant: variant,
      });
      assert.ok(artifact);
      const files = unzipSync(Buffer.from(artifact.content, 'base64'));
      const dir = join(base, `${variant} standalone 中文`);
      await mkdir(dir, { recursive: true });
      for (const [name, bytes] of Object.entries(files)) {
        const target = join(dir, name);
        await mkdir(join(target, '..'), { recursive: true });
        await writeFile(target, bytes);
      }
      // Both entry points are importable directly from the spaced/non-ASCII directory.
      if (variant === 'v1') {
        const module = await import(pathToFileURL(join(dir, 'source-pet.mjs')).href);
        assert.equal(typeof module.default, 'function');
        assert.equal(typeof module.bridgeInvocation, 'function');
      } else {
        const module = await import(pathToFileURL(join(dir, 'v2', 'index.mjs')).href);
        assert.equal(typeof module.default.setup, 'function');
        const pluginModule = await import(pathToFileURL(join(dir, 'v2-plugin.mjs')).href);
        assert.equal(typeof pluginModule.createV2Mapper, 'function');
      }
    }
  });
});
