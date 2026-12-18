import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const HIDDEN_AUDIT_FILENAME = 'hidden-tauri-audit.jsonl';
export const HIDDEN_ROOT_ENV = 'SOURCEPET_DATA_ROOT';
export const HIDDEN_AUDIT_ENV = 'HAPPIER_TAURI_HIDDEN_AUDIT_FILE';
export const HIDDEN_FRAME_ISOLATION_ENV = 'HAPPIER_TAURI_HIDDEN_ISOLATE_FRAME';
export const HIDDEN_DIALOG_PICKS_FILENAME = 'hidden-dialog-picks.json';

export function requireHiddenRoot(options = {}) {
    const root = options.root ?? options.env?.[HIDDEN_ROOT_ENV];
    assert.ok(
        typeof root === 'string' && root.trim(),
        'SOURCEPET_DATA_ROOT is required for hidden automated Tauri launches',
    );
    return path.resolve(root);
}

function copySanitizedBaseEnvironment(baseEnv) {
    const env = {};
    for (const [key, value] of Object.entries(baseEnv ?? {})) {
        if (value === undefined) continue;
        const upper = key.toUpperCase();
        if (upper.startsWith('SOURCEPET_') || upper.startsWith('HAPPIER_')) continue;
        env[key] = value;
    }
    return env;
}

export function buildHiddenTauriEnvironment(options = {}) {
    const root = requireHiddenRoot(options);
    const platform = options.platform ?? process.platform;
    const baseEnv = options.env ?? process.env;
    const home = path.join(root, 'home');
    const tmp = path.join(root, 'tmp');
    const auditFile = path.join(root, HIDDEN_AUDIT_FILENAME);
    const sourceRoot = path.join(root, 'sourcepet');
    const libraryHome = path.join(home, 'Library');
    const dirs = [
        home,
        path.join(libraryHome, 'Application Support'),
        path.join(libraryHome, 'Caches'),
        path.join(libraryHome, 'Logs'),
        path.join(libraryHome, 'Preferences'),
        path.join(libraryHome, 'Saved Application State'),
        path.join(libraryHome, 'WebKit'),
        tmp,
        sourceRoot,
        path.join(root, 'xdg', 'cache'),
        path.join(root, 'xdg', 'config'),
        path.join(root, 'xdg', 'data'),
        path.join(root, 'xdg', 'runtime'),
    ];
    const env = {
        ...copySanitizedBaseEnvironment(baseEnv),
        [HIDDEN_ROOT_ENV]: root,
        [HIDDEN_AUDIT_ENV]: auditFile,
        // Hidden acceptance runs must not reuse or pollute the normal desktop frame autosave.
        [HIDDEN_FRAME_ISOLATION_ENV]: '1',
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: tmp,
        XDG_CACHE_HOME: path.join(root, 'xdg', 'cache'),
        XDG_CONFIG_HOME: path.join(root, 'xdg', 'config'),
        XDG_DATA_HOME: path.join(root, 'xdg', 'data'),
        XDG_RUNTIME_DIR: path.join(root, 'xdg', 'runtime'),
        // Keep synthetic provider metadata away from real account/session/material roots.
        SOURCEPET_CODEX_HOME: path.join(sourceRoot, 'codex'),
        SOURCEPET_CLAUDE_HOME: path.join(sourceRoot, 'claude'),
        SOURCEPET_CLAUDE_DESKTOP_SESSIONS: path.join(sourceRoot, 'claude-desktop'),
        SOURCEPET_CLAUDE_COWORK_SESSIONS: path.join(sourceRoot, 'claude-cowork'),
        // Provider owners sometimes read their own standard overrides before HOME; never inherit
        // a real user's material root into an automated test.
        CODEX_HOME: path.join(sourceRoot, 'codex'),
        CLAUDE_CONFIG_DIR: path.join(sourceRoot, 'claude'),
    };
    if (platform === 'win32') {
        const profile = path.join(root, 'windows', 'profile');
        const appDataRoaming = path.join(root, 'windows', 'appdata', 'Roaming');
        const appDataLocal = path.join(root, 'windows', 'appdata', 'Local');
        dirs.push(profile, appDataRoaming, appDataLocal);
        env.USERPROFILE = profile;
        env.APPDATA = appDataRoaming;
        env.LOCALAPPDATA = appDataLocal;
        env.TEMP = tmp;
        env.TMP = tmp;
        // Never inherit a real user hive when isolating a Windows launch.
        delete env.HOMEDRIVE;
        delete env.HOMEPATH;
    }
    if (platform === 'linux') {
        dirs.push(path.join(root, 'xdg', 'runtime'));
    }
    return { root, home, tmp, auditFile, sourceRoot, dirs, env };
}

export async function createTemporaryHiddenRoot(label = 'happier-hidden-tauri-') {
    return mkdtemp(path.join(os.tmpdir(), label));
}

export async function prepareHiddenTauriRoot(options = {}) {
    const prepared = buildHiddenTauriEnvironment(options);
    await mkdir(prepared.root, { recursive: true });
    for (const dir of prepared.dirs) {
        await mkdir(dir, { recursive: true, mode: dir.endsWith('runtime') ? 0o700 : undefined });
    }
    await rm(prepared.auditFile, { force: true });
    return prepared;
}

export async function queueHiddenTauriDirectoryPick(root, directory) {
    const resolved = requireHiddenRoot({ root });
    assert.ok(
        typeof directory === 'string' && path.isAbsolute(directory),
        'synthetic hidden directory pick must be an absolute path',
    );
    await queueHiddenTauriDialogPick(resolved, 'directories', directory);
}

export async function queueHiddenTauriExecutablePick(root, executable) {
    const resolved = requireHiddenRoot({ root });
    assert.ok(
        typeof executable === 'string' && path.isAbsolute(executable),
        'synthetic hidden executable pick must be an absolute path',
    );
    await queueHiddenTauriDialogPick(resolved, 'files', executable);
}

async function queueHiddenTauriDialogPick(root, key, selectedPath) {
    await mkdir(root, { recursive: true });
    const picksPath = path.join(root, HIDDEN_DIALOG_PICKS_FILENAME);
    let queued = {};
    try {
        const existing = JSON.parse(await readFile(picksPath, 'utf8'));
        if (existing && typeof existing === 'object' && !Array.isArray(existing)) queued = existing;
    } catch (error) {
        if (!error || typeof error !== 'object' || error.code !== 'ENOENT') throw error;
    }
    await writeFile(
        picksPath,
        JSON.stringify({ ...queued, [key]: [selectedPath] }),
        'utf8',
    );
}

export async function readHiddenTauriAudit(auditFile) {
    let contents;
    try {
        contents = await readFile(auditFile, 'utf8');
    } catch (error) {
        if (error && typeof error === 'object' && error.code === 'ENOENT') {
            return [];
        }
        throw error;
    }
    return contents
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
}

function collectWindowStates(events) {
    const windows = [];
    for (const event of events) {
        if (event?.event === 'snapshot') {
            assert.ok(
                Array.isArray(event?.detail?.windows),
                `Hidden Tauri snapshot must include a window list: ${JSON.stringify(event)}`,
            );
            windows.push(...event.detail.windows.map((window) => ({ source: 'snapshot', ...window })));
        }
        if (event?.event === 'window') {
            assert.ok(
                event?.detail && typeof event.detail === 'object' && !Array.isArray(event.detail),
                `Hidden Tauri window event must include observed state: ${JSON.stringify(event)}`,
            );
            windows.push({ source: 'window', ...event.detail });
        }
    }
    return windows;
}

export function validateHiddenTauriAudit(events, options = {}) {
    const requireStarted = options.requireStarted ?? true;
    const violations = events.filter((event) => event?.event === 'violation');
    assert.deepEqual(
        violations,
        [],
        `Automated Tauri windows must stay hidden, unfocused, non-topmost and free of OS UI side effects: ${JSON.stringify(violations)}`,
    );
    for (const window of collectWindowStates(events)) {
        assert.equal(
            window.inspected,
            true,
            `Hidden Tauri window state must come from a real inspection: ${JSON.stringify(window)}`,
        );
        for (const field of ['visible', 'focused', 'topmost']) {
            assert.equal(
                typeof window[field],
                'boolean',
                `Hidden Tauri window state must include boolean ${field}: ${JSON.stringify(window)}`,
            );
            assert.equal(
                window[field],
                false,
                `Automated Tauri window state must remain hidden, unfocused and non-topmost: ${JSON.stringify(window)}`,
            );
        }
    }
    if (requireStarted) {
        const started = events.some(
            (event) => event?.event === 'lifecycle' && event?.action === 'started',
        );
        assert.ok(started, 'Hidden Tauri audit must record a started lifecycle event from hidden automation mode');
    }
    return {
        events,
        intents: events.filter((event) => event?.event === 'intent'),
        snapshots: events.filter((event) => event?.event === 'snapshot'),
    };
}

export async function assertHiddenTauriAudit(options = {}) {
    const auditFile = options.auditFile ?? (options.root || options.env?.[HIDDEN_ROOT_ENV] ? path.join(requireHiddenRoot(options), HIDDEN_AUDIT_FILENAME) : null);
    assert.ok(typeof auditFile === 'string' && auditFile.trim(), 'auditFile is required');
    const events = await readHiddenTauriAudit(auditFile);
    return validateHiddenTauriAudit(events, options);
}

function waitForExit(child, timeoutMs) {
    if (!child || child.exitCode != null || child.signalCode != null) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
        child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

export async function launchHiddenTauriDesktop(options = {}) {
    const executablePath = options.executablePath;
    assert.ok(
        typeof executablePath === 'string' && executablePath.trim(),
        'executablePath is required for hidden Tauri launches',
    );
    const prepared = await prepareHiddenTauriRoot(options);
    const startupMarker = options.startupMarker
        ? path.resolve(options.startupMarker)
        : null;
    if (startupMarker) {
        await rm(startupMarker, { force: true });
        prepared.env.HAPPIER_TAURI_STARTUP_MARKER = startupMarker;
    }
    const spawnImpl = options.spawnImpl ?? spawn;
    const child = spawnImpl(executablePath, options.args ?? [], {
        cwd: options.cwd,
        env: prepared.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString();
    });
    let spawnError = null;
    child.once('error', (error) => {
        spawnError = error;
    });

    async function assertHidden(auditOptions = {}) {
        if (spawnError) throw spawnError;
        return assertHiddenTauriAudit({
            auditFile: prepared.auditFile,
            ...auditOptions,
        });
    }

    async function waitForReady(timeoutMs = 15_000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (spawnError) throw spawnError;
            if (child.exitCode != null) {
                throw new Error(
                    `Hidden Tauri process exited before ready (code=${child.exitCode})\nstdout:\n${stdout}\nstderr:\n${stderr}`,
                );
            }
            if (startupMarker) {
                try {
                    await readFile(startupMarker, 'utf8');
                    await assertHidden();
                    return;
                } catch (error) {
                    if (!error || typeof error !== 'object' || error.code !== 'ENOENT') {
                        throw error;
                    }
                }
            } else {
                const events = await readHiddenTauriAudit(prepared.auditFile);
                if (events.some((event) => event?.event === 'lifecycle' && event?.action === 'ready')) {
                    validateHiddenTauriAudit(events);
                    return;
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(
            `Hidden Tauri process did not become ready in ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`,
        );
    }

    async function close() {
        let assertionError = null;
        try {
            await assertHidden();
        } catch (error) {
            assertionError = error;
        }
        if (child.exitCode == null && child.signalCode == null) {
            child.kill('SIGTERM');
            await waitForExit(child, 2_000);
            if (child.exitCode == null && child.signalCode == null) {
                child.kill('SIGKILL');
                await waitForExit(child, 2_000);
            }
        }
        let result = null;
        try {
            result = await assertHidden();
        } catch (error) {
            if (!assertionError) assertionError = error;
        }
        if (assertionError) throw assertionError;
        return result;
    }

    return {
        child,
        prepared,
        get stdout() {
            return stdout;
        },
        get stderr() {
            return stderr;
        },
        assertHidden,
        waitForReady,
        close,
    };
}
