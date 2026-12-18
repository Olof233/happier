import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const requireFromHappier = createRequire(path.join(happierRoot, 'package.json'));
const sharp = requireFromHappier('sharp');
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
} = await import(pathToFileURL(path.join(happierRoot, 'apps/ui/scripts/qa/hiddenTauriLauncher.mjs')).href);

const READY_TIMEOUT_MS = 30_000;
const UI_TIMEOUT_MS = 20_000;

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
          const id = `default-pet-e2e-${++seq}`;
          const response = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error(`MCP timeout for ${command}`));
            }, 25_000);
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
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Unable to connect to Tauri MCP bridge: ${String(lastError)}`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function createSyntheticLegacyAtlasWebp(variant) {
  const width = 1536;
  const height = 2288;
  const raw = Buffer.alloc(width * height * 4);
  const palette = variant === 'jinzhen'
    ? [196, 118, 84]
    : variant === 'jinzhen-v1'
      ? [62, 158, 132]
      : [112, 102, 208];
  const frameCounts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  for (let row = 0; row < frameCounts.length; row += 1) {
    for (let frame = 0; frame < frameCounts[row]; frame += 1) {
      const startX = frame * 192 + 68;
      const startY = row * 208 + 72;
      for (let y = startY; y < startY + 56; y += 1) {
        for (let x = startX; x < startX + 56; x += 1) {
          const offset = (y * width + x) * 4;
          raw[offset] = (palette[0] + row * 5 + frame * 3) % 256;
          raw[offset + 1] = (palette[1] + row * 3 + frame * 5) % 256;
          raw[offset + 2] = (palette[2] + row * 7 + frame * 2) % 256;
          raw[offset + 3] = 255;
        }
      }
    }
  }
  return await sharp(raw, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true })
    .toBuffer();
}

async function writeLegacyPet(petPath, { id, displayName, atlas }) {
  await mkdir(petPath, { recursive: true });
  await writeFile(path.join(petPath, 'pet.json'), JSON.stringify({
    id,
    displayName,
    description: 'Synthetic hidden E2E fixture',
    spriteVersionNumber: 2,
    spritesheetPath: 'spritesheet.webp',
  }), { mode: 0o600 });
  await writeFile(path.join(petPath, 'spritesheet.webp'), atlas, { mode: 0o600 });
}

async function readStorageJson(client, suffix) {
  return await client.executeJs(`return await (async () => {
    const key = Object.keys(localStorage).find((candidate) => candidate.endsWith(${JSON.stringify(suffix)}));
    if (!key) return null;
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  })();`);
}

async function writeStorageJson(client, suffix, value) {
  return await client.executeJs(`return await (async () => {
    const suffix = ${JSON.stringify(suffix)};
    const key = Object.keys(localStorage).find((candidate) => candidate.endsWith(suffix)) || ('mmkv.default\\\\' + suffix);
    localStorage.setItem(key, JSON.stringify(${JSON.stringify(value)}));
    return key;
  })();`);
}

async function removeStorageKey(client, suffix) {
  return await client.executeJs(`return await (async () => {
    const suffix = ${JSON.stringify(suffix)};
    const keys = Object.keys(localStorage).filter((candidate) => candidate.endsWith(suffix));
    for (const key of keys) localStorage.removeItem(key);
    return keys.length;
  })();`);
}

async function waitForUi(client, script, label, timeoutMs = UI_TIMEOUT_MS, windowLabel = 'main') {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let lastValue = undefined;
  while (Date.now() < deadline) {
    try {
      const value = await client.executeJs(`return await (async () => { ${script} })();`, windowLabel);
      lastValue = value;
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`UI condition timed out (${label}, ${windowLabel}): ${script} (last=${JSON.stringify(lastValue)}, error=${lastError?.message ?? 'none'})`);
}

async function navigate(client, route, selector, label = route) {
  await client.executeJs(`window.history.pushState({}, '', ${JSON.stringify(route)}); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 250)); return true;`);
  await waitForUi(client, `return window.location.pathname === ${JSON.stringify(route)} && !!document.querySelector('[data-testid=${JSON.stringify(selector)}]');`, label);
}

async function click(client, testId, windowLabel = 'main') {
  const clicked = await client.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
    if (!el) return false;
    el.click();
    return true;
  })();`, windowLabel);
  assert.equal(clicked, true, `missing click target ${testId} (${windowLabel})`);
}

async function openMascotContextMenu(client) {
  const dispatched = await client.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="desktop-pet-overlay-hitbox"]');
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      buttons: 2,
    }));
    return true;
  })();`, 'pet_overlay');
  assert.equal(dispatched, true, 'missing mascot hitbox for context menu');
  await waitForUi(
    client,
    `return !!document.querySelector('[data-testid="desktop-pet-overlay-context-action-sources"]');`,
    'mascot context menu',
    UI_TIMEOUT_MS,
    'pet_overlay',
  );
}

function auditHasShowIntentReason(closeResult, reason) {
  return closeResult.events.some((event) => event?.event === 'intent'
    && event?.action === 'main_window.show'
    && event?.detail?.source === 'pet_overlay'
    && event?.detail?.reason === reason);
}

function auditHasOverlayQuitIntent(closeResult) {
  return closeResult.events.some((event) => event?.event === 'intent'
    && event?.action === 'app.quit_requested'
    && event?.detail?.source === 'pet_overlay');
}

async function clickDetectedTile(client, displayName) {
  const clicked = await client.executeJs(`return await (async () => {
    const tiles = Array.from(document.querySelectorAll('[data-testid^="settings-pets-detected-tile-"]'));
    const tile = tiles.find((entry) => (entry.textContent || '').includes(${JSON.stringify(displayName)}));
    if (!tile) return { clicked: false, seen: tiles.map((entry) => entry.textContent || '') };
    const pressable = tile.querySelector('[data-testid^="settings-pets-detected-source-"]') || tile;
    pressable.click();
    return { clicked: true, testId: pressable.getAttribute('data-testid') };
  })();`);
  assert.equal(clicked.clicked, true, `detected tile ${displayName} not found (${JSON.stringify(clicked.seen)})`);
  return clicked.testId;
}

async function readOverlayWindowState(client, windowLabel = 'main') {
  return await client.executeJs(`return await window.__TAURI__.core.invoke('desktop_pet_overlay_read_window_state');`, windowLabel);
}

async function waitForWindowState(client, predicate, label, timeoutMs = UI_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      last = await readOverlayWindowState(client, 'main');
      if (last && predicate(last)) return last;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`overlay window state timeout (${label}): last=${JSON.stringify(last)} error=${lastError?.message ?? 'none'}`);
}

async function readSpriteSummary(client, testId = 'desktop-pet-overlay-sprite') {
  return await client.executeJs(`return await (async () => {
    const testId = ${JSON.stringify(testId)};
    const root = document.querySelector('[data-testid="' + testId + '"]');
    if (!root) return { found: false };
    const candidates = [root, ...Array.from(root.querySelectorAll('*'))];
    let img = candidates.find((el) => el.tagName === 'IMG' && (el.currentSrc || el.src)) || null;
    let src = img ? (img.currentSrc || img.src || '') : '';
    if (!src) {
      for (const el of candidates) {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg !== 'none') {
          const match = /url\\(["']?(.*?)["']?\\)/.exec(bg);
          if (match) { src = match[1]; break; }
        }
      }
    }
    const rect = root.getBoundingClientRect();
    let bytes = 0;
    let sha256 = null;
    const dataMatch = /^data:([^;]+);base64,(.*)$/.exec(src);
    if (dataMatch) {
      const binary = atob(dataMatch[2]);
      bytes = binary.length;
      const array = new Uint8Array(bytes);
      for (let index = 0; index < bytes; index += 1) array[index] = binary.charCodeAt(index);
      const digest = await crypto.subtle.digest('SHA-256', array);
      sha256 = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
    const imgStyle = img ? getComputedStyle(img) : null;
    return {
      found: true,
      srcPrefix: src.slice(0, 64),
      sha256,
      bytes,
      naturalWidth: img?.naturalWidth ?? 0,
      naturalHeight: img?.naturalHeight ?? 0,
      complete: img?.complete ?? null,
      imgStyleWidth: imgStyle?.width ?? null,
      imgStyleHeight: imgStyle?.height ?? null,
      imgStyleTransform: imgStyle?.transform ?? null,
      rootRect: { width: rect.width, height: rect.height },
      state: root.getAttribute('data-pet-state'),
    };
  })();`, 'pet_overlay');
}

async function waitForRenderedSprite(client, matcher, label, timeoutMs = UI_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      last = await readSpriteSummary(client);
      if (last.found && matcher(last)) return last;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`overlay sprite timeout (${label}): last=${JSON.stringify(last)} error=${lastError?.message ?? 'none'}`);
}

async function waitForStoredValue(client, suffix, predicate, label, timeoutMs = UI_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readStorageJson(client, suffix);
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`${label}: stored ${suffix} did not match (last=${JSON.stringify(last)})`);
}

function assertAuditClean(closeResult, label) {
  assert.equal(closeResult.events.filter((event) => event?.event === 'violation').length, 0, `${label}: audit violations`);
  assert.ok(closeResult.events.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'), `${label}: sidecar spawned`);
  assert.ok(closeResult.events.some((event) => event?.event === 'lifecycle' && event?.action === 'started'), `${label}: hidden lifecycle started`);
}

function auditHasShowIntent(closeResult) {
  return closeResult.events.some((event) => event?.event === 'intent' && event?.action === 'pet_overlay.show');
}

function auditHasOverlayCreated(closeResult) {
  return closeResult.events.some((event) => event?.event === 'window' && event?.detail?.reason === 'pet_overlay.created');
}

async function launchApp(root, label) {
  const startupMarker = path.join(root, `startup-${label}.json`);
  const launch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: process.env,
    startupMarker,
  });
  await launch.waitForReady(READY_TIMEOUT_MS);
  const mcp = await connectMcp();
  return { launch, mcp };
}

async function closeApp(state, label) {
  const result = await state.launch.close();
  try { state.mcp.close(); } catch {}
  assertAuditClean(result, label);
  return result;
}

async function openPetsSettings(client) {
  await navigate(client, '/settings/pets', 'settings-pets-overview', 'pets settings');
  await waitForUi(client, `return !!document.querySelector('[data-testid="settings-pets-overview-pet-name"]');`, 'overview pet name');
}

async function detectPets(client) {
  await click(client, 'settings-pets-detect-codex-pets');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await waitForUi(
    client,
    `const el = document.querySelector('[data-testid="settings-pets-detect-codex-pets"]'); return !!el && el.getAttribute('aria-busy') !== 'true';`,
    'detect action settled',
  );
}

const mainRoot = await createTemporaryHiddenRoot('happier-sourcepet-default-pet-e2e-');
const prepared = buildHiddenTauriEnvironment({ root: mainRoot, env: process.env, platform: 'darwin' });
await mkdir(prepared.sourceRoot, { recursive: true });
await mkdir(prepared.home, { recursive: true });
const codexPetsRoot = path.join(prepared.sourceRoot, 'codex', 'pets');
const jinzhenPath = path.join(codexPetsRoot, 'jinzhen');
const jinzhenV1Path = path.join(codexPetsRoot, '00-jinzhen-v1');
const jinzhenAtlas = await createSyntheticLegacyAtlasWebp('jinzhen');
const jinzhenV1Atlas = await createSyntheticLegacyAtlasWebp('jinzhen-v1');
await writeLegacyPet(jinzhenPath, { id: 'jinzhen', displayName: 'Jinzhen Synthetic', atlas: jinzhenAtlas });
await writeLegacyPet(jinzhenV1Path, { id: 'jinzhen-v1', displayName: 'Jinzhen V1 Synthetic', atlas: jinzhenV1Atlas });
const jinzhenHash = sha256(jinzhenAtlas);
const jinzhenV1Hash = sha256(jinzhenV1Atlas);
const blinkAssetHash = sha256(await readFile(path.join(happierRoot, 'apps/ui/sources/assets/pets/blink/spritesheet.webp')));

let active = null;
let summary = null;
try {
  // Launch 1: fresh cold start with no clicks. Both legacy fixtures are discoverable; directory
  // ordering puts jinzhen-v1 first, so the selected identity must match exact petId === 'jinzhen'.
  active = await launchApp(mainRoot, 'first');
  let windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen',
    'fresh cold start selects jinzhen',
  );
  const firstJinzhenSprite = await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenHash
      && sprite.naturalWidth === 1536
      && sprite.naturalHeight === 2288
      && sprite.state === 'idle',
    'fresh jinzhen rendered',
  );
  const ratio = Number.parseFloat(firstJinzhenSprite.imgStyleHeight) / Number.parseFloat(firstJinzhenSprite.imgStyleWidth);
  assert.ok(Math.abs(ratio - 2288 / 1536) < 0.01, `legacy atlas must render at 2288/1536 aspect, got ${ratio} (${JSON.stringify(firstJinzhenSprite)})`);
  const firstLocal = (await readStorageJson(active.mcp, 'local-settings')) ?? {};
  assert.equal(firstLocal.petsEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(firstLocal.desktopPetOverlayEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(firstLocal.petsSelectedPetOverride?.kind ?? 'inherit', 'inherit');

  // Single click with no active tasks is a visual reaction only: it neither expands a tray nor
  // requests the main window (mascot-click would be recorded as a hidden main_window.show intent).
  const mainRouteBeforeIdleClick = await active.mcp.executeJs(`return window.location.pathname + window.location.search;`);
  await click(active.mcp, 'desktop-pet-overlay-hitbox', 'pet_overlay');
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(
    await active.mcp.executeJs(`return !!document.querySelector('[data-testid="desktop-pet-overlay-tray"]');`, 'pet_overlay'),
    false,
    'idle single click must not open a tray without tasks',
  );
  assert.equal(
    await active.mcp.executeJs(`return window.location.pathname + window.location.search;`),
    mainRouteBeforeIdleClick,
    'idle single click must not navigate or open the main window',
  );

  // Right-click "Hide pet" is ephemeral: it hides the overlay for this app session without writing
  // a persistent disable override. The tray Show action restores the same pet without persisting.
  await openMascotContextMenu(active.mcp);
  assert.equal(
    await active.mcp.executeJs(`return document.querySelector('[data-testid="desktop-pet-overlay-context-action-tuck"]') === null;`, 'pet_overlay'),
    true,
    'legacy persistent tuck action must be replaced by the temporary hide action',
  );
  await click(active.mcp, 'desktop-pet-overlay-context-action-hide', 'pet_overlay');
  await waitForWindowState(active.mcp, (state) => state.visible === false, 'context menu hide temporarily hides overlay');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const localSettingsDuringTempHide = (await readStorageJson(active.mcp, 'local-settings')) ?? {};
  assert.equal(localSettingsDuringTempHide.desktopPetOverlayEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(localSettingsDuringTempHide.petsEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(localSettingsDuringTempHide.petsSelectedPetOverride?.kind ?? 'inherit', 'inherit');
  const trayRestoreEvent = await active.mcp.executeJs(`return await (async () => {
    const eventApi = window.__TAURI__?.event;
    if (!eventApi || typeof eventApi.emit !== 'function') return 'missing-event-api';
    await eventApi.emit('desktop_toggle_desktop_pet_requested', null);
    return 'emitted';
  })();`);
  assert.equal(trayRestoreEvent, 'emitted', 'the native tray Show event must be available in the hidden main window');
  await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen',
    'tray Show restores the temporarily hidden overlay',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenHash && sprite.state === 'idle',
    'temporarily hidden sprite restored from tray',
  );
  const localSettingsAfterTrayRestore = (await readStorageJson(active.mcp, 'local-settings')) ?? {};
  assert.equal(localSettingsAfterTrayRestore.desktopPetOverlayEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(localSettingsAfterTrayRestore.petsEnabledOverride ?? 'inherit', 'inherit');
  assert.equal(localSettingsAfterTrayRestore.petsSelectedPetOverride?.kind ?? 'inherit', 'inherit');

  // Right-click menu parity: Sources & sessions opens the external-sources route through
  // the trusted main-window request path; Quit records only an intent in hidden mode.
  await openMascotContextMenu(active.mcp);
  await click(active.mcp, 'desktop-pet-overlay-context-action-sources', 'pet_overlay');
  await waitForUi(
    active.mcp,
    `return window.location.pathname === '/settings/external-sources'
      && window.location.search.includes('section=sources')
      && !!document.querySelector('[data-testid="settings-external-sources-screen"]');`,
    'context menu opens sources and sessions',
  );

  await openPetsSettings(active.mcp);
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent ?? '';`), 'Jinzhen Synthetic');
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]')?.getAttribute('aria-checked');`), 'true');
  await detectPets(active.mcp);
  await waitForUi(active.mcp, `return !!document.querySelector('[data-testid^="settings-pets-detected-tile-"]');`, 'detected tiles visible');
  const v1TileTestId = await clickDetectedTile(active.mcp, 'Jinzhen V1 Synthetic');
  assert.ok(v1TileTestId.includes('detected-source'), `unexpected detected tile test id ${v1TileTestId}`);
  windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen-v1',
    'switch to jinzhen-v1',
  );
  const v1Sprite = await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenV1Hash && sprite.naturalWidth === 1536 && sprite.naturalHeight === 2288,
    'jinzhen-v1 rendered',
  );
  assert.notEqual(v1Sprite.sha256, jinzhenHash);
  const selectedV1Settings = await waitForStoredValue(
    active.mcp,
    'local-settings',
    (settings) => settings.petsSelectedPetOverride?.kind === 'detectedCodexHome'
      && settings.petsSelectedPetOverride?.sourceKey === windowState.desktopLocalPet.sourceKey,
    'detected jinzhen-v1 override persisted',
  );
  assert.equal(selectedV1Settings.petsEnabledOverride, 'inherit');

  await click(active.mcp, 'settings-pets-built-in-source-blink');
  windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'builtIn'
      && state.desktopLocalPet?.petId === 'blink',
    'switch to built-in Blink',
  );
  const blinkSprite = await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.srcPrefix.includes('blink') || sprite.sha256 === blinkAssetHash,
    'Blink rendered',
  );
  assert.notEqual(blinkSprite.sha256, jinzhenHash);
  const selectedBlinkSettings = await waitForStoredValue(
    active.mcp,
    'local-settings',
    (settings) => settings.petsSelectedPetOverride?.kind === 'builtIn'
      && settings.petsSelectedPetOverride?.petId === 'blink',
    'built-in override persisted locally',
  );
  assert.equal(selectedBlinkSettings.petsEnabledOverride, 'inherit');

  // Switch back to jinzhen-v1 via the already discovered tile; this selection must survive restart.
  await clickDetectedTile(active.mcp, 'Jinzhen V1 Synthetic');
  windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen-v1',
    'switch back to jinzhen-v1',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenV1Hash,
    'jinzhen-v1 rendered again',
  );
  const v1SourceKey = windowState.desktopLocalPet.sourceKey;
  await openMascotContextMenu(active.mcp);
  await click(active.mcp, 'desktop-pet-overlay-context-action-quit', 'pet_overlay');
  await new Promise((resolve) => setTimeout(resolve, 250));
  // Leave the pet temporarily hidden when this process exits: a restart must still show it.
  await openMascotContextMenu(active.mcp);
  await click(active.mcp, 'desktop-pet-overlay-context-action-hide', 'pet_overlay');
  await waitForWindowState(active.mcp, (state) => state.visible === false, 'temporary hide before first launch restart');
  const firstAudit = await closeApp(active, 'first launch');
  active = null;
  assert.equal(auditHasShowIntent(firstAudit), true, 'ordinary hidden overlay show intent must be recorded');
  assert.equal(auditHasShowIntentReason(firstAudit, 'open-sources'), true, 'context menu sources action must request the main window with open-sources intent');
  assert.equal(auditHasShowIntentReason(firstAudit, 'mascot-click'), false, 'single click with no tasks must never request the main window');
  assert.ok(firstAudit.events.some((event) => event?.event === 'intent' && event?.action === 'pet_overlay.hide_requested'), 'temporary hide must pass through the native overlay bridge');
  assert.equal(auditHasOverlayQuitIntent(firstAudit), true, 'context menu quit action must record a hidden quit intent without exiting');
  assert.ok(firstAudit.events.some((event) => event?.event === 'intent' && event?.action === 'pet_overlay.level' && event?.detail?.alwaysOnTop === false), 'overlay must use normal non-top level');

  // Launch 2: explicit user selection and the temporarily hidden pet both restore across restart.
  active = await launchApp(mainRoot, 'second');
  windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen-v1'
      && state.desktopLocalPet?.sourceKey === v1SourceKey,
    'restart preserves explicit jinzhen-v1',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenV1Hash,
    'restart preserves jinzhen-v1 sprite',
  );
  const persistedAfterRestart = await waitForStoredValue(
    active.mcp,
    'local-settings',
    (settings) => settings.petsSelectedPetOverride?.kind === 'detectedCodexHome'
      && settings.petsSelectedPetOverride?.sourceKey === v1SourceKey,
    'restart preserves local detected override',
  );
  assert.equal(persistedAfterRestart.petsEnabledOverride, 'inherit');
  assert.equal(persistedAfterRestart.desktopPetOverlayEnabledOverride ?? 'inherit', 'inherit');

  // Simulate the old trial build's persisted defaults: account Blink default, pets disabled,
  // overlay disabled, and empty inherit local overrides. No local-pet-sources cache either.
  const legacyLocalSettings = await readStorageJson(active.mcp, 'local-settings');
  const legacySettingsRecord = await readStorageJson(active.mcp, 'settings');
  await writeStorageJson(active.mcp, 'local-settings', {
    ...(legacyLocalSettings ?? {}),
    petsEnabledOverride: 'inherit',
    desktopPetOverlayEnabledOverride: 'inherit',
    petsSelectedPetOverride: { kind: 'inherit' },
  });
  await writeStorageJson(active.mcp, 'settings', {
    ...(legacySettingsRecord && typeof legacySettingsRecord === 'object' && 'settings' in legacySettingsRecord
      ? legacySettingsRecord
      : { version: null }),
    settings: {
      ...((legacySettingsRecord && typeof legacySettingsRecord === 'object' && 'settings' in legacySettingsRecord
        ? legacySettingsRecord.settings
        : legacySettingsRecord) ?? {}),
      petsEnabled: false,
      petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
      petsDesktopOverlayDefaultEnabled: false,
    },
  });
  await removeStorageKey(active.mcp, 'local-pet-sources-v1');
  // WebKit flushes localStorage asynchronously; let the synthetic defaults reach disk before closing.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const secondAudit = await closeApp(active, 'second launch');
  active = null;

  // Launch 3: old defaults upgrade to automatic jinzhen without clicks; then explicitly close it.
  active = await launchApp(mainRoot, 'third');
  windowState = await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen',
    'legacy defaults upgrade to jinzhen',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenHash && sprite.naturalHeight === 2288,
    'legacy upgrade renders jinzhen',
  );
  await openPetsSettings(active.mcp);
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent ?? '';`), 'Jinzhen Synthetic');
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]')?.getAttribute('aria-checked');`), 'true');
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]')?.getAttribute('aria-checked');`), 'true');
  await click(active.mcp, 'settings-pets-overview-desktop-switch');
  await waitForUi(active.mcp, `return document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]')?.getAttribute('aria-checked') === 'false';`, 'overlay switch off');
  await waitForWindowState(active.mcp, (state) => state.visible === false, 'explicit overlay disable hides overlay');
  const disabledSettings = await waitForStoredValue(
    active.mcp,
    'local-settings',
    (settings) => settings.desktopPetOverlayEnabledOverride === 'disabled',
    'explicit disable persisted',
  );
  assert.equal(disabledSettings.petsEnabledOverride, 'inherit');
  const thirdAudit = await closeApp(active, 'third launch');
  active = null;
  assert.equal(auditHasShowIntent(thirdAudit), true);

  // Launch 4: explicit close survives restart; discovery settles but must not recreate/show overlay.
  active = await launchApp(mainRoot, 'fourth');
  await openPetsSettings(active.mcp);
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]')?.getAttribute('aria-checked');`), 'true');
  assert.equal(await active.mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-desktop-switch"]')?.getAttribute('aria-checked');`), 'false');
  await waitForWindowState(active.mcp, (state) => state.visible === false && state.desktopLocalPet?.petId === 'jinzhen', 'disabled restart remains hidden with selected payload');
  const disabledAfterRestart = await readStorageJson(active.mcp, 'local-settings');
  assert.equal(disabledAfterRestart.desktopPetOverlayEnabledOverride, 'disabled');
  assert.equal(disabledAfterRestart.petsSelectedPetOverride.kind, 'inherit');
  const fourthAudit = await closeApp(active, 'fourth launch');
  active = null;
  assert.equal(auditHasShowIntent(fourthAudit), false, 'explicitly disabled restart must not request showing the overlay');
  assert.equal(auditHasOverlayCreated(fourthAudit), false, 'explicitly disabled restart must not create the overlay window');

  // Separate isolated root: a broken legacy jinzhen falls back to Blink (not fuzzy jinzhen-v1),
  // recovers on repair/re-detect, falls back again when missing, and recovers when restored.
  const recoveryRoot = await createTemporaryHiddenRoot('happier-sourcepet-default-pet-recovery-e2e-');
  const recoveryPrepared = buildHiddenTauriEnvironment({ root: recoveryRoot, env: process.env, platform: 'darwin' });
  await mkdir(recoveryPrepared.sourceRoot, { recursive: true });
  await mkdir(recoveryPrepared.home, { recursive: true });
  const recoveryPetsRoot = path.join(recoveryPrepared.sourceRoot, 'codex', 'pets');
  const recoveryJinzhen = path.join(recoveryPetsRoot, 'jinzhen');
  const recoveryV1 = path.join(recoveryPetsRoot, 'jinzhen-v1');
  const recoveryBackup = path.join(recoveryRoot, 'jinzhen-backup');
  await writeLegacyPet(recoveryV1, { id: 'jinzhen-v1', displayName: 'Jinzhen V1 Recovery', atlas: jinzhenV1Atlas });
  await mkdir(recoveryJinzhen, { recursive: true });
  await writeFile(path.join(recoveryJinzhen, 'pet.json'), JSON.stringify({
    id: 'jinzhen',
    displayName: 'Broken Jinzhen',
    description: 'Synthetic broken fixture',
    spriteVersionNumber: 2,
    spritesheetPath: 'spritesheet.webp',
  }), { mode: 0o600 });
  await writeFile(path.join(recoveryJinzhen, 'spritesheet.webp'), Buffer.from('not a valid image'), { mode: 0o600 });

  active = await launchApp(recoveryRoot, 'recovery');
  await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'builtIn'
      && state.desktopLocalPet?.petId === 'blink',
    'broken jinzhen falls back to Blink rather than jinzhen-v1',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.srcPrefix.includes('blink') || sprite.sha256 === blinkAssetHash,
    'fallback Blink rendered',
  );
  await openPetsSettings(active.mcp);
  await detectPets(active.mcp);
  await waitForUi(active.mcp, `return document.querySelector('[data-testid="settings-pets-overview-pet-name"]')?.textContent === 'Blink';`, 'broken package overview Blink');
  await writeLegacyPet(recoveryJinzhen, { id: 'jinzhen', displayName: 'Recovered Jinzhen', atlas: jinzhenAtlas });
  await detectPets(active.mcp);
  await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen',
    'repaired jinzhen recovers without restart',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenHash && sprite.naturalHeight === 2288,
    'recovered jinzhen rendered',
  );
  await rename(recoveryJinzhen, recoveryBackup);
  await detectPets(active.mcp);
  await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'builtIn'
      && state.desktopLocalPet?.petId === 'blink',
    'missing jinzhen falls back to Blink',
  );
  await rename(recoveryBackup, recoveryJinzhen);
  await detectPets(active.mcp);
  await waitForWindowState(
    active.mcp,
    (state) => state.visible === true
      && state.desktopLocalPet?.kind === 'detectedCodexHome'
      && state.desktopLocalPet?.petId === 'jinzhen',
    'restored missing jinzhen recovers without restart',
  );
  await waitForRenderedSprite(
    active.mcp,
    (sprite) => sprite.sha256 === jinzhenHash,
    'restored jinzhen rendered',
  );
  const recoveryAudit = await closeApp(active, 'recovery launch');
  active = null;
  assert.equal(auditHasShowIntent(recoveryAudit), true);
  await rm(recoveryRoot, { recursive: true, force: true });

  summary = {
    ok: true,
    firstJinzhenSprite: {
      sha256: firstJinzhenSprite.sha256,
      naturalWidth: firstJinzhenSprite.naturalWidth,
      naturalHeight: firstJinzhenSprite.naturalHeight,
      imageAspect: ratio,
    },
    firstAuditEvents: firstAudit.events.length,
    secondAuditEvents: secondAudit.events.length,
    thirdAuditEvents: thirdAudit.events.length,
    fourthAuditEvents: fourthAudit.events.length,
    recoveryAuditEvents: recoveryAudit.events.length,
    defaultIdentity: { kind: windowState.desktopLocalPet.kind, petId: windowState.desktopLocalPet.petId },
    switchedToDetected: 'jinzhen-v1',
    switchedToBuiltIn: 'blink',
    explicitDisableSurvivedRestart: true,
    brokenMissingRepairRecovered: true,
    showIntentRecorded: auditHasShowIntent(firstAudit),
    contextMenuSourcesIntentRecorded: auditHasShowIntentReason(firstAudit, 'open-sources'),
    idleClickRequestedMainWindow: auditHasShowIntentReason(firstAudit, 'mascot-click'),
    temporaryHideRestoredFromTray: localSettingsAfterTrayRestore.desktopPetOverlayEnabledOverride ?? 'inherit',
    temporaryHideRestoredOnRestart: true,
    contextMenuQuitIntentRecorded: auditHasOverlayQuitIntent(firstAudit),
    contextMenuQuitDidNotExit: true,
    disabledRestartShowIntent: auditHasShowIntent(fourthAudit),
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { active?.mcp?.close(); } catch {}
  try { if (active?.launch?.child && active.launch.child.exitCode == null) active.launch.child.kill('SIGKILL'); } catch {}
  if (summary) await rm(mainRoot, { recursive: true, force: true });
  else process.stderr.write(`Default pet hidden E2E failed at root ${mainRoot}\n`);
}
