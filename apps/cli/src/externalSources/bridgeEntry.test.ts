import { afterEach, describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigRepository } from './configuration';
import { ExternalSourcesService } from './service';
import { runExternalSourcesBridgeFromArgv } from './bridgeEntry';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('external sources bridge entrypoint', () => {
  it('only consumes explicit --bridge invocations', async () => {
    await expect(runExternalSourcesBridgeFromArgv(['daemon', 'status'])).resolves.toBe(false);
  });

  it('runs the production hook bridge from --bridge argv and publishes one status event', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-bridge-entry-'));
    roots.push(root);
    const originalStdin = process.stdin;
    Object.defineProperty(process, 'stdin', {
      value: {
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({
            session_id: 'synthetic-session',
            hook_event_name: 'UserPromptSubmit',
            turn_id: 'synthetic-turn',
            prompt: 'must never be persisted',
          }));
        },
      },
      configurable: true,
    });
    try {
      await expect(runExternalSourcesBridgeFromArgv([
        '--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex', '--root', root,
      ])).resolves.toBe(true);
    } finally {
      Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true });
    }
    const files = await readdir(join(root, 'inbox'));
    expect(files).toHaveLength(1);
    const event = JSON.parse(await readFile(join(root, 'inbox', files[0]!), 'utf8'));
    expect(event).toMatchObject({
      sourceId: 'codex',
      sessionId: 'synthetic-session',
      runId: 'synthetic-turn',
      sequence: 1,
      kind: 'started',
    });
    expect(JSON.stringify(event)).not.toContain('must never be persisted');
  });

  it('feeds a synthetic Codex hook chain into the daemon service through waiting, completed unread and acknowledged open', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-bridge-chain-'));
    roots.push(base);
    const serviceRoot = join(base, 'service');
    const sharedRoot = join(base, 'shared');
    await mkdir(join(sharedRoot, 'inbox'), { recursive: true });
    const repo = new ConfigRepository(serviceRoot);
    await repo.initialize();
    await repo.saveSources([{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }]);
    await repo.savePreferences({ inboxes: { codex: sharedRoot } });

    const invokeHook = async (payload: Record<string, unknown>) => {
      const originalStdin = process.stdin;
      Object.defineProperty(process, 'stdin', {
        value: {
          [Symbol.asyncIterator]: async function* () {
            yield Buffer.from(JSON.stringify(payload));
          },
        },
        configurable: true,
      });
      try {
        await runExternalSourcesBridgeFromArgv([
          '--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex', '--root', sharedRoot,
        ]);
      } finally {
        Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true });
      }
    };

    let openSucceeds = false;
    const openedTargets: unknown[] = [];
    const service = new ExternalSourcesService(serviceRoot, {
      inspectApplication: async (adapter, appPath) => ({
        key: 'a'.repeat(64),
        appPath,
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      resolveInstalledApplication: async (adapter) => ({
        key: 'a'.repeat(64),
        appPath: '/Applications/Codex.app',
        adapter,
        platform: 'darwin',
        bundleIdentifier: 'com.openai.codex',
      }),
      openExternal: async (target) => {
        openedTargets.push(target);
        return openSucceeds;
      },
    });
    const sessionId = '11111111-2222-3333-4444-555555555555';
    const turnId = 'provider-turn-synthetic-1';

    await invokeHook({
      session_id: sessionId,
      hook_event_name: 'UserPromptSubmit',
      turn_id: turnId,
      prompt: 'must never be persisted',
    });
    const started = await service.getSnapshot();
    if (!started.ok) throw new Error('expected snapshot');
    expect(started.sessions[0]).toMatchObject({
      sourceId: 'codex',
      sessionId,
      runId: turnId,
      presentation: 'started',
      waiting: false,
      unread: false,
    });

    await invokeHook({
      session_id: sessionId,
      hook_event_name: 'PermissionRequest',
      turn_id: turnId,
      tool_input: { secret: 'must never be persisted' },
    });
    const waiting = await service.getSnapshot();
    if (!waiting.ok) throw new Error('expected snapshot');
    expect(waiting.sessions[0]).toMatchObject({ presentation: 'waiting', waiting: true, unread: false });

    await invokeHook({ session_id: sessionId, hook_event_name: 'Stop', turn_id: turnId });
    const completed = await service.getSnapshot();
    if (!completed.ok) throw new Error('expected snapshot');
    expect(completed.sessions[0]).toMatchObject({
      presentation: 'completed',
      waiting: false,
      unread: true,
      runId: turnId,
    });

    await expect(service.openSession({ sourceId: 'codex', sessionId, runId: turnId })).resolves.toEqual({
      ok: false,
      errorCode: 'launch_failed',
      error: 'Unable to open the external application.',
    });
    const stillUnread = await service.getSnapshot();
    if (!stillUnread.ok) throw new Error('expected snapshot');
    expect(stillUnread.sessions[0]?.unread).toBe(true);

    openSucceeds = true;
    await expect(service.openSession({ sourceId: 'codex', sessionId, runId: turnId })).resolves.toEqual({
      ok: true,
      opened: 'application',
    });
    expect(openedTargets.at(-1)).toEqual({ appPath: '/Applications/Codex.app' });
    const cleared = await service.getSnapshot();
    if (!cleared.ok) throw new Error('expected snapshot');
    expect(cleared.sessions).toEqual([]);
    // Raw hook payload content must never reach persisted source state.
    expect(await readFile(join(serviceRoot, 'sessions.json'), 'utf8')).not.toContain('must never be persisted');
  });

  it('defaults --bridge without --root to the Happier external-sources root instead of the legacy SourcePet root', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-bridge-default-root-'));
    roots.push(base);
    const previousHappierHomeDir = process.env.HAPPIER_HOME_DIR;
    const previousSourcesRoot = process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
    const previousHomeEnv = process.env.HOME;
    const originalStdin = process.stdin;
    process.env.HOME = base;
    process.env.HAPPIER_HOME_DIR = join(base, 'happier-home');
    delete process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
    Object.defineProperty(process, 'stdin', {
      value: {
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({
            session_id: 'synthetic-default-root-session',
            hook_event_name: 'UserPromptSubmit',
            turn_id: 'synthetic-default-root-turn',
          }));
        },
      },
      configurable: true,
    });
    try {
      await expect(runExternalSourcesBridgeFromArgv([
        '--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex',
      ])).resolves.toBe(true);
    } finally {
      Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true });
      if (previousHomeEnv === undefined) delete process.env.HOME;
      else process.env.HOME = previousHomeEnv;
      if (previousSourcesRoot === undefined) delete process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
      else process.env.HAPPIER_EXTERNAL_SOURCES_ROOT = previousSourcesRoot;
      if (previousHappierHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = previousHappierHomeDir;
    }
    const expectedRoot = join(base, 'happier-home', 'external-sources');
    const files = await readdir(join(expectedRoot, 'inbox'));
    expect(files).toHaveLength(1);
    await expect(access(join(base, 'Library', 'Application Support', 'SourcePet Desktop'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates the default Happier external-sources directory from HOME when no home override or root is given', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-bridge-home-fallback-'));
    roots.push(base);
    const previousHappierHomeDir = process.env.HAPPIER_HOME_DIR;
    const previousSourcesRoot = process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
    const previousHomeEnv = process.env.HOME;
    const originalStdin = process.stdin;
    process.env.HOME = base;
    delete process.env.HAPPIER_HOME_DIR;
    delete process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
    Object.defineProperty(process, 'stdin', {
      value: {
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from(JSON.stringify({
            session_id: 'synthetic-home-fallback-session',
            hook_event_name: 'UserPromptSubmit',
            turn_id: 'synthetic-home-fallback-turn',
          }));
        },
      },
      configurable: true,
    });
    try {
      await expect(runExternalSourcesBridgeFromArgv([
        '--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex',
      ])).resolves.toBe(true);
    } finally {
      Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true });
      if (previousHomeEnv === undefined) delete process.env.HOME;
      else process.env.HOME = previousHomeEnv;
      if (previousSourcesRoot === undefined) delete process.env.HAPPIER_EXTERNAL_SOURCES_ROOT;
      else process.env.HAPPIER_EXTERNAL_SOURCES_ROOT = previousSourcesRoot;
      if (previousHappierHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = previousHappierHomeDir;
    }
    const expectedRoot = join(base, '.happier', 'external-sources');
    const files = await readdir(join(expectedRoot, 'inbox'));
    expect(files).toHaveLength(1);
    await expect(access(join(base, 'Library', 'Application Support', 'SourcePet Desktop'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
