import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

for (const [ring, filename] of [['stable', 'tauri.conf.json'], ['preview', 'tauri.preview.conf.json'], ['publicdev', 'tauri.publicdev.conf.json']]) {
  test(`local desktop ${ring} config disables deep-link and updater plugins and declares a local CSP`, async () => {
    const config = JSON.parse(await readFile(new URL(`../src-tauri/${filename}`, import.meta.url), 'utf8'));
    assert.equal(config.plugins?.['deep-link'], undefined);
    assert.equal(config.plugins?.updater, undefined);
    assert.equal(typeof config.app?.security?.csp, 'string');
    assert.match(config.app.security.csp, /default-src 'self'/);
    assert.doesNotMatch(config.app.security.csp, /https:\/\/(?!tauri\.localhost)/);
    assert.deepEqual(config.app.security.dangerousDisableAssetCspModification, ['style-src']);
    const externalBins = config.bundle?.externalBin ?? ['binaries/sourcepet-local-sidecar'];
    assert.equal(externalBins.some((entry) => entry.includes('hsetup')), false);
  });
}
