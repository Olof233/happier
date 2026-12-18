import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const compiledSidecarPath = path.join(happierRoot, 'apps/cli/dist-bin/sourcepet-local-sidecar');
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
          const id = `legacy-e2e-${++seq}`;
          const response = new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout for ${command}: ${JSON.stringify(args).slice(0, 200)}`)); }, 30_000);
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

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < table.length; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}
function createLegacyAtlasPng() {
  const width = 1536;
  const height = 2288;
  const bytesPerRow = 1 + width * 4;
  const raw = Buffer.alloc(bytesPerRow * height);
  const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const frameCounts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  for (let row = 0; row < rows.length; row += 1) {
    for (let frame = 0; frame < frameCounts[row]; frame += 1) {
      const startX = frame * 192 + 84;
      const startY = row * 208 + 92;
      for (let y = startY; y < startY + 24; y += 1) {
        for (let x = startX; x < startX + 24; x += 1) {
          const offset = y * bytesPerRow + 1 + x * 4;
          raw[offset] = 120;
          raw[offset + 1] = 180;
          raw[offset + 2] = 220;
          raw[offset + 3] = 255;
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function snapshotTree(root) {
  const output = {};
  async function visit(directory, prefix) {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(full, relative);
      else if (entry.isFile()) output[relative] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await visit(root, '');
  return output;
}

const root = await createTemporaryHiddenRoot('happier-sourcepet-legacy-e2e-');
const prepared = buildHiddenTauriEnvironment({ root, env: {}, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
const syntheticRoot = path.join(root, 'synthetic');
const legacyRoot = path.join(syntheticRoot, 'SourcePet Desktop');
const legacyPetFolder = path.join(syntheticRoot, 'legacy pets 中文', 'mochi');
const hookExportDir = path.join(syntheticRoot, 'hook export 中文');
for (const dir of [legacyRoot, path.join(legacyRoot, 'inbox'), legacyPetFolder, hookExportDir]) await mkdir(dir, { recursive: true });
const externalRoot = path.join(prepared.home, '.happier', 'external-sources');

const legacyAtlas = createLegacyAtlasPng();
await writeFile(path.join(legacyPetFolder, 'pet.json'), JSON.stringify({
  spriteVersionNumber: 2,
  displayName: 'Legacy E2E Pet',
  spritesheetPath: 'sheet.png',
}));
await writeFile(path.join(legacyPetFolder, 'sheet.png'), legacyAtlas);
const nowSec = Math.floor(Date.now() / 1000);
const secrets = {
  untrustedPath: '/synthetic/SECRET_UNTRUSTED_PATH_MARKER_71a2',
  legacyAlias: 'Legacy E2E Alias',
  body: 'SYNTHETIC_LEGACY_BODY_SECRET_84f3',
  hookPrivate: 'SYNTHETIC_HOOK_HOST_PRIVATE_31c8',
};
const emitHookTask = (sourceId, session, run, sequence, kind) => {
  const result = spawnSync(compiledSidecarPath, [
    '--bridge', 'emit',
    '--source', sourceId,
    '--session', session,
    '--run', run,
    '--sequence', String(sequence),
    '--kind', kind,
    '--root', externalRoot,
  ], {
    cwd: root,
    env: { ...prepared.env, PATH: '/usr/bin:/bin', NODE_PATH: '' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `bridge emit failed: ${result.stderr}`);
};
await writeFile(path.join(legacyRoot, 'desktop-preferences.json'), JSON.stringify({
  width: 224,
  x: 100,
  y: 50,
  capsuleOpacity: 0.55,
  theme: 'dark',
  animationSpeeds: {
    idle: 0.5,
    'running-right': 2,
    'running-left': 0.75,
    waving: 1.25,
    jumping: 3,
    failed: 0.25,
    waiting: 1.5,
    running: 2.5,
    completed: 0.4,
  },
  petDirectory: legacyPetFolder,
  inboxes: { codex: secrets.untrustedPath },
  launches: { codex: { appPath: `${secrets.untrustedPath}.app` } },
  monitoring: {
    staleAfterSeconds: 300,
    profiles: {
      codex: { entrypoint: 'desktop', cliPath: `${secrets.untrustedPath}/cli` },
    },
    manualEnds: {
      'codex\0legacy-stopped-session': { runId: 'legacy-stop-run', endedAt: nowSec - 20 },
    },
  },
  experience: {
    aliases: {
      'legacy-e2e\0legacy-e2e-session': secrets.legacyAlias,
      'codex\0legacy-stopped-session': 'Stopped Legacy Session',
    },
    notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
    terminalRead: {
      'codex\0legacy-read-session': { runId: 'legacy-read-run', kind: 'completed' },
    },
    conversationRead: {
      'codex\0legacy-read-session': { runId: 'legacy-read-run', sequence: 2 },
    },
    baselineEstablished: true,
    rawPromptBody: secrets.body,
  },
}));
await writeFile(path.join(legacyRoot, 'sources.json'), JSON.stringify([
  { id: 'codex', name: 'Legacy Codex Renamed', color: '#A11234', adapter: 'codex', enabled: true },
  { id: 'claude-code', name: 'Legacy Claude Code Renamed', color: '#22B344', adapter: 'claude-code', enabled: false },
  { id: 'claude-cowork', name: 'Legacy Cowork Renamed', color: '#4455CC', adapter: 'claude-cowork', enabled: true },
  { id: 'opencode', name: 'Legacy OpenCode Renamed', color: '#CC8800', adapter: 'opencode', enabled: true },
  { id: 'legacy-e2e', name: 'Legacy E2E Source', color: '#3A7BD5', adapter: 'custom', enabled: true },
]));
await writeFile(path.join(legacyRoot, 'sessions.json'), JSON.stringify({
  version: 1,
  sessions: [
    {
      id: 'legacy-e2e\0legacy-e2e-session', sourceId: 'legacy-e2e', sessionId: 'legacy-e2e-session',
      runId: 'legacy-e2e-run', sequence: 2, kind: 'completed', updatedAt: nowSec - 30,
      retiredRuns: [], eventIds: ['legacy-e2e-start', 'legacy-e2e-done'], title: 'Legacy E2E Task',
      rawPromptBody: secrets.body,
    },
    {
      id: 'codex\0legacy-read-session', sourceId: 'codex', sessionId: 'legacy-read-session',
      runId: 'legacy-read-run', sequence: 2, kind: 'completed', updatedAt: nowSec - 50,
      retiredRuns: [], eventIds: ['legacy-read-start', 'legacy-read-done'], title: 'Legacy Read Task',
    },
    {
      id: 'codex\0legacy-stopped-session', sourceId: 'codex', sessionId: 'legacy-stopped-session',
      runId: 'legacy-stop-run', sequence: 1, kind: 'started', updatedAt: nowSec - 25,
      retiredRuns: [], eventIds: ['legacy-stop-start'], title: 'Legacy Stopped Task',
    },
    {
      id: 'codex\0legacy-codex-session', sourceId: 'codex', sessionId: 'legacy-codex-session',
      runId: 'legacy-codex-run', sequence: 2, kind: 'completed', updatedAt: nowSec - 28,
      retiredRuns: [], eventIds: ['legacy-codex-start', 'legacy-codex-done'], title: 'Legacy Codex Renamed Task',
    },
    {
      id: 'opencode\0legacy-opencode-session', sourceId: 'opencode', sessionId: 'legacy-opencode-session',
      runId: 'legacy-opencode-run', sequence: 2, kind: 'completed', updatedAt: nowSec - 35,
      retiredRuns: [], eventIds: ['legacy-opencode-start', 'legacy-opencode-done'], title: 'Legacy OpenCode Renamed Task',
    },
    {
      id: 'claude-cowork\0legacy-cowork-session', sourceId: 'claude-cowork', sessionId: 'legacy-cowork-session',
      runId: 'legacy-cowork-run', sequence: 2, kind: 'completed', updatedAt: nowSec - 40,
      retiredRuns: [], eventIds: ['legacy-cowork-start', 'legacy-cowork-done'], title: 'Legacy Cowork Renamed Task',
    },
  ],
  pending: [{
    protocolVersion: 1, eventId: 'legacy-pending-event', sourceId: 'legacy-e2e', sessionId: 'legacy-pending-session',
    runId: 'legacy-pending-run', sequence: 1, kind: 'started', occurredAt: nowSec - 10, title: 'Legacy Pending Task',
  }],
  notificationTransitions: [],
  debugBody: secrets.body,
}));
await writeFile(path.join(legacyRoot, 'notifications.json'), JSON.stringify({
  version: 1,
  keys: [JSON.stringify(['legacy-e2e', 'legacy-e2e-session', 'legacy-e2e-run', 'completed'])],
}));
await writeFile(path.join(legacyRoot, 'inbox', 'legacy-event.json'), JSON.stringify({
  protocolVersion: 1, eventId: 'legacy-inbox-event', sourceId: 'legacy-e2e', sessionId: 'legacy-pending-session',
  runId: 'legacy-pending-run', sequence: 2, kind: 'completed', occurredAt: nowSec - 5,
  messagePayload: secrets.body,
}));
for (const relative of ['desktop-preferences.json', 'sessions.json', 'inbox/legacy-event.json']) {
  assert.ok((await readFile(path.join(legacyRoot, relative), 'utf8')).includes(secrets.body), `${relative} must contain the synthetic body probe`);
}
const sourceBefore = await snapshotTree(legacyRoot);

let launch = null;
let mcp = null;
let summary = null;

async function connectUi(activeMcp) {
  const waitForUi = async (script, timeoutMs = 12_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await activeMcp.executeJs(`return await (async () => { ${script} })();`)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const bodyText = await activeMcp.executeJs('return document.body?.innerText?.slice(0, 2000) ?? ""').catch(() => '');
    throw new Error(`UI condition timed out: ${script}\nBODY: ${bodyText}`);
  };
  const setInput = async (testId, value) => {
    const ok = await activeMcp.executeJs(`return await (async () => {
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
    const ok = await activeMcp.executeJs(`return await (async () => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; el.click(); return true; })();`);
    assert.equal(ok, true, `missing click target ${testId}`);
  };
  const invokeLocal = async (method, payload = {}) => {
    const result = await activeMcp.executeJs(`return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`);
    if (result && typeof result === 'object' && result.success === false) throw new Error(`local RPC ${method} failed: ${result.error}`);
    return result;
  };
  const navigate = async (url, selector) => {
    await activeMcp.executeJs(`window.history.pushState({}, '', ${JSON.stringify(url)}); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 500)); return true;`);
    await waitForUi(`return !!document.querySelector('[data-testid="${selector}"]');`);
  };
  const readStorageJson = async (suffix) => activeMcp.executeJs(`return await (async () => {
    const key = Object.keys(localStorage).find((candidate) => candidate.endsWith(${JSON.stringify(suffix)}));
    if (!key) return null;
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  })();`);
  return { waitForUi, setInput, click, invokeLocal, navigate, readStorageJson };
}

try {
  launch = await launchHiddenTauriDesktop({ executablePath, root, env: process.env, startupMarker: path.join(root, 'startup-first.json') });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  const ui = await connectUi(mcp);
  const { waitForUi, setInput, click, invokeLocal, navigate, readStorageJson } = ui;

  await navigate('/settings/external-sources', 'settings-external-sources-screen');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-choose-directory"]');`);
  assert.equal(
    await stat(path.join(externalRoot, 'sources.json')).then(() => true, () => false),
    false,
    'opening source settings must not persist untouched clean-install presets as user configuration',
  );
  assert.equal(
    await stat(path.join(externalRoot, 'legacy-s0-migration')).then(() => true, () => false),
    false,
    'legacy migration must not probe or write migration state before the user selects preview',
  );
  assert.deepEqual(await snapshotTree(legacyRoot), sourceBefore, 'legacy source directory must remain untouched before explicit preview');
  await queueHiddenTauriDirectoryPick(root, legacyRoot);
  await click('settings-external-sources-legacy-choose-directory');
  await waitForUi(`return document.querySelector('[data-testid="settings-external-sources-legacy-source-root"]')?.value === ${JSON.stringify(legacyRoot)};`);
  let previewPanelReady = false;
  for (let attempt = 0; attempt < 3 && !previewPanelReady; attempt += 1) {
    await click('settings-external-sources-legacy-preview');
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      previewPanelReady = await mcp.executeJs(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-preview-panel"]');`);
      if (previewPanelReady) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(previewPanelReady, true, 'legacy preview panel did not appear');
  const previewPanelText = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-legacy-preview-panel"]')?.innerText ?? '';`);
  assert.ok(previewPanelText.includes('Legacy E2E Pet'), 'preview should show the legacy pet asset');
  assert.ok(previewPanelText.includes('Legacy E2E Source'), 'preview should list the importable legacy source');
  for (const expectedName of ['Legacy Codex Renamed', 'Legacy Claude Code Renamed', 'Legacy Cowork Renamed', 'Legacy OpenCode Renamed']) {
    assert.ok(previewPanelText.includes(expectedName), `preview should list legacy s0 preset ${expectedName}`);
  }
  assert.ok(!previewPanelText.includes('SECRET_UNTRUSTED_PATH_MARKER'), 'preview must not leak untrusted legacy paths');
  assert.ok(!previewPanelText.includes('Legacy E2E Alias'), 'preview must not leak aliases');
  assert.ok(!previewPanelText.includes(secrets.body), 'preview must not leak ignored legacy body fields');
  const previewRpc = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION, { sourceRoot: legacyRoot });
  assert.equal(previewRpc.ok, true);
  for (const presetId of ['codex', 'claude-code', 'claude-cowork', 'opencode']) {
    const previewSource = previewRpc.sources.find((source) => source.id === presetId);
    assert.equal(previewSource?.status, 'add', `untouched clean-install preset ${presetId} must not shadow the legacy source`);
  }
  assert.equal(previewRpc.conflicts.some((conflict) => conflict.kind === 'source'), false, 'untouched clean-install presets must not produce existing-config conflicts');
  assert.ok(!JSON.stringify(previewRpc).includes('SECRET_UNTRUSTED_PATH_MARKER'));
  assert.ok(!JSON.stringify(previewRpc).includes('Legacy E2E Alias'));
  assert.ok(!JSON.stringify(previewRpc).includes(secrets.body));

  await click('settings-external-sources-legacy-apply');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-result"]');`);
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-rollback"]');`);
  let snapshot = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(snapshot.ok, true);
  assert.ok(snapshot.sources.some((source) => source.id === 'legacy-e2e' && source.name === 'Legacy E2E Source' && source.enabled === true));
  assert.deepEqual(
    snapshot.sources.filter((source) => ['codex', 'claude-code', 'claude-cowork', 'opencode'].includes(source.id)),
    [
      { id: 'codex', name: 'Legacy Codex Renamed', color: '#A11234', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Legacy Claude Code Renamed', color: '#22B344', adapter: 'claude-code', enabled: false },
      { id: 'claude-cowork', name: 'Legacy Cowork Renamed', color: '#4455CC', adapter: 'claude-cowork', enabled: true },
      { id: 'opencode', name: 'Legacy OpenCode Renamed', color: '#CC8800', adapter: 'opencode', enabled: true },
    ],
    'explicit legacy import must adopt legacy preset names, colors and enabled state over untouched clean-install defaults',
  );
  snapshot = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  const unreadSession = snapshot.sessions.find((session) => session.sessionId === 'legacy-e2e-session');
  assert.equal(unreadSession?.title, 'Legacy E2E Alias');
  assert.equal(unreadSession?.presentation, 'completed');
  assert.equal(unreadSession?.unread, true);
  for (const sessionId of ['legacy-codex-session', 'legacy-opencode-session', 'legacy-cowork-session']) {
    const migratedSession = snapshot.sessions.find((session) => session.sessionId === sessionId);
    assert.equal(migratedSession?.presentation, 'completed', `${sessionId} should be an effective migrated task`);
    assert.equal(migratedSession?.unread, true, `${sessionId} should be unread after legacy import`);
  }
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'legacy-read-session'), undefined);
  assert.ok(snapshot.stoppedSessions.some((session) => session.sessionId === 'legacy-stopped-session' && session.presentation === 'tracking-ended'));
  assert.equal((await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES)).notices.length, 0, 'legacy notifications must not replay');
  const prefsAfterApply = JSON.parse(await readFile(path.join(externalRoot, 'desktop-preferences.json'), 'utf8'));
  assert.deepEqual(prefsAfterApply.monitoring.profiles.codex, { entrypoint: 'desktop' });
  assert.equal(JSON.stringify(prefsAfterApply).includes('SECRET_UNTRUSTED_PATH_MARKER'), false);
  const diagnostics = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS, {});
  assert.equal(diagnostics.ok, true);
  assert.ok(!JSON.stringify(diagnostics).includes(secrets.body), 'diagnostics must not leak legacy body probe');
  await click('settings-external-sources-diagnostics-load');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-diagnostics-preview"]');`);
  const diagnosticsUiText = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-diagnostics-preview"]')?.innerText ?? '';`);
  assert.ok(!diagnosticsUiText.includes(secrets.body), 'diagnostics preview must not leak legacy body probe');
  const ensureNoSensitive = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await ensureNoSensitive(full);
      else if (entry.isFile()) {
        const text = (await readFile(full)).toString('latin1');
        for (const secret of [secrets.body, secrets.hookPrivate]) {
          assert.ok(!text.includes(secret), `sensitive probe leaked to ${full}`);
        }
      }
    }
  };
  await ensureNoSensitive(externalRoot);

  const localSettings = await readStorageJson('local-settings');
  assert.ok(localSettings, 'local settings should be persisted');
  assert.equal(localSettings.petsCompanionWidthPx, 224);
  assert.equal(localSettings.petsCompanionSizeScale, 1.5);
  assert.equal(localSettings.desktopPetOverlayCapsuleOpacity, 0.55);
  assert.equal(localSettings.themePreference, 'dark');
  assert.equal(localSettings.petsAnimationSpeeds.idle, 0.5);
  assert.equal(localSettings.petsAnimationSpeeds.review, 0.4);
  assert.equal(localSettings.petsSelectedPetOverride.kind, 'happierManagedLocal');
  assert.notDeepEqual(localSettings.desktopPetOverlayOffset, { x: 0, y: 0 });
  const localPetSources = await readStorageJson('local-pet-sources-v1');
  assert.ok(localPetSources && Object.values(localPetSources).some((pet) => (
    pet?.displayName === 'Legacy E2E Pet' && pet?.desktopLocal === true && !('daemonTarget' in pet)
  )), 'migrated managed pet source metadata should persist locally');

  // Real settings/pets overview reflects the selected asset once pets are enabled; the real capsule overlay follows.
  await navigate('/settings/pets', 'settings-pets-overview-in-app-switch');
  await mcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]');
    if (el && el.getAttribute('aria-checked') !== 'true') el.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return true;
  })();`);
  await waitForUi(`return (document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent ?? '').includes('Legacy E2E Pet');`);
  let overlaySeen = false;
  const overlayDeadline = Date.now() + 12_000;
  while (Date.now() < overlayDeadline) {
    try {
      const overlay = await mcp.executeJs(`return {
        hasTray: !!document.querySelector('[data-testid="desktop-pet-overlay-tray"]'),
        stacked: document.querySelector('[data-testid="desktop-pet-overlay-tray"]')?.getAttribute('data-pet-tray-stacked') === 'true',
        hasLegacyItem: !!document.querySelector('[data-testid="desktop-pet-overlay-tray-item-legacy-e2e-session"]'),
        text: (document.body?.innerText ?? '').slice(0, 1000),
      }`, 'pet_overlay');
      if (overlay?.hasTray && overlay?.stacked && !overlay?.hasLegacyItem) {
        await mcp.executeJs(`document.querySelector('[data-pet-tray-expand="true"]')?.click(); await new Promise((resolve) => setTimeout(resolve, 250)); return true;`, 'pet_overlay');
        continue;
      }
      if (overlay?.hasTray && overlay?.hasLegacyItem) { overlaySeen = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(overlaySeen, true, 'Real hidden pet_overlay did not show the migrated legacy capsule');
  const waitForOverlayUi = async (script, timeoutMs = 12_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await mcp.executeJs(`return await (async () => { ${script} })();`, 'pet_overlay')) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`overlay UI condition timed out: ${script}`);
  };
  await waitForOverlayUi(`const el = document.querySelector('[data-testid="desktop-pet-overlay-sprite"]'); const r = el?.getBoundingClientRect(); return !!r && Math.abs(r.width - 224) < 0.5;`);
  await waitForOverlayUi(`const el = document.querySelector('[data-testid="desktop-pet-overlay-root"]'); const r = el?.getBoundingClientRect(); return !!r && r.width >= 224 && r.height >= 242;`);
  await waitForUi(`const el = document.querySelector('[data-testid="settings-pets-companion-size-slider-value"]'); return !!el && el.textContent === '224 px';`);
  const overlayState = await mcp.executeJs(`return await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state');`);
  assert.ok(overlayState && overlayState.visible === true, 'overlay window state should be visible');
  assert.equal(overlayState.desktopPetWidthPx, 224);
  assert.ok(overlayState.logicalSize.width >= 356 && overlayState.logicalSize.height >= 420, `migrated 224px overlay window must not be clipped: ${JSON.stringify(overlayState.logicalSize)}`);
  const auditsBeforeRestart = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(auditsBeforeRestart.filter((event) => event?.event === 'violation').length, 0);
  assert.equal(auditsBeforeRestart.filter((event) => event?.event === 'intent' && event?.action === 'notification.blocked').length, 0, 'legacy notification replay must not attempt notifications');
  assert.ok(auditsBeforeRestart.some((event) => event?.event === 'intent' && event?.action === 'dialog.substituted'));

  // Real UI hook migration preview/export for the selected Codex source preserves unrelated config and never edits host config.
  await navigate('/settings/external-sources', 'settings-external-sources-screen');
  await waitForUi(`return (document.querySelector('[data-testid="settings-external-sources-source-codex"]')?.textContent ?? '').includes('Codex');`);
  await click('settings-external-sources-source-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-hook-existing-codex"]');`);
  const existingHookConfig = {
    theme: 'dark',
    privateHostToken: secrets.hookPrivate,
    hooks: {
      UserPromptSubmit: [{
        hooks: [
          { type: 'command', command: '/usr/local/bin/keep-user-hook', timeout: 5 },
          {
            type: 'command',
            command: '/Old/SourcePet Desktop',
            args: ['--bridge', 'hook', '--source', 'codex', '--source-kind', 'codex', '--root', '/Old/root'],
            timeout: 3,
          },
        ],
      }],
    },
  };
  await setInput('settings-external-sources-legacy-hook-existing-codex', JSON.stringify(existingHookConfig));
  await click('settings-external-sources-legacy-hook-preview-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-hook-preview-panel-codex"]');`);
  const hookPanelText = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-legacy-hook-preview-panel-codex"]')?.innerText ?? '';`);
  assert.ok(hookPanelText.includes('/usr/local/bin/keep-user-hook'));
  assert.ok(hookPanelText.includes('sourcepet-local-sidecar') || hookPanelText.includes('happier-desktop'));
  assert.ok(!hookPanelText.includes(secrets.hookPrivate), 'hook preview must not display unrelated host config');
  const hookRpc = await invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.MIGRATE_LEGACY_HOOK_CONFIG, {
    sourceId: 'codex', existingConfig: JSON.stringify(existingHookConfig), mode: 'migrate',
  });
  assert.equal(hookRpc.ok, true);
  assert.equal(JSON.stringify(hookRpc.config).includes('/Old/SourcePet Desktop'), false);
  assert.equal(JSON.stringify(hookRpc.rollbackConfig).includes('/Old/SourcePet Desktop'), true);
  assert.equal(JSON.stringify(hookRpc).includes(secrets.hookPrivate), false, 'hook migration response must not echo unrelated private host config');
  assert.deepEqual(Object.keys(hookRpc.config), ['hooks']);
  assert.deepEqual(Object.keys(hookRpc.rollbackConfig), ['hooks']);
  await queueHiddenTauriDirectoryPick(root, hookExportDir);
  await click('settings-external-sources-legacy-hook-choose-dir-codex');
  await waitForUi(`return document.querySelector('[data-testid="settings-external-sources-legacy-hook-dir-codex"]')?.value === ${JSON.stringify(hookExportDir)};`);
  await waitForUi(`const el = document.querySelector('[data-testid="settings-external-sources-legacy-hook-save-codex"]'); return !!el && el.getAttribute('aria-disabled') !== 'true';`);
  await click('settings-external-sources-legacy-hook-save-codex');
  await waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-hook-saved-codex"]');`);
  const exportedHooks = (await readdir(hookExportDir)).filter((name) => /^sourcepet-codex-hooks-migrate-[0-9a-f]{10}\.json$/.test(name));
  assert.equal(exportedHooks.length, 1);
  const exportedHookConfig = JSON.parse(await readFile(path.join(hookExportDir, exportedHooks[0]), 'utf8'));
  assert.equal(JSON.stringify(exportedHookConfig).includes('/Old/SourcePet Desktop'), false);
  assert.equal(JSON.stringify(exportedHookConfig).includes('/usr/local/bin/keep-user-hook'), true);
  assert.equal(JSON.stringify(exportedHookConfig).includes(secrets.hookPrivate), false, 'hook export must not leak unrelated private host config');
  assert.deepEqual(Object.keys(exportedHookConfig), ['hooks']);

  const firstClose = await launch.close();
  assert.equal((await readPrivateJsonSummary(prepared.auditFile, 'violation')), 0);
  mcp.close(); mcp = null;

  // Restart: settings, migration state, pet source and unread capsule persist; repeated import changes nothing.
  launch = await launchHiddenTauriDesktop({ executablePath, root, env: process.env, startupMarker: path.join(root, 'startup-second.json') });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  const ui2 = await connectUi(mcp);
  await ui2.navigate('/settings/external-sources', 'settings-external-sources-screen');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-rollback"]');`);
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-session-legacy-e2e-legacy-e2e-session"]');`);
  const persistedSettings = await ui2.readStorageJson('local-settings');
  assert.equal(persistedSettings.themePreference, 'dark');
  assert.equal(persistedSettings.petsCompanionWidthPx, 224);
  assert.equal(persistedSettings.petsCompanionSizeScale, 1.5);
  await ui2.navigate('/settings/pets', 'settings-pets-overview');
  await ui2.waitForUi(`return (document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent ?? '').includes('Legacy E2E Pet');`);
  await ui2.waitForUi(`const el = document.querySelector('[data-testid="settings-pets-companion-size-slider-value"]'); return !!el && el.textContent === '224 px';`);
  let persistedSnapshot = await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(persistedSnapshot.sessions.find((session) => session.sessionId === 'legacy-e2e-session')?.unread, true);
  assert.equal(persistedSnapshot.sources.find((source) => source.id === 'codex')?.name, 'Legacy Codex Renamed');
  assert.equal(persistedSnapshot.sources.find((source) => source.id === 'codex')?.enabled, true);

  await ui2.navigate('/settings/external-sources', 'settings-external-sources-screen');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-source-root"]');`);
  await ui2.setInput('settings-external-sources-legacy-source-root', legacyRoot);
  let restartPreviewReady = false;
  for (let attempt = 0; attempt < 3 && !restartPreviewReady; attempt += 1) {
    await ui2.click('settings-external-sources-legacy-preview');
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      restartPreviewReady = await mcp.executeJs(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-preview-panel"]');`);
      if (restartPreviewReady) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(restartPreviewReady, true, 'legacy preview panel did not appear after restart');
  await ui2.click('settings-external-sources-legacy-apply');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-result"]');`);
  const unchangedText = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-legacy-result"]')?.innerText ?? '';`);
  assert.ok(/already imported|Already imported/i.test(unchangedText) || unchangedText.includes('已导入'), `repeat import should report unchanged: ${unchangedText}`);
  const repeatedSnapshot = await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(repeatedSnapshot.sources.filter((source) => source.id === 'legacy-e2e').length, 1);
  assert.equal(repeatedSnapshot.sessions.filter((session) => session.sessionId === 'legacy-e2e-session').length, 1);
  const repeatedPetSources = await ui2.readStorageJson('local-pet-sources-v1');
  assert.equal(Object.values(repeatedPetSources).filter((pet) => pet?.displayName === 'Legacy E2E Pet').length, 1);
  const backedUp = await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS);
  assert.equal(backedUp.ok, true);
  assert.ok(backedUp.preferences.length > 0, 'migration should leave a restorable preferences backup');
  assert.ok(Array.isArray(backedUp.sources), 'sources backup listing should remain available');

  // Roll back through the UI: external state, local settings, pet selection and managed pet are reverted.
  await ui2.click('settings-external-sources-legacy-rollback');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-rolled-back"]');`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  let rolledSnapshot = await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(rolledSnapshot.sources.some((source) => source.id === 'legacy-e2e'), false);
  assert.deepEqual(rolledSnapshot.sources, [
    { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false },
    { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: false },
    { id: 'claude-cowork', name: 'Claude Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: false },
    { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: false },
  ], 'rollback must restore the virtual clean-install presets');
  assert.equal(
    await stat(path.join(externalRoot, 'sources.json')).then(() => true, () => false),
    false,
    'rollback must remove the sources file created only by the migration',
  );
  assert.equal(rolledSnapshot.sessions.some((session) => session.sessionId === 'legacy-e2e-session'), false);
  assert.equal(rolledSnapshot.stoppedSessions.some((session) => session.sessionId === 'legacy-stopped-session'), false);
  const rolledSettings = await ui2.readStorageJson('local-settings');
  assert.equal(rolledSettings.petsCompanionWidthPx, 92);
  assert.equal(rolledSettings.petsCompanionSizeScale, 1);
  assert.equal(rolledSettings.desktopPetOverlayCapsuleOpacity, 0.65);
  assert.equal(rolledSettings.themePreference, 'adaptive');
  assert.equal(rolledSettings.petsAnimationSpeeds.idle, 1);
  assert.equal(rolledSettings.petsAnimationSpeeds.review, 1);
  assert.equal(rolledSettings.petsSelectedPetOverride.kind, 'inherit');
  assert.deepEqual(rolledSettings.desktopPetOverlayOffset, { x: 0, y: 0 });
  const rolledPetSources = await ui2.readStorageJson('local-pet-sources-v1');
  assert.equal(Object.values(rolledPetSources ?? {}).some((pet) => pet?.displayName === 'Legacy E2E Pet'), false);
  const journal = JSON.parse(await readFile(path.join(externalRoot, 'notifications.json'), 'utf8'));
  assert.equal(journal.keys.includes(JSON.stringify(['legacy-e2e', 'legacy-e2e-session', 'legacy-e2e-run', 'completed'])), false);
  const managedRoot = path.join(prepared.home, '.happier', 'pets', 'imports');
  const managedEntries = await readdir(managedRoot, { withFileTypes: true }).catch(() => []);
  assert.equal(managedEntries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).length, 0);
  assert.equal(await readFile(path.join(legacyRoot, 'sessions.json'), 'utf8').then((text) => text.includes('legacy-e2e-session')), true);

  const sourceAfter = await snapshotTree(legacyRoot);
  assert.deepEqual(sourceAfter, sourceBefore, 'legacy source directory files and bytes must remain unchanged');

  // Conflict path: import again, add new hook data, rename the imported source and change overlay position,
  // then rollback must be refused atomically with all later data and imported records preserved.
  let conflictPreviewReady = false;
  for (let attempt = 0; attempt < 3 && !conflictPreviewReady; attempt += 1) {
    await ui2.click('settings-external-sources-legacy-preview');
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      conflictPreviewReady = await mcp.executeJs(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-preview-panel"]');`);
      if (conflictPreviewReady) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(conflictPreviewReady, true, 'second legacy preview panel did not appear');
  await ui2.waitForUi(`return document.querySelector('[data-testid="settings-external-sources-legacy-apply"]') && !document.querySelector('[data-testid="settings-external-sources-legacy-apply"]').getAttribute('aria-disabled');`);
  await ui2.click('settings-external-sources-legacy-apply');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-rollback"]');`);
  emitHookTask('codex', 'conflict-new-hook-session', 'conflict-new-hook-run', 1, 'started');
  emitHookTask('codex', 'conflict-new-hook-session', 'conflict-new-hook-run', 2, 'completed');
  emitHookTask('legacy-e2e', 'legacy-e2e-session', 'conflict-same-session-run', 1, 'started');
  let conflictSnapshot = await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(conflictSnapshot.ok, true);
  assert.ok(conflictSnapshot.sessions.some((session) => session.sessionId === 'conflict-new-hook-session'));
  const renamedSources = conflictSnapshot.sources.map((source) => source.id === 'legacy-e2e'
    ? { ...source, name: 'Renamed Legacy E2E Source' }
    : source);
  renamedSources.push({ id: 'later-hidden-source', name: 'Later Hidden Source', color: '#778899', adapter: 'custom', enabled: true });
  assert.equal((await ui2.invokeLocal(protocol.EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, { sources: renamedSources })).ok, true);
  await ui2.navigate('/settings/pets', 'settings-pets-overview');
  await ui2.waitForUi(`return (document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent ?? '').includes('Legacy E2E Pet');`);
  await ui2.click('settings-pets-desktop-overlay-reset-position');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const conflictSettings = await ui2.readStorageJson('local-settings');
  assert.deepEqual(conflictSettings.desktopPetOverlayOffset, { x: 0, y: 0 });
  assert.equal(conflictSettings.themePreference, 'dark');
  await ui2.navigate('/settings/external-sources', 'settings-external-sources-screen');
  await ui2.click('settings-external-sources-legacy-rollback');
  await ui2.waitForUi(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-error-conflict"]');`);
  assert.equal(await mcp.executeJs(`return !!document.querySelector('[data-testid="settings-external-sources-legacy-rolled-back"]');`), false);
  const conflictCodes = await mcp.executeJs(`return document.querySelector('[data-testid="settings-external-sources-legacy-error-conflicts"]')?.innerText ?? '';`);
  assert.ok(conflictCodes.includes('session:modified-after-import'), `expected session conflict: ${conflictCodes}`);
  assert.ok(conflictCodes.includes('source:modified-after-import'), `expected source conflict: ${conflictCodes}`);
  const conflictFiles = JSON.parse(await readFile(path.join(externalRoot, 'sessions.json'), 'utf8'));
  assert.ok(conflictFiles.sessions.some((session) => session.sessionId === 'conflict-new-hook-session'));
  assert.equal(conflictFiles.sessions.find((session) => session.sessionId === 'legacy-e2e-session')?.runId, 'conflict-same-session-run');
  const conflictSources = JSON.parse(await readFile(path.join(externalRoot, 'sources.json'), 'utf8')).sources;
  assert.equal(conflictSources.find((source) => source.id === 'legacy-e2e')?.name, 'Renamed Legacy E2E Source');
  assert.ok(conflictSources.some((source) => source.id === 'later-hidden-source'));
  const conflictSettingsAfter = await ui2.readStorageJson('local-settings');
  assert.deepEqual(conflictSettingsAfter.desktopPetOverlayOffset, { x: 0, y: 0 });
  assert.equal(conflictSettingsAfter.themePreference, 'dark');
  const conflictManaged = await readdir(managedRoot, { withFileTypes: true }).catch(() => []);
  assert.equal(conflictManaged.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).length, 1);

  // Privacy: synthetic body and host hook-private probes never reach persisted state or exports.
  const ensureNoSecret = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await ensureNoSecret(full);
      else if (entry.isFile()) {
        const text = (await readFile(full)).toString('latin1');
        for (const secret of [secrets.body, secrets.hookPrivate]) {
          assert.ok(!text.includes(secret), `sensitive probe leaked to ${full}`);
        }
      }
    }
  };
  await ensureNoSecret(externalRoot);
  await ensureNoSecret(hookExportDir);
  const sourceConflictAfter = await snapshotTree(legacyRoot);
  assert.deepEqual(sourceConflictAfter, sourceBefore, 'legacy source directory must remain unchanged after conflict path');
  assert.ok((await readFile(path.join(legacyRoot, 'sessions.json'), 'utf8')).includes(secrets.body));
  assert.ok((await readFile(path.join(legacyRoot, 'desktop-preferences.json'), 'utf8')).includes(secrets.body));
  assert.ok((await readFile(path.join(legacyRoot, 'inbox', 'legacy-event.json'), 'utf8')).includes(secrets.body));

  const secondClose = await launch.close();
  const audit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(audit.filter((event) => event?.event === 'violation').length, 0);
  assert.ok(audit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));
  summary = {
    ok: true,
    root,
    firstAuditEvents: auditsBeforeRestart.length,
    secondAuditEvents: audit.length,
    overlaySeen,
    exportedHooks,
    firstCloseSnapshots: firstClose.snapshots.length,
    secondCloseSnapshots: secondClose.snapshots.length,
    sourceFiles: Object.keys(sourceConflictAfter).length,
    conflictVerified: true,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { mcp?.close(); } catch {}
  try { if (launch?.child && launch.child.exitCode == null) launch.child.kill('SIGKILL'); } catch {}
  if (!summary) process.stderr.write(`E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}

async function readPrivateJsonSummary(auditFile, eventName) {
  const events = await readHiddenTauriAudit(auditFile);
  return events.filter((event) => event?.event === eventName).length;
}
