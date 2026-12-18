import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const happierRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const executablePath = process.argv[2] ?? path.join(happierRoot, 'apps/ui/src-tauri/target/debug/happier-desktop-dev');
const nativeClaudePath = path.join(
  happierRoot,
  'node_modules',
  '@anthropic-ai',
  'claude-agent-sdk-darwin-arm64',
  'claude',
);
const {
  buildHiddenTauriEnvironment,
  createTemporaryHiddenRoot,
  launchHiddenTauriDesktop,
  readHiddenTauriAudit,
  queueHiddenTauriDirectoryPick,
  queueHiddenTauriExecutablePick,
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
          // Expo Router can keep an inactive route screen mounted with zero geometry after a
          // notification click pushes '/' again. Test queries must target the presented element,
          // never the hidden inactive copy.
          const withPresentedQueries = `const __visQueryAll = (selector, root = document) => Array.from(root.querySelectorAll(selector)).filter((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            const style = getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden';
          });
          const __visQuery = (selector, root = document) => __visQueryAll(selector, root)[0] ?? null;
          ` + script.replace(/\bdocument\.querySelectorAll\(/g, '__visQueryAll(').replace(/\bdocument\.querySelector\(/g, '__visQuery(');
          const response = await this.command('execute_js', { script: withPresentedQueries, windowLabel });
          if (response.error) throw new Error(response.error);
          return response.data;
        },
        close() { try { ws.close(); } catch {} },
      };
    } catch (error) { lastError = error; }
  }
  throw new Error(`Unable to connect to Tauri MCP bridge: ${String(lastError)}`);
}

async function expectFileMissing(file) {
  await assert.rejects(stat(file), (error) => error && error.code === 'ENOENT');
}

async function captureReviewScreenshot(client, filename) {
  if (!reviewScreenshotDir) return;
  const response = await client.command('capture_native_screenshot', {
    format: 'png',
    windowLabel: 'main',
  });
  assert.equal(response.success, true, `synthetic review capture failed: ${response.error ?? 'unknown error'}`);
  const dataUrl = response.data;
  assert.equal(typeof dataUrl, 'string');
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  assert.ok(match, 'hidden WebView capture must return a PNG data URL');
  const bytes = Buffer.from(match[1], 'base64');
  assert.deepEqual(Array.from(bytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(bytes.length > 1024, 'captured synthetic page must contain rendered pixels');
  const target = path.join(reviewScreenshotDir, filename);
  await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
  reviewScreenshots.push(target);
}

async function inspectElements(client, ids) {
  return await client.executeJs(`return await (async () => {
    const ids = ${JSON.stringify(ids)};
    const describe = (testId) => {
      const matches = document.querySelectorAll('[data-testid="' + testId + '"]');
      const el = matches[0];
      if (!el) return { found: false, count: 0 };
      const r = el.getBoundingClientRect();
      let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        const pr = p.getBoundingClientRect();
        if (s.overflowX !== 'visible') { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
        if (s.overflowY !== 'visible') { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
      }
      left = Math.max(left, 0); top = Math.max(top, 0);
      right = Math.min(right, window.innerWidth); bottom = Math.min(bottom, window.innerHeight);
      const clipWidth = Math.max(0, right - left), clipHeight = Math.max(0, bottom - top);
      const cx = clipWidth > 0 ? (left + right) / 2 : -1;
      const cy = clipHeight > 0 ? (top + bottom) / 2 : -1;
      const hit = cx >= 0 && cy >= 0 && cx < window.innerWidth && cy < window.innerHeight ? document.elementFromPoint(cx, cy) : null;
      const style = getComputedStyle(el);
      return {
        found: true,
        count: matches.length,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
        clipped: { left, top, right, bottom, width: clipWidth, height: clipHeight, centerX: cx, centerY: cy },
        fits: r.width > 0.5 && r.height > 0.5 && clipWidth >= r.width - 1 && clipHeight >= r.height - 1,
        hitTestPass: Boolean(hit) && (hit === el || el.contains(hit) || hit.contains(el)),
        hitTestId: hit && hit.closest ? (hit.closest('[data-testid]')?.getAttribute('data-testid') ?? null) : null,
        text: (el.textContent || '').slice(0, 1000),
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
        userSelect: (style.userSelect || style.webkitUserSelect || style.getPropertyValue('user-select') || style.getPropertyValue('-webkit-user-select') || ''),
        descendantSelectable: Array.from(el.querySelectorAll('*')).some((child) => {
          const childStyle = getComputedStyle(child);
          const value = childStyle.userSelect || childStyle.webkitUserSelect || childStyle.getPropertyValue('user-select') || childStyle.getPropertyValue('-webkit-user-select') || '';
          return /text|contain/.test(value);
        }),
        whiteSpace: style.whiteSpace,
        backgroundColor: style.backgroundColor,
        color: style.color,
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    };
    const elements = {};
    for (const id of ids) elements[id] = describe(id);
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      elements,
    };
  })();`);
}

function assertHittable(elements, testId, label) {
  const item = elements[testId];
  assert.ok(item && item.found, `${label}: ${testId} must exist`);
  assert.equal(item.fits, true, `${label}: ${testId} must be fully inside ancestor/viewport clipping (${JSON.stringify(item.rect)} -> ${JSON.stringify(item.clipped)})`);
  assert.equal(item.hitTestPass, true, `${label}: ${testId} center must hit the control (hit=${item.hitTestId})`);
  return item;
}

async function resizeHiddenWindow(client, width, height, label) {
  const response = await client.command('resize_window', { width, height, windowId: 'main', logical: true });
  assert.equal(response.success, true, `${label}: hidden window resize to ${width}x${height} must succeed: ${JSON.stringify(response.error)}`);
  await waitForUi(client, `return Math.abs(window.innerWidth - ${width}) <= 1 && Math.abs(window.innerHeight - ${height}) <= 1 && Math.abs(window.devicePixelRatio - 2) <= 0.5;`, 10_000);
  await new Promise((resolve) => setTimeout(resolve, 260));
  const viewport = await client.executeJs(`return { width: window.innerWidth, height: window.innerHeight };`);
  assert.equal(viewport.width, width, `${label}: viewport width must be ${width}`);
  assert.equal(viewport.height, height, `${label}: viewport height must be ${height}`);
}

async function assertNewSessionLayout(client, width, height, label, expected = {}) {
  const ids = [
    'desktop-local-workspace-home',
    'desktop-local-workspace-hero',
    'desktop-local-workspace-title',
    'desktop-local-workspace-status',
    'desktop-local-workspace-body',
    'desktop-local-workspace-sidebar',
    'desktop-local-workspace-sidebar-list',
    'desktop-local-workspace-main',
    'desktop-local-workspace-quick-actions',
    'desktop-local-workspace-open-pets',
    'desktop-local-workspace-open-sources',
    'desktop-local-workspace-open-settings',
    'desktop-local-workspace-back-to-list',
    'desktop-local-chat-new',
    'desktop-local-chat-new-session-scroll',
    'desktop-local-chat-setup',
    'desktop-local-chat-cwd-input',
    'desktop-local-chat-pick-dir',
    'desktop-local-chat-provider-options',
    'desktop-local-chat-provider-codex',
    'desktop-local-chat-provider-claude-code',
    'desktop-local-chat-provider-opencode',
    'desktop-local-chat-composer',
    'desktop-local-chat-input',
    'desktop-local-chat-send',
  ];
  const measured = await inspectElements(client, ids);
  const e = measured.elements;
  assert.equal(measured.viewport.width, width, `${label}: measured width must match`);
  assert.equal(measured.viewport.height, height, `${label}: measured height must match`);
  assert.ok(measured.documentScrollWidth <= width + 1, `${label}: page must not overflow horizontally`);
  assert.ok(e['desktop-local-workspace-hero'].rect.height <= 56, `${label}: compact title bar must stay single-row compact, got ${e['desktop-local-workspace-hero'].rect.height}`);
  assert.ok(e['desktop-local-workspace-title'].rect.bottom <= e['desktop-local-workspace-hero'].rect.bottom + 1, `${label}: title must fit in compact header`);
  assert.ok(e['desktop-local-workspace-status'].rect.bottom <= e['desktop-local-workspace-hero'].rect.bottom + 1, `${label}: status must fit in compact header`);
  assert.ok(Math.abs((e['desktop-local-workspace-title'].rect.top + e['desktop-local-workspace-title'].rect.bottom) / 2 - (e['desktop-local-workspace-status'].rect.top + e['desktop-local-workspace-status'].rect.bottom) / 2) <= 8, `${label}: title and status must share one compact row`);

  if (expected.narrowList) {
    assert.equal(e['desktop-local-workspace-sidebar'].found, true, `${label}: narrow list must show sidebar`);
    assert.equal(e['desktop-local-workspace-main'].found, false, `${label}: narrow list must not show conversation pane beside it`);
    assert.ok(e['desktop-local-workspace-sidebar'].rect.width >= width - 1, `${label}: narrow list must use full window width`);
    assertHittable(e, 'desktop-local-chat-new', label);
    assertHittable(e, 'desktop-local-workspace-open-pets', label);
    assertHittable(e, 'desktop-local-workspace-open-sources', label);
    assertHittable(e, 'desktop-local-workspace-open-settings', label);
    return measured;
  }

  if (expected.narrowDetail) {
    assert.equal(e['desktop-local-workspace-sidebar'].found, false, `${label}: narrow detail must replace sidebar rather than stack it above`);
    assert.equal(e['desktop-local-workspace-main'].found, true, `${label}: narrow detail must show main pane`);
    assert.ok(e['desktop-local-workspace-main'].rect.width >= width - 1, `${label}: narrow detail must use full window width`);
    assertHittable(e, 'desktop-local-workspace-back-to-list', label);
  } else {
    const sidebar = e['desktop-local-workspace-sidebar'];
    const main = e['desktop-local-workspace-main'];
    assert.equal(sidebar.found, true, `${label}: wide layout must show sidebar`);
    assert.equal(main.found, true, `${label}: wide layout must show main pane`);
    assert.ok(sidebar.rect.width >= 200 && sidebar.rect.width <= 235, `${label}: sidebar width must stay 200-235px, got ${sidebar.rect.width}`);
    assert.ok(sidebar.rect.width / width <= 0.30, `${label}: sidebar must stay narrow (ratio ${sidebar.rect.width / width})`);
    assert.ok(main.rect.width >= width - 236 - 1, `${label}: right pane must receive remaining width`);
    if (width === 800) assert.ok(main.rect.width >= 550, `${label}: default 800px right pane must be at least 550px, got ${main.rect.width}`);
    assert.ok(Math.abs(main.rect.left - sidebar.rect.right) <= 1, `${label}: sidebar and main must be adjacent`);
    assert.ok(Math.abs(sidebar.rect.left) <= 1 && Math.abs(main.rect.right - width) <= 1, `${label}: panes must fill the window edges`);
    assert.equal(e['desktop-local-workspace-body'].rect.width, width, `${label}: body must fill window width`);
    assertHittable(e, 'desktop-local-chat-new', label);
    assertHittable(e, 'desktop-local-workspace-open-pets', label);
    assertHittable(e, 'desktop-local-workspace-open-sources', label);
    assertHittable(e, 'desktop-local-workspace-open-settings', label);
  }

  const providerIds = ['desktop-local-chat-provider-codex', 'desktop-local-chat-provider-claude-code', 'desktop-local-chat-provider-opencode'];
  const providerBoxes = providerIds.map((id) => assertHittable(e, id, label));
  for (const box of providerBoxes) {
    assert.ok(box.rect.width >= 96, `${label}: assistant option must keep usable width (${box.rect.width})`);
    assert.ok(box.rect.bottom <= e['desktop-local-chat-composer'].rect.top + 1, `${label}: assistant option must not intersect composer`);
  }
  const providerTops = providerBoxes.map((box) => box.rect.top);
  assert.ok(Math.max(...providerTops) - Math.min(...providerTops) <= 2, `${label}: all three assistant options must stay in one row`);
  assertHittable(e, 'desktop-local-chat-cwd-input', label);
  assertHittable(e, 'desktop-local-chat-pick-dir', label);
  assert.ok(e['desktop-local-chat-cwd-input'].rect.width >= 180, `${label}: folder input must remain usable`);
  assertHittable(e, 'desktop-local-chat-input', label);
  assertHittable(e, 'desktop-local-chat-send', label);
  assert.ok(e['desktop-local-chat-composer'].rect.bottom <= height + 1, `${label}: composer must stay inside viewport`);
  assert.ok(e['desktop-local-chat-new-session-scroll'].rect.bottom <= e['desktop-local-chat-composer'].rect.top + 1, `${label}: scrollable new-session area must end above composer`);
  return measured;
}

async function assertConversationLayout(client, width, height, label, expected = {}) {
  const ids = [
    'desktop-local-workspace-home',
    'desktop-local-workspace-hero',
    'desktop-local-workspace-body',
    'desktop-local-workspace-sidebar',
    'desktop-local-workspace-main',
    'desktop-local-workspace-back-to-list',
    'desktop-local-chat-active-title',
    'desktop-local-chat-status',
    'desktop-local-chat-folder-path-toggle',
    'desktop-local-chat-handoff-toggle',
    'desktop-local-chat-messages',
    'desktop-local-chat-composer',
    'desktop-local-chat-input',
    'desktop-local-chat-send',
    'desktop-local-chat-message-text',
  ];
  const measured = await inspectElements(client, ids);
  const e = measured.elements;
  assert.equal(measured.viewport.width, width, `${label}: measured width must match`);
  assert.equal(measured.viewport.height, height, `${label}: measured height must match`);
  assert.ok(measured.documentScrollWidth <= width + 1, `${label}: conversation must not overflow horizontally`);
  assert.ok(e['desktop-local-workspace-hero'].rect.height <= 56, `${label}: compact title bar must stay single-row compact`);
  if (expected.narrowDetail) {
    assert.equal(e['desktop-local-workspace-sidebar'].found, false, `${label}: narrow conversation must hide the list`);
    assert.ok(e['desktop-local-workspace-main'].rect.width >= width - 1, `${label}: narrow conversation must fill width`);
    assertHittable(e, 'desktop-local-workspace-back-to-list', label);
  } else {
    const sidebar = e['desktop-local-workspace-sidebar'];
    const main = e['desktop-local-workspace-main'];
    assert.ok(sidebar.found && main.found, `${label}: wide conversation must keep both panes`);
    assert.ok(sidebar.rect.width >= 200 && sidebar.rect.width <= 235, `${label}: sidebar stays 200-235px (got ${sidebar.rect.width}, main=${main.rect.width}, viewport=${measured.viewport.width})`);
    assert.ok(sidebar.rect.width / width <= 0.30, `${label}: sidebar stays narrow`);
    assert.ok(main.rect.width >= width - 236 - 1, `${label}: conversation gets remaining width`);
    if (width === 800) assert.ok(main.rect.width >= 550, `${label}: default conversation right pane at least 550px`);
    assert.ok(Math.abs(main.rect.left - sidebar.rect.right) <= 1, `${label}: panes must be adjacent`);
  }
  assertHittable(e, 'desktop-local-chat-active-title', label);
  assertHittable(e, 'desktop-local-chat-status', label);
  assertHittable(e, 'desktop-local-chat-folder-path-toggle', label);
  assertHittable(e, 'desktop-local-chat-handoff-toggle', label);
  assertHittable(e, 'desktop-local-chat-input', label);
  assertHittable(e, 'desktop-local-chat-send', label);
  assert.ok(e['desktop-local-chat-composer'].rect.bottom <= height + 1, `${label}: composer must stay inside viewport`);
  assert.ok(e['desktop-local-chat-messages'].rect.bottom <= e['desktop-local-chat-composer'].rect.top + 1, `${label}: transcript must end above composer`);
  assert.ok(e['desktop-local-chat-messages'].rect.height >= 80, `${label}: transcript needs usable height`);
  const msg = e['desktop-local-chat-message-text'];
  assert.ok(msg && msg.found, `${label}: assistant message text must exist`);
  assert.ok(/text|contain/.test(msg.userSelect) || msg.descendantSelectable, `${label}: message text must be selectable (userSelect=${msg.userSelect}, descendant=${msg.descendantSelectable})`);
  return measured;
}

function parseRgbColor(value) {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(String(value));
  assert.ok(match, `expected rgb color, got ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r, g, b]) {
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(foreground, background) {
  const first = relativeLuminance(parseRgbColor(foreground));
  const second = relativeLuminance(parseRgbColor(background));
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

async function waitForUiTolerant(client, script, timeoutMs = 15_000, windowLabel = 'main') {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await client.executeJs(`return await (async () => { ${script} })();`, windowLabel)) return true;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`UI condition timed out (tolerant, ${windowLabel}): ${script}${lastError ? ` (${lastError.message})` : ''}`);
}

async function navigateWorkspaceRoute(client, route) {
  await client.executeJs(`if (window.location.pathname !== ${JSON.stringify(route)}) {
    window.history.pushState({}, '', ${JSON.stringify(route)});
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  return true;`);
  await new Promise((resolve) => setTimeout(resolve, 250));
}

async function ensureAppearanceScreen(client) {
  await navigateWorkspaceRoute(client, '/settings/appearance');
  await waitForUi(client, `return window.location.pathname === '/settings/appearance' && !!document.querySelector('[data-testid="settings-theme-selector-trigger"]');`);
}

async function selectThemePreference(client, preference) {
  await ensureAppearanceScreen(client);
  await click(client, 'settings-theme-selector-trigger');
  const optionTestId = `dropdown-option-${preference}`;
  await waitForUi(client, `return !!document.querySelector('[data-testid="${optionTestId}"]');`);
  await click(client, optionTestId);
  await new Promise((resolve) => setTimeout(resolve, 300));
}

async function selectTextSizePreference(client, sizeId) {
  await ensureAppearanceScreen(client);
  await click(client, 'settings-appearance-textSize-select');
  const optionTestId = `dropdown-option-${sizeId}`;
  await waitForUi(client, `return !!document.querySelector('[data-testid="${optionTestId}"]');`);
  await click(client, optionTestId);
  await waitForUi(client, `return !document.querySelector('[data-testid="${optionTestId}"]');`);
}

async function selectLanguagePreference(client, nativeName, postReloadMarker) {
  await navigateWorkspaceRoute(client, '/settings/language');
  await waitForUi(client, `return window.location.pathname === '/settings/language' && __visQueryAll('[role="button"]').some((el) => (el.textContent || '').trim() === ${JSON.stringify(nativeName)});`);
  const clicked = await client.executeJs(`return await (async () => {
    const option = __visQueryAll('[role="button"]').find((el) => (el.textContent || '').trim() === ${JSON.stringify(nativeName)});
    if (!option) return false;
    option.click();
    return true;
  })();`);
  assert.equal(clicked, true, `language option ${nativeName} must be clickable`);
  await waitForUi(client, `return !!document.querySelector('[data-testid="web-modal-confirm"]');`);
  await click(client, 'web-modal-confirm');
  await waitForUiTolerant(client, `return document.body && (document.body.textContent || '').includes(${JSON.stringify(postReloadMarker)});`, 20_000);
  await new Promise((resolve) => setTimeout(resolve, 350));
}

async function openWorkspaceHome(client, label) {
  await navigateWorkspaceRoute(client, '/');
  await waitForUi(client, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-workspace-home"]') && !!document.querySelector('[data-testid="desktop-local-chat-new"]');`);
  await new Promise((resolve) => setTimeout(resolve, 250));
}

async function assertWorkspaceAppearance(client, expected, labels, label) {
  const observed = await client.executeJs(`const home = __visQuery('[data-testid="desktop-local-workspace-home"]');
    const title = __visQuery('[data-testid="desktop-local-workspace-title"]');
    const status = __visQuery('[data-testid="desktop-local-workspace-status"]');
    const newSession = __visQuery('[data-testid="desktop-local-chat-new"]');
    return {
      background: home ? getComputedStyle(home).backgroundColor : null,
      foreground: title ? getComputedStyle(title).color : null,
      newSessionText: newSession ? (newSession.textContent || '') : '',
      statusText: status ? (status.textContent || '') : '',
      titleText: title ? (title.textContent || '') : '',
    };`);
  assert.ok(observed.background, `${label}: home background must exist`);
  assert.ok(observed.foreground, `${label}: title color must exist`);
  const [r, g, b] = parseRgbColor(observed.background);
  const average = (r + g + b) / 3;
  if (expected.theme === 'dark') {
    assert.ok(average < 80, `${label}: dark theme background must be dark, got ${observed.background}`);
  } else {
    assert.ok(average > 200, `${label}: light theme background must be light, got ${observed.background}`);
  }
  const contrast = contrastRatio(observed.foreground, observed.background);
  assert.ok(contrast >= 4.5, `${label}: title contrast must remain readable, got ${contrast.toFixed(2)}`);
  assert.ok(observed.newSessionText.includes(labels.newSession), `${label}: expected ${labels.newSession} action, got ${observed.newSessionText}`);
  assert.ok(observed.statusText.includes(labels.status), `${label}: expected ${labels.status} status, got ${observed.statusText}`);
  assert.equal(observed.titleText, 'Happier Local', `${label}: workspace title must stay stable`);
}

async function scrollIntoViewAndAssertHittable(client, testId, label) {
  await client.executeJs(`const el = document.querySelector('[data-testid="${testId}"]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest' }); return true;`);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const measured = await inspectElements(client, [testId]);
  return assertHittable(measured.elements, testId, label);
}

function fakeRegularCodexCliSource(requestLogPath) {
  return `const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const requestLogPath = ${JSON.stringify(requestLogPath)};
if (args.includes('--help') || args.includes('--version')) {
  process.stdout.write('codex-cli 0.0.0\\n');
  process.exit(0);
}
try { fs.appendFileSync(requestLogPath, JSON.stringify({ event: 'spawn', args, pid: process.pid }) + '\\n'); } catch {}
let activeThreadId = 'codex-regular-thread-1';
let turnCounter = 0;
let heldTurnId = null;
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try { fs.appendFileSync(requestLogPath, JSON.stringify({ event: 'request', method: msg.method, params: msg.params ?? null }) + '\\n'); } catch {}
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
    if (heldTurnId) {
      send({ method: 'turn/completed', params: { threadId: activeThreadId, turn: { id: heldTurnId, status: 'interrupted' } } });
      heldTurnId = null;
    }
    return;
  }
  if (msg.method === 'turn/start') {
    turnCounter += 1;
    const turnId = 'turn-regular-' + turnCounter;
    const input = Array.isArray(params.input) ? params.input : [];
    const text = input.map((item) => typeof item?.text === 'string' ? item.text : '').join('\\n');
    const reply = 'Regular Codex CLI reply. Prompt chars: ' + String(text.length) + '.';
    send({ id, result: { turn: { id: turnId }, threadId: params.threadId ?? activeThreadId } });
    if (text.includes('hold-running')) {
      const grandchild = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try { fs.appendFileSync(requestLogPath, JSON.stringify({ event: 'grandchild', pid: grandchild.pid, parentPid: process.pid, text }) + '\\n'); } catch {}
    }
    if (text.includes('cancel-me') || text.includes('hold-running')) {
      heldTurnId = turnId;
      send({ method: 'turn/started', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId } } });
      return;
    }
    const replyDelayMs = text.includes('Alpha request from Codex') ? 1200 : 15;
    setTimeout(() => {
      send({ method: 'turn/started', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId } } });
      send({ method: 'item/agentMessage/delta', params: { threadId: params.threadId ?? activeThreadId, turnId, itemId: 'regular-item-1', delta: reply } });
      send({ method: 'item/completed', params: { threadId: params.threadId ?? activeThreadId, turnId, item: { id: 'regular-item-1', type: 'agentMessage', text: reply } } });
      send({ method: 'turn/completed', params: { threadId: params.threadId ?? activeThreadId, turn: { id: turnId, status: 'completed' } } });
    }, replyDelayMs);
    return;
  }
  if (id !== undefined) send({ id, result: {} });
});
`;
}

function fakeOpenCodeAcpSource(promptLogPath, spawnLogPath) {
  return `const fs = require('node:fs');
const readline = require('node:readline');
const promptLogPath = ${JSON.stringify(promptLogPath)};
const spawnLogPath = ${JSON.stringify(spawnLogPath)};
try { fs.appendFileSync(spawnLogPath, JSON.stringify({ event: 'spawn', pid: process.pid }) + '\\n'); } catch {}
const sessionId = 'opencode-acp-native-1';
let pendingPrompt = null;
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
    if (prompt.includes('permission')) {
      const grandchild = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try { fs.appendFileSync(spawnLogPath, JSON.stringify({ event: 'grandchild', pid: grandchild.pid, parentPid: process.pid }) + '\\n'); } catch {}
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking approval. ' } } },
      });
      send({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'tool-1', kind: 'execute', title: 'Run synthetic command', rawInput: { command: 'echo synthetic' } },
          options: [
            { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject_once', kind: 'reject_once', name: 'Reject' },
          ],
        },
      });
      pendingPrompt = { id };
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OpenCode ACP reply.' } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'session/cancel') return;
  if (id === 'perm-1' && pendingPrompt) {
    const allowed = JSON.stringify(msg).includes('allow_once');
    if (allowed) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OpenCode ACP reply.' } } } });
      send({ jsonrpc: '2.0', id: pendingPrompt.id, result: { stopReason: 'end_turn' } });
    } else {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Denied by user.' } } } });
      send({ jsonrpc: '2.0', id: pendingPrompt.id, result: { stopReason: 'cancelled' } });
    }
    pendingPrompt = null;
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
});
`;
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const entry of value) collectStrings(entry, out);
  else if (value && typeof value === 'object') for (const entry of Object.values(value)) collectStrings(entry, out);
  return out;
}

const root = await createTemporaryHiddenRoot('happier-desktop-local-workspace-e2e-');
const reviewScreenshotDir = process.env.SOURCEPET_REVIEW_SCREENSHOT_DIR
  ? path.resolve(process.env.SOURCEPET_REVIEW_SCREENSHOT_DIR)
  : null;
const reviewScreenshots = [];
if (reviewScreenshotDir) await mkdir(reviewScreenshotDir, { recursive: true, mode: 0o700 });
const workDir = path.join(root, 'synthetic-workspace');
const fakeBinDir = path.join(root, 'synthetic-bin');
const codexRequestLog = path.join(root, 'codex-regular-requests.jsonl');
const openCodePromptLog = path.join(root, 'opencode-acp-prompts.log');
const openCodeSpawnLog = path.join(root, 'opencode-acp-spawns.jsonl');
const claudeRequestLog = path.join(root, 'claude-sse-requests.jsonl');
await mkdir(workDir, { recursive: true });
await mkdir(fakeBinDir, { recursive: true });
const fakeCodex = path.join(fakeBinDir, 'codex');
const fakeOpenCode = path.join(fakeBinDir, 'opencode');
const fakeCodexBody = path.join(root, 'synthetic-codex-cli.cjs');
const fakeOpenCodeBody = path.join(root, 'synthetic-opencode-acp.cjs');
await writeFile(fakeCodexBody, fakeRegularCodexCliSource(codexRequestLog), 'utf8');
await writeFile(fakeOpenCodeBody, fakeOpenCodeAcpSource(openCodePromptLog, openCodeSpawnLog), 'utf8');
await writeFile(fakeCodex, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeCodexBody)} "$@"\n`, 'utf8');
await writeFile(fakeOpenCode, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeOpenCodeBody)} "$@"\n`, 'utf8');
await chmod(fakeCodex, 0o755);
await chmod(fakeOpenCode, 0o755);

let claudeRequestCount = 0;
const claudeSseServer = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk.toString();
  if (request.url?.includes('count_tokens')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ input_tokens: 1 }));
    return;
  }
  if (!request.url?.includes('/v1/messages')) {
    response.writeHead(404);
    response.end('{}');
    return;
  }
  claudeRequestCount += 1;
  await writeFile(claudeRequestLog, `${JSON.stringify({ url: request.url, body: JSON.parse(body) })}\n`, { flag: 'a' }).catch(() => {});
  const input = JSON.parse(body);
  const message = {
    id: `msg_local_${claudeRequestCount}`,
    type: 'message',
    role: 'assistant',
    model: input.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const contentEvents = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude SSE reply.' } },
  ];
  for (const event of [
    { type: 'message_start', message },
    ...contentEvents,
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
});
await new Promise((resolve) => claudeSseServer.listen(0, '127.0.0.1', resolve));
const claudeAddress = claudeSseServer.address();
assert.ok(claudeAddress && typeof claudeAddress === 'object');
const claudeBaseUrl = `http://127.0.0.1:${claudeAddress.port}`;

const launchEnv = {
  ...process.env,
  PATH: `${fakeBinDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
  ANTHROPIC_BASE_URL: claudeBaseUrl,
  ANTHROPIC_API_KEY: 'local-test-key',
  ANTHROPIC_AUTH_TOKEN: undefined,
  CLAUDE_CODE_OAUTH_TOKEN: undefined,
  CLAUDECODE: undefined,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
};
const prepared = buildHiddenTauriEnvironment({
  root,
  env: launchEnv,
  platform: 'darwin',
});
await mkdir(prepared.home, { recursive: true });
await mkdir(prepared.sourceRoot, { recursive: true });

const sourcesFile = path.join(prepared.home, '.happier', 'external-sources', 'sources.json');
const localChatRoot = path.join(prepared.home, '.happier', 'local-chat');
const oldTrayStateFile = path.join(
  prepared.home,
  'Library',
  'Application Support',
  'dev.happier.app.publicdev',
  'tray-state.json',
);
const oldTrayStateContent = `${JSON.stringify({
  labels: { quit: 'Old localized quit' },
  taskParams: { target: { kind: 'local' }, surface: 'desktop.ui', mode: 'user', channel: 'publicdev' },
  updates: { label: 'Old update available', enabled: true },
  relayNames: { 'https://old-relay.example.test': 'Old relay' },
  startAtLogin: true,
}, null, 2)}\n`;
await mkdir(path.dirname(oldTrayStateFile), { recursive: true });
await writeFile(oldTrayStateFile, oldTrayStateContent, 'utf8');
let launch = null;
let mcp = null;
let summary = null;

async function waitForUi(client, script, timeoutMs = 15_000, windowLabel = 'main') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.executeJs(`return await (async () => { ${script} })();`, windowLabel)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`UI condition timed out (${windowLabel}): ${script}`);
}

async function invokeLocal(client, method, payload = {}) {
  const result = await client.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_sourcepet_local_request', { method: ${JSON.stringify(method)}, payload: ${JSON.stringify(payload)} });`,
  );
  if (result && typeof result === 'object' && result.success === false) {
    throw new Error(`local RPC ${method} failed: ${result.error}`);
  }
  return result;
}

async function click(client, testId) {
  const ok = await client.executeJs(`return await (async () => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; el.click(); return true; })();`);
  assert.equal(ok, true, `missing click target ${testId}`);
}

async function setInput(client, testId, value) {
  const ok = await client.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="${testId}"]');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })();`);
  assert.equal(ok, true, `missing input ${testId}`);
}

async function snapshotSession(client, sessionId) {
  const snapshot = await invokeLocal(client, protocol.LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT, {});
  assert.equal(snapshot.ok, true);
  return snapshot.sessions.find((entry) => entry.id === sessionId) ?? snapshot.sessions[0];
}

async function waitForSession(client, sessionId, predicateScript, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = await snapshotSession(client, sessionId);
    if (session && await client.executeJs(`const session = ${JSON.stringify(session)}; ${predicateScript}`)) {
      return session;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`session condition timed out: ${predicateScript}`);
}

async function waitForAnySession(client, predicateScript, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await invokeLocal(client, protocol.LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT, {});
    if (snapshot.ok) {
      for (const session of snapshot.sessions) {
        if (await client.executeJs(`const session = ${JSON.stringify(session)}; ${predicateScript}`)) {
          return session;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`any session condition timed out: ${predicateScript}`);
}

async function readPreviewText(client) {
  await waitForUi(client, `return !!document.querySelector('[data-testid="desktop-local-chat-handoff-preview-text"]');`, 20_000);
  const text = await client.executeJs(`return document.querySelector('[data-testid="desktop-local-chat-handoff-preview-text"]')?.textContent ?? '';`);
  assert.ok(text.length > 0, 'handoff preview text must not be empty');
  return text;
}

async function waitForMessageText(client, substring, minimumCount = 1, timeoutMs = 25_000) {
  await waitForUi(client, `return Array.from(document.querySelectorAll('[data-testid="desktop-local-chat-message-text"]')).filter((el) => (el.textContent ?? '').includes(${JSON.stringify(substring)})).length >= ${minimumCount};`, timeoutMs);
}

async function sendFromComposer(client, text) {
  await setInput(client, 'desktop-local-chat-input', text);
  await waitForUi(client, `const el = document.querySelector('[data-testid="desktop-local-chat-send"]'); return el && !el.disabled;`);
  await click(client, 'desktop-local-chat-send');
  await waitForUi(client, `const el = document.querySelector('[data-testid="desktop-local-chat-input"]'); return el && el.value === '';`);
}

async function assertDefaultLocalWorkspace(client, label) {
  await waitForUi(client, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-workspace-home"]');`);
  const state = await client.executeJs(`return {
    pathname: window.location.pathname,
    hasHome: !!document.querySelector('[data-testid="desktop-local-workspace-home"]'),
    hasTitle: !!document.querySelector('[data-testid="desktop-local-workspace-title"]'),
    hasStatus: !!document.querySelector('[data-testid="desktop-local-workspace-status"]'),
    hasNewSession: !!document.querySelector('[data-testid="desktop-local-chat-new"]'),
    hasOpenPets: !!document.querySelector('[data-testid="desktop-local-workspace-open-pets"]'),
    hasOpenSources: !!document.querySelector('[data-testid="desktop-local-workspace-open-sources"]'),
    hasOpenSettings: !!document.querySelector('[data-testid="desktop-local-workspace-open-settings"]'),
    hasSecondaryReminderNav: !!document.querySelector('[data-testid="desktop-local-workspace-open-reminders"]'),
    hasSecondaryBackupNav: !!document.querySelector('[data-testid="desktop-local-workspace-open-backups"]'),
    hasSecondaryDiagnosticsNav: !!document.querySelector('[data-testid="desktop-local-workspace-open-diagnostics"]'),
    hasSecondaryMigrationNav: !!document.querySelector('[data-testid="desktop-local-workspace-open-migration"]'),
    hasSessionsSummaryCard: !!document.querySelector('[data-testid="desktop-local-workspace-sessions-summary"]'),
    hasWelcome: !!document.querySelector('[data-testid="unauth-shell-route-welcome"]'),
    hasBrandHero: !!document.querySelector('[data-testid="brand-hero-get-started"]'),
    bodyText: document.body.textContent ?? '',
  };`);
  assert.equal(state.pathname, '/', `${label}: default pathname must be /`);
  assert.equal(state.hasHome, true, `${label}: default route must render the local workspace home`);
  assert.equal(state.hasTitle, true, `${label}: local workspace title missing`);
  assert.equal(state.hasStatus, true, `${label}: local-only status badge missing`);
  assert.equal(state.hasNewSession, true, `${label}: local chat new-session action missing`);
  for (const key of ['hasOpenPets', 'hasOpenSources', 'hasOpenSettings']) {
    assert.equal(state[key], true, `${label}: missing one-click local link (${key})`);
  }
  for (const key of ['hasSecondaryReminderNav', 'hasSecondaryBackupNav', 'hasSecondaryDiagnosticsNav', 'hasSecondaryMigrationNav', 'hasSessionsSummaryCard']) {
    assert.equal(state[key], false, `${label}: secondary navigation must stay out of the narrow sidebar (${key})`);
  }
  assert.equal(state.hasWelcome, false, `${label}: welcome/login route must not render by default`);
  assert.equal(state.hasBrandHero, false, `${label}: brand hero onboarding must not render by default`);

  const snapshot = await invokeLocal(client, protocol.EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT);
  assert.equal(snapshot.ok, true, `${label}: local snapshot must succeed offline`);
  assert.deepEqual(
    snapshot.sources.map((source) => [source.id, source.enabled]),
    [['codex', false], ['claude-code', false], ['claude-cowork', false], ['opencode', false]],
    `${label}: clean-install virtual presets must stay disabled`,
  );
  assert.equal(snapshot.sessions.length, 0, `${label}: blank install must have no external sessions`);
  await waitForUi(client, `const el = document.querySelector('[data-testid="desktop-local-workspace-open-sources"]'); const label = el?.getAttribute('aria-label') ?? ''; return label.includes('0') && label.includes('4');`);
  await expectFileMissing(sourcesFile);
}

async function waitForBlockedNotifications(auditFile, minimum, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let count = 0;
  while (Date.now() < deadline) {
    const audit = await readHiddenTauriAudit(auditFile);
    count = audit.filter((event) => event?.event === 'intent' && event?.action === 'notification.blocked').length;
    if (count >= minimum) return count;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Expected at least ${minimum} blocked local notification(s), observed ${count}`);
}

async function assertAuditClean(auditFile, label, options = {}) {
  const expectProbe = options.expectProbe !== false;
  const audit = await readHiddenTauriAudit(auditFile);
  assert.equal(audit.filter((event) => event?.event === 'violation').length, 0, `${label}: hidden window audit must have no violations`);
  const networkAttempts = audit.filter((event) => event?.event === 'intent' && event?.action === 'network.attempt');
  const probeAttempts = networkAttempts.filter((event) => (
    event?.detail?.origin === 'https://audit-probe.invalid'
    && event?.detail?.path === '/synthetic'
  ));
  const unexpectedNetworkAttempts = networkAttempts.filter((event) => !probeAttempts.includes(event));
  assert.equal(
    probeAttempts.length,
    expectProbe ? 1 : 0,
    `${label}: the controlled synthetic network probe must be captured exactly once when present`,
  );
  assert.deepEqual(unexpectedNetworkAttempts, [], `${label}: local workspace must make no other external network attempts`);
  assert.equal(JSON.stringify(audit).includes('private-probe-token'), false, `${label}: audit must never record query strings or credentials`);
  const systemTaskStarts = audit.filter((event) => event?.event === 'lifecycle' && event?.action === 'system_task.start');
  assert.deepEqual(systemTaskStarts, [], `${label}: local workspace must not start managed CLI/daemon system tasks`);
  assert.equal(JSON.stringify(audit).includes('daemon.service.'), false, `${label}: audit must not contain legacy daemon service calls`);
  assert.ok(
    audit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.sidecar_spawned'),
    `${label}: bundled local sidecar should be the only spawned service`,
  );
  return audit;
}

async function waitForJsonLogRows(file, predicate, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const rows = (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const matched = rows.filter(predicate);
      if (matched.length > 0) return matched;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No matching JSON log row in ${file}`);
}

async function waitForProcessReleased(pid, label, timeoutMs = 10_000) {
  assert.ok(Number.isInteger(pid) && pid > 0, `${label}: expected numeric pid`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ESRCH') return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: process ${pid} was not released`);
}

async function explicitQuitAndWaitForExit(client, activeLaunch, label) {
  await client.executeJs(`setTimeout(() => { void window.__TAURI__.core.invoke('desktop_finish_shutdown').catch(() => {}); }, 50); return true;`);
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline && activeLaunch.child.exitCode == null && activeLaunch.child.signalCode == null) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.notEqual(activeLaunch.child.exitCode, null, `${label}: explicit quit must exit the desktop process`);
}

try {
  // First launch: fresh/blank isolated install, verify the default screen before any navigation.
  launch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: launchEnv,
    args: ['--menu-bar', 'happier://pair?token=synthetic-old-link'],
    startupMarker: path.join(root, 'startup-first.json'),
  });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  await assertDefaultLocalWorkspace(mcp, 'first launch');
  await assertNewSessionLayout(mcp, 800, 600, 'default 800x600 new session');
  await captureReviewScreenshot(mcp, 'home-800x600.png');
  await resizeHiddenWindow(mcp, 560, 600, 'narrow list');
  await assertNewSessionLayout(mcp, 560, 600, 'narrow list', { narrowList: true });
  await captureReviewScreenshot(mcp, 'narrow-list-560x600.png');
  await click(mcp, 'desktop-local-chat-new');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-workspace-main"]') && !document.querySelector('[data-testid="desktop-local-workspace-sidebar"]');`);
  await assertNewSessionLayout(mcp, 560, 600, 'narrow new session', { narrowDetail: true });
  await captureReviewScreenshot(mcp, 'narrow-new-session-560x600.png');
  await click(mcp, 'desktop-local-workspace-back-to-list');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-workspace-sidebar"]') && !document.querySelector('[data-testid="desktop-local-workspace-main"]');`);
  await assertNewSessionLayout(mcp, 560, 600, 'narrow list after back', { narrowList: true });
  await resizeHiddenWindow(mcp, 1280, 720, 'wide new session');
  await assertNewSessionLayout(mcp, 1280, 720, 'wide new session');
  await captureReviewScreenshot(mcp, 'wide-home-1280x720.png');
  await resizeHiddenWindow(mcp, 800, 600, 'restore default');
  await assertNewSessionLayout(mcp, 800, 600, 'restored default new session');

  // Theme, language and font-scale combinations at the default 800x600 geometry. Every
  // combination must keep the fixed 224/576 split and keep the title/status/actions readable.
  await assertWorkspaceAppearance(
    mcp,
    { theme: 'dark' },
    { newSession: '新建会话', status: '仅本机' },
    'default dark Chinese',
  );
  await selectThemePreference(mcp, 'light');
  await selectTextSizePreference(mcp, 'giant');
  await openWorkspaceHome(mcp, 'light Chinese giant font');
  await assertWorkspaceAppearance(
    mcp,
    { theme: 'light' },
    { newSession: '新建会话', status: '仅本机' },
    'light Chinese giant font',
  );
  await assertNewSessionLayout(mcp, 800, 600, 'light Chinese giant font new session');
  await captureReviewScreenshot(mcp, 'home-light-zh-font-giant-800x600.png');
  await selectTextSizePreference(mcp, 'default');

  await selectLanguagePreference(mcp, 'English', 'Current Language');
  await openWorkspaceHome(mcp, 'light English');
  await assertWorkspaceAppearance(
    mcp,
    { theme: 'light' },
    { newSession: 'New session', status: 'Local only' },
    'light English',
  );
  await assertNewSessionLayout(mcp, 800, 600, 'light English new session');
  await captureReviewScreenshot(mcp, 'home-light-en-800x600.png');

  await selectThemePreference(mcp, 'dark');
  await openWorkspaceHome(mcp, 'dark English');
  await assertWorkspaceAppearance(
    mcp,
    { theme: 'dark' },
    { newSession: 'New session', status: 'Local only' },
    'dark English',
  );
  await assertNewSessionLayout(mcp, 800, 600, 'dark English new session');
  await captureReviewScreenshot(mcp, 'home-dark-en-800x600.png');

  await selectLanguagePreference(mcp, '中文(简体)', '当前语言');
  await openWorkspaceHome(mcp, 'restored dark Chinese');
  await assertWorkspaceAppearance(
    mcp,
    { theme: 'dark' },
    { newSession: '新建会话', status: '仅本机' },
    'restored dark Chinese',
  );
  await assertNewSessionLayout(mcp, 800, 600, 'restored dark Chinese new session');
  const startupAuditBeforeUserAction = await readHiddenTauriAudit(prepared.auditFile);
  assert.equal(
    startupAuditBeforeUserAction.some((event) => event?.event === 'intent' && event?.action === 'main_window.show'),
    false,
    'legacy --menu-bar login start must not show, focus or raise the main window by itself',
  );

  // Local desktop notifications are opt-in and default OFF. Enable the real local settings switch
  // through the UI (the same user gesture path as settings), and never touch OS permission here.
  await mcp.executeJs(`window.history.pushState({}, '', '/settings/notifications'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 200)); return true;`);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="settings-notifications-screen"]') && !!document.querySelector('[data-testid="settings-notifications-local-enabled"]');`);
  const defaultLocalNotificationSwitch = await mcp.executeJs(
    `return document.querySelector('[data-testid="settings-notifications-local-enabled"] [role="switch"]')?.getAttribute('aria-checked') ?? null;`,
  );
  assert.equal(defaultLocalNotificationSwitch, 'false', 'local desktop notification master switch must default off');
  const enabledLocalNotificationSwitch = await mcp.executeJs(`return await (async () => {
    const el = document.querySelector('[data-testid="settings-notifications-local-enabled"] [role="switch"]');
    if (!el) return false;
    el.click();
    return true;
  })();`);
  assert.equal(enabledLocalNotificationSwitch, true, 'local desktop notification master switch must be operable');
  await waitForUi(mcp, `return document.querySelector('[data-testid="settings-notifications-local-enabled"] [role="switch"]')?.getAttribute('aria-checked') === 'true';`);
  await mcp.executeJs(`window.history.pushState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 300)); return true;`);
  await waitForUi(mcp, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-workspace-home"]');`);

  // Controlled offline network probe: the hidden audit script must record it without query
  // strings and reject before any internet/DNS/socket work leaves the process.
  const probeRejected = await mcp.executeJs(
    `return await fetch('https://audit-probe.invalid/synthetic?token=private-probe-token').then(() => false, () => true);`,
  );
  assert.equal(probeRejected, true, 'hidden offline probe must be blocked');
  {
    const deadline = Date.now() + 5_000;
    let recorded = false;
    while (Date.now() < deadline) {
      const audit = await readHiddenTauriAudit(prepared.auditFile);
      recorded = audit.some((event) => (
        event?.event === 'intent'
        && event?.action === 'network.attempt'
        && event?.detail?.api === 'fetch'
        && event?.detail?.origin === 'https://audit-probe.invalid'
        && event?.detail?.path === '/synthetic'
      ));
      if (recorded) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(recorded, true, 'hidden audit must capture the synthetic offline network probe');
  }
  await expectFileMissing(codexRequestLog);
  assert.deepEqual(await readdir(path.join(localChatRoot, 'sessions')).catch(() => []), [], 'blank launch must not create local chat sessions');

  // The Finder executable picker is substituted inside the hidden root. Selecting an unavailable
  // Claude CLI only saves/checks the absolute path; it must not start a provider process.
  await queueHiddenTauriDirectoryPick(prepared.root, workDir);
  await queueHiddenTauriExecutablePick(prepared.root, nativeClaudePath);
  await click(mcp, 'desktop-local-chat-new');
  await click(mcp, 'desktop-local-chat-pick-dir');
  await waitForUi(mcp, `const el = document.querySelector('[data-testid="desktop-local-chat-cwd-input"]'); return el && el.value === ${JSON.stringify(workDir)};`);
  await click(mcp, 'desktop-local-chat-provider-claude-code');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-provider-pick-executable"]');`);
  await click(mcp, 'desktop-local-chat-provider-pick-executable');
  await waitForUi(mcp, `const el = document.querySelector('[data-testid="desktop-local-chat-provider-path-input"]'); return el && el.value === ${JSON.stringify(nativeClaudePath)};`);
  await expectFileMissing(claudeRequestLog);
  await click(mcp, 'desktop-local-chat-provider-save');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-provider-status"]') && !document.querySelector('[data-testid="desktop-local-chat-provider-path-input"]');`);
  const providerSnapshotAfterPicker = await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.GET_SNAPSHOT, {});
  assert.equal(providerSnapshotAfterPicker.providerConfigs?.['claude-code']?.cliPath, nativeClaudePath, 'Finder-picked executable path must be saved locally');
  await expectFileMissing(claudeRequestLog);

  // Configure the remaining two explicit synthetic provider paths through the local IPC boundary.
  assert.equal((await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG, { provider: 'codex', cliPath: fakeCodex })).ok, true);
  assert.equal((await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.SAVE_PROVIDER_CONFIG, { provider: 'opencode', cliPath: fakeOpenCode })).ok, true);
  const codexCheck = await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER, { provider: 'codex' });
  assert.equal(codexCheck.ok && codexCheck.available, true, 'regular Codex CLI peer should be configured');
  const claudeCheck = await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER, { provider: 'claude-code' });
  assert.equal(claudeCheck.ok && claudeCheck.available, true, 'native Claude test binary should be configured');
  const openCodeCheck = await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.CHECK_PROVIDER, { provider: 'opencode' });
  assert.equal(openCodeCheck.ok && openCodeCheck.available, true, 'fake OpenCode CLI should be configured');

  // Enable the same device-local reminder channel used by external sources; local chat completion
  // notices must travel through it to the hidden notification stand-in without showing OS UI.
  const savedNotifications = await invokeLocal(mcp, protocol.EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
    notifications: { enabled: true, attention: true, terminal: true, showTitles: false },
  });
  assert.equal(savedNotifications.ok, true, 'local notification preferences should save');
  assert.equal((await invokeLocal(mcp, protocol.EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES, {})).ok, true);

  // Seed synthetic old-account markers into localStorage to verify local mode touches neither them
  // nor any account scope on the next boot.
  await mcp.executeJs(`(() => {
    localStorage.setItem('mmkv.default\\\\active-account-settings-scope', JSON.stringify({ serverId: 'synthetic-old-server', accountId: 'synthetic-old-account' }));
    localStorage.setItem('auth_credentials', JSON.stringify({ token: 'synthetic-old-token', secret: 'synthetic-old-secret' }));
    localStorage.setItem('happier.synthetic.preserve', 'keep-me');
    return true;
  })();`);

  // Real local link navigation after verifying the default screen above.
  await click(mcp, 'desktop-local-workspace-open-sources');
  await waitForUi(mcp, `return window.location.pathname === '/settings/external-sources' && !!document.querySelector('[data-testid="settings-external-sources-screen"]') && !!document.querySelector('[data-testid="settings-external-sources-source-codex"]');`);
  await mcp.executeJs(`window.history.pushState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 300)); return true;`);
  await waitForUi(mcp, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-workspace-home"]');`);
  await click(mcp, 'desktop-local-workspace-open-settings');
  await waitForUi(mcp, `return window.location.pathname === '/settings' && !!document.querySelector('[data-testid="desktop-local-settings-screen"]');`);
  await click(mcp, 'desktop-local-settings-pets');
  await waitForUi(mcp, `return window.location.pathname === '/settings/pets' && !!document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]') && !!document.querySelector('[data-testid="settings-pets-related-sources"]');`);
  const petSwitch = await mcp.executeJs(`return document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]')?.getAttribute('aria-checked') ?? null;`);
  if (petSwitch !== 'true') {
    await click(mcp, 'settings-pets-overview-in-app-switch');
    await waitForUi(mcp, `return document.querySelector('[data-testid="settings-pets-overview-in-app-switch"]')?.getAttribute('aria-checked') === 'true';`);
  }
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-pet-overlay-root"]');`, 15_000, 'pet_overlay');
  await mcp.executeJs(`window.history.pushState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await new Promise((resolve) => setTimeout(resolve, 300)); return true;`);
  await waitForUi(mcp, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-chat-new"]');`);

  // A (regular Codex CLI via app-server): choose folder + provider explicitly, then send. The provider
  // process must not start before Send; the fake CLI is a real executable app-server peer.
  await queueHiddenTauriDirectoryPick(prepared.root, workDir);
  await click(mcp, 'desktop-local-chat-new');
  await click(mcp, 'desktop-local-chat-pick-dir');
  await waitForUi(mcp, `const el = document.querySelector('[data-testid="desktop-local-chat-cwd-input"]'); return el && el.value === ${JSON.stringify(workDir)};`);
  await click(mcp, 'desktop-local-chat-provider-codex');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-provider-status"]');`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await expectFileMissing(codexRequestLog);
  await sendFromComposer(mcp, 'Alpha request from Codex');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-active-title"]');`);
  // Leave the workspace while the turn is running: the single main-window owner must keep
  // receiving local-chat events and drive the same device-local reminder path while Home is unmounted.
  await click(mcp, 'desktop-local-workspace-open-settings');
  await waitForUi(mcp, `return window.location.pathname === '/settings' && !!document.querySelector('[data-testid="desktop-local-settings-screen"]');`);
  let session = await waitForSession(mcp, null, `return session.status === 'idle' && session.unread === true && session.messages.some((m) => m.role === 'assistant' && m.state === 'complete') && session.nativeSessionId === 'codex-regular-thread-1';`);
  const sessionId = session.id;
  await waitForBlockedNotifications(prepared.auditFile, 1);
  const lastNotification = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_hidden_last_notification');`,
  );
  const lastLocalNotice = lastNotification?.externalSourceNotice;
  assert.equal(lastLocalNotice?.localChatSessionId, sessionId, 'last notification stand-in must target the exact local session');
  assert.equal(lastLocalNotice?.localChatRunSequence, 1, 'notification click must bind the presented run round');
  const lastNotificationText = JSON.stringify(lastNotification);
  assert.equal(lastNotificationText.includes('Alpha request from Codex'), false, 'notification must not carry prompt text');
  assert.equal(lastNotificationText.includes('Regular Codex CLI reply.'), false, 'notification must not carry assistant text');
  assert.equal(lastNotificationText.includes(workDir), false, 'notification must not carry the workspace path');
  const notificationClicked = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_hidden_click_last_notification');`,
  );
  assert.equal(notificationClicked, true, 'controlled hidden notification click must be delivered');
  await waitForUi(mcp, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-chat-active-title"]');`, 15_000);
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.unread === false;`);
  {
    const clickAudit = await readHiddenTauriAudit(prepared.auditFile);
    assert.ok(
      clickAudit.some((event) => event?.event === 'intent' && event?.action === 'main_window.show' && event?.window === 'main'),
      'notification click routing must restore the real main window through the production show path',
    );
  }
  const duplicateNotificationClick = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_hidden_click_last_notification');`,
  );
  assert.equal(duplicateNotificationClick, false, 'a consumed or stale notification click must not route or clear again');
  const codexPromptRowsEarly = (await readFile(codexRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(session.lastRun?.runId, 'turn-regular-1', 'local turn must store the provider-attributed Codex turn id');
  assert.equal(session.lastRun?.nativeSessionId, 'codex-regular-thread-1');
  assert.equal(session.lastRun?.provider, 'codex');
  assert.equal(session.titleSource, 'prompt');
  assert.ok(session.messages.filter((message) => message.role === 'user').every((message) => message.deliveryState === 'accepted'));
  await waitForMessageText(mcp, 'Regular Codex CLI reply.');
  await assertConversationLayout(mcp, 800, 600, 'conversation 800x600');
  await captureReviewScreenshot(mcp, 'conversation-800x600.png');
  await resizeHiddenWindow(mcp, 560, 600, 'narrow conversation');
  await assertConversationLayout(mcp, 560, 600, 'narrow conversation', { narrowDetail: true });
  await captureReviewScreenshot(mcp, 'conversation-narrow-560x600.png');
  await click(mcp, 'desktop-local-workspace-back-to-list');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-workspace-sidebar"]') && !document.querySelector('[data-testid="desktop-local-workspace-main"]');`);
  await assertNewSessionLayout(mcp, 560, 600, 'narrow session list with history', { narrowList: true });
  await click(mcp, `desktop-local-chat-session-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-workspace-main"]') && !document.querySelector('[data-testid="desktop-local-workspace-sidebar"]');`);
  await resizeHiddenWindow(mcp, 1280, 720, 'wide conversation');
  await assertConversationLayout(mcp, 1280, 720, 'wide conversation');
  await captureReviewScreenshot(mcp, 'conversation-wide-1280x720.png');
  await resizeHiddenWindow(mcp, 800, 600, 'restore conversation default');
  await assertConversationLayout(mcp, 800, 600, 'restored conversation 800x600');
  const firstCodexTurn = codexPromptRowsEarly.find((entry) => entry.event === 'request' && entry.method === 'turn/start');
  assert.equal(firstCodexTurn.params.input[0].text, 'Alpha request from Codex');
  assert.equal(codexPromptRowsEarly.filter((entry) => entry.event === 'spawn').length, 1, 'regular Codex CLI should start once for the initial provider');
  assert.ok(!JSON.stringify(session.messages).includes('Recording of past messages in this session'));

  // A → B (Claude Code native SDK + loopback-only synthetic SSE): edit handoff notes, preview,
  // then send the exact previewed brief. Nothing starts for B before Send.
  await click(mcp, 'desktop-local-chat-handoff-toggle');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-handoff-panel"]');`);
  {
    const handoffMeasure = await inspectElements(mcp, [
      'desktop-local-chat-handoff-panel',
      'desktop-local-chat-handoff-scroll',
      'desktop-local-chat-composer',
      'desktop-local-chat-input',
      'desktop-local-chat-send',
      'desktop-local-chat-messages',
    ]);
    const he = handoffMeasure.elements;
    assert.ok(he['desktop-local-chat-handoff-panel'].found, 'handoff panel must exist');
    assert.ok(he['desktop-local-chat-handoff-panel'].rect.height <= 290, `handoff panel must stay bounded, got ${he['desktop-local-chat-handoff-panel'].rect.height}`);
    assert.ok(he['desktop-local-chat-handoff-panel'].rect.bottom <= he['desktop-local-chat-composer'].rect.top + 1, 'handoff panel must not cover composer');
    assert.ok(he['desktop-local-chat-handoff-scroll'].scrollHeight > he['desktop-local-chat-handoff-scroll'].clientHeight, 'handoff content must be scrollable when fields overflow');
    assert.ok(he['desktop-local-chat-messages'].rect.height >= 60, 'handoff panel must leave transcript space');
    assertHittable(he, 'desktop-local-chat-input', 'handoff open');
    assertHittable(he, 'desktop-local-chat-send', 'handoff open');
  }
  await click(mcp, 'desktop-local-chat-handoff-target-claude-code');
  await setInput(mcp, 'desktop-local-chat-handoff-notes-goals', 'Carry Alpha goal');
  await setInput(mcp, 'desktop-local-chat-handoff-notes-constraints', 'Stay on this computer');
  await waitForUi(mcp, `const el = document.querySelector('[data-testid="desktop-local-chat-handoff-preview-button"]'); return el && !el.disabled;`);
  await scrollIntoViewAndAssertHittable(mcp, 'desktop-local-chat-handoff-preview-button', 'handoff preview button');
  await click(mcp, 'desktop-local-chat-handoff-preview-button');
  const previewAB = await readPreviewText(mcp);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-handoff-preview-workspace"]');`);
  const previewWorkspaceText = await mcp.executeJs(`return document.querySelector('[data-testid="desktop-local-chat-handoff-preview-workspace"]')?.textContent ?? '';`);
  assert.ok(previewWorkspaceText.includes('not_git'), `non-git workspace facts must degrade honestly, got: ${previewWorkspaceText}`);
  assert.ok(previewAB.includes('Alpha request from Codex'));
  assert.ok(previewAB.includes('Regular Codex CLI reply.'));
  assert.ok(previewAB.includes('Carry Alpha goal'));
  await expectFileMissing(claudeRequestLog);
  await sendFromComposer(mcp, 'Beta continue from Claude');
  await waitForMessageText(mcp, 'Claude SSE reply.', 1, 35_000);
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.provider === 'claude-code' && (session.transitions?.length ?? 0) === 1 && session.providerSessions?.['claude-code']?.nativeSessionId && !String(session.providerSessions['claude-code'].nativeSessionId).startsWith('voice-agent-claude-');`, 35_000);
  assert.equal(session.transitions[0].fromProvider, 'codex');
  assert.equal(session.transitions[0].toProvider, 'claude-code');
  assert.equal(session.transitions[0].fromNativeSessionId, 'codex-regular-thread-1');
  assert.equal(session.transitions[0].toNativeSessionId, session.providerSessions['claude-code'].nativeSessionId);
  assert.equal(session.transitions[0].handoffContext.goals[0].text, 'Carry Alpha goal');
  assert.equal(session.transitions[0].handoffContext.goals[0].source, 'user');
  assert.equal(session.transitions[0].workspaceFacts.status, 'not_git');
  const claudeVendorId = session.providerSessions['claude-code'].nativeSessionId;
  const claudeRequests = (await readFile(claudeRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const claudeTurnTexts = claudeRequests.flatMap((entry) => collectStrings(entry.body));
  assert.ok(claudeTurnTexts.some((text) => text.includes(previewAB) && text.includes('Beta continue from Claude')), 'Claude must receive the exact previewed brief followed by the user message');
  assert.equal(claudeRequests.length, 1, 'Claude should receive one model request for the handoff turn');
  assert.equal(claudeRequestCount, 1);

  // B → C (OpenCode ACP): notes are edited and replaced; preview again shows provenance; the fake
  // ACP peer requests native permission and only continues after the UI approves it.
  await waitForUi(mcp, `return document.querySelector('[data-testid="desktop-local-chat-handoff-notes-goals"]')?.value === 'Carry Alpha goal';`);
  await click(mcp, 'desktop-local-chat-handoff-target-opencode');
  await setInput(mcp, 'desktop-local-chat-handoff-notes-goals', 'Carry Beta goal');
  await setInput(mcp, 'desktop-local-chat-handoff-notes-decisions', 'Confirmed Beta decision');
  await click(mcp, 'desktop-local-chat-handoff-preview-button');
  const previewBC = await readPreviewText(mcp);
  await waitForUi(mcp, `return (document.querySelector('[data-testid="desktop-local-chat-handoff-preview"]')?.textContent ?? '').includes('Confirmed')`);
  assert.ok(previewBC.includes('Beta continue from Claude'));
  assert.ok(previewBC.includes('Claude SSE reply.'));
  assert.ok(previewBC.includes('Carry Beta goal'));
  assert.ok(!previewBC.includes('Carry Alpha goal'));
  await expectFileMissing(openCodePromptLog);
  await sendFromComposer(mcp, 'Charlie request with permission');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-permission-tool-1"]');`, 25_000);
  await scrollIntoViewAndAssertHittable(mcp, 'desktop-local-chat-permission-tool-1-approve', 'permission approve');
  await scrollIntoViewAndAssertHittable(mcp, 'desktop-local-chat-permission-tool-1-deny', 'permission deny');
  await click(mcp, 'desktop-local-chat-permission-tool-1-approve');
  await waitForMessageText(mcp, 'OpenCode ACP reply.', 1, 30_000);
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.provider === 'opencode' && (session.transitions?.length ?? 0) === 2 && session.providerSessions?.opencode?.nativeSessionId === 'opencode-acp-native-1';`, 30_000);
  assert.equal(session.transitions[1].fromNativeSessionId, claudeVendorId);
  assert.equal(session.providerSessions['claude-code'].nativeSessionId, claudeVendorId);
  assert.equal(session.transitions[1].handoffContext.goals[0].text, 'Carry Beta goal');
  assert.equal(session.transitions[1].handoffContext.decisions[0].confirmed, true);
  const openCodePrompts = (await readFile(openCodePromptLog, 'utf8')).split('\n---\n').filter((entry) => entry.trim().length > 0);
  assert.equal(openCodePrompts.length, 1);
  assert.equal(openCodePrompts[0], `${previewBC}\n\nCharlie request with permission`);

  // C → A (returning Codex): clear notes, preview shows returning native resume and only the
  // away delta since Codex last ran, then resume the original Codex thread via thread/resume.
  await waitForUi(mcp, `return document.querySelector('[data-testid="desktop-local-chat-handoff-notes-goals"]')?.value === 'Carry Beta goal';`);
  await click(mcp, 'desktop-local-chat-handoff-target-codex');
  await click(mcp, 'desktop-local-chat-handoff-notes-clear');
  await waitForUi(mcp, `return (document.querySelector('[data-testid="desktop-local-chat-handoff-notes-goals"]')?.value ?? null) === '';`);
  await click(mcp, 'desktop-local-chat-handoff-preview-button');
  const previewCA = await readPreviewText(mcp);
  await waitForUi(mcp, `return (document.querySelector('[data-testid="desktop-local-chat-handoff-preview-native"]')?.textContent ?? '').trim().length > 0;`);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-handoff-preview-notes-empty"]');`);
  assert.ok(previewCA.includes('Beta continue from Claude'));
  assert.ok(previewCA.includes('Charlie request with permission'));
  assert.ok(previewCA.includes('OpenCode ACP reply.'));
  assert.ok(!previewCA.includes('Carry Beta goal'));
  assert.ok(!previewCA.includes('User: Alpha request from Codex'));
  await sendFromComposer(mcp, 'Alpha return after handoff');
  await waitForMessageText(mcp, 'Regular Codex CLI reply.', 2, 30_000);
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.provider === 'codex' && (session.transitions?.length ?? 0) === 3 && session.nativeSessionId === 'codex-regular-thread-1' && (session.messages.filter((m) => m.role === 'divider').length === 3);`, 30_000);
  assert.equal(session.transitions[2].fromProvider, 'opencode');
  assert.equal(session.transitions[2].toProvider, 'codex');
  assert.equal(session.transitions[2].returningAgentLastSeenSeqInclusive, 2);
  assert.equal(session.transitions[2].handoffContext, undefined);
  assert.equal(session.handoffContext, undefined);
  assert.equal(session.providerSessions.dex?.nativeSessionId, undefined);
  assert.equal(session.providerSessions.codex.nativeSessionId, 'codex-regular-thread-1');
  assert.equal(session.providerSessions.opencode.nativeSessionId, 'opencode-acp-native-1');
  assert.equal(session.providerSessions.opencode.departureSeqInclusive, session.transitions[2].sourceCutoffSeqInclusive);
  const codexRows = (await readFile(codexRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const codexRequests = codexRows.filter((entry) => entry.event === 'request');
  assert.equal(codexRequests.filter((entry) => entry.method === 'thread/start').length, 1, 'Codex should create its native thread only once');
  assert.ok(codexRequests.some((entry) => entry.method === 'thread/resume' && entry.params.threadId === 'codex-regular-thread-1'));
  const returnTurnStart = codexRequests.filter((entry) => entry.method === 'turn/start').at(-1);
  assert.equal(returnTurnStart.params.input[0].text, `${previewCA}\n\nAlpha return after handoff`);
  assert.equal(codexRows.filter((entry) => entry.event === 'spawn').length, 2, 'returning Codex should start a fresh process to resume its native thread');

  // Cancel a real running local turn through the UI stop button; the provider acknowledged the
  // turn, so the input stays accepted while the turn settles cancelled and the child process exits.
  await sendFromComposer(mcp, 'cancel-me');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-cancel"]');`);
  await waitForSession(mcp, sessionId, `return session.status === 'running' && session.messages.some((m) => m.role === 'user' && m.text === 'cancel-me');`);
  await click(mcp, 'desktop-local-chat-cancel');
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.messages.some((m) => m.role === 'user' && m.text === 'cancel-me') && session.messages.some((m) => m.role === 'assistant' && m.state === 'cancelled');`, 20_000);
  const cancelUser = session.messages.find((m) => m.role === 'user' && m.text === 'cancel-me');
  assert.equal(cancelUser?.deliveryState, 'accepted', 'a provider-acknowledged cancelled turn keeps accepted input delivery');
  const codexRowsAfterCancel = (await readFile(codexRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const cancelSpawn = codexRowsAfterCancel.filter((entry) => entry.event === 'spawn' && typeof entry.pid === 'number').at(-1);
  assert.ok(cancelSpawn?.pid, 'fake Codex process must record its pid');
  let childReleased = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      process.kill(cancelSpawn.pid, 0);
    } catch {
      childReleased = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(childReleased, true, 'cancelling a local turn must release the provider child process');

  await expectFileMissing(path.join(prepared.home, '.happier', 'external-sources', 'sources.json'));

  const sessionFiles = await readdir(path.join(localChatRoot, 'sessions'));
  assert.equal(sessionFiles.length, 1, 'local chat session must persist in the private local-chat directory');
  const sessionFilePath = path.join(localChatRoot, 'sessions', sessionFiles[0]);
  if (process.platform !== 'win32') {
    assert.equal((await stat(sessionFilePath)).mode & 0o777, 0o600, 'local chat session file must be private');
  }
  const persistedBeforeRestart = JSON.parse(await readFile(sessionFilePath, 'utf8'));
  assert.equal(persistedBeforeRestart.session.provider, 'codex');
  assert.equal(persistedBeforeRestart.session.cwd, workDir);
  assert.equal(persistedBeforeRestart.session.messages.filter((m) => m.role === 'divider').length, 3);
  assert.deepEqual(persistedBeforeRestart.session.providerSessions, {
    codex: { nativeSessionId: 'codex-regular-thread-1' },
    'claude-code': { nativeSessionId: claudeVendorId, departureSeqInclusive: 5 },
    opencode: { nativeSessionId: 'opencode-acp-native-1', departureSeqInclusive: session.transitions[2].sourceCutoffSeqInclusive },
  });
  assert.ok(!JSON.stringify(persistedBeforeRestart).includes('super-secret'));
  assert.ok(!JSON.stringify(persistedBeforeRestart).includes('synthetic-old-token'));
  assert.ok(!JSON.stringify(persistedBeforeRestart).includes('Recording of past messages in this session'), 'raw replay brief must never be persisted as a copy');
  assert.ok(!JSON.stringify(persistedBeforeRestart).includes('previewText'));

  // Create an idle synthetic session with a long title and a deep folder path through the local
  // sidecar. Long titles/paths must not widen the fixed sidebar or overlap the conversation pane.
  const longFolderName = `workspace-${'deeply-nested-segment-'.repeat(6)}project`;
  const longDir = path.join(root, 'synthetic-long-path', longFolderName);
  await mkdir(longDir, { recursive: true });
  const longTitle = `Long session title ${'with descriptive context '.repeat(5)}end`;
  const createdLong = await invokeLocal(mcp, protocol.LOCAL_CHAT_RPC_METHODS.CREATE_SESSION, {
    provider: 'codex',
    cwd: longDir,
    title: longTitle,
  });
  assert.equal(createdLong.ok, true, 'long synthetic local session should be created without starting a provider');
  const longSessionId = createdLong.session.id;
  const longSessionTestId = `desktop-local-chat-session-${String(longSessionId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="${longSessionTestId}"]');`);
  await scrollIntoViewAndAssertHittable(mcp, longSessionTestId, 'long session row');
  {
    const longMeasure = await inspectElements(mcp, [
      'desktop-local-workspace-sidebar',
      'desktop-local-workspace-main',
      'desktop-local-workspace-body',
      longSessionTestId,
    ]);
    const le = longMeasure.elements;
    assert.ok(Math.abs(le['desktop-local-workspace-sidebar'].rect.width - 224) <= 1, 'long title/path must not change sidebar width');
    assert.ok(le['desktop-local-workspace-main'].rect.width >= 550, 'long title/path must not shrink conversation pane');
    assert.ok(le[longSessionTestId].rect.right <= le['desktop-local-workspace-sidebar'].rect.right - 4, 'long session row must stay inside sidebar');
    assert.ok(longMeasure.documentScrollWidth <= longMeasure.viewport.width + 1, 'long title/path must not create horizontal page overflow');
    assert.ok(le[longSessionTestId].text.includes('Codex'), 'session row must show provider/status/folder metadata');
  }
  await click(mcp, longSessionTestId);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-active-title"]');`);
  const longHeader = await inspectElements(mcp, [
    'desktop-local-workspace-sidebar',
    'desktop-local-workspace-main',
    'desktop-local-chat-active-title',
    'desktop-local-chat-folder-path-toggle',
    'desktop-local-chat-folder-path-text',
  ]);
  assert.ok(Math.abs(longHeader.elements['desktop-local-workspace-sidebar'].rect.width - 224) <= 1, 'long session title must keep sidebar fixed');
  assert.ok(longHeader.elements['desktop-local-workspace-main'].rect.width >= 550, 'long session title must keep conversation pane wide');
  assert.ok(longHeader.elements['desktop-local-chat-active-title'].rect.right <= longHeader.elements['desktop-local-workspace-main'].rect.right + 1, 'long session title must be clipped inside header');
  assert.ok(longHeader.elements['desktop-local-chat-folder-path-text'].text.includes(longFolderName), 'conversation folder label must use readable folder name');
  await click(mcp, 'desktop-local-chat-folder-path-toggle');
  await waitForUi(mcp, `return document.querySelector('[data-testid="desktop-local-chat-folder-path-text"]')?.textContent === ${JSON.stringify(longDir)};`);
  const longPath = await inspectElements(mcp, ['desktop-local-chat-folder-path-text', 'desktop-local-workspace-main']);
  assert.ok(longPath.elements['desktop-local-chat-folder-path-text'].rect.right <= longPath.elements['desktop-local-workspace-main'].rect.right + 1, 'full path must stay clipped within header');
  assert.ok(longPath.documentScrollWidth <= longPath.viewport.width + 1, 'full path must not create page overflow');

  const firstClose = await launch.close();
  assert.equal(await readFile(oldTrayStateFile, 'utf8'), oldTrayStateContent, 'old tray-state cache must be left untouched and never read');
  const firstAudit = await assertAuditClean(prepared.auditFile, 'first launch');
  assert.ok(
    firstAudit.some((event) => (
      event?.event === 'intent'
      && event?.action === 'dialog.substituted'
      && event?.detail?.command === 'desktop_pick_executable'
    )),
    'Finder executable picker must use the audited hidden dialog substitute',
  );
  const firstNotificationBlocked = firstAudit.filter((event) => event?.event === 'intent' && event?.action === 'notification.blocked').length;
  assert.ok(firstNotificationBlocked >= 1, 'local chat completion must reach the hidden notification stand-in');
  mcp.close();
  mcp = null;

  // Offline restart: same isolated root, no account configured, default route must again open the
  // local workspace, restore local history, and resume the current Codex native thread.
  launch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: launchEnv,
    args: ['--menu-bar', 'happier://pair?token=synthetic-old-link'],
    startupMarker: path.join(root, 'startup-second.json'),
  });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  await assertDefaultLocalWorkspace(mcp, 'restart');
  const preserved = await mcp.executeJs(`return {
    synthetic: localStorage.getItem('happier.synthetic.preserve'),
    oldScope: localStorage.getItem('mmkv.default\\\\active-account-settings-scope'),
    oldCredentials: localStorage.getItem('auth_credentials'),
  };`);
  assert.equal(preserved.synthetic, 'keep-me', 'restart must preserve synthetic local data');
  assert.ok(preserved.oldScope && preserved.oldScope.includes('synthetic-old-account'), 'restart must leave stored old account scope untouched');
  assert.ok(preserved.oldCredentials && preserved.oldCredentials.includes('synthetic-old-token'), 'restart must leave stored old credentials untouched');

  await waitForUi(mcp, `return !!document.querySelector('[data-testid^="desktop-local-chat-session-"]');`);
  await click(mcp, `desktop-local-chat-session-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
  await waitForMessageText(mcp, 'OpenCode ACP reply.');
  await waitForMessageText(mcp, 'Claude SSE reply.');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid^="desktop-local-chat-divider-"]');`);
  await sendFromComposer(mcp, 'Continue after restart');
  await waitForMessageText(mcp, 'Regular Codex CLI reply.', 3, 30_000);
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.provider === 'codex' && session.messages.some((m) => m.role === 'user' && m.text === 'Continue after restart') && session.messages.some((m) => m.role === 'assistant' && m.text.includes('Regular Codex CLI reply.') && m.state === 'complete');`, 30_000);
  // The hidden main window is on `/` with the session selected, yet not visible/focused: the
  // completion must remain unread until a real user open/click confirmation occurs.
  await new Promise((resolve) => setTimeout(resolve, 600));
  session = await snapshotSession(mcp, sessionId);
  assert.equal(session.unread, true, 'hidden/unfocused Home must not clear a fresh unread round');
  await waitForUi(
    mcp,
    `const el = document.querySelector('[data-pet-tray-item-key][data-pet-tray-session-id=${JSON.stringify(sessionId)}]'); return !!el;`,
    15_000,
    'pet_overlay',
  );
  const localTrayClicked = await mcp.executeJs(
    `return await (async () => {
      const el = document.querySelector('[data-pet-tray-item-key][data-pet-tray-session-id=${JSON.stringify(sessionId)}]');
      if (!el) return false;
      el.click();
      return true;
    })();`,
    'pet_overlay',
  );
  assert.equal(localTrayClicked, true, 'hidden pet overlay local tray item must be clickable');
  session = await waitForSession(mcp, sessionId, `return session.status === 'idle' && session.unread === false;`, 15_000);
  await waitForUi(mcp, `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-chat-active-title"]');`, 15_000);
  const codexRowsAfterRestart = (await readFile(codexRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(codexRowsAfterRestart.filter((entry) => entry.event === 'spawn').length, 3, 'restart should start one new provider process for the resumed native session');
  assert.equal(codexRowsAfterRestart.filter((entry) => entry.event === 'request' && entry.method === 'turn/start').length, 4);
  assert.equal(codexRowsAfterRestart.filter((entry) => entry.event === 'request' && entry.method === 'thread/start').length, 1);

  // Closing/hiding the main window must not stop a local chat task; only an explicit app quit
  // releases this program's own sidecar and provider children.
  await sendFromComposer(mcp, 'Alpha request from Codex');
  await waitForSession(mcp, sessionId, `return session.status === 'running';`, 10_000);
  const closeWindowResult = await mcp.executeJs(
    `return await window.__TAURI__.core.invoke('desktop_close_window');`,
  );
  assert.equal(closeWindowResult, true, 'hiding the main window should succeed');
  session = await waitForSession(
    mcp,
    sessionId,
    `return session.status === 'idle' && session.messages.some((m) => m.role === 'assistant' && m.state === 'complete' && m.text.includes('Regular Codex CLI reply.'));`,
    25_000,
  );
  assert.equal(session.unread, true, 'the hidden window keeps the completed task unread after close-to-tray');

  // Explicit quit while a task is still running must release the provider process and its owned
  // grandchild, and the next launch must surface the unfinished turn as interrupted, never complete.
  await sendFromComposer(mcp, 'hold-running');
  await waitForSession(mcp, sessionId, `return session.status === 'running' && session.messages.some((m) => m.role === 'user' && m.text === 'hold-running');`, 10_000);
  const codexRowsBeforeQuit = (await readFile(codexRequestLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const lastProviderSpawn = codexRowsBeforeQuit.filter((entry) => entry.event === 'spawn' && typeof entry.pid === 'number').at(-1);
  assert.ok(lastProviderSpawn?.pid, 'restart provider spawn must record its pid');
  const runningGrandchildRows = await waitForJsonLogRows(
    codexRequestLog,
    (entry) => entry.event === 'grandchild' && entry.text === 'hold-running',
  );
  const runningGrandchild = runningGrandchildRows.at(-1);
  assert.equal(runningGrandchild.parentPid, lastProviderSpawn.pid, 'held Codex grandchild must belong to the current provider process');
  await explicitQuitAndWaitForExit(mcp, launch, 'quit while running');
  await waitForProcessReleased(lastProviderSpawn.pid, 'Codex provider after quit while running');
  await waitForProcessReleased(runningGrandchild.pid, 'Codex grandchild after quit while running');
  const secondClose = await launch.close();
  const secondAuditWithQuit = await readHiddenTauriAudit(prepared.auditFile);
  assert.ok(
    secondAuditWithQuit.some((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.stopped'),
    'explicit quit while running must gracefully stop the bundled local sidecar',
  );
  assert.equal(await readFile(oldTrayStateFile, 'utf8'), oldTrayStateContent, 'old tray-state cache must remain untouched after restart');
  const secondAudit = await assertAuditClean(prepared.auditFile, 'restart', { expectProbe: false });
  const restored = JSON.parse(await readFile(sessionFilePath, 'utf8'));
  assert.ok(restored.session.messages.some((message) => message.text === 'Continue after restart'));
  assert.equal(restored.session.nativeSessionId, 'codex-regular-thread-1');
  assert.equal(restored.session.status, 'interrupted');
  assert.equal(restored.session.errorCode, 'interrupted');
  assert.equal(restored.session.lastRun?.state, 'failed');
  assert.equal(restored.session.transitions.length, 3);
  assert.deepEqual(restored.session.providerSessions, persistedBeforeRestart.session.providerSessions);
  const holdUserIndex = restored.session.messages.findIndex((message) => message.role === 'user' && message.text === 'hold-running');
  assert.ok(holdUserIndex >= 0, 'held user message must be persisted for the interrupted turn');
  assert.equal(
    restored.session.messages.slice(holdUserIndex + 1).some((message) => message.role === 'assistant' && message.state === 'complete'),
    false,
    'a turn interrupted by explicit quit must never be persisted as a completed answer',
  );
  mcp.close();
  mcp = null;

  // Third launch: the interrupted session must not display as successful. Then start a turn
  // waiting for native permission approval and explicitly quit before answering the request.
  launch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: launchEnv,
    args: ['--menu-bar', 'happier://pair?token=synthetic-old-link'],
    startupMarker: path.join(root, 'startup-third.json'),
  });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  await assertDefaultLocalWorkspace(mcp, 'running-quit restart');
  let interruptedSession = await waitForSession(
    mcp,
    sessionId,
    `return session.status === 'interrupted' && session.errorCode === 'interrupted' && session.pendingPermissions.length === 0;`,
    15_000,
  );
  assert.equal(interruptedSession.lastRun?.state, 'failed');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid^="desktop-local-chat-session-"]');`);
  await click(mcp, `desktop-local-chat-session-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
  await waitForUi(
    mcp,
    `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-chat-status"]') && !!document.querySelector('[data-testid="desktop-local-chat-error"]') && !document.querySelector('[data-testid="desktop-local-chat-cancel"]');`,
    10_000,
  );

  await queueHiddenTauriDirectoryPick(prepared.root, workDir);
  await click(mcp, 'desktop-local-chat-new');
  await click(mcp, 'desktop-local-chat-pick-dir');
  await waitForUi(mcp, `const el = document.querySelector('[data-testid="desktop-local-chat-cwd-input"]'); return el && el.value === ${JSON.stringify(workDir)};`);
  await click(mcp, 'desktop-local-chat-provider-opencode');
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-provider-status"]');`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await sendFromComposer(mcp, 'Delta request with permission');
  const permissionSession = await waitForAnySession(
    mcp,
    `return session.provider === 'opencode' && session.status === 'waiting_permission' && session.pendingPermissions.length === 1 && session.id !== ${JSON.stringify(sessionId)};`,
    20_000,
  );
  const permissionSessionId = permissionSession.id;
  await waitForUi(mcp, `return !!document.querySelector('[data-testid="desktop-local-chat-permission-tool-1"]');`, 10_000);
  const openCodeSpawnRows = await waitForJsonLogRows(openCodeSpawnLog, (entry) => entry.event === 'spawn' && typeof entry.pid === 'number');
  const permissionProviderPid = openCodeSpawnRows.at(-1).pid;
  const permissionGrandchildRows = await waitForJsonLogRows(
    openCodeSpawnLog,
    (entry) => entry.event === 'grandchild' && entry.parentPid === permissionProviderPid,
  );
  const permissionGrandchildPid = permissionGrandchildRows.at(-1).pid;
  const stoppedBeforePermissionQuit = (await readHiddenTauriAudit(prepared.auditFile))
    .filter((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.stopped').length;
  await explicitQuitAndWaitForExit(mcp, launch, 'quit while waiting for permission');
  await waitForProcessReleased(permissionProviderPid, 'OpenCode provider after quit while waiting for permission');
  await waitForProcessReleased(permissionGrandchildPid, 'OpenCode grandchild after quit while waiting for permission');
  const thirdClose = await launch.close();
  const thirdAuditWithQuit = await readHiddenTauriAudit(prepared.auditFile);
  const stoppedAfterPermissionQuit = thirdAuditWithQuit
    .filter((event) => event?.event === 'lifecycle' && event?.action === 'sourcepet_local.stopped').length;
  assert.ok(
    stoppedAfterPermissionQuit > stoppedBeforePermissionQuit,
    'explicit quit while waiting for permission must gracefully stop the bundled local sidecar',
  );
  const thirdAudit = await assertAuditClean(prepared.auditFile, 'permission-quit restart', { expectProbe: false });
  const permissionSessionFile = path.join(localChatRoot, 'sessions', `${permissionSessionId}.json`);
  const persistedPermission = JSON.parse(await readFile(permissionSessionFile, 'utf8'));
  assert.equal(persistedPermission.session.status, 'interrupted');
  assert.equal(persistedPermission.session.errorCode, 'interrupted');
  assert.equal(persistedPermission.session.pendingPermissions.length, 0);
  assert.equal(persistedPermission.session.lastRun?.state, 'failed');
  assert.equal(
    persistedPermission.session.messages.some((message) => message.role === 'assistant' && message.state === 'complete'),
    false,
    'a turn interrupted while waiting for permission must never be persisted as complete',
  );
  assert.equal(
    persistedPermission.session.messages.some((message) => message.role === 'assistant' && message.state === 'cancelled'),
    true,
    'the interrupted permission turn must retain its cancelled message state',
  );
  mcp.close();
  mcp = null;

  // Fourth launch: both explicitly quit turns stay interrupted on restart; no success state or
  // lingering permission prompt is shown for them.
  launch = await launchHiddenTauriDesktop({
    executablePath,
    root,
    env: launchEnv,
    args: ['--menu-bar', 'happier://pair?token=synthetic-old-link'],
    startupMarker: path.join(root, 'startup-fourth.json'),
  });
  await launch.waitForReady(30_000);
  mcp = await connectMcp();
  await assertDefaultLocalWorkspace(mcp, 'final restart');
  const restartedRunning = await waitForSession(
    mcp,
    sessionId,
    `return session.status === 'interrupted' && session.errorCode === 'interrupted' && session.pendingPermissions.length === 0;`,
    15_000,
  );
  const restartedHoldIndex = restartedRunning.messages.findIndex((message) => message.role === 'user' && message.text === 'hold-running');
  assert.ok(restartedHoldIndex >= 0, 'restarted running-quit session must retain hold-running input');
  assert.equal(
    restartedRunning.messages.slice(restartedHoldIndex + 1).some((message) => message.role === 'assistant' && message.state === 'complete'),
    false,
    'restarted running-quit session must not show a completed answer for the interrupted turn',
  );
  const restartedPermission = await waitForSession(
    mcp,
    permissionSessionId,
    `return session.status === 'interrupted' && session.errorCode === 'interrupted' && session.pendingPermissions.length === 0;`,
    15_000,
  );
  assert.equal(
    restartedPermission.messages.some((message) => message.role === 'assistant' && message.state === 'complete'),
    false,
    'restarted permission-quit session must not show a completed answer',
  );
  assert.equal(restartedPermission.messages.some((message) => message.role === 'assistant' && message.state === 'cancelled'), true);
  await waitForUi(mcp, `return !!document.querySelector('[data-testid^="desktop-local-chat-session-"]');`);
  await click(mcp, `desktop-local-chat-session-${permissionSessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
  await waitForUi(
    mcp,
    `return window.location.pathname === '/' && !!document.querySelector('[data-testid="desktop-local-chat-status"]') && !!document.querySelector('[data-testid="desktop-local-chat-error"]') && !document.querySelector('[data-testid="desktop-local-chat-cancel"]') && !document.querySelector('[data-testid="desktop-local-chat-permission-tool-1"]');`,
    10_000,
  );
  await explicitQuitAndWaitForExit(mcp, launch, 'final idle quit');
  const fourthClose = await launch.close();
  const fourthAudit = await assertAuditClean(prepared.auditFile, 'final restart', { expectProbe: false });
  mcp.close();
  mcp = null;

  summary = {
    ok: true,
    root,
    firstAuditEvents: firstAudit.length,
    secondAuditEvents: secondAudit.length,
    thirdAuditEvents: thirdAudit.length,
    fourthAuditEvents: fourthAudit.length,
    firstSnapshots: firstClose.snapshots.length,
    secondSnapshots: secondClose.snapshots.length,
    thirdSnapshots: thirdClose.snapshots.length,
    fourthSnapshots: fourthClose.snapshots.length,
    defaultScreen: 'desktop-local-workspace-home',
    handoffRoundTrip: 'codex-regular -> claude-code -> opencode-acp -> codex-regular',
    previewsChecked: 3,
    notesReplaced: true,
    notesCleared: true,
    permissionApproved: true,
    cancelChildReleased: true,
    localNotificationsBlocked: firstNotificationBlocked,
    networkProbeCaptured: true,
    notificationClickConfirmed: true,
    localNotificationDefaultOff: true,
    staleNotificationClickIgnored: true,
    hiddenHomePreservedUnread: true,
    overlayTrayClickConfirmed: true,
    closeWindowPreservedLocalTask: true,
    explicitQuitReleasedLocalTask: true,
    finderExecutablePickerConfirmed: true,
    explicitQuitWhileRunningReleasedProviderAndGrandchild: true,
    explicitQuitWhileWaitingPermissionReleasedProviderAndGrandchild: true,
    restartedInterruptedNotSuccess: true,
    legacyLaunchArgsIgnored: true,
    oldTrayCacheUntouched: true,
    providerSessions: restored.session.providerSessions,
    transitions: restored.session.transitions.length,
    localChatMessages: restored.session.messages.length,
    presets: [['codex', false], ['claude-code', false], ['claude-cowork', false], ['opencode', false]],
    unexpectedNetworkAttempts: 0,
    syntheticNetworkProbeBlocked: 1,
    systemTasksStarted: 0,
    reviewScreenshots,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  try { mcp?.close(); } catch {}
  try { if (launch?.child && launch.child.exitCode == null) launch.child.kill('SIGKILL'); } catch {}
  try { claudeSseServer.closeAllConnections?.(); claudeSseServer.close(); } catch {}
  if (!summary) process.stderr.write(`Desktop local workspace E2E failed at root ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}
