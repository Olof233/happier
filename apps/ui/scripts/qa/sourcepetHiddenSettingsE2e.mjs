import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
  queueHiddenTauriDirectoryPick,
  queueHiddenTauriExecutablePick,
  readHiddenTauriAudit,
} = await import(pathToFileURL(path.join(happierRoot, 'apps/ui/scripts/qa/hiddenTauriLauncher.mjs')).href);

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
        async executeJs(script) {
          const response = await this.command('execute_js', { script, windowLabel: 'main' });
          if (response.error) throw new Error(response.error);
          return response.data;
        },
        close() { try { ws.close(); } catch {} },
      };
    } catch (error) { lastError = error; }
  }
  throw new Error(`Unable to connect to Tauri MCP bridge: ${String(lastError)}`);
}

function emitExternalEvent({ tsxBin, sharedRoot, session, run, sequence, kind, env }) {
  const result = spawnSync(tsxBin, [
    '--tsconfig', 'tsconfig.json', 'src/index.ts', '--bridge', 'emit',
    '--source', 'codex', '--session', session, '--run', run,
    '--sequence', String(sequence), '--kind', kind, '--root', sharedRoot,
  ], { cwd: path.join(happierRoot, 'apps/cli'), env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`bridge emit failed: status=${result.status} stdout=${result.stdout} stderr=${result.stderr}`);
}

const root = await createTemporaryHiddenRoot('happier-sourcepet-settings-e2e-');
const prepared = buildHiddenTauriEnvironment({ root, env: {}, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
const syntheticRoot = path.join(root, 'synthetic');
const sharedRoot = path.join(syntheticRoot, 'codex-hook-inbox');
await mkdir(path.join(sharedRoot, 'inbox'), { recursive: true });
const externalRoot = path.join(prepared.home, '.happier', 'external-sources');
const fakeCli = path.join(syntheticRoot, 'codex');
const fakeCliMarker = path.join(syntheticRoot, 'fake-cli-ran');
await writeFile(fakeCli, `#!/bin/sh\necho ran > ${JSON.stringify(fakeCliMarker)}\necho 'Not logged in'\nexit 1\n`, { mode: 0o755 });
const tsxBin = path.join(happierRoot, 'apps/cli/node_modules/.bin/tsx');
const bridgeEnv = { ...process.env, HOME: prepared.home, HAPPIER_HOME_DIR: path.join(prepared.home, '.happier') };
const sessionId = '11111111-2222-3333-4444-555555555555';
const runId = 'hidden-settings-provider-turn';

async function invokeLocal(mcp, method, payload = {}) {
  const result = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`,
  );
  if (result && typeof result === 'object' && result.success === false) throw new Error(`local RPC ${method} failed: ${result.error}`);
  return result;
}

let firstLaunch = null; let firstMcp = null; let secondLaunch = null; let secondMcp = null; let summary = null;
try {
  firstLaunch = await launchHiddenTauriDesktop({ executablePath, root, env: process.env, startupMarker: path.join(root, 'startup-first.json') });
  await firstLaunch.waitForReady(30_000);
  firstMcp = await connectMcp();
  const waitForUi = async (mcp, script, timeoutMs = 12_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await mcp.executeJs(`return await (async () => { ${script} })();`)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`UI condition timed out: ${script}`);
  };
  const setInput = async (mcp, testId, value) => {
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
  const click = async (mcp, testId) => {
    const ok = await mcp.executeJs(`return await (async () => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; el.click(); return true; })();`);
    assert.equal(ok, true, `missing click target ${testId}`);
  };

  await firstMcp.executeJs(`window.history.pushState({}, '', '/settings/external-sources'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-screen"]');`);
  let snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.ok, true);
  assert.deepEqual(snapshot.sources.map((source) => source.id), ['codex', 'claude-code', 'claude-cowork', 'opencode']);
  assert.equal(snapshot.sources.every((source) => source.enabled === false), true, 'clean install presets must stay disabled until opted in');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-source-codex"]');`);
  await click(firstMcp, 'settings-external-sources-source-enabled-codex');
  const enableDeadline = Date.now() + 8_000;
  while (Date.now() < enableDeadline) {
    snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
    if (snapshot.sources.find((source) => source.id === 'codex')?.enabled === true) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(snapshot.sources.find((source) => source.id === 'codex')?.enabled, true);
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-external-sources-source-enabled-codex"]'); return el?.getAttribute('aria-checked') === 'true';`);

  // Real UI rename + recolor, inbox selection, stale threshold and profile.
  await click(firstMcp, 'settings-external-sources-source-codex');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-editor-name"]');`);
  await setInput(firstMcp, 'settings-external-sources-editor-name', 'Codex Hidden E2E');
  await setInput(firstMcp, 'settings-external-sources-editor-color', '#123456');
  await click(firstMcp, 'settings-external-sources-editor-save');
  await waitForUi(firstMcp, `return (document.querySelector('[data-testid="settings-external-sources-source-codex"]')?.textContent ?? '').includes('Codex Hidden E2E');`);
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.ok(snapshot.sources.some((source) => source.id === 'codex' && source.name === 'Codex Hidden E2E' && source.color === '#123456'));

  await click(firstMcp, 'settings-external-sources-source-codex');
  await setInput(firstMcp, 'settings-external-sources-inbox-input-codex', sharedRoot);
  await click(firstMcp, 'settings-external-sources-inbox-save-codex');
  await waitForUi(firstMcp, `return true;`);
  await new Promise((resolve) => setTimeout(resolve, 250));
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.settings.inboxes.codex, sharedRoot);

  await setInput(firstMcp, 'settings-external-sources-stale-input', '300');
  await click(firstMcp, 'settings-external-sources-stale-save');
  await new Promise((resolve) => setTimeout(resolve, 250));
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.settings.staleAfterSeconds, 300);

  await click(firstMcp, 'settings-external-sources-profile-cli-codex');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-profile-cli-path-codex"]');`);
  await queueHiddenTauriExecutablePick(prepared.root, fakeCli);
  await click(firstMcp, 'settings-external-sources-profile-cli-path-choose-codex');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-external-sources-profile-cli-path-codex"]'); return el && el.value === ${JSON.stringify(fakeCli)};`);
  await queueHiddenTauriExecutablePick(prepared.root, fakeCli);
  await click(firstMcp, 'settings-external-sources-launch-choose-app-codex');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-external-sources-launch-app-path-codex"]'); return el && el.value === ${JSON.stringify(fakeCli)};`);
  await click(firstMcp, 'settings-external-sources-profile-save-codex');
  await new Promise((resolve) => setTimeout(resolve, 250));
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.deepEqual(snapshot.settings.profiles.codex, { entrypoint: 'cli', cliPath: fakeCli });

  // Hidden source check must not execute the injected CLI executable.
  await click(firstMcp, 'settings-external-sources-check-source-codex');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-check-result-codex"]');`);
  await expectFileMissing(fakeCliMarker);

  // Add a custom source through the settings UI.
  await click(firstMcp, 'settings-external-sources-add');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-editor-name"]');`);
  await setInput(firstMcp, 'settings-external-sources-editor-name', 'Hidden Custom');
  await setInput(firstMcp, 'settings-external-sources-editor-color', '#445566');
  await setInput(firstMcp, 'settings-external-sources-editor-adapter', 'custom');
  await click(firstMcp, 'settings-external-sources-editor-save');
  await new Promise((resolve) => setTimeout(resolve, 250));
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  const custom = snapshot.sources.find((source) => source.name === 'Hidden Custom');
  assert.ok(custom);
  assert.equal(custom.adapter, 'custom');

  // Synthetic task events + alias + manual end/restore + source disable keeps state but stops tracking.
  emitExternalEvent({ tsxBin, sharedRoot, session: sessionId, run: runId, sequence: 1, kind: 'started', env: bridgeEnv });
  emitExternalEvent({ tsxBin, sharedRoot, session: sessionId, run: runId, sequence: 2, kind: 'completed', env: bridgeEnv });
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions[0].presentation, 'completed');
  assert.equal(snapshot.sessions[0].unread, true);
  const aliased = await invokeLocal(firstMcp, 'externalSources.setAlias', {
    sourceId: 'codex', sessionId, runId, title: 'Hidden Alias',
  });
  assert.equal(aliased.ok, true);
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions[0].title, 'Hidden Alias');
  assert.equal(snapshot.aliases['codex\0' + sessionId], 'Hidden Alias');

  const ended = await invokeLocal(firstMcp, 'externalSources.manualEnd', { sourceId: 'codex', sessionId, runId });
  assert.equal(ended.ok, true);
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions.length, 0);
  assert.equal(snapshot.stoppedSessions[0].presentation, 'tracking-ended');
  const restored = await invokeLocal(firstMcp, 'externalSources.clearManualEnd', { sourceId: 'codex', sessionId, runId });
  assert.equal(restored.ok, true);
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions[0].title, 'Hidden Alias');

  const sourcesDisabled = snapshot.sources.map((source) => source.id === 'codex' ? { ...source, enabled: false } : source);
  assert.equal((await invokeLocal(firstMcp, 'externalSources.saveSources', { sources: sourcesDisabled })).ok, true);
  snapshot = await invokeLocal(firstMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions.length, 0);
  assert.equal(snapshot.stoppedSessions.length, 0);
  const stored = JSON.parse(await readFile(path.join(externalRoot, 'sessions.json'), 'utf8'));
  assert.ok(stored.sessions.some((session) => session.sessionId === sessionId));

  const hiddenOpen = await invokeLocal(firstMcp, 'externalSources.openSession', { sourceId: 'codex', sessionId, runId });
  assert.equal(hiddenOpen.ok, false);

  // Safe diagnostics export writes a new private JSON file into a chosen folder and excludes
  // session identifiers, titles, aliases, paths and raw content.
  const diagnosticsExportDir = path.join(syntheticRoot, 'diagnostics-export');
  await mkdir(diagnosticsExportDir, { recursive: true });
  await queueHiddenTauriDirectoryPick(prepared.root, diagnosticsExportDir);
  await click(firstMcp, 'settings-external-sources-diagnostics-load');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-diagnostics-preview"]');`);
  await click(firstMcp, 'settings-external-sources-diagnostics-choose-dir');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-external-sources-diagnostics-export-dir"]'); return el && el.value === ${JSON.stringify(diagnosticsExportDir)};`);
  await click(firstMcp, 'settings-external-sources-diagnostics-save');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-diagnostics-export-saved"]');`);
  const diagnosticsFiles = await readdir(diagnosticsExportDir);
  assert.equal(diagnosticsFiles.length, 1);
  const diagnosticsText = await readFile(path.join(diagnosticsExportDir, diagnosticsFiles[0]), 'utf8');
  assert.equal(diagnosticsText.includes('Hidden Alias'), false);
  assert.equal(diagnosticsText.includes(sessionId), false);
  assert.equal(diagnosticsText.includes('Codex Hidden E2E'), false);
  assert.equal(diagnosticsText.includes(prepared.home), false);

  const firstClose = await firstLaunch.close();
  const firstAudit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(firstAudit.filter((event) => event?.event === 'violation').length, 0);
  assert.ok(firstAudit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));
  firstMcp.close(); firstMcp = null;

  // Restart: configuration and disabled source persist; re-enable restores the untouched task state.
  secondLaunch = await launchHiddenTauriDesktop({ executablePath, root, env: process.env, startupMarker: path.join(root, 'startup-second.json') });
  await secondLaunch.waitForReady(30_000);
  secondMcp = await connectMcp();
  await secondMcp.executeJs(`window.history.pushState({}, '', '/settings/external-sources'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
  await waitForUi(secondMcp, `return !!document.querySelector('[data-testid="settings-external-sources-screen"]');`);
  await waitForUi(secondMcp, `return (document.querySelector('[data-testid="settings-external-sources-source-codex"]')?.textContent ?? '').includes('Codex Hidden E2E');`);
  snapshot = await invokeLocal(secondMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.settings.staleAfterSeconds, 300);
  assert.equal(snapshot.settings.inboxes.codex, sharedRoot);
  assert.deepEqual(snapshot.settings.profiles.codex, { entrypoint: 'cli', cliPath: fakeCli });
  assert.ok(snapshot.sources.some((source) => source.id === custom.id));
  assert.equal(snapshot.sources.find((source) => source.id === 'codex').enabled, false);
  assert.equal(snapshot.sessions.length, 0);

  const sourcesEnabled = snapshot.sources.map((source) => source.id === 'codex' ? { ...source, enabled: true } : source);
  assert.equal((await invokeLocal(secondMcp, 'externalSources.saveSources', { sources: sourcesEnabled })).ok, true);
  snapshot = await invokeLocal(secondMcp, 'externalSources.getSnapshot');
  assert.equal(snapshot.sessions[0].title, 'Hidden Alias');
  assert.equal(snapshot.sessions[0].unread, true);
  await expectFileMissing(fakeCliMarker);

  const secondClose = await secondLaunch.close();
  const secondAudit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(secondAudit.filter((event) => event?.event === 'violation').length, 0);
  summary = {
    ok: true,
    root,
    firstAuditEvents: firstAudit.length,
    secondAuditEvents: secondAudit.length,
    firstCloseSnapshots: firstClose.snapshots.length,
    secondCloseSnapshots: secondClose.snapshots.length,
    customSourceId: custom.id,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { firstMcp?.close(); } catch {}
  try { secondMcp?.close(); } catch {}
  try { if (firstLaunch?.child && firstLaunch.child.exitCode == null) firstLaunch.child.kill('SIGKILL'); } catch {}
  try { if (secondLaunch?.child && secondLaunch.child.exitCode == null) secondLaunch.child.kill('SIGKILL'); } catch {}
  if (!summary) process.stderr.write(`E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}

async function expectFileMissing(file) {
  await assert.rejects(stat(file), (error) => error && error.code === 'ENOENT');
}
