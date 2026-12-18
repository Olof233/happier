import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, readdir, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { strFromU8, unzipSync } from 'fflate';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
  queueHiddenTauriDirectoryPick,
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

const root = await createTemporaryHiddenRoot('happier-sourcepet-access-e2e-');
const prepared = buildHiddenTauriEnvironment({ root, env: {}, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
const syntheticRoot = path.join(root, 'synthetic');
const sharedRoot = path.join(syntheticRoot, 'shared inbox 中文');
const exportDir = path.join(syntheticRoot, 'export output 中文');
const disabledExportDir = path.join(syntheticRoot, 'disabled export output 中文');
const standaloneRoot = path.join(syntheticRoot, 'standalone bin 中文');
const workspaceA = path.join(syntheticRoot, 'workspace A 中文');
const workspaceB = path.join(syntheticRoot, 'workspace B other');
for (const dir of [sharedRoot, exportDir, disabledExportDir, standaloneRoot, workspaceA, workspaceB, path.join(sharedRoot, 'inbox')]) {
  await mkdir(dir, { recursive: true });
}
const externalRoot = path.join(prepared.home, '.happier', 'external-sources');
const hookEnv = {
  ...prepared.env,
  PATH: '/usr/bin:/bin',
  NODE_PATH: '',
};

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
  const clickWhenEnabled = async (testId) => {
    await waitForUi(`const el = document.querySelector('[data-testid="${testId}"]'); return !!el && el.getAttribute('aria-disabled') !== 'true';`);
    await click(testId);
  };
  const invokeLocal = async (method, payload = {}) => {
    const result = await mcp.executeJs(`return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`);
    if (result && typeof result === 'object' && result.success === false) throw new Error(`local RPC ${method} failed: ${result.error}`);
    return result;
  };
  const getSnapshot = () => invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);

  await mcp.executeJs(`window.history.pushState({}, '', '/settings/external-sources'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-screen"]');`);
  let snapshot = await getSnapshot();
  assert.deepEqual(snapshot.sources.map((source) => source.id), ['codex', 'claude-code', 'claude-cowork', 'opencode']);
  assert.equal(snapshot.sources.every((source) => source.enabled === false), true, 'clean install presets must stay disabled until opted in');
  assert.equal(
    await stat(path.join(externalRoot, 'sources.json')).then(() => true, () => false),
    false,
    'opening source settings must not persist untouched clean-install presets as user configuration',
  );

  // A clean-install user exporting a disabled source must still be told how to make tasks appear.
  await click('settings-external-sources-source-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-disabled-notice-codex"]');`);
  const disabledNoticeText = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-export-disabled-notice-codex"]')?.innerText ?? '';`);
  assert.ok(
    disabledNoticeText.trim().length > 0
      && /disabled|关闭|停用/i.test(disabledNoticeText)
      && /enable|启用|有効|aktiv|activ|attiv|activa|ativar|aktyw|включ/i.test(disabledNoticeText),
    `disabled export guidance must explain how to enable the disabled source: ${disabledNoticeText}`,
  );
  await queueHiddenTauriDirectoryPick(root, disabledExportDir);
  await clickWhenEnabled('settings-external-sources-export-choose-dir-codex');
  await waitForUi(`return document.querySelector('[data-testid="settings-external-sources-export-dir-codex"]')?.value === ${JSON.stringify(disabledExportDir)};`);
  await clickWhenEnabled('settings-external-sources-export-save-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-saved-codex"]');`);
  assert.ok(await mcp.executeJs(`return !!document.querySelector('[data-testid="settings-external-sources-export-disabled-notice-codex"]');`), 'disabled guidance must remain visible after a successful export');
  assert.ok((await readdir(disabledExportDir)).some((name) => /^sourcepet-codex-hooks-.*\.json$/.test(name)));

  // Enable each clean-install source through the real settings UI switches.
  for (const sourceId of ['codex', 'claude-code', 'claude-cowork', 'opencode']) {
    await waitForUi(`const el = document.querySelector('[data-testid="settings-external-sources-source-enabled-${sourceId}"]'); return !!el && el.getAttribute('aria-checked') === 'false' && el.getAttribute('aria-disabled') !== 'true';`);
    await click(`settings-external-sources-source-enabled-${sourceId}`);
    await waitForUi(`const el = document.querySelector('[data-testid="settings-external-sources-source-enabled-${sourceId}"]'); return !!el && el.getAttribute('aria-checked') === 'true' && el.getAttribute('aria-disabled') !== 'true';`);
    snapshot = await getSnapshot();
    assert.equal(snapshot.sources.find((source) => source.id === sourceId)?.enabled, true, `${sourceId} should be enabled through the UI`);
  }
  await waitForUi(`return !document.querySelector('[data-testid="settings-external-sources-export-disabled-notice-codex"]');`);

  // Configure claude-code's shared inbox through the real settings UI, then export Codex via UI.
  await click('settings-external-sources-source-claude-code');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-inbox-input-claude-code"]');`);
  await setInput('settings-external-sources-inbox-input-claude-code', sharedRoot);
  await click('settings-external-sources-inbox-save-claude-code');
  const inboxDeadline = Date.now() + 10_000;
  while (Date.now() < inboxDeadline) {
    snapshot = await getSnapshot();
    if (snapshot.settings?.inboxes?.['claude-code'] === sharedRoot) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(snapshot.settings.inboxes['claude-code'], sharedRoot);

  await click('settings-external-sources-source-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-choose-dir-codex"]');`);
  await queueHiddenTauriDirectoryPick(root, exportDir);
  await clickWhenEnabled('settings-external-sources-export-choose-dir-codex');
  await waitForUi(`return document.querySelector('[data-testid="settings-external-sources-export-dir-codex"]')?.value === ${JSON.stringify(exportDir)};`);
  await clickWhenEnabled('settings-external-sources-export-preview-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-preview-panel-codex"]');`);
  await clickWhenEnabled('settings-external-sources-export-save-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-saved-codex"]');`);

  const exportedFiles = await readdir(exportDir);
  const codexFile = exportedFiles.find((name) => /^sourcepet-codex-hooks-.*\.json$/.test(name));
  assert.ok(codexFile, 'Codex hook export file was not written');
  const codexConfig = JSON.parse(await readFile(path.join(exportDir, codexFile), 'utf8'));
  const codexCommand = codexConfig.hooks.UserPromptSubmit[0].hooks[0].command;
  assert.ok(codexCommand.includes('--source-kind'), 'Codex export should target the local bridge');
  assert.ok(codexCommand.includes(externalRoot), 'Default root should be the local external-sources inbox');

  // A repeated export to the same file must fail without overwriting the user's existing export.
  const codexExportPath = path.join(exportDir, codexFile);
  const codexExportBytes = await readFile(codexExportPath);
  await clickWhenEnabled('settings-external-sources-export-save-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-export-error-codex"]');`);
  assert.deepEqual(await readFile(codexExportPath), codexExportBytes, 'existing export file must not be overwritten');

  // Export the remaining formats through the real sidecar (Claude Code hooks, Cowork plugin, OpenCode v1/v2).
  const otherExports = {};
  for (const [sourceId, variant] of [['claude-code', undefined], ['claude-cowork', undefined], ['opencode', 'v1'], ['opencode', 'v2']]) {
    const result = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG, {
      sourceId,
      ...(variant ? { variant } : {}),
      directory: exportDir,
    });
    assert.equal(result.ok, true, `export ${sourceId} failed`);
    assert.equal(result.saved, true);
    otherExports[`${sourceId}${variant ? `-${variant}` : ''}`] = result.artifact;
  }
  assert.equal(otherExports['claude-code'].root, sharedRoot);
  assert.equal(otherExports['claude-cowork'].root, externalRoot);
  assert.equal(otherExports['opencode-v1'].root, externalRoot);
  assert.equal(otherExports['opencode-v2'].root, externalRoot);
  for (const artifact of Object.values(otherExports)) {
    await stat(path.join(exportDir, artifact.fileName));
  }

  // Run the generated Codex hook command with synthetic input from outside the repository.
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const turnId = 'hidden-source-access-turn';
  const secretPrompt = 'SYNTHETIC_RAW_PROMPT_SECRET_4c1f';
  const secretTool = 'SYNTHETIC_TOOL_INPUT_SECRET_9a2e';
  const runCodexHook = (payload) => {
    const result = spawnSync('/bin/sh', ['-c', codexCommand], {
      cwd: root,
      env: hookEnv,
      input: JSON.stringify(payload),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `Codex hook failed: ${result.stderr}`);
  };
  runCodexHook({ session_id: sessionId, hook_event_name: 'UserPromptSubmit', turn_id: turnId, prompt: secretPrompt });
  runCodexHook({ session_id: sessionId, hook_event_name: 'PermissionRequest', turn_id: turnId, tool_input: { secret: secretTool } });
  runCodexHook({ session_id: sessionId, hook_event_name: 'Stop', turn_id: turnId });
  // Replay the same terminal hook; it must not create a second session or notice.
  runCodexHook({ session_id: sessionId, hook_event_name: 'Stop', turn_id: turnId });
  snapshot = await getSnapshot();
  const codexSessions = snapshot.sessions.filter((session) => session.sourceId === 'codex' && session.sessionId === sessionId);
  assert.equal(codexSessions.length, 1);
  assert.equal(codexSessions[0].presentation, 'completed');
  assert.equal(codexSessions[0].unread, true);
  assert.equal(codexSessions[0].runId, turnId);

  // Other exported artifacts run their pointed bridge entry without repository runtime.
  const claudeConfig = JSON.parse(await readFile(path.join(exportDir, otherExports['claude-code'].fileName), 'utf8'));
  const claudeHandler = claudeConfig.hooks.UserPromptSubmit[0].hooks[0];
  const claudeSession = 'claude-hidden-session';
  assert.equal(spawnSync(claudeHandler.command, claudeHandler.args, {
    cwd: root,
    env: hookEnv,
    input: JSON.stringify({ session_id: claudeSession, hook_event_name: 'UserPromptSubmit', turn_id: 'claude-turn', prompt: secretPrompt }),
    encoding: 'utf8',
  }).status, 0);
  snapshot = await getSnapshot();
  assert.equal(snapshot.sessions.filter((session) => session.sourceId === 'claude-code' && session.sessionId === claudeSession).length, 1);
  assert.deepEqual(await readdir(path.join(sharedRoot, 'inbox')), []);
  // Re-reading does not duplicate the shared-inbox task.
  snapshot = await getSnapshot();
  assert.equal(snapshot.sessions.filter((session) => session.sourceId === 'claude-code' && session.sessionId === claudeSession).length, 1);

  const coworkZip = unzipSync(await readFile(path.join(exportDir, otherExports['claude-cowork'].fileName)));
  const coworkDir = path.join(standaloneRoot, 'cowork');
  await mkdir(path.join(coworkDir, 'hooks'), { recursive: true });
  await writeFile(path.join(coworkDir, 'hooks', 'hooks.json'), coworkZip['hooks/hooks.json']);
  const coworkConfig = JSON.parse(strFromU8(coworkZip['hooks/hooks.json']));
  const coworkHandler = coworkConfig.hooks.UserPromptSubmit[0].hooks[0];
  const coworkSession = 'cowork-hidden-session';
  assert.equal(spawnSync(coworkHandler.command, coworkHandler.args ?? [], {
    cwd: coworkDir,
    env: { ...hookEnv, CLAUDE_CODE_ENTRYPOINT: 'local-agent' },
    input: JSON.stringify({ session_id: coworkSession, hook_event_name: 'UserPromptSubmit', turn_id: 'cowork-turn', agent_id: null, prompt: secretPrompt }),
    encoding: 'utf8',
  }).status, 0);

  const runStandaloneDriver = async (dir, fileName, source) => {
    const driverPath = path.join(dir, fileName);
    const result = spawnSync(process.execPath, [driverPath], {
      cwd: dir,
      env: { ...hookEnv, HOME: prepared.home, TMPDIR: prepared.tmp },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(result.status, 0, `${source} exported plugin failed: ${result.stdout}\n${result.stderr}`);
  };

  const v1Zip = unzipSync(await readFile(path.join(exportDir, otherExports['opencode-v1'].fileName)));
  const v1Dir = path.join(standaloneRoot, 'opencode-v1');
  await mkdir(v1Dir, { recursive: true });
  for (const name of ['source-pet.mjs', 'mapper.mjs', 'opencode.json.example']) {
    await writeFile(path.join(v1Dir, name), v1Zip[name]);
  }
  const v1Session = 'ses_v1_hidden';
  await writeFile(path.join(v1Dir, 'driver.mjs'), `import { default as plugin } from './source-pet.mjs';
const workspace = process.cwd();
const hooks = await plugin({
  directory: workspace,
  worktree: workspace,
  client: { session: { get: async ({ path: inputPath }) => ({ data: { id: inputPath.id, parentID: null, directory: workspace } }) } },
});
await hooks['chat.message']({ sessionID: ${JSON.stringify(v1Session)}, messageID: 'u1' });
await hooks.event({ event: { type: 'session.idle', properties: { sessionID: ${JSON.stringify(v1Session)} } } });
await hooks.event({ event: { type: 'permission.updated', properties: { sessionID: ${JSON.stringify(v1Session)}, id: 'p1' } } });
await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: ${JSON.stringify(v1Session)}, permissionID: 'p1' } } });
await hooks.event({ event: { type: 'message.updated', properties: { info: { id: 'm-final', sessionID: ${JSON.stringify(v1Session)}, role: 'assistant', finish: 'stop', time: { created: 1, completed: 2 }, path: { cwd: workspace }, text: ${JSON.stringify(secretPrompt)} } } } });
`);
  await runStandaloneDriver(v1Dir, 'driver.mjs', 'OpenCode v1');

  const v2Zip = unzipSync(await readFile(path.join(exportDir, otherExports['opencode-v2'].fileName)));
  const v2Root = path.join(standaloneRoot, 'opencode-v2');
  await mkdir(path.join(v2Root, 'v2'), { recursive: true });
  for (const name of ['v2/index.mjs', 'v2-plugin.mjs', 'v2/package.json', 'opencode.json.example']) {
    await writeFile(path.join(v2Root, name), v2Zip[name]);
  }
  const v2Session = 'ses_v2_hidden';
  await writeFile(path.join(v2Root, 'driver.mjs'), `import plugin from './v2/index.mjs';
const workspace = process.cwd();
const controller = new AbortController();
const event = (type, id) => ({ type, id, location: { directory: workspace }, data: { sessionID: ${JSON.stringify(v2Session)}, text: ${JSON.stringify(secretPrompt)} } });
const dispose = plugin.setup({
  options: {},
  location: { directory: workspace },
  session: { get: async () => ({ data: { location: { directory: workspace } } }) },
  event: {
    async *subscribe({ signal }) {
      yield event('session.execution.started', 'v2-run');
      yield event('session.execution.succeeded', 'v2-end');
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    },
  },
});
await new Promise((resolve) => setTimeout(resolve, 1500));
dispose();
controller.abort();
`);

  // Copy the compiled bridge to a standalone path with spaces and non-ASCII characters.
  const copiedBridgeDir = path.join(standaloneRoot, 'bin with spaces 中文');
  await mkdir(copiedBridgeDir, { recursive: true });
  const copiedBridge = path.join(copiedBridgeDir, 'sourcepet-local-sidecar');
  const originalBridge = codexCommand.match(/'((?:[^']|'\\'')*)'/)?.[1]?.replaceAll("'\\''", "'");
  if (originalBridge) await copyFile(originalBridge, copiedBridge);
  else {
    const linuxBridge = path.join(happierRoot, 'apps/cli/dist-bin/sourcepet-local-sidecar');
    await copyFile(linuxBridge, copiedBridge);
  }
  await chmod(copiedBridge, 0o755);
  const copyOut = await new Promise((resolve, reject) => {
    const child = spawnSync(copiedBridge, [
      '--bridge', 'emit', '--source', 'codex', '--session', 'standalone-path-session',
      '--run', 'standalone-path-run', '--sequence', '1', '--kind', 'started', '--root', path.join(standaloneRoot, 'standalone-root'),
    ], { cwd: standaloneRoot, env: hookEnv, encoding: 'utf8' });
    if (child.error) reject(child.error); else resolve(child);
  });
  assert.equal(copyOut.status, 0, copyOut.stderr);
  assert.equal((await readdir(path.join(standaloneRoot, 'standalone-root', 'inbox'))).length, 1);

  await runStandaloneDriver(v2Root, 'driver.mjs', 'OpenCode v2');

  // Poll snapshot until all exported-source flows arrived.
  const deadline = Date.now() + 10_000;
  let finalSnapshot = await getSnapshot();
  while (Date.now() < deadline) {
    const hasClaude = finalSnapshot.sessions.some((session) => session.sourceId === 'claude-code' && session.sessionId === claudeSession);
    const hasCowork = finalSnapshot.sessions.some((session) => session.sourceId === 'claude-cowork' && session.sessionId === coworkSession);
    const hasV1 = finalSnapshot.sessions.some((session) => session.sourceId === 'opencode' && session.sessionId === v1Session && session.presentation === 'completed');
    const hasV2 = finalSnapshot.sessions.some((session) => session.sourceId === 'opencode' && session.sessionId === v2Session && session.presentation === 'completed');
    if (hasClaude && hasCowork && hasV1 && hasV2) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
    finalSnapshot = await getSnapshot();
  }
  for (const [label, sourceId, session] of [
    ['claude', 'claude-code', claudeSession],
    ['cowork', 'claude-cowork', coworkSession],
    ['opencode-v1', 'opencode', v1Session],
    ['opencode-v2', 'opencode', v2Session],
  ]) {
    assert.ok(finalSnapshot.sessions.some((entry) => entry.sourceId === sourceId && entry.sessionId === session), `${label} session missing from snapshot`);
  }
  assert.ok(finalSnapshot.sessions.some((entry) => entry.sourceId === 'opencode' && entry.sessionId === v1Session && entry.presentation === 'completed'));
  assert.ok(finalSnapshot.sessions.some((entry) => entry.sourceId === 'opencode' && entry.sessionId === v2Session && entry.presentation === 'completed'));

  // Real settings UI shows the completed unread Codex session after refresh.
  await click('settings-external-sources-refresh');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-session-codex-${sessionId}"]');`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-mark-read-codex-${sessionId}"]');`);

  // Enable the pet through settings and verify the real hidden overlay renders its capsule.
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
        text: (document.body?.innerText ?? '').slice(0, 2000),
        hasTray: !!document.querySelector('[data-testid="desktop-pet-overlay-tray"]'),
        stacked: document.querySelector('[data-testid="desktop-pet-overlay-tray"]')?.getAttribute('data-pet-tray-stacked') === 'true',
        hasCodexItem: !!document.querySelector('[data-testid="desktop-pet-overlay-tray-item-${sessionId}"]'),
      }`, 'pet_overlay');
      if (overlay?.hasTray && overlay?.stacked && !overlay?.hasCodexItem) {
        await mcp.executeJs(`document.querySelector('[data-pet-tray-expand="true"]')?.click(); await new Promise((resolve) => setTimeout(resolve, 250)); return true;`, 'pet_overlay');
        continue;
      }
      if (overlay?.hasTray && overlay?.hasCodexItem) {
        overlaySeen = true;
        break;
      }
    } catch {
      // The overlay window may still be loading or hidden before the first sync.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(overlaySeen, true, 'Real pet_overlay capsule did not show the exported Codex session');

  // Privacy: synthetic prompt/tool bodies must not remain in persisted source or export files.
  const ensureNoSecrets = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await ensureNoSecrets(full);
      else if (entry.isFile()) {
        const bytes = await readFile(full);
        const text = bytes.toString('latin1');
        assert.ok(!text.includes(secretPrompt), `prompt secret leaked to ${full}`);
        assert.ok(!text.includes(secretTool), `tool secret leaked to ${full}`);
      }
    }
  };
  await ensureNoSecrets(externalRoot);
  await ensureNoSecrets(exportDir);

  await launch.close();
  const audit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(audit.filter((event) => event?.event === 'violation').length, 0);
  assert.ok(audit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));
  assert.ok(audit.some((event) => event?.event === 'intent' && event?.action === 'dialog.substituted'));

  summary = {
    ok: true,
    root,
    auditEvents: audit.length,
    exportedFiles: (await readdir(exportDir)).sort(),
    overlaySeen,
    codexFile,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { mcp?.close(); } catch {}
  try { if (launch?.child && launch.child.exitCode == null) launch.child.kill('SIGKILL'); } catch {}
  if (!summary) process.stderr.write(`E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}
