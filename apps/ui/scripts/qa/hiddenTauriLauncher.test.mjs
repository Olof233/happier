import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    HIDDEN_AUDIT_FILENAME,
    HIDDEN_DIALOG_PICKS_FILENAME,
    assertHiddenTauriAudit,
    buildHiddenTauriEnvironment,
    createTemporaryHiddenRoot,
    launchHiddenTauriDesktop,
    queueHiddenTauriDirectoryPick,
    validateHiddenTauriAudit,
} from './hiddenTauriLauncher.mjs';

test('hidden launcher requires an isolated SOURCEPET_DATA_ROOT before spawning', async () => {
    let spawned = false;
    await assert.rejects(
        launchHiddenTauriDesktop({
            executablePath: '/synthetic/happier',
            env: {},
            spawnImpl: () => {
                spawned = true;
            },
        }),
        /SOURCEPET_DATA_ROOT/,
    );
    assert.equal(spawned, false);
});

test('hidden launcher isolates macOS data directories and source metadata under the temporary root', async () => {
    const root = './synthetic-hidden-root';
    const prepared = buildHiddenTauriEnvironment({
        root,
        env: {},
        platform: 'darwin',
    });
    const resolved = path.resolve(root);
    assert.equal(prepared.env.SOURCEPET_DATA_ROOT, resolved);
    assert.equal(prepared.env.HOME, path.join(resolved, 'home'));
    assert.equal(prepared.env.CFFIXED_USER_HOME, path.join(resolved, 'home'));
    assert.equal(prepared.env.TMPDIR, path.join(resolved, 'tmp'));
    assert.equal(prepared.env.HAPPIER_TAURI_HIDDEN_AUDIT_FILE, path.join(resolved, HIDDEN_AUDIT_FILENAME));
    assert.equal(prepared.env.HAPPIER_TAURI_HIDDEN_ISOLATE_FRAME, '1');
    assert.equal(prepared.env.SOURCEPET_CODEX_HOME, path.join(resolved, 'sourcepet', 'codex'));
    assert.equal(prepared.env.CODEX_HOME, path.join(resolved, 'sourcepet', 'codex'));
    assert.equal(prepared.env.CLAUDE_CONFIG_DIR, path.join(resolved, 'sourcepet', 'claude'));
    assert.ok(prepared.dirs.includes(path.join(resolved, 'home', 'Library', 'Application Support')));
    assert.ok(prepared.dirs.includes(path.join(resolved, 'home', 'Library', 'WebKit')));
});

test('hidden audit accepts display/level intents while rejecting visible, focused or topmost snapshots', () => {
    const clean = [
        { event: 'lifecycle', action: 'started' },
        { event: 'intent', action: 'pet_overlay.show', window: 'pet_overlay' },
        { event: 'intent', action: 'pet_overlay.level', detail: { alwaysOnTop: true } },
        {
            event: 'snapshot',
            action: 'ready',
            detail: { windows: [{ label: 'main', visible: false, focused: false, topmost: false, inspected: true }] },
        },
    ];
    const result = validateHiddenTauriAudit(clean);
    assert.equal(result.intents.length, 2);
    for (const [field, value] of [['visible', true], ['focused', true], ['topmost', true]]) {
        const bad = structuredClone(clean);
        bad[3].detail.windows[0][field] = value;
        assert.throws(() => validateHiddenTauriAudit(bad), /hidden, unfocused, non-topmost|hidden/);
    }
});

test('hidden audit rejects uninspected, missing or non-boolean window observations', () => {
    const base = [
        { event: 'lifecycle', action: 'started' },
        {
            event: 'snapshot',
            action: 'ready',
            detail: { windows: [{ label: 'main', visible: false, focused: false, topmost: false, inspected: true }] },
        },
    ];
    for (const invalid of [
        { label: 'main', visible: false, focused: false, topmost: false, inspected: false },
        { label: 'main', visible: false, focused: false, topmost: false },
        { label: 'main', visible: false, focused: false, inspected: true },
        { label: 'main', visible: 0, focused: false, topmost: false, inspected: true },
    ]) {
        const events = structuredClone(base);
        events[1].detail.windows = [invalid];
        assert.throws(() => validateHiddenTauriAudit(events), /real inspection|boolean|hidden/);
    }
    assert.throws(
        () => validateHiddenTauriAudit([
            { event: 'lifecycle', action: 'started' },
            { event: 'window', action: 'created', detail: { label: 'main', inspected: false } },
        ]),
        /real inspection|boolean/,
    );
    assert.throws(
        () => validateHiddenTauriAudit([
            { event: 'lifecycle', action: 'started' },
            { event: 'snapshot', action: 'ready', detail: {} },
        ]),
        /window list/,
    );
});

test('hidden launcher sanitizes inherited data roots and isolates Windows user directories', () => {
    const root = './synthetic-hidden-root-win';
    const resolved = path.resolve(root);
    const prepared = buildHiddenTauriEnvironment({
        root,
        platform: 'win32',
        env: {
            PATH: 'C:\Tools',
            SOURCEPET_DATA_ROOT: 'C:\Users\real\SourcePet Desktop',
            SOURCEPET_CODEX_HOME: 'C:\Users\real\.codex',
            CODEX_HOME: 'C:\Users\real\.codex',
            CLAUDE_CONFIG_DIR: 'C:\Users\real\.claude',
            HAPPIER_HOME_DIR: 'C:\Users\real\.happier',
            HAPPIER_EXTERNAL_SOURCES_ROOT: 'C:\Users\real\external-sources',
            HAPPIER_TAURI_HIDDEN_AUDIT_FILE: 'C:\Users\real\audit.jsonl',
            APPDATA: 'C:\Users\real\AppData\Roaming',
            LOCALAPPDATA: 'C:\Users\real\AppData\Local',
            USERPROFILE: 'C:\Users\real',
            TEMP: 'C:\Users\real\Temp',
            TMP: 'C:\Users\real\Temp',
            HOMEDRIVE: 'C:',
            HOMEPATH: '\Users\real',
        },
    });
    assert.equal(prepared.env.PATH, 'C:\Tools');
    assert.equal(prepared.env.SOURCEPET_DATA_ROOT, resolved);
    assert.equal(prepared.env.SOURCEPET_CODEX_HOME, path.join(resolved, 'sourcepet', 'codex'));
    assert.equal(prepared.env.CODEX_HOME, path.join(resolved, 'sourcepet', 'codex'));
    assert.equal(prepared.env.CLAUDE_CONFIG_DIR, path.join(resolved, 'sourcepet', 'claude'));
    assert.equal(prepared.env.HAPPIER_TAURI_HIDDEN_AUDIT_FILE, path.join(resolved, HIDDEN_AUDIT_FILENAME));
    assert.equal(prepared.env.USERPROFILE, path.join(resolved, 'windows', 'profile'));
    assert.equal(prepared.env.APPDATA, path.join(resolved, 'windows', 'appdata', 'Roaming'));
    assert.equal(prepared.env.LOCALAPPDATA, path.join(resolved, 'windows', 'appdata', 'Local'));
    assert.equal(prepared.env.TEMP, path.join(resolved, 'tmp'));
    assert.equal(prepared.env.TMP, path.join(resolved, 'tmp'));
    assert.equal(prepared.env.HOMEDRIVE, undefined);
    assert.equal(prepared.env.HOMEPATH, undefined);
    assert.equal(prepared.env.HAPPIER_HOME_DIR, undefined);
    assert.equal(prepared.env.HAPPIER_EXTERNAL_SOURCES_ROOT, undefined);
    for (const dir of [
        path.join(resolved, 'windows', 'profile'),
        path.join(resolved, 'windows', 'appdata', 'Roaming'),
        path.join(resolved, 'windows', 'appdata', 'Local'),
    ]) {
        assert.ok(prepared.dirs.includes(dir));
    }
    for (const value of Object.values(prepared.env)) {
        assert.ok(!String(value).includes('C:\\Users\\real'));
    }
});

test('hidden audit preserves a transient violation even after a later hidden snapshot', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'happier-hidden-audit-'));
    try {
        const auditFile = path.join(root, HIDDEN_AUDIT_FILENAME);
        await writeFile(
            auditFile,
            [
                JSON.stringify({ event: 'lifecycle', action: 'started' }),
                JSON.stringify({ event: 'violation', action: 'window.focus', window: 'main' }),
                JSON.stringify({
                    event: 'snapshot',
                    action: 'later',
                    detail: { windows: [{ label: 'main', visible: false, focused: false, topmost: false, inspected: true }] },
                }),
            ].join('\n') + '\n',
        );
        await assert.rejects(assertHiddenTauriAudit({ auditFile }), /window\.focus/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('hidden launcher fails when audit was never written and still closes its owned child', async () => {
    const root = await createTemporaryHiddenRoot();
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    let kills = [];
    child.kill = (signal) => {
        kills.push(signal);
        child.signalCode = signal;
        queueMicrotask(() => child.emit('exit', null, signal));
    };
    try {
        const launched = await launchHiddenTauriDesktop({
            executablePath: '/synthetic/happier',
            root,
            spawnImpl: () => child,
        });
        await assert.rejects(launched.close(), /started lifecycle event/);
        assert.deepEqual(kills, ['SIGTERM']);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('hidden launcher queues an absolute synthetic directory pick under the isolated root', async () => {
    const root = await createTemporaryHiddenRoot();
    try {
        const synthetic = path.join(root, 'synthetic-pet');
        await queueHiddenTauriDirectoryPick(root, synthetic);
        const queued = JSON.parse(await readFile(path.join(root, HIDDEN_DIALOG_PICKS_FILENAME), 'utf8'));
        assert.deepEqual(queued, { directories: [synthetic] });
        await assert.rejects(
            () => queueHiddenTauriDirectoryPick(root, 'relative/pet'),
            /absolute path/,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('hidden launcher queues executable picks beside directory picks without accepting relative paths', async () => {
    const root = await createTemporaryHiddenRoot();
    try {
        const syntheticDirectory = path.join(root, 'synthetic-work');
        const syntheticExecutable = path.join(root, 'synthetic-claude');
        await writeFile(syntheticExecutable, 'synthetic executable');
        const { queueHiddenTauriDirectoryPick, queueHiddenTauriExecutablePick } = await import('./hiddenTauriLauncher.mjs');
        await queueHiddenTauriDirectoryPick(root, syntheticDirectory);
        await queueHiddenTauriExecutablePick(root, syntheticExecutable);
        const queued = JSON.parse(await readFile(path.join(root, HIDDEN_DIALOG_PICKS_FILENAME), 'utf8'));
        assert.deepEqual(queued, { directories: [syntheticDirectory], files: [syntheticExecutable] });
        await assert.rejects(
            () => queueHiddenTauriExecutablePick(root, 'relative/claude'),
            /absolute path/,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('hidden launcher closes a child after a clean started audit', async () => {
    const root = await createTemporaryHiddenRoot();
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = (signal) => {
        child.signalCode = signal;
        queueMicrotask(() => child.emit('exit', null, signal));
    };
    try {
        const launched = await launchHiddenTauriDesktop({
            executablePath: '/synthetic/happier',
            root,
            spawnImpl: () => {
                setTimeout(async () => {
                    const file = path.join(root, HIDDEN_AUDIT_FILENAME);
                    await writeFile(
                        file,
                        JSON.stringify({ event: 'lifecycle', action: 'started' }) +
                            '\n' +
                            JSON.stringify({ event: 'lifecycle', action: 'ready' }) +
                            '\n',
                    );
                }, 20);
                return child;
            },
        });
        await launched.waitForReady(2_000);
        const result = await launched.close();
        assert.ok(result.events.some((event) => event.action === 'ready'));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
