import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { PET_ANIMATION_ROWS_V1, PET_DAEMON_RPC_METHODS } from '@happier-dev/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { ConfigRepository } from './configuration';
import { CoreStore } from './eventStore';
import { DEFAULT_EXTERNAL_SOURCE_PRESETS, ExternalSourcesService } from './service';
import { importLocalPetDirectory, inspectLocalPetDirectory } from '@/pets/storage/importLocalPetDirectory';
import { createSourcePetLocalSidecarHandlers } from '@/sourcepetLocalSidecar';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const NOW = 1_700_000_000_000;

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function snapshotTree(root: string): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  async function visit(directory: string, prefix: string): Promise<void> {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await visit(full, relative);
      else if (entry.isFile()) output[relative] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await visit(root, '');
  return output;
}

async function createLegacyPet(root: string): Promise<string> {
  const folder = join(root, 'legacy-pet');
  await mkdir(folder, { recursive: true });
  const width = 1536;
  const height = 2288;
  const raw = Buffer.alloc(width * height * 4);
  for (const row of PET_ANIMATION_ROWS_V1) {
    for (let frame = 0; frame < row.frames; frame += 1) {
      const x = frame * 192 + 88;
      const y = row.row * 208 + 96;
      const offset = (y * width + x) * 4;
      raw[offset] = 120;
      raw[offset + 1] = 180;
      raw[offset + 2] = 220;
      raw[offset + 3] = 255;
    }
  }
  const atlas = await sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
  await writeFile(join(folder, 'pet.json'), JSON.stringify({
    spriteVersionNumber: 2,
    displayName: 'Legacy Mochi',
    spritesheetPath: 'sheet.png',
  }));
  await writeFile(join(folder, 'sheet.png'), atlas);
  return folder;
}

async function writeLegacyRoot(source: string, petFolder: string): Promise<void> {
  const preferences = {
    width: 144,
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
    petDirectory: petFolder,
    inboxes: { codex: '/legacy/inbox-not-trusted' },
    launches: { codex: { appPath: '/legacy/unverified-app' } },
    monitoring: {
      staleAfterSeconds: 300,
      profiles: {
        codex: { entrypoint: 'desktop', cliPath: '/legacy/untrusted-cli' },
        opencode: { entrypoint: 'cli', cliPath: '/legacy/untrusted-opencode' },
      },
      manualEnds: {
        'codex\0session-stopped': { runId: 'run-stop', endedAt: 1_700_000_400 },
      },
    },
    experience: {
      aliases: {
        'codex\0session-read': 'Legacy alias',
        'codex\0session-newer': 'Stale legacy alias',
      },
      notifications: { enabled: false, attention: false, terminal: true, showTitles: true },
      terminalRead: {
        'codex\0session-read': { runId: 'run-read', kind: 'completed' },
      },
      conversationRead: {
        'codex\0session-read': { runId: 'run-read', sequence: 2 },
      },
      baselineEstablished: true,
    },
  };
  await writeFile(join(source, 'desktop-preferences.json'), JSON.stringify(preferences));
  await writeFile(join(source, 'sources.json'), JSON.stringify([
    { id: 'codex', name: 'Legacy Codex Name', color: '#68A879', adapter: 'codex', enabled: true },
    { id: 'legacy-work', name: 'Legacy Work', color: '#445566', adapter: 'custom', enabled: true },
  ]));
  await writeFile(join(source, 'sessions.json'), JSON.stringify({
    version: 1,
    sessions: [
      {
        id: 'codex\0session-read', sourceId: 'codex', sessionId: 'session-read', runId: 'run-read',
        sequence: 2, kind: 'completed', updatedAt: 1_700_000_100, retiredRuns: [], eventIds: ['evt-read'], title: 'Old read task',
      },
      {
        id: 'codex\0session-unread', sourceId: 'codex', sessionId: 'session-unread', runId: 'run-unread',
        sequence: 2, kind: 'completed', updatedAt: 1_700_000_200, retiredRuns: [], eventIds: ['evt-unread'], title: 'Unread legacy task',
      },
      {
        id: 'codex\0session-newer', sourceId: 'codex', sessionId: 'session-newer', runId: 'run-old',
        sequence: 1, kind: 'started', updatedAt: 1_600_000_000, retiredRuns: [], eventIds: ['evt-old'], title: 'Old version',
      },
      {
        id: 'codex\0session-stopped', sourceId: 'codex', sessionId: 'session-stopped', runId: 'run-stop',
        sequence: 1, kind: 'started', updatedAt: 1_700_000_300, retiredRuns: [], eventIds: ['evt-stop'], title: 'Stopped legacy task',
      },
    ],
    pending: [{
      protocolVersion: 1, eventId: 'evt-pending-start', sourceId: 'legacy-work', sessionId: 'legacy-session',
      runId: 'legacy-run', sequence: 1, kind: 'started', occurredAt: 1_700_000_250, title: 'Legacy pending task',
    }],
    notificationTransitions: [],
  }));
  await writeFile(join(source, 'notifications.json'), JSON.stringify({
    version: 1,
    keys: [JSON.stringify(['codex', 'session-read', 'run-read', 'completed'])],
  }));
  await mkdir(join(source, 'inbox'), { recursive: true });
  await writeFile(join(source, 'inbox', 'event.json'), JSON.stringify({
    protocolVersion: 1, eventId: 'evt-legacy-done', sourceId: 'legacy-work', sessionId: 'legacy-session',
    runId: 'legacy-run', sequence: 2, kind: 'completed', occurredAt: 1_700_000_260,
  }));
}

async function setupCurrentState(base: string) {
  const externalRoot = join(base, 'external-sources');
  const shared = join(base, 'current-shared');
  await mkdir(join(shared, 'inbox'), { recursive: true });
  const repo = new ConfigRepository(externalRoot);
  await repo.initialize();
  await repo.saveSources([
    { id: 'codex', name: 'Current Codex', color: '#111111', adapter: 'codex', enabled: true },
  ]);
  await repo.savePreferences({
    inboxes: { codex: shared },
    experience: {
      aliases: { 'codex\0session-newer': 'Current newer alias' },
      notifications: { enabled: true, attention: false, terminal: true, showTitles: false },
      terminalRead: {},
      baselineEstablished: true,
    },
    monitoring: {
      staleAfterSeconds: 90,
      profiles: { codex: { entrypoint: 'cli', cliPath: '/current/cli' } },
      manualEnds: {},
    },
  });
  await writeFile(join(externalRoot, 'sessions.json'), JSON.stringify({
    version: 1,
    sessions: [
      {
        id: 'codex\0session-newer', sourceId: 'codex', sessionId: 'session-newer', runId: 'run-new',
        sequence: 5, kind: 'completed', updatedAt: 1_800_000_000, retiredRuns: [], eventIds: ['evt-new'],
        title: 'Newer Happier task',
      },
      {
        id: 'codex\0existing-session', sourceId: 'codex', sessionId: 'existing-session', runId: 'run-existing',
        sequence: 2, kind: 'completed', updatedAt: 1_750_000_000, retiredRuns: [], eventIds: ['evt-existing'],
        title: 'Existing Happier task',
      },
    ],
    pending: [],
    notificationTransitions: [],
  }));
  await writeFile(join(externalRoot, 'notifications.json'), JSON.stringify({
    version: 1,
    keys: [JSON.stringify(['codex', 'existing-session', 'run-existing', 'completed'])],
  }));
  return { externalRoot, shared };
}

function createService(root: string, managedRoot: string, delivered: unknown[] = []) {
  return new ExternalSourcesService(root, {
    nowMs: () => NOW,
    deliverNotice: async (notice) => {
      delivered.push(notice);
      return true;
    },
    legacyMigration: { managedRoot },
  });
}

describe('legacy SourcePet read-only migration', () => {
  it('previews, applies, repeats and rolls back real legacy files while preserving newer config and not replaying notices', async () => {
    const base = await tempRoot('happier-legacy-migration-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    const petFolder = await createLegacyPet(base);
    await writeLegacyRoot(source, petFolder);
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const sourceBefore = await snapshotTree(source);
    const delivered: unknown[] = [];
    const service = createService(externalRoot, managedRoot, delivered);

    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error('expected preview');
    const previewText = JSON.stringify(preview);
    expect(previewText).not.toContain('/legacy/inbox-not-trusted');
    expect(previewText).not.toContain('/legacy/untrusted-cli');
    expect(previewText).not.toContain('Legacy alias');
    expect(preview.importable).toMatchObject({
      sources: 2, sessions: 4, events: 2, aliases: 2, readMarkers: 2, manualEnds: 1, notificationKeys: 1,
    });
    expect(preview.sources.map((item) => [item.id, item.status])).toEqual([
      ['codex', 'conflict'],
      ['legacy-work', 'add'],
    ]);
    expect(preview.petAsset).toMatchObject({ status: 'available', displayName: 'Legacy Mochi' });
    expect(preview.petAsset.sourceKey).toMatch(/^pet:[a-f0-9]{32}$/);
    expect(preview.devicePreferences).toMatchObject({
      width: 144, x: 100, y: 50, capsuleOpacity: 0.55, theme: 'dark',
    });
    expect(preview.skipped.map((item) => item.code)).toEqual(expect.arrayContaining([
      'untrusted_inbox_paths', 'untrusted_launch_paths', 'untrusted_cli_paths',
    ]));
    expect(preview.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'source', code: 'existing-config', sourceId: 'codex' }),
      expect.objectContaining({ kind: 'preference', code: 'existing-alias' }),
      expect.objectContaining({ kind: 'preference', code: 'existing-notification-preferences' }),
      expect.objectContaining({ kind: 'preference', code: 'existing-stale-threshold' }),
      expect.objectContaining({ kind: 'preference', code: 'existing-source-profile' }),
      expect.objectContaining({ kind: 'session', code: 'existing-newer' }),
    ]));
    expect(preview.canApply).toBe(true);

    const deviceSnapshot = {
      petsCompanionWidthPx: 92,
      petsCompanionSizeScale: 1,
      desktopPetOverlayCapsuleOpacity: 0.65,
      petsAnimationSpeeds: {
        idle: 1, 'running-right': 1, 'running-left': 1, waving: 1, jumping: 1,
        failed: 1, waiting: 1, running: 1, review: 1,
      },
      themePreference: 'adaptive',
      desktopPetOverlayAnchor: 'bottomRight',
      desktopPetOverlayOffset: { x: 0, y: 0 },
      petsSelectedPetOverride: { kind: 'inherit' },
    };
    const deviceAppliedSnapshot = {
      ...deviceSnapshot,
      petsCompanionWidthPx: 144,
      petsCompanionSizeScale: 1.5,
      desktopPetOverlayCapsuleOpacity: 0.55,
      petsAnimationSpeeds: {
        idle: 0.5, 'running-right': 2, 'running-left': 0.75, waving: 1.25, jumping: 3,
        failed: 0.25, waiting: 1.5, running: 2.5, review: 0.4,
      },
      themePreference: 'dark',
      desktopPetOverlayOffset: { x: -1028, y: -498 },
      petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: preview.petAsset.sourceKey },
    };
    const applied = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot,
      deviceAppliedSnapshot,
      petSourceMetadataExistedBefore: false,
    });
    expect(applied).toMatchObject({
      ok: true,
      changed: true,
      result: {
        addedSources: 1,
        addedSessions: 3,
        addedEvents: 2,
        mergedAliases: 1,
        mergedReadMarkers: 2,
        mergedManualEnds: 1,
        mergedNotificationKeys: 1,
      },
      petExistedBefore: false,
      importedPet: {
        kind: 'happierManagedLocal',
        displayName: 'Legacy Mochi',
      },
      state: { status: 'applied', canRollback: true },
    });
    if (!applied.ok) throw new Error('expected apply');
    expect(applied.devicePreferences).toMatchObject({
      width: 144, x: 100, y: 50, capsuleOpacity: 0.55, theme: 'dark',
      animationSpeeds: expect.objectContaining({ completed: 0.4, idle: 0.5 }),
    });
    expect(await snapshotTree(source)).toEqual(sourceBefore);

    const snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sources.map((item) => item.id)).toEqual(['codex', 'legacy-work']);
    expect(snapshot.sources.find((item) => item.id === 'legacy-work')).toMatchObject({ name: 'Legacy Work', enabled: true });
    expect(snapshot.sources.find((item) => item.id === 'codex')).toMatchObject({ name: 'Current Codex', color: '#111111' });
    expect(snapshot.settings?.staleAfterSeconds).toBe(90);
    expect(snapshot.settings?.profiles.codex).toEqual({ entrypoint: 'cli', cliPath: '/current/cli' });
    const migratedPrefs = JSON.parse(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'));
    expect(migratedPrefs.monitoring.profiles.opencode).toEqual({ entrypoint: 'cli' });
    expect(JSON.stringify(migratedPrefs)).not.toContain('/legacy/untrusted');
    expect(JSON.stringify(migratedPrefs)).not.toContain('/legacy/inbox-not-trusted');
    expect(snapshot.settings?.inboxes.codex).not.toContain('/legacy');
    expect(snapshot.sessions.find((item) => item.sessionId === 'session-read')).toBeUndefined();
    expect(migratedPrefs.experience.terminalRead['codex\0session-read']).toEqual({ runId: 'run-read', kind: 'completed' });
    expect(migratedPrefs.experience.conversationRead['codex\0session-read']).toEqual({ runId: 'run-read', sequence: 2 });
    expect(migratedPrefs.experience.aliases['codex\0session-read']).toBe('Legacy alias');
    const unread = snapshot.sessions.find((item) => item.sessionId === 'session-unread');
    expect(unread).toMatchObject({ title: 'Unread legacy task', unread: true });
    const legacyWork = snapshot.sessions.find((item) => item.sessionId === 'legacy-session');
    expect(legacyWork).toMatchObject({ sourceId: 'legacy-work', presentation: 'completed', unread: true });
    const newer = snapshot.sessions.find((item) => item.sessionId === 'session-newer');
    expect(newer).toMatchObject({ title: 'Current newer alias', presentation: 'completed', unread: true });
    expect(newer?.runId).toBe('run-new');
    expect(snapshot.stoppedSessions).toEqual([
      expect.objectContaining({ sessionId: 'session-stopped', presentation: 'tracking-ended' }),
    ]);
    // Historical notifications are reserved/baselined and never replayed.
    expect(await service.takeNotices()).toEqual({ ok: true, v: 1, notices: [] });
    expect(delivered).toEqual([]);
    const journal = JSON.parse(await readFile(join(externalRoot, 'notifications.json'), 'utf8'));
    expect(journal.keys).toEqual(expect.arrayContaining([
      JSON.stringify(['codex', 'session-read', 'run-read', 'completed']),
      JSON.stringify(['codex', 'existing-session', 'run-existing', 'completed']),
    ]));
    const journalKeysAfterRepeatAnchor = journal.keys.length;

    const managedAfterApply = await service.getLegacyMigrationState({});
    expect(managedAfterApply).toMatchObject({ ok: true, state: { status: 'applied', canRollback: true } });
    const repeated = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot,
      deviceAppliedSnapshot,
      petSourceMetadataExistedBefore: false,
    });
    expect(repeated).toMatchObject({
      ok: true,
      changed: false,
      result: { addedSources: 0, addedSessions: 0, addedEvents: 0, mergedAliases: 0, mergedNotificationKeys: 0 },
      petExistedBefore: true,
    });
    const afterRepeat = await service.getSnapshot();
    if (!afterRepeat.ok) throw new Error('expected snapshot');
    expect(JSON.parse(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).keys).toHaveLength(journalKeysAfterRepeatAnchor);
    expect(afterRepeat.sessions.filter((item) => item.sessionId === 'legacy-session')).toHaveLength(1);
    expect(afterRepeat.sources.filter((item) => item.id === 'legacy-work')).toHaveLength(1);
    const managedAfterRepeat = await readdir(managedRoot, { withFileTypes: true });
    expect(managedAfterRepeat.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))).toHaveLength(1);
    expect(await snapshotTree(source)).toEqual(sourceBefore);

    const backups = await service.listBackups();
    expect(backups.ok && backups.preferences.length).toBeGreaterThan(0);
    expect(backups.ok && backups.sources.length).toBeGreaterThan(0);
    if (backups.ok && backups.preferences[0]) {
      expect(await service.restoreBackup({ file: 'preferences', id: backups.preferences[0].id })).toEqual({ ok: true });
      const restoredPrefs = JSON.parse(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'));
      expect(restoredPrefs.experience.aliases['codex\0session-read']).toBeUndefined();
    }

    const rolled = await service.rollbackLegacyMigration({ currentDeviceSnapshot: deviceAppliedSnapshot });
    expect(rolled).toMatchObject({
      ok: true,
      state: { status: 'rolled-back', canRollback: false },
      petExistedBefore: false,
      importedPet: { kind: 'happierManagedLocal' },
      deviceRollback: {
        removePetSourceMetadata: true,
        localSettingsPatch: {
          petsCompanionWidthPx: 92,
          petsCompanionSizeScale: 1,
          desktopPetOverlayCapsuleOpacity: 0.65,
          themePreference: 'adaptive',
          desktopPetOverlayOffset: { x: 0, y: 0 },
          petsSelectedPetOverride: { kind: 'inherit' },
        },
      },
    });
    const afterRollback = await service.getSnapshot();
    if (!afterRollback.ok) throw new Error('expected snapshot');
    expect(afterRollback.sources.map((item) => item.id)).toEqual(['codex']);
    expect(afterRollback.sessions.map((item) => item.sessionId).sort()).toEqual(['existing-session', 'session-newer']);
    expect(afterRollback.settings?.profiles).toEqual({ codex: { entrypoint: 'cli', cliPath: '/current/cli' } });
    expect(afterRollback.aliases).toEqual({ 'codex\0session-newer': 'Current newer alias' });
    const rolledBackPrefs = JSON.parse(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'));
    expect(rolledBackPrefs.experience.aliases['codex\0session-read']).toBeUndefined();
    const rolledBackJournal = JSON.parse(await readFile(join(externalRoot, 'notifications.json'), 'utf8')) as { keys: string[] };
    expect(rolledBackJournal.keys).not.toContain(JSON.stringify(['codex', 'session-read', 'run-read', 'completed']));
    expect(rolledBackJournal.keys).toContain(JSON.stringify(['codex', 'existing-session', 'run-existing', 'completed']));
    expect(await service.rollbackLegacyMigration({})).toMatchObject({ ok: false, errorCode: 'nothing_to_rollback' });
    const managedAfterRollback = await readdir(managedRoot, { withFileTypes: true });
    expect(managedAfterRollback.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))).toHaveLength(0);
    expect(await snapshotTree(source)).toEqual(sourceBefore);
    service.dispose();
  });

  it('imports renamed and recolored legacy s0 presets over untouched clean-install defaults, survives restart, and rolls back to virtual defaults', async () => {
    const base = await tempRoot('happier-legacy-migration-presets-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    const legacySources = [
      { id: 'codex', name: 'Legacy Codex Renamed', color: '#AA1122', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Legacy Claude Code Renamed', color: '#22BB33', adapter: 'claude-code', enabled: false },
      { id: 'claude-cowork', name: 'Legacy Cowork Renamed', color: '#3344CC', adapter: 'claude-cowork', enabled: true },
      { id: 'opencode', name: 'Legacy OpenCode Renamed', color: '#CC8800', adapter: 'opencode', enabled: true },
    ];
    await writeFile(join(source, 'sources.json'), JSON.stringify(legacySources));
    const externalRoot = join(base, 'external-sources');
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const sourceBefore = await snapshotTree(source);
    const service = createService(externalRoot, managedRoot);

    const clean = await service.getSnapshot();
    if (!clean.ok) throw new Error('expected clean snapshot');
    expect(clean.sources).toEqual(DEFAULT_EXTERNAL_SOURCE_PRESETS);
    await expect(readFile(join(externalRoot, 'sources.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readdir(join(externalRoot, 'legacy-s0-migration'))).rejects.toMatchObject({ code: 'ENOENT' });

    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error('expected preview');
    expect(preview.sources).toEqual(legacySources.map((source) => ({
      id: source.id,
      name: source.name,
      adapter: source.adapter,
      enabled: source.enabled,
      status: 'add',
    })));
    expect(preview.conflicts.filter((conflict) => conflict.kind === 'source')).toEqual([]);
    expect(preview.importable.sources).toBe(4);
    expect(await snapshotTree(source)).toEqual(sourceBefore);

    const applied = await service.applyLegacyMigration({ sourceRoot: source });
    expect(applied).toMatchObject({
      ok: true,
      changed: true,
      result: { addedSources: 4 },
      state: { status: 'applied', canRollback: true },
    });
    const migrated = await service.getSnapshot();
    if (!migrated.ok) throw new Error('expected migrated snapshot');
    expect(migrated.sources).toEqual(legacySources);
    expect(migrated.sessions.find((session) => session.sessionId === 'session-unread')).toMatchObject({
      sourceId: 'codex',
      title: 'Unread legacy task',
      unread: true,
    });
    service.dispose();

    const restarted = createService(externalRoot, managedRoot);
    const persisted = await restarted.getSnapshot();
    if (!persisted.ok) throw new Error('expected persisted snapshot');
    expect(persisted.sources).toEqual(legacySources);
    expect(persisted.sessions.find((session) => session.sessionId === 'session-unread')?.unread).toBe(true);
    const rolled = await restarted.rollbackLegacyMigration({});
    expect(rolled).toMatchObject({ ok: true, state: { status: 'rolled-back', canRollback: false } });
    const restored = await restarted.getSnapshot();
    if (!restored.ok) throw new Error('expected restored snapshot');
    expect(restored.sources).toEqual(DEFAULT_EXTERNAL_SOURCE_PRESETS);
    expect(restored.sources.every((source) => source.enabled === false)).toBe(true);
    expect(restored.sessions).toEqual([]);
    await expect(readFile(join(externalRoot, 'sources.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const repreview = await restarted.previewLegacyMigration({ sourceRoot: source });
    expect(repreview.ok).toBe(true);
    if (!repreview.ok) throw new Error('expected re-preview');
    expect(repreview.conflicts.filter((conflict) => conflict.kind === 'source')).toEqual([]);
    expect(await snapshotTree(source)).toEqual(sourceBefore);
    restarted.dispose();
  });

  it('keeps explicitly saved user-disabled presets ahead of the legacy defaults', async () => {
    const base = await tempRoot('happier-legacy-migration-explicit-disabled-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    await writeFile(join(source, 'sources.json'), JSON.stringify([
      { id: 'codex', name: 'Legacy Codex Renamed', color: '#AA1122', adapter: 'codex', enabled: true },
      { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: false },
      { id: 'claude-cowork', name: 'Claude Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: false },
      { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: false },
    ]));
    const externalRoot = join(base, 'external-sources');
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const service = createService(externalRoot, managedRoot);
    expect((await service.getSnapshot()).ok).toBe(true);

    const untouchedPreview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(untouchedPreview.ok).toBe(true);
    if (!untouchedPreview.ok) throw new Error('expected preview');
    expect(untouchedPreview.sources.find((item) => item.id === 'codex')?.status).toBe('add');
    expect(untouchedPreview.conflicts.filter((conflict) => conflict.kind === 'source')).toEqual([]);

    // Opening settings did not create a sources file; an explicit save of the same disabled values does.
    expect(await service.saveSources({
      sources: DEFAULT_EXTERNAL_SOURCE_PRESETS.map((preset) => ({ ...preset })),
    })).toEqual({ ok: true });
    expect(JSON.parse(await readFile(join(externalRoot, 'sources.json'), 'utf8')).sources)
      .toEqual(DEFAULT_EXTERNAL_SOURCE_PRESETS);

    const configuredPreview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(configuredPreview.ok).toBe(true);
    if (!configuredPreview.ok) throw new Error('expected configured preview');
    expect(configuredPreview.sources.find((item) => item.id === 'codex')?.status).toBe('conflict');
    expect(configuredPreview.conflicts).toContainEqual(expect.objectContaining({
      kind: 'source', code: 'existing-config', sourceId: 'codex',
    }));
    const applied = await service.applyLegacyMigration({ sourceRoot: source });
    expect(applied).toMatchObject({ ok: true, changed: true });
    const snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sources.find((item) => item.id === 'codex')).toMatchObject({
      name: 'Codex',
      color: '#68A879',
      enabled: false,
    });
    service.dispose();
  });

  it('rejects invalid or future-version legacy files without resetting state or reporting success', async () => {
    const base = await tempRoot('happier-legacy-migration-bad-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const service = createService(externalRoot, managedRoot);
    await service.getSnapshot();
    const sourcesBefore = await readFile(join(externalRoot, 'sources.json'), 'utf8');
    const prefsBefore = await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8');
    const sessionsBefore = await readFile(join(externalRoot, 'sessions.json'), 'utf8');
    const notifyBefore = await readFile(join(externalRoot, 'notifications.json'), 'utf8');

    const futurePreferences = '{"configVersion":2,"width":200}';
    const futureNotifications = '{"version":2,"keys":[]}';
    await writeFile(join(source, 'desktop-preferences.json'), futurePreferences);
    await writeFile(join(source, 'sources.json'), JSON.stringify([
      { id: 'legacy-work', name: 'Legacy Work', color: '#445566', adapter: 'custom', enabled: true },
    ]));
    await writeFile(join(source, 'notifications.json'), futureNotifications);

    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error('expected preview');
    expect(preview.diagnostics).toEqual(expect.arrayContaining([
      { file: 'preferences', code: 'future-version' },
      { file: 'notifications', code: 'future-version' },
    ]));
    expect(preview.canApply).toBe(false);
    const rejected = await service.applyLegacyMigration({ sourceRoot: source });
    expect(rejected).toMatchObject({
      ok: false,
      errorCode: 'future_version',
      diagnostics: expect.arrayContaining([{ file: 'preferences', code: 'future-version' }]),
    });
    expect(await readFile(join(externalRoot, 'sources.json'), 'utf8')).toBe(sourcesBefore);
    expect(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8')).toBe(prefsBefore);
    expect(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).toBe(sessionsBefore);
    expect(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).toBe(notifyBefore);
    expect(await readFile(join(source, 'desktop-preferences.json'), 'utf8')).toBe(futurePreferences);
    expect((await service.getLegacyMigrationState({})).ok && (await service.getLegacyMigrationState({}) as { state: { status: string } }).state.status).toBe('none');

    await writeFile(join(source, 'desktop-preferences.json'), JSON.stringify({ width: 128 }));
    await writeFile(join(source, 'notifications.json'), JSON.stringify({ version: 1, keys: [] }));
    await writeFile(join(source, 'sessions.json'), '{broken');
    const invalid = await service.applyLegacyMigration({ sourceRoot: source });
    expect(invalid).toMatchObject({ ok: false, errorCode: 'invalid_legacy_data' });
    expect(await readFile(join(externalRoot, 'sources.json'), 'utf8')).toBe(sourcesBefore);
    expect(await readFile(join(source, 'sessions.json'), 'utf8')).toBe('{broken');
    service.dispose();
  });

  it('rolls back mid-apply failures, recovers interrupted transactions on restart, and stays local in hidden sidecar mode', async () => {
    const base = await tempRoot('happier-legacy-migration-recover-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    const petFolder = await createLegacyPet(base);
    await writeLegacyRoot(source, petFolder);
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const sourceBefore = await snapshotTree(source);

    // Preview succeeds, then the pet destination is obstructed before apply: external writes must roll back atomically.
    const failing = createService(externalRoot, managedRoot);
    const preview = await failing.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok && preview.petAsset.status).toBe('available');
    const inspectedPet = await inspectLocalPetDirectory(petFolder);
    if (!inspectedPet.ok) throw new Error('expected valid pet fixture');
    const safeId = inspectedPet.inspection.manifest.id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'pet';
    const digestSuffix = inspectedPet.inspection.digest.replace(/^sha256:/, '').slice(0, 16);
    await mkdir(managedRoot, { recursive: true });
    const blockedDestination = join(managedRoot, `${safeId}-${digestSuffix}`);
    await writeFile(blockedDestination, 'blocked');
    const sourcesBefore = await readFile(join(externalRoot, 'sources.json'), 'utf8');
    const prefsBefore = await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8');
    const sessionsBefore = await readFile(join(externalRoot, 'sessions.json'), 'utf8');
    const notifyBefore = await readFile(join(externalRoot, 'notifications.json'), 'utf8');
    const failed = await failing.applyLegacyMigration({ sourceRoot: source });
    expect(failed).toMatchObject({ ok: false, errorCode: 'apply_failed' });
    expect(await readFile(join(externalRoot, 'sources.json'), 'utf8')).toBe(sourcesBefore);
    expect(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8')).toBe(prefsBefore);
    expect(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).toBe(sessionsBefore);
    expect(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).toBe(notifyBefore);
    expect(await readFile(join(source, 'sources.json'), 'utf8')).toContain('Legacy Work');
    expect(await snapshotTree(source)).toEqual(sourceBefore);
    expect((await readdir(managedRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))).toHaveLength(0);
    failing.dispose();

    // Remove the obstruction, apply, then simulate a crash after owners were written but before commit.
    await rm(blockedDestination);
    const first = createService(externalRoot, managedRoot);
    const applied = await first.applyLegacyMigration({ sourceRoot: source });
    expect(applied.ok && applied.changed).toBe(true);
    first.dispose();
    const transactionPath = join(externalRoot, 'legacy-s0-migration', 'transaction.json');
    const transaction = JSON.parse(await readFile(transactionPath, 'utf8'));
    await writeFile(transactionPath, JSON.stringify({ ...transaction, status: 'applying', appliedAtMs: undefined }));

    const restarted = createService(externalRoot, managedRoot);
    const snapshot = await restarted.getSnapshot();
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) throw new Error('expected snapshot');
    expect(snapshot.sources.map((item) => item.id)).toEqual(['codex']);
    expect(snapshot.sessions.map((item) => item.sessionId).sort()).toEqual(['existing-session', 'session-newer']);
    const recoveredJournal = JSON.parse(await readFile(join(externalRoot, 'notifications.json'), 'utf8')) as { keys: string[] };
    expect(recoveredJournal.keys).not.toContain(JSON.stringify(['codex', 'session-read', 'run-read', 'completed']));
    expect(recoveredJournal.keys).toContain(JSON.stringify(['codex', 'existing-session', 'run-existing', 'completed']));
    const recoveredState = await restarted.getLegacyMigrationState({});
    expect(recoveredState).toMatchObject({ ok: true, state: { status: 'recovered', canRollback: false } });
    expect((await readdir(managedRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))).toHaveLength(0);
    expect(await snapshotTree(source)).toEqual(sourceBefore);
    restarted.dispose();

    // The hidden local sidecar exposes migration strictly through the local method table.
    const hiddenBase = await tempRoot('happier-legacy-migration-sidecar-');
    const hiddenSource = join(hiddenBase, 'SourcePet Desktop');
    await mkdir(hiddenSource, { recursive: true });
    const hiddenPet = await createLegacyPet(hiddenBase);
    await writeLegacyRoot(hiddenSource, hiddenPet);
    const handlers = createSourcePetLocalSidecarHandlers({
      externalSources: { root: join(hiddenBase, 'external-sources'), deps: { nowMs: () => NOW } },
      pet: { happyHomeDir: join(hiddenBase, 'home'), managedRoot: join(hiddenBase, 'home', 'pets', 'imports'), rateLimiter: { tryConsume: () => true } },
    });
    const invoke = async (method: string, payload: unknown = {}) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(`missing handler ${method}`);
      return await handler(payload) as Record<string, unknown>;
    };
    const sidecarPreview = await invoke('externalSources.previewLegacyMigration', { sourceRoot: hiddenSource });
    expect(sidecarPreview).toMatchObject({ ok: true, petAsset: { status: 'available' } });
    const sidecarApply = await invoke('externalSources.applyLegacyMigration', { sourceRoot: hiddenSource });
    expect(sidecarApply).toMatchObject({ ok: true, changed: true, importedPet: { kind: 'happierManagedLocal' } });
    // A pet import round-trip through the same local table resolves the migrated pet.
    const sourceKey = (sidecarApply.importedPet as { sourceKey: string }).sourceKey;
    expect(await invoke(PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET, { sourceKey })).toMatchObject({ sourceKey, mediaType: 'image/png' });
    expect(await invoke('externalSources.rollbackLegacyMigration', {})).toMatchObject({ ok: true, state: { canRollback: false } });
  });

  it('only removes unmodified imported content, preserves later tasks/sources/settings and does not rewrite on changed=false', async () => {
    const base = await tempRoot('happier-legacy-migration-later-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const nowMs = 1_700_000_000_000;
    let clock = nowMs;
    const service = new ExternalSourcesService(externalRoot, {
      nowMs: () => clock,
      legacyMigration: { managedRoot },
    });
    const deviceBefore = {
      petsCompanionWidthPx: 92,
      petsCompanionSizeScale: 1,
      desktopPetOverlayCapsuleOpacity: 0.65,
      petsAnimationSpeeds: {
        idle: 1, 'running-right': 1, 'running-left': 1, waving: 1, jumping: 1,
        failed: 1, waiting: 1, running: 1, review: 1,
      },
      themePreference: 'adaptive' as const,
      desktopPetOverlayAnchor: 'bottomRight' as const,
      desktopPetOverlayOffset: { x: 0, y: 0 },
      petsSelectedPetOverride: { kind: 'inherit' as const },
    };
    const deviceApplied = {
      ...deviceBefore,
      petsCompanionWidthPx: 224,
      petsCompanionSizeScale: 1.5,
      themePreference: 'dark' as const,
    };
    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok).toBe(true);
    const applied = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
      petSourceMetadataExistedBefore: false,
    });
    expect(applied).toMatchObject({ ok: true, changed: true });

    // Real owner writes after the import: new hook run, alias/manual stop, new source and device setting.
    clock = nowMs + 500_000;
    const laterBase = clock / 1000;
    const inbox = join(externalRoot, 'inbox');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'later-start.json'), JSON.stringify({
      protocolVersion: 1, eventId: 'later-start', sourceId: 'codex', sessionId: 'later-session',
      runId: 'later-run', sequence: 1, kind: 'started', occurredAt: laterBase,
    }));
    await writeFile(join(inbox, 'later-done.json'), JSON.stringify({
      protocolVersion: 1, eventId: 'later-done', sourceId: 'codex', sessionId: 'later-session',
      runId: 'later-run', sequence: 2, kind: 'completed', occurredAt: laterBase + 1,
    }));
    expect((await service.getSnapshot()).ok).toBe(true);
    expect(await service.setAlias({
      sourceId: 'codex', sessionId: 'later-session', runId: 'later-run', title: 'Later hook alias',
    })).toEqual({ ok: true });
    expect(await service.manualEnd({ sourceId: 'codex', sessionId: 'later-session', runId: 'later-run' }))
      .toEqual({ ok: true });
    const beforeLaterSource = await service.getSnapshot();
    if (!beforeLaterSource.ok) throw new Error('expected snapshot');
    expect(await service.saveSources({
      sources: [
        ...beforeLaterSource.sources,
        { id: 'later-source', name: 'Later Source', color: '#8899AA', adapter: 'custom', enabled: true },
      ],
    })).toEqual({ ok: true });
    service.dispose();

    // Restart, preview and repeat import: changed=false must not rewrite any file or settings.
    const restarted = createService(externalRoot, managedRoot);
    const filesBefore = {
      preferences: await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'),
      sources: await readFile(join(externalRoot, 'sources.json'), 'utf8'),
      sessions: await readFile(join(externalRoot, 'sessions.json'), 'utf8'),
      notifications: await readFile(join(externalRoot, 'notifications.json'), 'utf8'),
      transaction: await readFile(join(externalRoot, 'legacy-s0-migration', 'transaction.json'), 'utf8'),
    };
    const previewAfterRestart = await restarted.previewLegacyMigration({ sourceRoot: source });
    expect(previewAfterRestart.ok).toBe(true);
    const repeated = await restarted.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
      petSourceMetadataExistedBefore: false,
    });
    expect(repeated).toMatchObject({ ok: true, changed: false });
    expect(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8')).toBe(filesBefore.preferences);
    expect(await readFile(join(externalRoot, 'sources.json'), 'utf8')).toBe(filesBefore.sources);
    expect(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).toBe(filesBefore.sessions);
    expect(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).toBe(filesBefore.notifications);
    expect(await readFile(join(externalRoot, 'legacy-s0-migration', 'transaction.json'), 'utf8')).toBe(filesBefore.transaction);

    // Later device change on a field the import never touched is preserved and reported cleanly.
    const deviceCurrent = { ...deviceApplied, desktopPetOverlayCapsuleOpacity: 0.85 };
    const rolledBack = await restarted.rollbackLegacyMigration({ currentDeviceSnapshot: deviceCurrent });
    expect(rolledBack).toMatchObject({
      ok: true,
      state: { status: 'rolled-back', canRollback: false },
      deviceRollback: {
        removePetSourceMetadata: false,
        localSettingsPatch: {
          petsCompanionWidthPx: 92,
          petsCompanionSizeScale: 1,
          themePreference: 'adaptive',
        },
      },
    });
    if (!rolledBack.ok || !rolledBack.deviceRollback) throw new Error('expected rollback');
    expect(rolledBack.deviceRollback.localSettingsPatch).not.toHaveProperty('desktopPetOverlayCapsuleOpacity');
    const afterRollbackPrefs = JSON.parse(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'));
    expect(afterRollbackPrefs.experience.aliases['codex\0later-session']).toBe('Later hook alias');
    expect(afterRollbackPrefs.experience.aliases['codex\0session-read']).toBeUndefined();
    expect(afterRollbackPrefs.experience.aliases['codex\0session-newer']).toBe('Current newer alias');
    expect(afterRollbackPrefs.monitoring.manualEnds['codex\0later-session']).toMatchObject({ runId: 'later-run' });
    expect(afterRollbackPrefs.monitoring.manualEnds['codex\0session-stopped']).toBeUndefined();
    const afterRollbackSources = JSON.parse(await readFile(join(externalRoot, 'sources.json'), 'utf8')).sources;
    expect(afterRollbackSources.map((item: { id: string }) => item.id).sort()).toEqual(['codex', 'later-source']);
    const afterRollbackSessions = JSON.parse(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).sessions;
    expect(afterRollbackSessions.map((item: { sessionId: string }) => item.sessionId).sort()).toEqual([
      'existing-session', 'later-session', 'session-newer',
    ]);
    const afterRollbackJournal = JSON.parse(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).keys;
    expect(afterRollbackJournal).toContain(JSON.stringify(['codex', 'existing-session', 'run-existing', 'completed']));
    expect(afterRollbackJournal).not.toContain(JSON.stringify(['codex', 'session-read', 'run-read', 'completed']));
    restarted.dispose();
  });

  it('refuses conflicting rollback atomically when later writes touched imported records or settings', async () => {
    const base = await tempRoot('happier-legacy-migration-conflict-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    let clock = 1_700_000_000_000;
    const service = new ExternalSourcesService(externalRoot, {
      nowMs: () => clock,
      legacyMigration: { managedRoot },
    });
    const deviceBefore = {
      petsCompanionWidthPx: 92,
      petsCompanionSizeScale: 1,
      desktopPetOverlayCapsuleOpacity: 0.65,
      petsAnimationSpeeds: {
        idle: 1, 'running-right': 1, 'running-left': 1, waving: 1, jumping: 1,
        failed: 1, waiting: 1, running: 1, review: 1,
      },
      themePreference: 'adaptive' as const,
      desktopPetOverlayAnchor: 'bottomRight' as const,
      desktopPetOverlayOffset: { x: 0, y: 0 },
      petsSelectedPetOverride: { kind: 'inherit' as const },
    };
    const deviceApplied = {
      ...deviceBefore,
      petsCompanionWidthPx: 224,
      petsCompanionSizeScale: 1.5,
      themePreference: 'dark' as const,
    };
    const applied = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
    });
    expect(applied).toMatchObject({ ok: true, changed: true });

    // Later run on an imported session, rename of an imported source, and a conflicting device change.
    clock += 500_000;
    await mkdir(join(externalRoot, 'inbox'), { recursive: true });
    await writeFile(join(externalRoot, 'inbox', 'same-session-new-run.json'), JSON.stringify({
      protocolVersion: 1, eventId: 'same-session-new-run', sourceId: 'codex', sessionId: 'session-unread',
      runId: 'run-later-same-session', sequence: 1, kind: 'started', occurredAt: clock / 1000,
    }));
    expect((await service.getSnapshot()).ok).toBe(true);
    const snap = await service.getSnapshot();
    if (!snap.ok) throw new Error('expected snapshot');
    expect(await service.saveSources({
      sources: snap.sources.map((item) => item.id === 'legacy-work'
        ? { ...item, name: 'Renamed Legacy Source' }
        : item),
    })).toEqual({ ok: true });
    service.dispose();

    const restarted = createService(externalRoot, managedRoot);
    const filesBefore = {
      preferences: await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8'),
      sources: await readFile(join(externalRoot, 'sources.json'), 'utf8'),
      sessions: await readFile(join(externalRoot, 'sessions.json'), 'utf8'),
      notifications: await readFile(join(externalRoot, 'notifications.json'), 'utf8'),
      transaction: await readFile(join(externalRoot, 'legacy-s0-migration', 'transaction.json'), 'utf8'),
    };
    const repeated = await restarted.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
    });
    expect(repeated).toMatchObject({ ok: true, changed: false });
    expect(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).toBe(filesBefore.sessions);

    const currentDevice = { ...deviceApplied, petsCompanionSizeScale: 1.25 };
    const refused = await restarted.rollbackLegacyMigration({ currentDeviceSnapshot: currentDevice });
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'rollback_conflict',
      conflicts: expect.arrayContaining([
        expect.objectContaining({ kind: 'source', code: 'modified-after-import', sourceId: 'legacy-work' }),
        expect.objectContaining({ kind: 'session', code: 'modified-after-import' }),
        expect.objectContaining({ kind: 'device', code: 'modified-device-size' }),
      ]),
    });
    expect(await readFile(join(externalRoot, 'desktop-preferences.json'), 'utf8')).toBe(filesBefore.preferences);
    expect(await readFile(join(externalRoot, 'sources.json'), 'utf8')).toBe(filesBefore.sources);
    expect(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).toBe(filesBefore.sessions);
    expect(await readFile(join(externalRoot, 'notifications.json'), 'utf8')).toBe(filesBefore.notifications);
    expect(await readFile(join(externalRoot, 'legacy-s0-migration', 'transaction.json'), 'utf8')).toBe(filesBefore.transaction);
    const preservedSessions = JSON.parse(await readFile(join(externalRoot, 'sessions.json'), 'utf8')).sessions;
    expect(preservedSessions.find((item: { sessionId: string }) => item.sessionId === 'session-unread')?.runId)
      .toBe('run-later-same-session');
    expect(JSON.parse(await readFile(join(externalRoot, 'sources.json'), 'utf8')).sources
      .find((item: { id: string }) => item.id === 'legacy-work')?.name).toBe('Renamed Legacy Source');
    restarted.dispose();
  });

  it('safely refuses rollback for historical transactions without applied snapshots and does not overwrite them during recovery', async () => {
    const base = await tempRoot('happier-legacy-migration-historical-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const service = createService(externalRoot, managedRoot);
    const applied = await service.applyLegacyMigration({ sourceRoot: source });
    expect(applied).toMatchObject({ ok: true, changed: true });
    service.dispose();
    const transactionPath = join(externalRoot, 'legacy-s0-migration', 'transaction.json');
    const v2 = JSON.parse(await readFile(transactionPath, 'utf8'));
    const historical = {
      version: 1,
      id: v2.id,
      status: 'applied',
      sourceRoot: v2.sourceRoot,
      startedAtMs: v2.startedAtMs,
      appliedAtMs: v2.appliedAtMs,
      addedNotificationKeys: v2.addedNotificationKeys,
      previous: {
        preferences: v2.previous.preferences,
        sources: v2.previous.sources,
        sessions: v2.previous.sessions,
        notificationKeys: v2.previous.notificationKeys,
        notificationJournalExisted: v2.previous.notificationJournalExisted,
      },
      pet: v2.pet,
    };
    await writeFile(transactionPath, JSON.stringify(historical));
    const filesBefore = await snapshotTree(externalRoot);
    const restarted = createService(externalRoot, managedRoot);
    const refused = await restarted.rollbackLegacyMigration({});
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'rollback_conflict',
      conflicts: [{ kind: 'transaction', code: 'incomplete-transaction' }],
    });
    expect(await snapshotTree(externalRoot)).toEqual(filesBefore);

    await writeFile(transactionPath, JSON.stringify({ ...historical, status: 'applying', appliedAtMs: undefined }));
    const filesBeforeCrashRecovery = await snapshotTree(externalRoot);
    const crashed = createService(externalRoot, managedRoot);
    const state = await crashed.getLegacyMigrationState({});
    expect(state).toMatchObject({ ok: true, state: { status: 'applying', canRollback: false } });
    // Historical applying transaction lacks applied snapshots: initialization refuses to rewrite state wholesale.
    expect(await snapshotTree(externalRoot)).toEqual(filesBeforeCrashRecovery);
    crashed.dispose();
    restarted.dispose();
  });

  it('keeps pre-existing managed pet assets intact across import, repeat and rollback and detects later pet selection conflicts', async () => {
    const base = await tempRoot('happier-legacy-migration-preexisting-pet-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    const petFolder = await createLegacyPet(base);
    await writeLegacyRoot(source, petFolder);
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const preexisting = await importLocalPetDirectory({ packagePath: petFolder, managedRoot });
    if (!preexisting.ok || preexisting.target !== 'local') throw new Error('expected preexisting pet import');
    const preexistingKey = preexisting.source.sourceKey;
    const managedBefore = await snapshotTree(managedRoot);
    const service = createService(externalRoot, managedRoot);
    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok && preview.petAsset.sourceKey).toBe(preexistingKey);
    const deviceBefore = {
      petsCompanionSizeScale: 1,
      desktopPetOverlayCapsuleOpacity: 0.65,
      petsAnimationSpeeds: {
        idle: 1, 'running-right': 1, 'running-left': 1, waving: 1, jumping: 1,
        failed: 1, waiting: 1, running: 1, review: 1,
      },
      themePreference: 'adaptive' as const,
      desktopPetOverlayAnchor: 'bottomRight' as const,
      desktopPetOverlayOffset: { x: 0, y: 0 },
      petsSelectedPetOverride: { kind: 'inherit' as const },
    };
    const deviceApplied = {
      ...deviceBefore,
      petsSelectedPetOverride: { kind: 'happierManagedLocal' as const, sourceKey: preexistingKey },
    };
    const applied = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
      petSourceMetadataExistedBefore: true,
    });
    expect(applied).toMatchObject({ ok: true, changed: true, petExistedBefore: true });
    expect(await snapshotTree(managedRoot)).toEqual(managedBefore);
    const repeated = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
      petSourceMetadataExistedBefore: true,
    });
    expect(repeated).toMatchObject({ ok: true, changed: false, petExistedBefore: true });
    expect(await snapshotTree(managedRoot)).toEqual(managedBefore);

    const rolled = await service.rollbackLegacyMigration({
      currentDeviceSnapshot: { ...deviceApplied, petsSelectedPetOverride: { kind: 'inherit' } },
    });
    expect(rolled).toMatchObject({
      ok: true,
      petExistedBefore: true,
      deviceRollback: { removePetSourceMetadata: false },
    });
    expect(await snapshotTree(managedRoot)).toEqual(managedBefore);

    // Apply again, then choose another pet later: conflicting rollback must preserve the pre-existing pet and selection.
    const reapplied = await service.applyLegacyMigration({
      sourceRoot: source,
      deviceSnapshot: deviceBefore,
      deviceAppliedSnapshot: deviceApplied,
      petSourceMetadataExistedBefore: true,
    });
    expect(reapplied).toMatchObject({ ok: true, changed: true, petExistedBefore: true });
    const refused = await service.rollbackLegacyMigration({
      currentDeviceSnapshot: {
        ...deviceApplied,
        petsSelectedPetOverride: { kind: 'detectedCodexHome', sourceKey: 'pet:ffffffffffffffffffffffffffffffff' },
      },
    });
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'rollback_conflict',
      conflicts: expect.arrayContaining([
        expect.objectContaining({ kind: 'device', code: 'modified-device-pet-selection' }),
      ]),
    });
    expect(await snapshotTree(managedRoot)).toEqual(managedBefore);
    service.dispose();
  });

  it('filters ignored legacy body probes from preview, persisted state, exports and diagnostics without touching source files', async () => {
    const base = await tempRoot('happier-legacy-migration-probe-');
    const source = join(base, 'SourcePet Desktop');
    await mkdir(source, { recursive: true });
    await writeLegacyRoot(source, join(base, 'missing-pet'));
    const probe = 'SYNTHETIC_OLD_BODY_PROBE_5b7c';
    const prefsPath = join(source, 'desktop-preferences.json');
    const prefs = JSON.parse(await readFile(prefsPath, 'utf8'));
    prefs.unknownRootBody = probe;
    prefs.experience.rawPromptBody = probe;
    await writeFile(prefsPath, JSON.stringify(prefs));
    const sessionsPath = join(source, 'sessions.json');
    const sessions = JSON.parse(await readFile(sessionsPath, 'utf8'));
    sessions.debugBody = probe;
    sessions.sessions[0].rawPromptBody = probe;
    await writeFile(sessionsPath, JSON.stringify(sessions));
    const inboxPath = join(source, 'inbox', 'event.json');
    const event = JSON.parse(await readFile(inboxPath, 'utf8'));
    event.messagePayload = probe;
    await writeFile(inboxPath, JSON.stringify(event));
    const sourceBefore = await snapshotTree(source);
    const { externalRoot } = await setupCurrentState(base);
    const managedRoot = join(base, 'happier-home', 'pets', 'imports');
    const service = createService(externalRoot, managedRoot);

    const preview = await service.previewLegacyMigration({ sourceRoot: source });
    expect(preview.ok).toBe(true);
    expect(JSON.stringify(preview)).not.toContain(probe);
    const applied = await service.applyLegacyMigration({ sourceRoot: source });
    expect(applied).toMatchObject({ ok: true, changed: true });
    expect(JSON.stringify(applied)).not.toContain(probe);
    expect(JSON.stringify(await service.getDiagnostics())).not.toContain(probe);
    const persisted = await snapshotTree(externalRoot);
    for (const relative of Object.keys(persisted)) {
      expect(await readFile(join(externalRoot, ...relative.split('/')), 'latin1')).not.toContain(probe);
    }
    expect(await snapshotTree(source)).toEqual(sourceBefore);
    for (const file of [prefsPath, sessionsPath, inboxPath]) {
      expect(await readFile(file, 'utf8')).toContain(probe);
    }
    service.dispose();
  });
});
