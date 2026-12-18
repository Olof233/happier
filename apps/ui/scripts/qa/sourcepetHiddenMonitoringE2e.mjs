import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const compiledSidecarPath = path.join(happierRoot, 'apps/cli/dist-bin/sourcepet-local-sidecar');
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
  readHiddenTauriAudit,
} = await import(pathToFileURL(path.join(happierRoot, 'apps/ui/scripts/qa/hiddenTauriLauncher.mjs')).href);
const protocol = await import(pathToFileURL(path.join(happierRoot, 'packages/protocol/dist/index.js')).href);

async function connectMcp(portStart = 9223) {
  let lastError = null;
  for (let port = portStart; port < portStart + 20; port += 1) {
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ws connect timeout')), 800);
        ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
        ws.addEventListener('error', (event) => { clearTimeout(timer); reject(event.error ?? new Error('ws error')); }, { once: true });
      });
      let seq = 0;
      const pending = new Map();
      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg && typeof msg.id === 'string' && pending.has(msg.id)) {
            const { resolve, reject, timer } = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(timer);
            if (msg.success === false) reject(new Error(msg.error ?? 'MCP command failed'));
            else resolve(msg);
          }
        } catch {}
      });
      return {
        ws,
        async command(command, args) {
          const id = `e2e-${++seq}`;
          const response = new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout for ${command}`)); }, 20_000);
            pending.set(id, { resolve, reject, timer });
          });
          ws.send(JSON.stringify({ id, command, args }));
          return await response;
        },
        async executeJs(script, windowLabel = 'main') {
          const response = await this.command('execute_js', { script, windowLabel });
          if (response.error) throw new Error(response.error);
          return response.data;
        },
        close() { try { ws.close(); } catch {} },
      };
    } catch (error) { lastError = error; }
  }
  throw new Error(`Unable to connect to Tauri MCP bridge: ${String(lastError)}`);
}

const root = await createTemporaryHiddenRoot('happier-sourcepet-monitoring-e2e-');
const prepared = buildHiddenTauriEnvironment({ root, env: {}, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
const syntheticRoot = path.join(root, 'synthetic');
const codexHome = path.join(prepared.sourceRoot, 'codex');
const claudeHome = path.join(prepared.sourceRoot, 'claude');
const codexSharedRoot = path.join(syntheticRoot, 'codex shared inbox 中文');
const openCodeStateDir = path.join(syntheticRoot, 'opencode state 中文');
const openCodeBinDir = path.join(syntheticRoot, 'bin 中文');
const openCodeCli = path.join(openCodeBinDir, 'opencode');
const claudeBin = path.join(syntheticRoot, 'bin-claude', 'claude');
for (const dir of [
  path.join(codexHome, '.codex'),
  path.join(claudeHome, '.claude', 'sessions'),
  path.join(codexSharedRoot, 'inbox'),
  openCodeStateDir,
  openCodeBinDir,
  path.dirname(claudeBin),
]) await mkdir(dir, { recursive: true });

const codexSession = '11111111-2222-3333-4444-555555555555';
const archivedCodexSession = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const codexDbPath = path.join(codexHome, '.codex', 'state_5.sqlite');
const codexDb = new DatabaseSync(codexDbPath);
try {
  codexDb.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER, title TEXT, synthetic_body TEXT)');
  codexDb.exec('CREATE TABLE thread_read_receipts (thread_id TEXT PRIMARY KEY NOT NULL, first_unread_turn TEXT, revision TEXT NOT NULL, last_published_turn TEXT)');
  const insertThread = codexDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
  insertThread.run(codexSession, 0, 'SQLite initial title', 'SYNTHETIC_CODEX_PRIVATE_BODY');
  insertThread.run(archivedCodexSession, 1, 'Archived SQLite title', 'SYNTHETIC_CODEX_PRIVATE_BODY');
  codexDb.prepare('INSERT INTO thread_read_receipts VALUES (?, ?, ?, ?)').run(codexSession, 'turn-hidden', 'r1', 'turn-hidden');
} finally {
  codexDb.close();
}
await writeFile(path.join(codexHome, '.codex', 'session_index.jsonl'), [
  JSON.stringify({ id: codexSession, thread_name: 'Synthetic Codex source title', updated_at: '2026-12-16T01:00:00Z' }),
  JSON.stringify({ id: archivedCodexSession, thread_name: 'Synthetic archived title', updated_at: '2026-12-16T01:00:00Z' }),
].join('\n'));
const codexDbBefore = await readFile(codexDbPath);

// Synthetic Claude Desktop status helper process (our own tiny compiled helper named `claude`, never the real app).
const claudeSource = path.join(path.dirname(claudeBin), 'claude-fixture.c');
await writeFile(claudeSource, '#include <unistd.h>\nint main(void) { sleep(120); return 0; }\n');
const compileClaude = spawnSync('/usr/bin/clang', ['-o', claudeBin, claudeSource], { encoding: 'utf8' });
assert.equal(compileClaude.status, 0, `Unable to build synthetic claude helper: ${compileClaude.stderr}`);
await chmod(claudeBin, 0o755);
const claudeChild = spawn(claudeBin, [], { stdio: 'ignore' });
await new Promise((resolve) => setTimeout(resolve, 100));
const ps = spawnSync('/bin/ps', ['-ww', '-p', String(claudeChild.pid), '-o', 'lstart=', '-o', 'comm='], {
  encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
});
assert.equal(ps.status, 0, ps.stderr);
const psMatch = /^(.{24})\s+(.+)$/.exec(ps.stdout.trim());
assert.ok(psMatch, `Unable to read synthetic process identity: ${ps.stdout}`);
const claudeProcStart = psMatch[1];
const claudeRecordPath = path.join(claudeHome, '.claude', 'sessions', `${claudeChild.pid}.json`);
const claudeLiveSession = 'synthetic-claude-live-session';
const writeClaudeRecord = async (status, updatedAt, name = 'Synthetic Claude source title') => writeFile(claudeRecordPath, JSON.stringify({
  pid: claudeChild.pid,
  sessionId: claudeLiveSession,
  procStart: claudeProcStart,
  kind: 'interactive',
  entrypoint: 'claude-desktop',
  status,
  updatedAt,
  statusUpdatedAt: updatedAt,
  name,
  prompt: 'SYNTHETIC_CLAUDE_PRIVATE_PROMPT',
  messagingSocketPath: '/synthetic/never-opened.sock',
}));
const claudeBaseTime = Date.now();
await writeClaudeRecord('busy', claudeBaseTime);

// Synthetic OpenCode loopback read-only state service.
const openCodePassword = 'SYNTHETIC_OPENCODE_LOCAL_PASSWORD';
const openCodeBusy = Date.now() - 1000;
let openCodeStage = 'start';
let openCodeInfoParent = {
  id: 'ses_parent',
  title: 'OpenCode parent title',
  time: { busy: openCodeBusy, archived: 0 },
  synthetic_body: 'SYNTHETIC_OPENCODE_PRIVATE_BODY',
};
const openCodeInfoChild = {
  id: 'ses_child',
  parentID: 'ses_parent',
  title: 'OpenCode child title',
  time: { busy: openCodeBusy },
  synthetic_body: 'SYNTHETIC_OPENCODE_PRIVATE_BODY',
};
let openCodePermissions = { ses_parent: [], ses_child: [] };
const openCodeStreams = new Set();
function openCodeActiveMap() {
  if (openCodeStage === 'start' || openCodeStage === 'waiting' || openCodeStage === 'recover') {
    return { ses_parent: { type: 'running' }, ses_child: { type: 'running' } };
  }
  return {};
}
function broadcastOpenCode(type, sessionID = 'ses_parent') {
  const line = `data: ${JSON.stringify({ type, data: { sessionID } })}\n\n`;
  for (const stream of openCodeStreams) {
    try { stream.write(line); } catch {}
  }
}
function setOpenCodeStage(stage) {
  openCodeStage = stage;
  if (stage === 'start' || stage === 'waiting' || stage === 'recover') {
    openCodeInfoParent = {
      ...openCodeInfoParent,
      time: { busy: openCodeBusy, archived: 0 },
      outcome: undefined,
    };
    openCodePermissions = { ses_parent: [], ses_child: stage === 'waiting' ? [{ id: 'perm-child-1' }] : [] };
    broadcastOpenCode('session.execution.started');
  } else if (stage === 'idle') {
    openCodePermissions = { ses_parent: [], ses_child: [] };
    openCodeInfoParent = { ...openCodeInfoParent, time: { busy: openCodeBusy, archived: 0 } };
    broadcastOpenCode('session.execution.started');
  } else if (stage === 'disconnect') {
    broadcastOpenCode('session.execution.started');
  } else if (stage === 'complete') {
    openCodePermissions = { ses_parent: [], ses_child: [] };
    openCodeInfoParent = {
      ...openCodeInfoParent,
      time: { busy: openCodeBusy, archived: 0, idle: Date.now() },
      outcome: 'succeeded',
    };
    broadcastOpenCode('session.execution.succeeded');
  } else if (stage === 'archive') {
    openCodeInfoParent = {
      ...openCodeInfoParent,
      time: { ...openCodeInfoParent.time, archived: Date.now() },
    };
    broadcastOpenCode('session.execution.succeeded');
  }
}
const openCodeServer = createServer((req, res) => {
  const auth = req.headers.authorization ?? '';
  const expected = 'Basic ' + Buffer.from(`opencode:${openCodePassword}`).toString('base64');
  if (auth !== expected) {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{}');
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (openCodeStage === 'disconnect') {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end('{}');
    return;
  }
  if (url.pathname === '/api/event') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': connected\n\n');
    openCodeStreams.add(res);
    req.on('close', () => openCodeStreams.delete(res));
    return;
  }
  const json = (value, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === '/api/session/active') {
    json({ data: openCodeActiveMap() });
    return;
  }
  if (url.pathname === '/api/session') {
    json({ data: openCodeInfoParent.time.archived > 0 ? [] : [openCodeInfoParent] });
    return;
  }
  const permissionMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(url.pathname);
  if (permissionMatch) {
    const id = decodeURIComponent(permissionMatch[1]);
    json({ data: openCodePermissions[id] ?? [] });
    return;
  }
  const sessionMatch = /^\/api\/session\/([^/]+)$/.exec(url.pathname);
  if (sessionMatch) {
    const id = decodeURIComponent(sessionMatch[1]);
    if (id === 'ses_parent') json({ data: openCodeInfoParent });
    else if (id === 'ses_child') json({ data: openCodeInfoChild });
    else json({ error: 'not found' }, 404);
    return;
  }
  json({ error: 'not found' }, 404);
});
await new Promise((resolve) => openCodeServer.listen(0, '127.0.0.1', resolve));
const openCodeAddress = openCodeServer.address();
assert.ok(openCodeAddress && typeof openCodeAddress === 'object');
const openCodeServiceFile = path.join(openCodeStateDir, 'service.json');
await writeFile(openCodeServiceFile, JSON.stringify({
  url: `http://127.0.0.1:${openCodeAddress.port}`,
  password: openCodePassword,
}));
const openCodeServiceBefore = await readFile(openCodeServiceFile);
const quoteShell = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await writeFile(openCodeCli, `#!/bin/sh\nprintf 'state %s\\n' ${quoteShell(openCodeStateDir)}\n`, { mode: 0o755 });

function emitBridgeEvent({ session, run, sequence, kind, rootDir = codexSharedRoot }) {
  const result = spawnSync(compiledSidecarPath, [
    '--bridge', 'emit',
    '--source', 'codex',
    '--session', session,
    '--run', run,
    '--sequence', String(sequence),
    '--kind', kind,
    '--root', rootDir,
  ], {
    cwd: root,
    env: { ...prepared.env, PATH: '/usr/bin:/bin', NODE_PATH: '' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `bridge emit failed: ${result.stderr}`);
}

let launch = null;
let mcp = null;
let summary = null;
try {
  launch = await launchHiddenTauriDesktop({ executablePath, root, env: process.env, startupMarker: path.join(root, 'startup.json') });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  const waitForUi = async (script, timeoutMs = 12_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await mcp.executeJs(`return await (async () => { ${script} })();`)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`UI condition timed out: ${script}`);
  };
  const setInput = async (testId, value) => {
    const ok = await mcp.executeJs(`return await (async () => {
      const el = document.querySelector('[data-testid="${testId}"]');
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter?.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })();`);
    assert.equal(ok, true, `missing input ${testId}`);
  };
  const click = async (testId) => {
    const ok = await mcp.executeJs(`return await (async () => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; el.click(); return true; })();`);
    assert.equal(ok, true, `missing click target ${testId}`);
  };
  const invokeLocal = async (method, payload = {}) => {
    const result = await mcp.executeJs(`return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`);
    if (result && typeof result === 'object' && result.success === false) throw new Error(`local RPC ${method} failed: ${result.error}`);
    return result;
  };
  const getSnapshot = () => invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  const waitForSnapshot = async (predicate, label, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    let snapshot = null;
    while (Date.now() < deadline) {
      snapshot = await getSnapshot();
      if (snapshot?.ok && predicate(snapshot)) return snapshot;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`Snapshot condition timed out (${label}): ${JSON.stringify(snapshot)}`);
  };

  // Fresh presets stay opt-in; enable the synthetic sources for this monitoring run.
  const initialSources = await getSnapshot();
  assert.equal(initialSources.ok, true);
  assert.deepEqual(
    initialSources.sources.map((source) => [source.id, source.enabled]),
    [['codex', false], ['claude-code', false], ['claude-cowork', false], ['opencode', false]],
  );
  assert.equal((await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, {
    sources: initialSources.sources.map((source) => ({ ...source, enabled: true })),
  })).ok, true);

  // Configure the Codex shared inbox and emit real bridge events into it.
  assert.equal((await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, {
    sourceId: 'codex', directory: codexSharedRoot,
  })).ok, true);
  emitBridgeEvent({ session: codexSession, run: 'hidden-codex-run', sequence: 1, kind: 'started' });
  await getSnapshot();
  emitBridgeEvent({ session: codexSession, run: 'hidden-codex-run', sequence: 2, kind: 'completed' });
  emitBridgeEvent({ session: archivedCodexSession, run: 'hidden-archived-run', sequence: 1, kind: 'started' });
  emitBridgeEvent({ session: archivedCodexSession, run: 'hidden-archived-run', sequence: 2, kind: 'completed' });
  let snapshot = await waitForSnapshot((value) => {
    const main = value.sessions.find((session) => session.sourceId === 'codex' && session.sessionId === codexSession);
    return main?.presentation === 'completed'
      && main.title === 'Synthetic Codex source title'
      && !value.sessions.some((session) => session.sessionId === archivedCodexSession);
  }, 'Codex metadata title/archive/completion', 12_000);
  assert.equal(snapshot.sessions.find((session) => session.sessionId === archivedCodexSession), undefined);
  assert.equal(snapshot.sessions.find((session) => session.sessionId === codexSession)?.title, 'Synthetic Codex source title');
  assert.equal(snapshot.sessions.find((session) => session.sessionId === codexSession)?.unread, true);
  assert.equal(await readFile(codexDbPath).then((bytes) => bytes.equals(codexDbBefore)), true, 'Codex read-only snapshot must not edit the source database');

  // Alias priority, then clear to return to the source-owned title.
  assert.equal((await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS, {
    sourceId: 'codex', sessionId: codexSession, runId: 'hidden-codex-run', title: 'Synthetic local alias',
  })).ok, true);
  snapshot = await waitForSnapshot((value) => (
    value.sessions.find((session) => session.sessionId === codexSession)?.title === 'Synthetic local alias'
  ), 'Codex alias priority');
  assert.equal((await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS, {
    sourceId: 'codex', sessionId: codexSession, runId: 'hidden-codex-run', title: '',
  })).ok, true);
  await waitForSnapshot((value) => (
    value.sessions.find((session) => session.sessionId === codexSession)?.title === 'Synthetic Codex source title'
  ), 'Codex alias clear');

  // Real settings UI shows the source title; enabling the pet exposes the real hidden overlay capsule.
  await mcp.executeJs(`window.history.pushState({}, '', '/settings/external-sources'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-screen"]');`);
  await click('settings-external-sources-refresh');
  await waitForUi(`return (document.querySelector('[data-testid="settings-external-sources-session-codex-${codexSession}"]')?.textContent ?? '').includes('Synthetic Codex source title');`);
  await mcp.executeJs(`window.history.pushState({}, '', '/settings/pets'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]');`);
  await mcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]');
    if (el && el.getAttribute('aria-checked') !== 'true') el.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return true;
  })();`);
  let overlaySeen = false;
  const overlayDeadline = Date.now() + 12_000;
  while (Date.now() < overlayDeadline) {
    try {
      const overlay = await mcp.executeJs(`return {
        hasTray: !!document.querySelector('[data-testid="desktop-pet-overlay-tray"]'),
        hasCodexItem: !!document.querySelector('[data-testid="desktop-pet-overlay-tray-item-${codexSession}"]'),
      }`, 'pet_overlay');
      if (overlay?.hasTray && overlay?.hasCodexItem) { overlaySeen = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(overlaySeen, true, 'Real hidden pet_overlay did not show the Codex capsule');
  // Click external capsule from the independent overlay context: it must not clear unread when hidden launch fails.
  const overlayClick = await mcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="desktop-pet-overlay-tray-item-${codexSession}"]');
    if (!el) return false;
    el.click();
    return true;
  })();`, 'pet_overlay');
  assert.equal(overlayClick, true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  snapshot = await getSnapshot();
  assert.equal(snapshot.sessions.find((session) => session.sessionId === codexSession)?.unread, true, 'Failed hidden external open must keep unread');

  // Codex read receipt change clears unread only after the observed unread baseline.
  const readDb = new DatabaseSync(codexDbPath);
  try {
    readDb.prepare('UPDATE thread_read_receipts SET first_unread_turn = NULL WHERE thread_id = ?').run(codexSession);
  } finally {
    readDb.close();
  }
  await waitForSnapshot((value) => !value.sessions.some((session) => session.sessionId === codexSession), 'Codex receipt read clear', 12_000);

  // Claude Desktop Code read-only reconnect: busy -> waiting -> busy(resumed) -> idle disappears without terminal success.
  snapshot = await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sourceId === 'claude-code' && session.sessionId === claudeLiveSession && session.presentation === 'started')
  ), 'Claude Desktop live busy', 12_000);
  const claudeSession = snapshot.sessions.find((session) => session.sessionId === claudeLiveSession);
  assert.equal(claudeSession?.title, 'Synthetic Claude source title');
  await writeClaudeRecord('waiting', claudeBaseTime + 2000);
  await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sessionId === claudeLiveSession && session.presentation === 'waiting')
  ), 'Claude Desktop live waiting', 12_000);
  await writeClaudeRecord('busy', claudeBaseTime + 4000);
  await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sessionId === claudeLiveSession && ['resumed', 'started'].includes(session.presentation))
  ), 'Claude Desktop live resumed', 12_000);
  await writeClaudeRecord('idle', claudeBaseTime + 6000);
  await waitForSnapshot((value) => !value.sessions.some((session) => session.sessionId === claudeLiveSession), 'Claude Desktop live idle disappears', 12_000);
  assert.equal((await readdir(path.join(claudeHome, '.claude', 'sessions'))).length, 1, 'Claude live reader must not add files to source metadata');

  // Configure OpenCode Desktop status CLI through the real settings UI (desktop + cliPath).
  await mcp.executeJs(`window.history.pushState({}, '', '/settings/external-sources'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-source-opencode"]');`);
  await click('settings-external-sources-source-opencode');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-profile-desktop-opencode"]');`);
  await click('settings-external-sources-profile-desktop-opencode');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-profile-cli-path-opencode"]');`);
  await setInput('settings-external-sources-profile-cli-path-opencode', openCodeCli);
  await click('settings-external-sources-profile-save-opencode');
  await new Promise((resolve) => setTimeout(resolve, 400));
  snapshot = await getSnapshot();
  assert.deepEqual(snapshot.settings.profiles.opencode, { entrypoint: 'desktop', cliPath: openCodeCli });

  setOpenCodeStage('start');
  snapshot = await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sourceId === 'opencode' && session.sessionId === 'ses_parent' && session.presentation === 'started')
  ), 'OpenCode live parent started', 20_000);
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'ses_child'), undefined);
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'ses_parent')?.title, 'OpenCode parent title');

  setOpenCodeStage('waiting');
  await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sessionId === 'ses_parent' && session.presentation === 'waiting')
  ), 'OpenCode child permission waiting on parent', 12_000);
  assert.equal(snapshot.sessions.some((session) => session.sessionId === 'ses_child'), false);

  setOpenCodeStage('idle');
  snapshot = await waitForSnapshot((value) => {
    const parent = value.sessions.find((session) => session.sessionId === 'ses_parent');
    return parent && parent.presentation === 'unconfirmed' && parent.unread === false;
  }, 'OpenCode idle does not complete', 12_000);
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'ses_parent')?.kind, 'started');

  setOpenCodeStage('disconnect');
  await waitForSnapshot((value) => {
    const parent = value.sessions.find((session) => session.sessionId === 'ses_parent');
    return parent && parent.presentation === 'unconfirmed';
  }, 'OpenCode disconnect does not complete', 12_000);

  setOpenCodeStage('recover');
  await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sessionId === 'ses_parent' && ['started', 'resumed'].includes(session.presentation))
  ), 'OpenCode reconnect', 12_000);

  setOpenCodeStage('complete');
  snapshot = await waitForSnapshot((value) => (
    value.sessions.some((session) => session.sessionId === 'ses_parent' && session.presentation === 'completed' && session.unread === true)
  ), 'OpenCode completed unread', 15_000);
  assert.equal(snapshot.sessions.some((session) => session.sessionId === 'ses_child'), false);

  setOpenCodeStage('archive');
  await waitForSnapshot((value) => !value.sessions.some((session) => session.sessionId === 'ses_parent'), 'OpenCode archived hidden', 12_000);
  assert.equal(await readFile(openCodeServiceFile).then((bytes) => bytes.equals(openCodeServiceBefore)), true, 'OpenCode reader must not mutate service metadata');

  // Privacy: synthetic source bodies must never appear in persisted Happier external-source data.
  const externalRoot = path.join(prepared.home, '.happier', 'external-sources');
  const ensureNoSecrets = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await ensureNoSecrets(full);
      else if (entry.isFile()) {
        const text = (await readFile(full)).toString('latin1');
        for (const secret of [
          'SYNTHETIC_CODEX_PRIVATE_BODY',
          'SYNTHETIC_CLAUDE_PRIVATE_PROMPT',
          'SYNTHETIC_OPENCODE_PRIVATE_BODY',
        ]) assert.ok(!text.includes(secret), `secret leaked to ${full}`);
      }
    }
  };
  await ensureNoSecrets(externalRoot);
  await stat(path.join(externalRoot, 'sessions.json'));

  await launch.close();
  const audit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(audit.filter((event) => event?.event === 'violation').length, 0);
  assert.ok(audit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));
  assert.ok(audit.some((event) => event?.event === 'intent' && event?.action === 'pet_overlay.show'));
  summary = {
    ok: true,
    root,
    auditEvents: audit.length,
    overlaySeen,
    codexTitle: 'Synthetic Codex source title',
    claudeLive: true,
    openCodeStages: ['started', 'waiting', 'idle-unconfirmed', 'disconnect-unconfirmed', 'recovered', 'completed-unread', 'archived'],
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { mcp?.close(); } catch {}
  try { if (launch?.child && launch.child.exitCode == null) launch.child.kill('SIGKILL'); } catch {}
  try { claudeChild.kill('SIGKILL'); } catch {}
  try { for (const stream of openCodeStreams) stream.end(); } catch {}
  try { openCodeServer.close(); } catch {}
  if (!summary) process.stderr.write(`Monitoring E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}
