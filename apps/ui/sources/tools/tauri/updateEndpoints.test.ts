import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function readJson(filePath: string) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

describe('Tauri updater endpoints', () => {
    it('keeps local desktop configs free of remote update feed endpoints', () => {
        const stableConfigPath = path.resolve(__dirname, '../../../src-tauri/tauri.conf.json');
        const previewConfigPath = path.resolve(__dirname, '../../../src-tauri/tauri.preview.conf.json');
        const publicdevConfigPath = path.resolve(__dirname, '../../../src-tauri/tauri.publicdev.conf.json');

        const stableConfig = readJson(stableConfigPath);
        const previewConfig = readJson(previewConfigPath);
        const publicdevConfig = readJson(publicdevConfigPath);

        for (const config of [stableConfig, previewConfig, publicdevConfig]) {
            expect(config.plugins?.updater).toBeUndefined();
            expect(JSON.stringify(config)).not.toContain('/releases/download/ui-desktop-');
        }
    });
});
