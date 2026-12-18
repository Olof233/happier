import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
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
          const id = `p1-e2e-${++seq}`;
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

function emitExternalEvent({ tsxBin, source, sharedRoot, session, run, sequence, kind, title, env }) {
  const args = [
    '--tsconfig', 'tsconfig.json', 'src/index.ts', '--bridge', 'emit',
    '--source', source, '--session', session, '--run', run,
    '--sequence', String(sequence), '--kind', kind, '--root', sharedRoot,
  ];
  if (title) args.push('--title', title);
  const result = spawnSync(tsxBin, args, { cwd: path.join(happierRoot, 'apps/cli'), env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`bridge emit failed: status=${result.status} stdout=${result.stdout} stderr=${result.stderr}`);
}

const root = await createTemporaryHiddenRoot('happier-sourcepet-p1-e2e-');
const prepared = buildHiddenTauriEnvironment({ root, env: {}, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
await mkdir(prepared.tmp, { recursive: true });
const syntheticRoot = path.join(root, 'synthetic');
const codexSharedRoot = path.join(syntheticRoot, 'codex inbox 中文');
const claudeSharedRoot = path.join(syntheticRoot, 'claude inbox 中文');
for (const dir of [path.join(codexSharedRoot, 'inbox'), path.join(claudeSharedRoot, 'inbox')]) {
  await mkdir(dir, { recursive: true });
}
const tsxBin = path.join(happierRoot, 'apps/cli/node_modules/.bin/tsx');
const bridgeEnv = { ...process.env, HOME: prepared.home, HAPPIER_HOME_DIR: path.join(prepared.home, '.happier') };
const externalRoot = path.join(prepared.home, '.happier', 'external-sources');

async function invokeLocal(mcp, method, payload = {}) {
  const result = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`,
  );
  if (result && typeof result === 'object' && result.success === false) throw new Error(`local RPC ${method} failed: ${result.error}`);
  return result;
}

let firstLaunch = null;
let firstMcp = null;
let secondLaunch = null;
let secondMcp = null;
let summary = null;

try {
  firstLaunch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: process.env,
    startupMarker: path.join(root, 'startup-first.json'),
  });
  await firstLaunch.waitForReady(30_000);
  firstMcp = await connectMcp();

  // Fresh, never-configured install: the default notification poll must not initialize the
  // external source service or write provider configuration before the user opts in.
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(
    await stat(externalRoot).then(() => true, () => false),
    false,
    'fresh install polling must not create external-sources config before opt-in',
  );

  const waitForUi = async (mcp, script, timeoutMs = 15_000, windowLabel = 'main') => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await mcp.executeJs(`return await (async () => { ${script} })();`, windowLabel)) return true;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw new Error(`UI condition timed out (${windowLabel}): ${script}`);
  };
  const navigate = async (mcp, route, readyTestId) => {
    await mcp.executeJs(`window.history.pushState({}, '', ${JSON.stringify(route)}); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 400)); return true;`);
    await waitForUi(mcp, `return !!document.querySelector('[data-testid="${readyTestId}"]');`);
  };
  const click = async (mcp, testId, windowLabel = 'main') => {
    const ok = await mcp.executeJs(`return await (async () => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; el.click(); return true; })();`, windowLabel);
    assert.equal(ok, true, `missing click target ${testId} (${windowLabel})`);
  };
  const clickSelector = async (mcp, selector, windowLabel = 'main') => {
    const ok = await mcp.executeJs(`return await (async () => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })();`, windowLabel);
    assert.equal(ok, true, `missing click selector ${selector} (${windowLabel})`);
  };
  const ariaChecked = async (mcp, testId) => mcp.executeJs(
    `const el = document.querySelector('[data-testid="${testId}"]'); return el ? el.getAttribute('aria-checked') : null;`,
  );
  const textOf = async (mcp, testId) => mcp.executeJs(
    `return document.querySelector('[data-testid="${testId}"]')?.textContent ?? '';`,
  );
  const readLocalSettings = async (mcp) => mcp.executeJs(`return await (async () => {
    const key = Object.keys(localStorage).find((candidate) => candidate.endsWith('local-settings'));
    if (!key) return null;
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  })();`);
  const waitForLocalSettings = async (mcp, predicateSource, label) => {
    const deadline = Date.now() + 8_000;
    let last = null;
    while (Date.now() < deadline) {
      last = await readLocalSettings(mcp);
      if (last && (new Function('settings', `return (${predicateSource});`))(last)) return last;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw new Error(`local settings timeout (${label}): ${JSON.stringify(last)}`);
  };
  const readOverlayBounds = async (mcp) => mcp.executeJs(`return await (async () => {
    const rectOf = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    return {
      root: rectOf('[data-testid="desktop-pet-overlay-root"]'),
      sprite: rectOf('[data-testid="desktop-pet-overlay-sprite"]'),
      hitbox: rectOf('[data-testid="desktop-pet-overlay-hitbox"]'),
    };
  })();`, 'pet_overlay');
  const waitForSectionInView = async (mcp, testId, timeoutMs = 8_000) => {
    const deadline = Date.now() + timeoutMs;
    let lastState = null;
    while (Date.now() < deadline) {
      lastState = await mcp.executeJs(`const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return { found: false, search: window.location.search }; const r = el.getBoundingClientRect(); const screen = document.querySelector('[data-testid="settings-external-sources-screen"]'); return { found: true, top: r.top, bottom: r.bottom, height: r.height, innerHeight: window.innerHeight, scrollTop: screen?.scrollTop ?? 0, scrollHeight: screen?.scrollHeight ?? 0, clientHeight: screen?.clientHeight ?? 0, search: window.location.search };`).catch(() => null);
      const rect = lastState && lastState.found ? lastState : null;
      const atScrollEnd = rect && rect.scrollHeight > 0 && rect.scrollTop + rect.clientHeight >= rect.scrollHeight - 4;
      if (
        rect
        && rect.height > 0
        && rect.top >= -4
        && rect.bottom > 4
        && rect.bottom <= rect.innerHeight + 4
        && (rect.top <= rect.innerHeight * 0.65 || atScrollEnd)
      ) {
        return rect;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw new Error(`section not scrolled into view (${testId}): ${JSON.stringify(lastState)}`);
  };
  const setTrackFraction = async (mcp, testId, fraction, windowLabel = 'main') => {
    const result = await mcp.executeJs(`return await (async () => {
      const el = document.querySelector('[data-testid="${testId}"]');
      if (!el) return { ok: false, reason: 'missing' };
      el.scrollIntoView({ block: 'center' });
      await new Promise((resolve) => setTimeout(resolve, 120));
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return { ok: false, reason: 'zero-width' };
      const clientX = rect.left + rect.width * ${fraction};
      const clientY = rect.top + rect.height / 2;
      const base = { bubbles: true, cancelable: true, clientX, clientY, screenX: clientX, screenY: clientY, button: 0 };
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
      if (typeof PointerEvent === 'function') {
        window.dispatchEvent(new PointerEvent('pointermove', { ...base, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      window.dispatchEvent(new MouseEvent('mousemove', { ...base, buttons: 1 }));
      if (typeof PointerEvent === 'function') {
        window.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      window.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 180));
      return { ok: true, width: rect.width, left: rect.left, top: rect.top };
    })();`, windowLabel);
    assert.equal(result.ok, true, `unable to adjust slider ${testId}: ${JSON.stringify(result)}`);
  };
  const selectThemeOption = async (mcp, optionId) => {
    const before = await textOf(mcp, 'settings-theme-selector-trigger');
    await click(mcp, 'settings-theme-selector-trigger');
    await waitForUi(mcp, `return !!document.querySelector('[data-testid="dropdown-option-${optionId}"]');`);
    await click(mcp, `dropdown-option-${optionId}`);
    await waitForUi(mcp, `
      const trigger = document.querySelector('[data-testid="settings-theme-selector-trigger"]');
      const option = document.querySelector('[data-testid="dropdown-option-${optionId}"]');
      return !!trigger && !option && (trigger.textContent ?? '') !== ${JSON.stringify(before)};
    `);
    return await textOf(mcp, 'settings-theme-selector-trigger');
  };
  const resetOverlayPosition = async (mcp) => {
    await click(mcp, 'settings-pets-desktop-overlay-reset-position');
    await new Promise((resolve) => setTimeout(resolve, 250));
  };
  const getSnapshot = async (mcp) => invokeLocal(mcp, 'externalSources.getSnapshot');
  const waitForSnapshot = async (mcp, predicate, label, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const snapshot = await getSnapshot(mcp);
      if (snapshot?.ok && predicate(snapshot)) return snapshot;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Snapshot condition timed out: ${label}`);
  };

  // Configure local synthetic sources and inboxes through the real local sidecar.
  await invokeLocal(firstMcp, 'externalSources.saveSources', {
    sources: [
      { id: 'codex', name: 'Codex', color: '#68a879', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Claude Code', color: '#987654', adapter: 'claude-code', enabled: true },
    ],
  });
  assert.equal((await invokeLocal(firstMcp, 'externalSources.saveSourceInbox', { sourceId: 'codex', directory: codexSharedRoot })).ok, true);
  assert.equal((await invokeLocal(firstMcp, 'externalSources.saveSourceInbox', { sourceId: 'claude-code', directory: claudeSharedRoot })).ok, true);
  assert.equal((await invokeLocal(firstMcp, 'externalSources.saveStaleAfter', { seconds: 3600 })).ok, true);

  // 1. Pets page deep links reach each local external-source section, including after async loading.
  const sectionChecks = {};
  await navigate(firstMcp, '/settings/pets', 'settings-pets-related-sources');
  const relatedTargets = [
    ['sources', 'settings-pets-related-sources', 'settings-external-sources-section-sources'],
    ['notifications', 'settings-pets-related-reminders', 'settings-external-sources-section-notifications'],
    ['backups', 'settings-pets-related-backups', 'settings-external-sources-section-backups'],
    ['diagnostics', 'settings-pets-related-diagnostics', 'settings-external-sources-section-diagnostics'],
    ['legacy-migration', 'settings-pets-related-legacy-migration', 'settings-external-sources-section-legacy-migration'],
  ];
  for (const [name, linkTestId, sectionTestId] of relatedTargets) {
    await navigate(firstMcp, '/settings/pets', linkTestId);
    await click(firstMcp, linkTestId);
    await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-screen"]');`);
    await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="${sectionTestId}"]');`);
    const state = await waitForSectionInView(firstMcp, sectionTestId);
    assert.ok(state.search.includes(`section=${name}`), `route query should include section=${name}: ${JSON.stringify(state)}`);
    sectionChecks[name] = state;
  }
  // Direct route with query while already mounted also resolves and scrolls after async data load.
  await navigate(firstMcp, '/settings/external-sources?section=notifications', 'settings-external-sources-notifications-switch');
  const directNotifications = await waitForSectionInView(firstMcp, 'settings-external-sources-section-notifications');
  // A manual scroll away from the requested section must survive data refreshes and later actions.
  const settingsMidScroll = await firstMcp.executeJs(`return await (async () => {
    const screen = document.querySelector('[data-testid="settings-external-sources-screen"]');
    if (!screen) return null;
    const max = Math.max(0, screen.scrollHeight - screen.clientHeight);
    const target = Math.max(1, Math.min(Math.max(1, max - 1), Math.floor(max / 2)));
    screen.scrollTop = target;
    screen.dispatchEvent(new Event('scroll', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 180));
    return { max, target, scrollTop: screen.scrollTop };
  })();`);
  assert.ok(settingsMidScroll && settingsMidScroll.max > 0, `expected scrollable settings page: ${JSON.stringify(settingsMidScroll)}`);
  assert.ok(settingsMidScroll.target > 0 && settingsMidScroll.target < settingsMidScroll.max);
  assert.equal(settingsMidScroll.scrollTop, settingsMidScroll.target);
  await click(firstMcp, 'settings-external-sources-refresh');
  await new Promise((resolve) => setTimeout(resolve, 450));
  const afterSettingsRefresh = await firstMcp.executeJs(`const screen = document.querySelector('[data-testid="settings-external-sources-screen"]'); return screen?.scrollTop ?? -1;`);
  assert.equal(afterSettingsRefresh, settingsMidScroll.target, 'settings refresh must not pull back to the requested section');
  await click(firstMcp, 'settings-external-sources-diagnostics-load');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-external-sources-diagnostics-preview"]');`);
  const afterSettingsAction = await firstMcp.executeJs(`const screen = document.querySelector('[data-testid="settings-external-sources-screen"]'); return screen?.scrollTop ?? -1;`);
  assert.equal(afterSettingsAction, settingsMidScroll.target, 'settings action must not pull back to the requested section');

  // 2. Notification preferences defaults and edits through the real local UI.
  let snapshot = await getSnapshot(firstMcp);
  assert.deepEqual(snapshot.notifications, { enabled: false, attention: true, terminal: true, showTitles: false });
  assert.equal(await ariaChecked(firstMcp, 'settings-external-sources-notifications-switch'), 'false');
  assert.equal(await ariaChecked(firstMcp, 'settings-external-sources-notifications-attention-switch'), 'true');
  assert.equal(await ariaChecked(firstMcp, 'settings-external-sources-notifications-terminal-switch'), 'true');
  assert.equal(await ariaChecked(firstMcp, 'settings-external-sources-notifications-show-titles-switch'), 'false');
  const waitForSwitch = async (mcp, testId, checked, disabled = false) => {
    await waitForUi(mcp, `const el = document.querySelector('[data-testid="${testId}"]'); return !!el && el.getAttribute('aria-checked') === ${JSON.stringify(String(checked))} && (el.getAttribute('aria-disabled') === 'true') === ${disabled};`);
  };
  await click(firstMcp, 'settings-external-sources-notifications-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-switch', true);
  await waitForSnapshot(firstMcp, (value) => value.notifications.enabled === true, 'notifications enabled');
  await click(firstMcp, 'settings-external-sources-notifications-attention-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-attention-switch', false);
  await waitForSnapshot(firstMcp, (value) => value.notifications.attention === false, 'attention disabled');
  await click(firstMcp, 'settings-external-sources-notifications-terminal-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-terminal-switch', false);
  await waitForSnapshot(firstMcp, (value) => value.notifications.terminal === false, 'terminal disabled');
  await click(firstMcp, 'settings-external-sources-notifications-show-titles-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-show-titles-switch', true);
  await waitForSnapshot(firstMcp, (value) => value.notifications.showTitles === true, 'show titles enabled');
  await click(firstMcp, 'settings-external-sources-notifications-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-switch', false);
  await waitForSnapshot(firstMcp, (value) => value.notifications.enabled === false, 'notifications disabled');
  const takeWhileDisabled = await invokeLocal(firstMcp, 'externalSources.takeNotices', {});
  assert.deepEqual(takeWhileDisabled.notices, []);
  await click(firstMcp, 'settings-external-sources-notifications-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-switch', true);
  await waitForSnapshot(firstMcp, (value) => value.notifications.enabled === true, 'notifications re-enabled');
  await click(firstMcp, 'settings-external-sources-notifications-attention-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-attention-switch', true);
  await waitForSnapshot(firstMcp, (value) => value.notifications.attention === true, 'attention re-enabled');
  await click(firstMcp, 'settings-external-sources-notifications-terminal-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-terminal-switch', true);
  await waitForSnapshot(firstMcp, (value) => value.notifications.terminal === true, 'terminal re-enabled');
  const takeAfterReenable = await invokeLocal(firstMcp, 'externalSources.takeNotices', {});
  assert.deepEqual(takeAfterReenable.notices, [], 'enabling notifications must not replay historical outbox notices');
  // Leave distinguishable persisted preferences for the restart check.
  await click(firstMcp, 'settings-external-sources-notifications-attention-switch');
  await waitForSwitch(firstMcp, 'settings-external-sources-notifications-attention-switch', false);
  await waitForSnapshot(firstMcp, (value) => (
    value.notifications.enabled === true
    && value.notifications.attention === false
    && value.notifications.terminal === true
    && value.notifications.showTitles === true
  ), 'final notification preferences');

  // Local desktop notifications share one master switch across both settings screens. Enabling
  // external reminders through the Sources screen above must be visible without toggling a second
  // switch. Default-off is asserted on the external switch above and on the clean-install run.
  await navigate(firstMcp, '/settings/notifications', 'settings-notifications-local-enabled');
  const localSwitchAfterExternalEnable = await firstMcp.executeJs(`return document.querySelector('[data-testid="settings-notifications-local-enabled"] [role="switch"]')?.getAttribute('aria-checked') ?? null;`);
  assert.equal(localSwitchAfterExternalEnable, 'true', 'local desktop notification master switch must reflect the unified external reminder switch');

  // 3. Pets page local-only controls without login: enable pet, adjust size/opacity/animation and preview.
  await navigate(firstMcp, '/settings/pets', 'settings-pets-overview-in-app-switch');
  if ((await ariaChecked(firstMcp, 'settings-pets-overview-in-app-switch')) !== 'true') {
    await click(firstMcp, 'settings-pets-overview-in-app-switch');
  }
  const sizeBefore = await textOf(firstMcp, 'settings-pets-companion-size-slider-value');
  assert.equal(sizeBefore, '92 px');
  await setTrackFraction(firstMcp, 'settings-pets-companion-size-slider-track', 0);
  const sizeMin = await textOf(firstMcp, 'settings-pets-companion-size-slider-value');
  assert.equal(sizeMin, '80 px');
  const minSettings = await waitForLocalSettings(firstMcp, 'settings.petsCompanionWidthPx === 80', 'minimum 80px width persisted');
  assert.equal(minSettings.petsCompanionSizeScale, 0.85);
  await waitForUi(firstMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true && Math.round(s.logicalSize.width) === 104 && Math.round(s.logicalSize.height) === 111; })();`, 8_000);
  const minBounds = await readOverlayBounds(firstMcp);
  assert.ok(minBounds.sprite && Math.abs(minBounds.sprite.width - 80) < 0.5, `minimum sprite width should be 80px: ${JSON.stringify(minBounds)}`);
  assert.ok(minBounds.hitbox && Math.abs(minBounds.hitbox.width - 80) < 1, `minimum hitbox width should be 80px: ${JSON.stringify(minBounds)}`);
  await setTrackFraction(firstMcp, 'settings-pets-companion-size-slider-track', 1);
  const sizeAfter = await textOf(firstMcp, 'settings-pets-companion-size-slider-value');
  assert.equal(sizeAfter, '224 px');
  const maxSettings = await waitForLocalSettings(firstMcp, 'settings.petsCompanionWidthPx === 224', 'maximum 224px width persisted');
  assert.equal(maxSettings.petsCompanionSizeScale, 1.5);
  await waitForUi(firstMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true && Math.round(s.logicalSize.width) === 248 && Math.round(s.logicalSize.height) === 267; })();`, 8_000);
  const maxBounds = await readOverlayBounds(firstMcp);
  assert.ok(maxBounds.sprite && Math.abs(maxBounds.sprite.width - 224) < 0.5, `maximum sprite width should be 224px: ${JSON.stringify(maxBounds)}`);
  assert.ok(maxBounds.sprite && Math.abs(maxBounds.sprite.height - (224 * 208 / 192)) < 0.5, `maximum sprite height should preserve atlas aspect: ${JSON.stringify(maxBounds)}`);
  assert.ok(maxBounds.hitbox && Math.abs(maxBounds.hitbox.width - 224) < 1, `maximum hitbox width should be 224px: ${JSON.stringify(maxBounds)}`);
  assert.ok(maxBounds.root && Math.abs(maxBounds.root.width - 224) < 0.5, `maximum compact root width should be 224px: ${JSON.stringify(maxBounds)}`);
  const opacityBefore = await textOf(firstMcp, 'settings-pets-desktop-overlay-capsule-opacity-value');
  await setTrackFraction(firstMcp, 'settings-pets-desktop-overlay-capsule-opacity-track', 0.3);
  const opacityAfter = await textOf(firstMcp, 'settings-pets-desktop-overlay-capsule-opacity-value');
  assert.notEqual(opacityAfter, opacityBefore);
  await resetOverlayPosition(firstMcp);

  const animationStates = ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review'];
  for (const stateName of animationStates) {
    await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-pets-animation-speed-${stateName}"]');`);
  }
  const speedBefore = await textOf(firstMcp, 'settings-pets-animation-speed-waving-value');
  await setTrackFraction(firstMcp, 'settings-pets-animation-speed-waving-track', 0.8);
  const speedAfter = await textOf(firstMcp, 'settings-pets-animation-speed-waving-value');
  assert.notEqual(speedAfter, speedBefore);
  await click(firstMcp, 'settings-pets-animation-state-jumping');
  const previewBefore = await firstMcp.executeJs(`return document.querySelector('[data-testid="settings-pets-animation-preview-toggle"]')?.getAttribute('aria-label') ?? '';`);
  await click(firstMcp, 'settings-pets-animation-preview-toggle');
  const previewPlaying = await firstMcp.executeJs(`return document.querySelector('[data-testid="settings-pets-animation-preview-toggle"]')?.getAttribute('aria-label') ?? '';`);
  assert.notEqual(previewPlaying, previewBefore);
  await click(firstMcp, 'settings-pets-animation-preview-toggle');

  // 4. Theme selection (light/dark/adaptive) is available without login from the pets page.
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-theme-selector-trigger"]');`);
  const themeTexts = {
    dark: await selectThemeOption(firstMcp, 'dark'),
    light: await selectThemeOption(firstMcp, 'light'),
    adaptive: await selectThemeOption(firstMcp, 'adaptive'),
  };
  themeTexts.dark = await selectThemeOption(firstMcp, 'dark');
  assert.notEqual(themeTexts.dark, themeTexts.light);
  assert.notEqual(themeTexts.light, themeTexts.adaptive);
  assert.notEqual(themeTexts.dark, themeTexts.adaptive);

  // 5. Synthetic single task opens directly; then multi-source tasks stack and expand.
  emitExternalEvent({
    tsxBin, source: 'codex', sharedRoot: codexSharedRoot,
    session: 'shared-session', run: 'run-codex-shared', sequence: 1, kind: 'started',
    title: 'Shared Codex task', env: bridgeEnv,
  });
  emitExternalEvent({
    tsxBin, source: 'codex', sharedRoot: codexSharedRoot,
    session: 'shared-session', run: 'run-codex-shared', sequence: 2, kind: 'waiting',
    env: bridgeEnv,
  });
  await waitForSnapshot(firstMcp, (value) => value.sessions.some((session) => session.sourceId === 'codex' && session.sessionId === 'shared-session'), 'single synthetic codex task');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="desktop-pet-overlay-tray"]');`, 15_000, 'pet_overlay');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-pet-tray-item-key]') && !document.querySelector('[data-testid="desktop-pet-overlay-tray-stack"]');`, 15_000, 'pet_overlay');
  const singleCard = await firstMcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-pet-tray-item-key]');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    el.click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { key: el.getAttribute('data-pet-tray-item-key'), role: el.getAttribute('role'), label: el.getAttribute('aria-label'), width: rect.width, height: rect.height };
  })();`, 'pet_overlay');
  assert.ok(singleCard && singleCard.width > 0 && singleCard.height > 0);
  assert.equal(singleCard.role, 'button');
  snapshot = await getSnapshot(firstMcp);
  assert.equal(snapshot.sessions.some((session) => session.sourceId === 'codex' && session.sessionId === 'shared-session'), true);

  emitExternalEvent({
    tsxBin, source: 'claude-code', sharedRoot: claudeSharedRoot,
    session: 'shared-session', run: 'run-claude-shared', sequence: 1, kind: 'started',
    title: 'Shared Claude task', env: bridgeEnv,
  });
  emitExternalEvent({
    tsxBin, source: 'claude-code', sharedRoot: claudeSharedRoot,
    session: 'shared-session', run: 'run-claude-shared', sequence: 2, kind: 'completed',
    env: bridgeEnv,
  });
  await waitForSnapshot(firstMcp, (value) => (
    value.sessions.some((session) => session.sourceId === 'codex' && session.sessionId === 'shared-session')
    && value.sessions.some((session) => session.sourceId === 'claude-code' && session.sessionId === 'shared-session' && session.unread === true)
  ), 'multi-source same session id tasks');
  await waitForUi(firstMcp, `const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]'); return tray?.getAttribute('data-pet-tray-stacked') === 'true' && !!document.querySelector('[data-testid="desktop-pet-overlay-tray-stack-back-1"]');`, 15_000, 'pet_overlay');
  const stackGeometry = await firstMcp.executeJs(`return await (async () => {
    const rootEl = document.querySelector('[data-testid="desktop-pet-overlay-root"]');
    const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]');
    const stack = document.querySelector('[data-testid="desktop-pet-overlay-tray-stack"]');
    const front = document.querySelector('[data-pet-tray-expand="true"]');
    const back = document.querySelector('[data-testid="desktop-pet-overlay-tray-stack-back-1"]');
    const rr = rootEl?.getBoundingClientRect();
    const tr = tray?.getBoundingClientRect();
    const sr = stack?.getBoundingClientRect();
    return {
      root: rr ? { width: rr.width, height: rr.height, top: rr.top, bottom: rr.bottom } : null,
      tray: tr ? { width: tr.width, height: tr.height, top: tr.top, bottom: tr.bottom } : null,
      stack: sr ? { width: sr.width, height: sr.height, top: sr.top, bottom: sr.bottom } : null,
      frontLabel: front?.getAttribute('aria-label') ?? '',
      frontRole: front?.getAttribute('role') ?? '',
      backPointerEvents: back ? getComputedStyle(back).pointerEvents : null,
      backAriaHidden: back?.getAttribute('aria-hidden') ?? null,
    };
  })();`, 'pet_overlay');
  assert.ok(stackGeometry.root && stackGeometry.tray && stackGeometry.stack);
  assert.ok(stackGeometry.stack.height > 0 && stackGeometry.stack.height <= 100);
  assert.ok(stackGeometry.stack.width <= stackGeometry.root.width);
  assert.ok(stackGeometry.stack.top >= 0 && stackGeometry.stack.bottom <= stackGeometry.root.height + 1);
  assert.equal(stackGeometry.frontRole, 'button');
  assert.match(stackGeometry.frontLabel, /2/);
  assert.equal(stackGeometry.backPointerEvents, 'none');

  await clickSelector(firstMcp, '[data-pet-tray-expand="true"]', 'pet_overlay');
  await waitForUi(firstMcp, `
    const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]');
    const cards = Array.from(document.querySelectorAll('[data-pet-tray-item-key]'));
    const claude = cards.find((el) => el.getAttribute('data-pet-source-id') === 'claude-code');
    return tray?.getAttribute('data-pet-tray-expanded') === 'true'
      && cards.length === 2
      && !!claude?.querySelector('[data-testid*="desktop-pet-overlay-tray-unread-dot-"]');
  `, 10_000, 'pet_overlay');
  const expandedGeometry = await firstMcp.executeJs(`return await (async () => {
    const cards = Array.from(document.querySelectorAll('[data-pet-tray-item-key]'));
    const details = cards.map((el) => {
      const title = el.querySelector('[data-testid*="desktop-pet-overlay-tray-title"]') ?? el;
      return {
        key: el.getAttribute('data-pet-tray-item-key'),
        sourceId: el.getAttribute('data-pet-source-id'),
        machineId: el.getAttribute('data-pet-machine-id'),
        attention: el.getAttribute('data-pet-attention'),
        statusIcon: el.querySelector('[data-testid*="desktop-pet-overlay-tray-status-"]')?.getAttribute('data-pet-status-icon') ?? null,
        unreadDot: !!el.querySelector('[data-testid*="desktop-pet-overlay-tray-unread-dot-"]'),
        accent: el.querySelector('[data-testid*="desktop-pet-overlay-tray-source-accent-"]') ? getComputedStyle(el.querySelector('[data-testid*="desktop-pet-overlay-tray-source-accent-"]')).backgroundColor : null,
        textOpacity: title ? getComputedStyle(title).opacity : null,
      };
    });
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    const sr = scroll?.getBoundingClientRect();
    return { details, scroll: sr ? { width: sr.width, height: sr.height, top: sr.top, bottom: sr.bottom } : null };
  })();`, 'pet_overlay');
  assert.equal(expandedGeometry.details.length, 2);
  assert.deepEqual(new Set(expandedGeometry.details.map((entry) => entry.sourceId)), new Set(['codex', 'claude-code']));
  assert.equal(new Set(expandedGeometry.details.map((entry) => entry.key)).size, 2);
  const codexDetail = expandedGeometry.details.find((entry) => entry.sourceId === 'codex');
  const claudeDetail = expandedGeometry.details.find((entry) => entry.sourceId === 'claude-code');
  assert.ok(codexDetail && claudeDetail);
  assert.equal(codexDetail.statusIcon, 'clock');
  assert.equal(codexDetail.accent, 'rgb(104, 168, 121)');
  assert.equal(claudeDetail.accent, 'rgb(152, 118, 84)');
  assert.equal(claudeDetail.unreadDot, true);
  assert.equal(claudeDetail.attention, 'unread');
  assert.equal(codexDetail.textOpacity, '1');
  assert.ok(expandedGeometry.scroll && expandedGeometry.scroll.width > 0 && expandedGeometry.scroll.height > 0);

  // Clicking the unread Claude card in the hidden overlay fails open and must keep unread.
  const cardClicked = await firstMcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-pet-source-id="claude-code"]');
    if (!el) return false;
    el.click();
    await new Promise((resolve) => setTimeout(resolve, 650));
    return true;
  })();`, 'pet_overlay');
  assert.equal(cardClicked, true);
  snapshot = await getSnapshot(firstMcp);
  const claudeAfterFailure = snapshot.sessions.find((session) => session.sourceId === 'claude-code' && session.sessionId === 'shared-session');
  assert.equal(claudeAfterFailure?.unread, true, 'failed hidden external open must preserve unread');
  assert.equal(snapshot.sessions.some((session) => session.sourceId === 'codex' && session.sessionId === 'shared-session'), true);

  // Pet click collapses expanded tray; Escape also collapses without removing tasks.
  await click(firstMcp, 'desktop-pet-overlay-hitbox', 'pet_overlay');
  await waitForUi(firstMcp, `const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]'); return tray?.getAttribute('data-pet-tray-expanded') === 'false' && !!document.querySelector('[data-testid="desktop-pet-overlay-tray-stack"]');`, 8_000, 'pet_overlay');
  snapshot = await getSnapshot(firstMcp);
  assert.equal(snapshot.sessions.length, 2);
  await clickSelector(firstMcp, '[data-pet-tray-expand="true"]', 'pet_overlay');
  await waitForUi(firstMcp, `return document.querySelector('[data-testid="desktop-pet-overlay-tray"]')?.getAttribute('data-pet-tray-expanded') === 'true';`, 8_000, 'pet_overlay');
  await firstMcp.executeJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true;`, 'pet_overlay');
  await waitForUi(firstMcp, `const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]'); return tray?.getAttribute('data-pet-tray-open') === 'true' && tray?.getAttribute('data-pet-tray-expanded') === 'false' && !!document.querySelector('[data-testid="desktop-pet-overlay-tray-stack"]');`, 8_000, 'pet_overlay');
  snapshot = await getSnapshot(firstMcp);
  assert.equal(snapshot.sessions.length, 2);

  // Add more synthetic tasks so the expanded list scrolls and later tasks stay reachable.
  for (const event of [
    { source: 'claude-code', sharedRoot: claudeSharedRoot, session: 'claude-failed', run: 'run-claude-failed', events: [['started', 'Failed Claude task', 1], ['failed', '', 2]] },
    { source: 'codex', sharedRoot: codexSharedRoot, session: 'codex-running', run: 'run-codex-running', events: [['started', 'Running Codex task', 1]] },
    { source: 'codex', sharedRoot: codexSharedRoot, session: 'codex-wait-2', run: 'run-codex-wait-2', events: [['started', 'Second waiting task', 1], ['waiting', '', 2]] },
  ]) {
    for (const [kind, title, sequence] of event.events) {
      emitExternalEvent({
        tsxBin, source: event.source, sharedRoot: event.sharedRoot,
        session: event.session, run: event.run, sequence, kind, title: title || undefined, env: bridgeEnv,
      });
    }
  }
  for (let index = 0; index < 7; index += 1) {
    emitExternalEvent({
      tsxBin, source: 'codex', sharedRoot: codexSharedRoot,
      session: `extra-task-${index}`, run: `run-extra-${index}`, sequence: 1, kind: 'started',
      title: `Extra synthetic task ${index + 1}`, env: bridgeEnv,
    });
  }
  const totalTasks = 12;
  await waitForSnapshot(firstMcp, (value) => value.sessions.length >= totalTasks, 'twelve synthetic tasks');
  await waitForUi(firstMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= 1;`, 15_000, 'pet_overlay');
  await clickSelector(firstMcp, '[data-pet-tray-expand="true"]', 'pet_overlay');
  await waitForUi(firstMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= ${totalTasks};`, 15_000, 'pet_overlay');
  const scrollMetrics = await firstMcp.executeJs(`return await (async () => {
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    if (!scroll) return null;
    const before = { scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight };
    const cards = Array.from(document.querySelectorAll('[data-pet-tray-item-key]'));
    const last = cards.at(-1);
    last?.scrollIntoView({ block: 'nearest' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const sr = scroll.getBoundingClientRect();
    const lr = last?.getBoundingClientRect();
    return {
      ...before,
      cardCount: cards.length,
      lastVisible: !!lr && lr.top >= sr.top - 1 && lr.bottom <= sr.bottom + 1,
    };
  })();`, 'pet_overlay');
  assert.ok(scrollMetrics && scrollMetrics.cardCount >= totalTasks);
  assert.ok(scrollMetrics.scrollHeight > scrollMetrics.clientHeight, `expected scrollable tray: ${JSON.stringify(scrollMetrics)}`);
  assert.equal(scrollMetrics.lastVisible, true);

  // Maximum 224px overlay: expanded multi-task scroll midway, theme switch, data refresh, then
  // complete the original unread-card action; the hidden open failure must preserve unread.
  await navigate(firstMcp, '/settings/pets', 'settings-pets-companion-size-slider-value');
  assert.equal(await textOf(firstMcp, 'settings-pets-companion-size-slider-value'), sizeAfter);
  await new Promise((resolve) => setTimeout(resolve, 350));
  await waitForUi(firstMcp, `const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]'); return tray?.getAttribute('data-pet-tray-expanded') === 'true' && !!document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');`, 10_000, 'pet_overlay');
  await waitForUi(firstMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= ${totalTasks};`, 10_000, 'pet_overlay');
  const midwayScroll = await firstMcp.executeJs(`return await (async () => {
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    if (!scroll) return null;
    const max = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const target = Math.floor(max / 2);
    scroll.scrollTop = target;
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 160));
    const unread = document.querySelector('[data-pet-tray-item-key][data-pet-source-id="claude-code"][data-pet-run-id="run-claude-shared"]');
    const sr = scroll.getBoundingClientRect();
    const ur = unread?.getBoundingClientRect();
    return {
      max,
      target,
      scrollTop: scroll.scrollTop,
      scrollHeight: scroll.scrollHeight,
      clientHeight: scroll.clientHeight,
      unreadFound: !!unread,
      unreadCount: document.querySelectorAll('[data-testid*="desktop-pet-overlay-tray-unread-dot-"]').length,
      unreadRect: ur ? { top: ur.top, bottom: ur.bottom } : null,
      scrollRect: { top: sr.top, bottom: sr.bottom },
      unreadVisible: !!ur && ur.top >= sr.top - 1 && ur.bottom <= sr.bottom + 1,
    };
  })();`, 'pet_overlay');
  assert.ok(midwayScroll && midwayScroll.max > 0 && midwayScroll.scrollHeight > midwayScroll.clientHeight, `expected scrollable default-size tray: ${JSON.stringify(midwayScroll)}`);
  assert.ok(midwayScroll.scrollTop > 0 && midwayScroll.scrollTop < midwayScroll.max, `expected midway scroll: ${JSON.stringify(midwayScroll)}`);
  assert.equal(midwayScroll.unreadVisible, true, `unread card should be visible at midway scroll: ${JSON.stringify(midwayScroll)}`);

  const lightThemeText = await selectThemeOption(firstMcp, 'light');
  assert.equal(lightThemeText, themeTexts.light);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const afterThemeScroll = await firstMcp.executeJs(`return await (async () => {
    const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]');
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    const count = document.querySelectorAll('[data-pet-tray-item-key]').length;
    return { expanded: tray?.getAttribute('data-pet-tray-expanded') ?? null, scrollTop: scroll?.scrollTop ?? -1, count };
  })();`, 'pet_overlay');
  assert.equal(afterThemeScroll.expanded, 'true', 'theme switch must not collapse the expanded tray');
  assert.equal(afterThemeScroll.scrollTop, midwayScroll.scrollTop, 'theme switch must preserve the tray scroll position');
  assert.ok(afterThemeScroll.count >= totalTasks);

  emitExternalEvent({
    tsxBin, source: 'codex', sharedRoot: codexSharedRoot,
    session: 'refresh-task', run: 'run-refresh-task', sequence: 1, kind: 'started',
    title: 'Refresh synthetic task', env: bridgeEnv,
  });
  await waitForSnapshot(firstMcp, (value) => value.sessions.length >= totalTasks + 1, 'refresh task visible');
  await waitForUi(firstMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= ${totalTasks + 1};`, 15_000, 'pet_overlay');
  const afterRefreshScroll = await firstMcp.executeJs(`return await (async () => {
    const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]');
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    return { expanded: tray?.getAttribute('data-pet-tray-expanded') ?? null, scrollTop: scroll?.scrollTop ?? -1, count: document.querySelectorAll('[data-pet-tray-item-key]').length };
  })();`, 'pet_overlay');
  assert.equal(afterRefreshScroll.expanded, 'true', 'activity refresh must not collapse the expanded tray');
  assert.equal(afterRefreshScroll.scrollTop, midwayScroll.scrollTop, 'activity refresh must preserve the tray scroll position');

  const completionClick = await firstMcp.executeJs(`return await (async () => {
    const scroll = document.querySelector('[data-testid="desktop-pet-overlay-tray-scroll"]');
    const card = document.querySelector('[data-pet-tray-item-key][data-pet-source-id="claude-code"][data-pet-run-id="run-claude-shared"]');
    if (!scroll || !card) return null;
    const sr = scroll.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const beforeScrollTop = scroll.scrollTop;
    card.click();
    await new Promise((resolve) => setTimeout(resolve, 700));
    return {
      beforeScrollTop,
      afterScrollTop: scroll.scrollTop,
      visible: cr.top >= sr.top - 1 && cr.bottom <= sr.bottom + 1,
      expanded: document.querySelector('[data-testid="desktop-pet-overlay-tray"]')?.getAttribute('data-pet-tray-expanded') ?? null,
    };
  })();`, 'pet_overlay');
  assert.ok(completionClick, 'unread card and scroll container must be present');
  assert.equal(completionClick.visible, true, 'original unread card must remain visible after theme switch and refresh');
  assert.equal(completionClick.expanded, 'true');
  assert.equal(completionClick.afterScrollTop, completionClick.beforeScrollTop);
  snapshot = await getSnapshot(firstMcp);
  assert.equal(
    snapshot.sessions.find((session) => session.sourceId === 'claude-code' && session.sessionId === 'shared-session')?.unread,
    true,
    'failed open after theme switch and refresh must preserve unread',
  );

  // Restore the persisted dark theme and maximum 224px size before restart verification.
  await selectThemeOption(firstMcp, 'dark');
  await setTrackFraction(firstMcp, 'settings-pets-companion-size-slider-track', 1);
  await waitForUi(firstMcp, `return document.querySelector('[data-testid="settings-pets-companion-size-slider-value"]')?.textContent === ${JSON.stringify(sizeAfter)};`);
  await waitForUi(firstMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true && Math.round(s.logicalSize.width) === 488 && Math.round(s.logicalSize.height) === 563; })();`, 10_000);
  const restoredMaxBounds = await readOverlayBounds(firstMcp);
  assert.ok(restoredMaxBounds.sprite && Math.abs(restoredMaxBounds.sprite.width - 224) < 0.5, `restored maximum sprite width should be 224px: ${JSON.stringify(restoredMaxBounds)}`);
  assert.ok(restoredMaxBounds.hitbox && Math.abs(restoredMaxBounds.hitbox.width - 224) < 1, `restored maximum hitbox width should be 224px: ${JSON.stringify(restoredMaxBounds)}`);
  await waitForLocalSettings(firstMcp, 'settings.petsCompanionWidthPx === 224', 'maximum width persisted before restart');
  await new Promise((resolve) => setTimeout(resolve, 250));

  // 5b. In-app pet and desktop overlay switches combine predictably; hiding either never stops tasks.
  const readOverlayWindowState = async (mcp) => mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state');`,
  );
  assert.equal(await ariaChecked(firstMcp, 'settings-pets-overview-in-app-switch'), 'true');
  assert.equal(await ariaChecked(firstMcp, 'settings-pets-overview-desktop-switch'), 'true');
  await click(firstMcp, 'settings-pets-overview-desktop-switch');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]'); return el?.getAttribute('aria-checked') === 'false';`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const overlayOffState = await readOverlayWindowState(firstMcp);
  assert.equal(overlayOffState?.visible, false, 'desktop overlay switch off must hide the overlay');
  snapshot = await getSnapshot(firstMcp);
  assert.ok(snapshot.sessions.length >= totalTasks + 1, 'desktop overlay off must not stop tasks');
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'shared-session' && session.sourceId === 'claude-code')?.unread, true);

  await click(firstMcp, 'settings-pets-overview-desktop-switch');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]'); return el?.getAttribute('aria-checked') === 'true';`);
  await waitForUi(firstMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true; })();`, 8_000);
  await waitForUi(firstMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= 1;`, 10_000, 'pet_overlay');
  await waitForUi(firstMcp, `return document.querySelector('[data-testid="desktop-pet-overlay-tray"]')?.getAttribute('data-pet-tray-stacked') === 'true';`, 10_000, 'pet_overlay');

  await click(firstMcp, 'settings-pets-overview-in-app-switch');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]'); return el?.getAttribute('aria-checked') === 'false';`);
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]'); return el?.getAttribute('aria-checked') === 'false' && el?.getAttribute('aria-disabled') === 'true';`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const overlayPetsOffState = await readOverlayWindowState(firstMcp);
  assert.equal(overlayPetsOffState?.visible, false, 'in-app pets off must hide the overlay even if desktop override was enabled');
  snapshot = await getSnapshot(firstMcp);
  assert.ok(snapshot.sessions.length >= totalTasks + 1, 'hiding the pet must not stop tasks');
  assert.equal(snapshot.sessions.find((session) => session.sessionId === 'shared-session' && session.sourceId === 'claude-code')?.unread, true);

  await click(firstMcp, 'settings-pets-overview-in-app-switch');
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]'); return el?.getAttribute('aria-checked') === 'true';`);
  await waitForUi(firstMcp, `const el = document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]'); return el?.getAttribute('aria-checked') === 'true' && el?.getAttribute('aria-disabled') !== 'true';`);
  await waitForUi(firstMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true; })();`, 8_000);
  const switchCombination = {
    overlayOffVisible: overlayOffState?.visible ?? null,
    petsOffVisible: overlayPetsOffState?.visible ?? null,
    restoredVisible: true,
    tasksPreserved: snapshot.sessions.length,
  };

  // 6. Close and verify hidden audit; restart and verify local settings/preferences/tasks restore.
  await navigate(firstMcp, '/settings/pets', 'settings-pets-companion-size-slider-value');
  const persistedOpacity = await textOf(firstMcp, 'settings-pets-desktop-overlay-capsule-opacity-value');
  await waitForUi(firstMcp, `return !!document.querySelector('[data-testid="settings-pets-animation-speed-waving-value"]');`);
  const persistedSpeed = await textOf(firstMcp, 'settings-pets-animation-speed-waving-value');

  const firstClose = await firstLaunch.close();
  const firstAudit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(firstAudit.filter((event) => event?.event === 'violation').length, 0, 'first hidden launch must have no audit violations');
  assert.ok(firstAudit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));
  assert.ok(
    firstAudit.some((event) => event?.event === 'intent' && event?.action === 'notification.blocked'),
    'a signed-out user with enabled local reminders must reach the hidden notification substitute',
  );
  firstMcp.close();
  firstMcp = null;

  secondLaunch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: process.env,
    startupMarker: path.join(root, 'startup-second.json'),
  });
  await secondLaunch.waitForReady(30_000);
  secondMcp = await connectMcp();

  // Direct route with query on a fresh launch: settings restore and section scrolls after async load.
  await navigate(secondMcp, '/settings/external-sources?section=notifications', 'settings-external-sources-notifications-switch');
  const secondNotificationsSection = await waitForSectionInView(secondMcp, 'settings-external-sources-section-notifications');
  snapshot = await getSnapshot(secondMcp);
  assert.deepEqual(snapshot.notifications, {
    enabled: true, attention: false, terminal: true, showTitles: true,
  });
  assert.equal(await ariaChecked(secondMcp, 'settings-external-sources-notifications-attention-switch'), 'false');
  assert.equal(await ariaChecked(secondMcp, 'settings-external-sources-notifications-show-titles-switch'), 'true');
  assert.ok(snapshot.sessions.length >= totalTasks);
  assert.equal(snapshot.sessions.find((session) => session.sourceId === 'claude-code' && session.sessionId === 'shared-session')?.unread, true);

  await navigate(secondMcp, '/settings/pets', 'settings-pets-companion-size-slider-value');
  assert.equal(await textOf(secondMcp, 'settings-pets-companion-size-slider-value'), sizeAfter);
  const restartedSettings = await readLocalSettings(secondMcp);
  assert.equal(restartedSettings.petsCompanionWidthPx, 224);
  assert.equal(restartedSettings.petsCompanionSizeScale, 1.5);
  assert.equal(await textOf(secondMcp, 'settings-pets-desktop-overlay-capsule-opacity-value'), persistedOpacity);
  assert.equal(await textOf(secondMcp, 'settings-pets-animation-speed-waving-value'), persistedSpeed);
  assert.equal(await textOf(secondMcp, 'settings-theme-selector-trigger'), themeTexts.dark);

  // Hidden overlay restores the stacked tasks after restart and still protects read state.
  await waitForUi(secondMcp, `const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]'); return tray?.getAttribute('data-pet-tray-stacked') === 'true' && !!document.querySelector('[data-testid="desktop-pet-overlay-tray-stack-back-1"]');`, 20_000, 'pet_overlay');
  const restoredStack = await secondMcp.executeJs(`return await (async () => {
    const tray = document.querySelector('[data-testid="desktop-pet-overlay-tray"]');
    return {
      stacked: tray?.getAttribute('data-pet-tray-stacked'),
      expanded: tray?.getAttribute('data-pet-tray-expanded'),
      backLayers: document.querySelectorAll('[data-testid^="desktop-pet-overlay-tray-stack-back-"]').length,
    };
  })();`, 'pet_overlay');
  assert.equal(restoredStack.stacked, 'true');
  assert.equal(restoredStack.expanded, 'false');
  assert.ok(restoredStack.backLayers >= 1);
  await waitForUi(secondMcp, `return (async () => { const s = await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state'); return s?.visible === true && Math.round(s.logicalSize.width) === 488 && Math.round(s.logicalSize.height) === 563; })();`, 10_000);
  const restartedMaxBounds = await readOverlayBounds(secondMcp);
  assert.ok(restartedMaxBounds.sprite && Math.abs(restartedMaxBounds.sprite.width - 224) < 0.5, `restart must restore 224px sprite: ${JSON.stringify(restartedMaxBounds)}`);
  await clickSelector(secondMcp, '[data-pet-tray-expand="true"]', 'pet_overlay');
  await waitForUi(secondMcp, `return document.querySelectorAll('[data-pet-tray-item-key]').length >= ${totalTasks};`, 15_000, 'pet_overlay');
  const restoredCards = await secondMcp.executeJs(`return Array.from(document.querySelectorAll('[data-pet-tray-item-key]')).map((el) => ({ sourceId: el.getAttribute('data-pet-source-id'), key: el.getAttribute('data-pet-tray-item-key'), unreadDot: !!el.querySelector('[data-testid*="desktop-pet-overlay-tray-unread-dot-"]') }));`, 'pet_overlay');
  assert.ok(restoredCards.length >= totalTasks);
  assert.equal(new Set(restoredCards.map((entry) => entry.key)).size, restoredCards.length);
  assert.ok(restoredCards.some((entry) => entry.sourceId === 'claude-code' && entry.unreadDot === true));

  const secondClose = await secondLaunch.close();
  const secondAudit = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(secondAudit.filter((event) => event?.event === 'violation').length, 0, 'second hidden launch must have no audit violations');
  assert.ok(secondAudit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'));

  summary = {
    ok: true,
    root,
    sectionChecks,
    directNotifications,
    notificationsPreferences: snapshot.notifications,
    size: { before: sizeBefore, min: sizeMin, after: sizeAfter },
    minBounds,
    maxBounds,
    restoredMaxBounds,
    restartedMaxBounds,
    opacity: { before: opacityBefore, after: opacityAfter },
    animation: { before: speedBefore, after: speedAfter, preview: [previewBefore, previewPlaying] },
    theme: themeTexts,
    settingsMidScroll,
    afterSettingsRefresh,
    afterSettingsAction,
    stackGeometry,
    expandedSourceIds: expandedGeometry.details.map((entry) => entry.sourceId).sort(),
    scrollMetrics,
    midwayScroll,
    afterThemeScroll,
    afterRefreshScroll,
    completionClick,
    switchCombination,
    restoredStack,
    restoredCards: restoredCards.length,
    firstAuditEvents: firstAudit.length,
    signedOutNotificationsBlocked: firstAudit.filter((event) => event?.event === 'intent' && event?.action === 'notification.blocked').length,
    secondAuditEvents: secondAudit.length,
    firstCloseSnapshots: firstClose.snapshots.length,
    secondCloseSnapshots: secondClose.snapshots.length,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { firstMcp?.close(); } catch {}
  try { secondMcp?.close(); } catch {}
  try { if (firstLaunch?.child && firstLaunch.child.exitCode == null) firstLaunch.child.kill('SIGKILL'); } catch {}
  try { if (secondLaunch?.child && secondLaunch.child.exitCode == null) secondLaunch.child.kill('SIGKILL'); } catch {}
  if (!summary) process.stderr.write(`P1 interaction E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}
