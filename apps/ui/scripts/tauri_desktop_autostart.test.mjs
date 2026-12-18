import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('local desktop Tauri wiring keeps the tray local and excludes autostart, updater, http, opener and deep-link plugins', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const srcTauriDir = join(packageRoot, 'src-tauri');

  const cargoToml = await readFile(join(srcTauriDir, 'Cargo.toml'), 'utf8');
  const libSource = await readFile(join(srcTauriDir, 'src', 'lib.rs'), 'utf8');
  const traySource = await readFile(join(srcTauriDir, 'src', 'tray.rs'), 'utf8');
  const menuBarSource = await readFile(join(srcTauriDir, 'src', 'menu_bar.rs'), 'utf8');
  const config = JSON.parse(await readFile(join(srcTauriDir, 'tauri.conf.json'), 'utf8'));
  const capability = JSON.parse(await readFile(join(srcTauriDir, 'capabilities', 'default.json'), 'utf8'));

  assert.match(cargoToml, /tauri = \{ version = "2\.12\.1", features = \[[^\]]*"tray-icon"/);
  for (const forbidden of [
    /tauri-plugin-autostart/,
    /tauri-plugin-updater/,
    /tauri-plugin-http/,
    /tauri-plugin-opener/,
    /tauri-plugin-deep-link/,
  ]) {
    assert.doesNotMatch(cargoToml, forbidden);
  }
  assert.doesNotMatch(cargoToml, /features\s*=\s*\[[^\]]*"deep-link"/);

  assert.doesNotMatch(libSource, /mod autostart;/);
  assert.doesNotMatch(libSource, /mod system_tasks;/);
  assert.doesNotMatch(libSource, /mod app_updates/);
  assert.match(libSource, /mod tray;/);
  assert.match(libSource, /tray::register\(app\)\?/);
  assert.match(libSource, /tray::desktop_set_tray_state/);
  assert.doesNotMatch(libSource, /daemon\.service\./);
  assert.doesNotMatch(libSource, /tauri_plugin_(?:autostart|updater|http|opener|deep_link)/);

  assert.match(traySource, /TrayIconBuilder/);
  assert.match(traySource, /desktop_set_tray_state/);
  assert.match(traySource, /pet_visible/);
  assert.doesNotMatch(traySource, /PERSISTED_TRAY_STATE_FILE/);
  assert.doesNotMatch(traySource, /daemon\.service/);

  assert.match(menuBarSource, /toggle_desktop_pet/);
  assert.match(menuBarSource, /request_quit/);
  assert.doesNotMatch(menuBarSource, /daemon\.service|stop_service|start_at_login|autostart/);

  assert.equal(config.plugins, undefined);
  assert.equal(config.bundle.externalBin.includes('binaries/hsetup'), false);
  assert.ok(config.bundle.externalBin.includes('binaries/sourcepet-local-sidecar'));
  assert.equal(typeof config.app.security.csp, 'string');
  assert.match(config.app.security.csp, /default-src 'self'/);
  assert.doesNotMatch(config.app.security.csp, /https:\*|http:\*/);

  const permissions = capability.permissions;
  for (const forbidden of [
    'http:default',
    'deep-link:default',
    'dialog:allow-open',
    'allow-desktop-fetch-update',
    'allow-desktop-download-update',
    'allow-desktop-install-update',
    'allow-desktop-pick-ssh-identity-file',
    'allow-start-system-task',
    'allow-cancel-system-task',
    'allow-desktop-uninstall-components',
  ]) {
    assert.equal(permissions.includes(forbidden), false, forbidden);
  }
  for (const required of [
    'allow-desktop-pick-directory',
    'allow-desktop-set-tray-state',
    'allow-desktop-sourcepet-local-request',
    'allow-desktop-show-main-window',
    'allow-desktop-show-clickable-notification',
    'allow-desktop-notification-permission-state',
    'allow-desktop-request-notification-permission',
    'allow-desktop-take-pending-notification-data',
  ]) {
    assert.ok(permissions.includes(required), required);
  }

  const notificationSource = await readFile(join(srcTauriDir, 'src', 'desktop_notification.rs'), 'utf8');
  assert.match(notificationSource, /sanitize_click_data/);
  assert.match(notificationSource, /handle_platform_notification_click_now/);
  assert.match(notificationSource, /happier_macos_notifications_show/);
  assert.match(notificationSource, /Toast::new/);
  assert.doesNotMatch(notificationSource, /open_url|std::process::Command|plugin:deep-link/);
  const macNotificationSource = await readFile(join(srcTauriDir, 'native', 'macos_notifications.m'), 'utf8');
  assert.match(macNotificationSource, /UNUserNotificationCenter/);
  assert.doesNotMatch(macNotificationSource, /openURL|NSWorkspace|NSTask/);
});
