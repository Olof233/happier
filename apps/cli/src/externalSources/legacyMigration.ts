import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import path, { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import {
  ExternalSourcesLegacyMigrationApplyRequestV1Schema,
  ExternalSourcesLegacyMigrationRequestV1Schema,
  ExternalSourcesLegacyMigrationRollbackRequestV1Schema,
  type ExternalSourcesLegacyMigrationApplyResponseV1,
  type ExternalSourcesLegacyMigrationPreviewResponseV1,
  type ExternalSourcesLegacyMigrationRollbackResponseV1,
  type ExternalSourcesLegacyMigrationStateResponseV1,
  type ImportedLocalPetPackageV1,
} from '@happier-dev/protocol';

import { createPetSourceKey } from '@/pets/discovery/createPetSourceKey';
import { inspectLocalPetDirectory, importLocalPetDirectory, type LocalPetDirectoryInspection } from '@/pets/storage/importLocalPetDirectory';
import {
  forgetManagedLocalPetSource,
  resolveManagedLocalPetSourceBySourceKey,
} from '@/pets/storage/managedLocalPetRegistry';
import { resolveManagedPetRoot } from '@/pets/storage/resolveManagedPetRoot';
import { toImportedLocalPetPackageDto } from '@/pets/rpc/petSourceDto';

import type { ConfigRepository } from './configuration';
import type { CoreMigrationSnapshot, CoreStore } from './eventStore';
import type { ExperienceSettings } from './experience';
import { importLegacyS0Data, scanLegacyS0Data, type LegacyS0ImportStateV1 } from './legacyImport';
import { buildLegacyMigrationPlan, type LegacyMigrationPetAssetPreview } from './legacyMigrationPlan';
import {
  planLegacyMigrationRollback,
  type LegacyMigrationDeviceSnapshot,
  type LegacyMigrationRollbackPlan,
  type LegacyMigrationStateSnapshot,
} from './legacyMigrationRollback';
import type { MonitoringSettings } from './monitoringTypes';
import type { NotificationLedger } from './notifications';
import type { SourceConfig } from './types';

const MAX_TRANSACTION_BYTES = 32 * 1024 * 1024;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export interface LegacyMigrationCurrentState {
  preferences: Record<string, unknown>;
  sources: SourceConfig[];
  sourcesConfigured?: boolean;
  monitoring: MonitoringSettings;
  experience: ExperienceSettings;
  configurationIssues: readonly string[];
}

export interface LegacyMigrationServiceDeps {
  nowMs?: () => number;
  managedRoot?: string;
  happyHomeDir?: string;
}

interface LegacyMigrationPetTransaction {
  expectedSourceKey?: string;
  existedBefore: boolean;
  importedPet?: ImportedLocalPetPackageV1;
}

interface LegacyMigrationPreviousStateV2 {
  preferences: Record<string, unknown>;
  sources: SourceConfig[];
  /** Present as false only when the clean-install sources were untouched virtual presets. */
  sourcesConfigured?: boolean;
  monitoring: MonitoringSettings;
  experience: ExperienceSettings;
  sessions: CoreMigrationSnapshot;
  notificationKeys: string[];
  notificationJournalExisted: boolean;
}

interface LegacyMigrationAppliedStateV2 {
  preferences: Record<string, unknown>;
  sources: SourceConfig[];
  monitoring: MonitoringSettings;
  experience: ExperienceSettings;
  sessions: CoreMigrationSnapshot;
  notificationKeys: string[];
}

interface LegacyMigrationTransactionCommon {
  id: string;
  status: 'applying' | 'applied' | 'rolled-back' | 'failed-rolled-back' | 'recovered';
  sourceRoot: string;
  startedAtMs: number;
  appliedAtMs?: number;
  rolledBackAtMs?: number;
  deviceSnapshot?: LegacyMigrationDeviceSnapshot;
  deviceAppliedSnapshot?: LegacyMigrationDeviceSnapshot;
  petSourceMetadataExistedBefore?: boolean;
  addedNotificationKeys: string[];
  pet?: LegacyMigrationPetTransaction;
}

interface LegacyMigrationTransactionV1 extends LegacyMigrationTransactionCommon {
  version: 1;
  previous: {
    preferences: Record<string, unknown>;
    sources: SourceConfig[];
    sessions: CoreMigrationSnapshot;
    notificationKeys: string[];
    notificationJournalExisted: boolean;
  };
}

interface LegacyMigrationTransactionV2 extends LegacyMigrationTransactionCommon {
  version: 2;
  previous: LegacyMigrationPreviousStateV2;
  applied: LegacyMigrationAppliedStateV2;
}

type LegacyMigrationTransaction = LegacyMigrationTransactionV1 | LegacyMigrationTransactionV2;

interface LegacyMigrationStateSummary {
  status: 'none' | 'applying' | 'applied' | 'rolled-back' | 'failed-rolled-back' | 'recovered';
  canRollback: boolean;
  appliedAtMs?: number;
  rolledBackAtMs?: number;
}

interface PetCandidate {
  preview: LegacyMigrationPetAssetPreview;
  packagePath?: string;
  inspection?: LocalPetDirectoryInspection;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isWithinRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function canonicalPotentialPath(input: string): Promise<string> {
  let current = resolve(input);
  const suffix: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = await realpath(current);
      return suffix.length > 0 ? join(real, ...suffix.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return current;
      const parent = dirname(current);
      if (parent === current) return current;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
  return current;
}

function deriveExpectedManagedPetSourceKey(inspection: LocalPetDirectoryInspection, managedRoot: string): string {
  const digestSuffix = inspection.digest.replace(/^sha256:/, '').slice(0, 16);
  const safeId = inspection.manifest.id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'pet';
  const destination = join(managedRoot, `${safeId}-${digestSuffix}`);
  return createPetSourceKey(['happierManagedLocal', destination, inspection.digest]);
}

function toImportedPetDtoFromInspection(inspection: LocalPetDirectoryInspection, sourceKey: string): ImportedLocalPetPackageV1 {
  return toImportedLocalPetPackageDto({
    sourceKey,
    petId: inspection.manifest.id,
    displayName: inspection.manifest.displayName,
    description: inspection.manifest.description,
    digest: inspection.digest,
    sizeBytes: inspection.sizeBytes,
    mediaType: inspection.mediaType,
    manifest: inspection.manifest,
  });
}

async function writePrivateJsonAtomic(file: string, value: unknown): Promise<void> {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dirStats = await lstat(directory);
  if (!dirStats.isDirectory() || dirStats.isSymbolicLink()) throw new Error('Unsafe legacy migration directory');
  const existing = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Unsafe legacy migration state file');
  const temporary = join(directory, `.legacy-migration-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(Buffer.from(JSON.stringify(value)));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function readPrivateJson(file: string, limit: number): Promise<unknown | undefined> {
  const before = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!before) return undefined;
  if (!before.isFile() || before.isSymbolicLink() || before.size > limit) throw new Error('Unsafe legacy migration state file');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > limit || stats.dev !== before.dev || stats.ino !== before.ino) {
      throw new Error('Unsafe legacy migration state file');
    }
    const bytes = Buffer.alloc(stats.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw new Error('Legacy migration state is too large');
    return JSON.parse(bytes.subarray(0, offset).toString('utf8')) as unknown;
  } finally {
    await handle.close();
  }
}

function validateStateSnapshot(raw: unknown): boolean {
  return isRecord(raw)
    && isRecord(raw.preferences)
    && Array.isArray(raw.sources)
    && isRecord(raw.monitoring)
    && isRecord(raw.experience)
    && isRecord(raw.sessions)
    && Array.isArray(raw.sessions.sessions)
    && Array.isArray(raw.sessions.pending)
    && Array.isArray(raw.sessions.notificationTransitions)
    && Array.isArray(raw.notificationKeys);
}

function validateTransaction(raw: unknown): LegacyMigrationTransaction {
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2) || typeof raw.id !== 'string' || typeof raw.sourceRoot !== 'string') {
    throw new Error('Legacy migration transaction is invalid');
  }
  if (!['applying', 'applied', 'rolled-back', 'failed-rolled-back', 'recovered'].includes(String(raw.status))) {
    throw new Error('Legacy migration transaction status is invalid');
  }
  if (
    typeof raw.startedAtMs !== 'number' || !isRecord(raw.previous)
    || !isRecord(raw.previous.preferences) || !Array.isArray(raw.previous.sources)
    || !isRecord(raw.previous.sessions) || !Array.isArray(raw.previous.sessions.sessions)
    || !Array.isArray(raw.previous.sessions.pending)
    || !Array.isArray(raw.previous.sessions.notificationTransitions)
    || !Array.isArray(raw.previous.notificationKeys)
    || typeof raw.previous.notificationJournalExisted !== 'boolean'
    || !Array.isArray(raw.addedNotificationKeys)
  ) {
    throw new Error('Legacy migration transaction backup is invalid');
  }
  if (raw.version === 2) {
    if (
      (raw.previous.sourcesConfigured !== undefined && typeof raw.previous.sourcesConfigured !== 'boolean')
      || !isRecord(raw.previous.monitoring) || !isRecord(raw.previous.experience) || !validateStateSnapshot(raw.applied)
    ) {
      throw new Error('Legacy migration transaction applied snapshot is invalid');
    }
  }
  return raw as unknown as LegacyMigrationTransaction;
}

function stateSummary(transaction: LegacyMigrationTransaction | null): LegacyMigrationStateSummary {
  if (!transaction) return { status: 'none', canRollback: false };
  return {
    status: transaction.status,
    canRollback: transaction.status === 'applied',
    ...(transaction.appliedAtMs === undefined ? {} : { appliedAtMs: transaction.appliedAtMs }),
    ...(transaction.rolledBackAtMs === undefined ? {} : { rolledBackAtMs: transaction.rolledBackAtMs }),
  };
}

export class LegacyS0Migrator {
  private readonly nowMs: () => number;
  private readonly managedRoot: string;

  constructor(
    private readonly root: string,
    private readonly config: ConfigRepository,
    private readonly store: CoreStore,
    private readonly ledger: NotificationLedger,
    deps: LegacyMigrationServiceDeps = {},
  ) {
    this.nowMs = deps.nowMs ?? Date.now;
    this.managedRoot = deps.managedRoot
      ?? resolveManagedPetRoot(deps.happyHomeDir);
  }

  private migrationDirectory(): string {
    return join(resolve(this.root), 'legacy-s0-migration');
  }

  private importStateFile(): string {
    return join(this.migrationDirectory(), 'import-state.json');
  }

  private transactionFile(): string {
    return join(this.migrationDirectory(), 'transaction.json');
  }

  private async readTransaction(): Promise<LegacyMigrationTransaction | null> {
    const raw = await readPrivateJson(this.transactionFile(), MAX_TRANSACTION_BYTES);
    if (raw === undefined) return null;
    return validateTransaction(raw);
  }

  private async assertSafeRoots(sourceRoot: string, suppliedSourceRoot: string): Promise<void> {
    const sourceCanonical = await canonicalPotentialPath(sourceRoot);
    const suppliedCanonical = await canonicalPotentialPath(suppliedSourceRoot);
    const targets = [
      resolve(this.root),
      await canonicalPotentialPath(this.root),
      resolve(this.managedRoot),
      await canonicalPotentialPath(this.managedRoot),
      resolve(this.migrationDirectory()),
      await canonicalPotentialPath(this.migrationDirectory()),
    ];
    for (const target of targets) {
      if (isWithinRoot(target, sourceRoot) || isWithinRoot(target, sourceCanonical)
        || isWithinRoot(target, suppliedSourceRoot) || isWithinRoot(target, suppliedCanonical)) {
        throw Object.assign(new Error('Migration targets must be outside the read-only legacy root'), { code: 'unsafe_source' as const });
      }
    }
    const migrationDir = this.migrationDirectory();
    const stats = await lstat(migrationDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (stats && (!stats.isDirectory() || stats.isSymbolicLink())) {
      throw Object.assign(new Error('Legacy migration directory is unsafe'), { code: 'unsafe_source' as const });
    }
  }

  private async resolveLegacyRoot(raw: string): Promise<{ supplied: string; resolved: string }> {
    if (!isAbsolute(raw) || raw.length > 4096 || CONTROL_CHARS.test(raw)) {
      throw Object.assign(new Error('Legacy source directory must be an absolute path'), { code: 'invalid_request' as const });
    }
    const supplied = resolve(raw);
    const resolved = await realpath(supplied).catch(() => null);
    if (!resolved) throw Object.assign(new Error('Legacy source directory was not found'), { code: 'not_found' as const });
    const stats = await lstat(resolved);
    if (!stats.isDirectory()) throw Object.assign(new Error('Legacy source path must be a directory'), { code: 'not_found' as const });
    await this.assertSafeRoots(resolved, supplied);
    return { supplied, resolved };
  }

  private async inspectPetCandidate(preferences: Record<string, unknown>): Promise<PetCandidate> {
    if (!Object.hasOwn(preferences, 'petDirectory')) return { preview: { status: 'not-configured' } };
    const raw = preferences.petDirectory;
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096 || CONTROL_CHARS.test(raw) || !isAbsolute(raw)) {
      return { preview: { status: 'invalid' } };
    }
    const packagePath = resolve(raw.trim());
    const stats = await lstat(packagePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 'missing' as const;
      throw error;
    });
    if (stats === 'missing') return { preview: { status: 'missing' } };
    if (stats.isSymbolicLink()) return { preview: { status: 'unsafe' } };
    if (!stats.isDirectory()) return { preview: { status: 'invalid' } };
    const resolved = await realpath(packagePath).catch(() => null);
    if (!resolved) return { preview: { status: 'invalid' } };
    try {
      const inspected = await inspectLocalPetDirectory(resolved);
      if (!inspected.ok) return { preview: { status: 'invalid' } };
      return {
        preview: {
          status: 'available',
          displayName: inspected.inspection.manifest.displayName,
          petId: inspected.inspection.manifest.id,
          sourceKey: deriveExpectedManagedPetSourceKey(inspected.inspection, this.managedRoot),
        },
        packagePath: resolved,
        inspection: inspected.inspection,
      };
    } catch {
      return { preview: { status: 'invalid' } };
    }
  }

  private async currentNotificationJournal(): Promise<Readonly<{ available: boolean; keys: string[]; existed: boolean }>> {
    const read = await this.ledger.readReservedKeys();
    if (!read.ok) return { available: false, keys: [], existed: false };
    return { available: true, keys: read.keys, existed: read.existed };
  }

  private async buildPlanFor(
    scan: Awaited<ReturnType<typeof scanLegacyS0Data>>,
    current: LegacyMigrationCurrentState,
    pet: PetCandidate,
  ) {
    const journal = await this.currentNotificationJournal();
    const sessions = await this.store.readMigrationSnapshot().catch(() => null);
    if (!sessions) {
      return {
        plan: buildLegacyMigrationPlan({
          scan,
          current: {
            ...current,
            sessions: { sessions: [], pending: [], notificationTransitions: [] },
            notificationKeys: journal.keys,
            notificationLedgerAvailable: false,
          },
          petAsset: pet.preview,
        }),
        journal,
      };
    }
    const plan = buildLegacyMigrationPlan({
      scan,
      current: {
        ...current,
        sessions,
        notificationKeys: journal.keys,
        notificationLedgerAvailable: journal.available,
      },
      petAsset: pet.preview,
    });
    return { plan, journal };
  }

  private fullPreview(
    plan: ReturnType<typeof buildLegacyMigrationPlan>,
    state: LegacyMigrationStateSummary,
    canApplyOverride?: boolean,
  ) {
    return {
      ok: true as const,
      v: 1 as const,
      ...plan.preview,
      state,
      canApply: canApplyOverride ?? plan.canApply,
    };
  }

  async preview(raw: unknown, current: LegacyMigrationCurrentState): Promise<ExternalSourcesLegacyMigrationPreviewResponseV1> {
    const parsed = ExternalSourcesLegacyMigrationRequestV1Schema.safeParse(raw);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    let rootInfo;
    try {
      rootInfo = await this.resolveLegacyRoot(parsed.data.sourceRoot);
    } catch (error) {
      const code = (error as { code?: string }).code;
      return {
        ok: false,
        errorCode: code === 'not_found' ? 'not_found' : code === 'unsafe_source' ? 'unsafe_source' : 'invalid_request',
        error: code === 'not_found' ? 'Legacy source directory was not found.' : code === 'unsafe_source' ? 'Legacy source path is unsafe.' : 'invalid_request',
      };
    }
    let scan;
    try {
      scan = await scanLegacyS0Data({ sourceRoot: rootInfo.resolved });
    } catch {
      return { ok: false, errorCode: 'invalid_legacy_data', error: 'Legacy source could not be read.' };
    }
    const pet = await this.inspectPetCandidate(scan.data.preferences);
    const { plan } = await this.buildPlanFor(scan, current, pet);
    let state = stateSummary(await this.readTransaction().catch(() => null));
    if (current.configurationIssues.length > 0) {
      state = stateSummary(await this.readTransaction().catch(() => null));
    }
    return this.fullPreview(plan, state);
  }

  async getState(): Promise<ExternalSourcesLegacyMigrationStateResponseV1> {
    try {
      const transaction = await this.readTransaction();
      return { ok: true, v: 1, state: stateSummary(transaction) };
    } catch {
      return { ok: false, errorCode: 'internal_error', error: 'Legacy migration state could not be read.' };
    }
  }

  async apply(raw: unknown, current: LegacyMigrationCurrentState): Promise<ExternalSourcesLegacyMigrationApplyResponseV1> {
    const parsed = ExternalSourcesLegacyMigrationApplyRequestV1Schema.safeParse(raw);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    if (current.configurationIssues.length > 0) {
      return { ok: false, errorCode: 'configuration_issue', error: 'Existing configuration issues must be resolved before migration.' };
    }
    let rootInfo;
    try {
      rootInfo = await this.resolveLegacyRoot(parsed.data.sourceRoot);
    } catch (error) {
      const code = (error as { code?: string }).code;
      return {
        ok: false,
        errorCode: code === 'not_found' ? 'not_found' : code === 'unsafe_source' ? 'unsafe_source' : 'invalid_request',
        error: code === 'not_found' ? 'Legacy source directory was not found.' : code === 'unsafe_source' ? 'Legacy source path is unsafe.' : 'invalid_request',
      };
    }
    let scan: Awaited<ReturnType<typeof scanLegacyS0Data>>;
    try {
      scan = await scanLegacyS0Data({ sourceRoot: rootInfo.resolved });
    } catch {
      return { ok: false, errorCode: 'invalid_legacy_data', error: 'Legacy source could not be read.' };
    }
    if (scan.diagnostics.length > 0) {
      const future = scan.diagnostics.some((diagnostic) => diagnostic.code === 'future-version');
      return {
        ok: false,
        errorCode: future ? 'future_version' : 'invalid_legacy_data',
        error: future ? 'Legacy data uses a newer unsupported version.' : 'Legacy data contains unreadable files.',
        diagnostics: scan.diagnostics,
      };
    }
    try {
      await this.assertSafeRoots(rootInfo.resolved, rootInfo.supplied);
    } catch {
      return { ok: false, errorCode: 'unsafe_source', error: 'Legacy source path is unsafe.' };
    }
    const pet = await this.inspectPetCandidate(scan.data.preferences);
    const { plan, journal } = await this.buildPlanFor(scan, current, pet);
    if (!journal.available) {
      return { ok: false, errorCode: 'internal_error', error: 'Notification journal is unavailable.' };
    }
    if (!plan.canApply) {
      return {
        ok: false,
        errorCode: 'invalid_legacy_data',
        error: 'Legacy data cannot be applied.',
        ...(scan.diagnostics.length > 0 ? { diagnostics: scan.diagnostics } : {}),
      };
    }
    const previousSessions = await this.store.readMigrationSnapshot();
    const previousMonitoring = clone(current.monitoring);
    const previousExperience = clone(current.experience);
    let expectedPetSourceKey: string | undefined;
    let petExistedBefore = false;
    if (pet.preview.status === 'available' && pet.packagePath && pet.inspection) {
      expectedPetSourceKey = pet.preview.sourceKey ?? deriveExpectedManagedPetSourceKey(pet.inspection, this.managedRoot);
      const lookup = await resolveManagedLocalPetSourceBySourceKey({
        sourceKey: expectedPetSourceKey,
        managedRoot: this.managedRoot,
      });
      petExistedBefore = lookup.ok;
    }
    const petNeedsImport = pet.preview.status === 'available' && !petExistedBefore;
    if (!plan.changed && !petNeedsImport) {
      let importedPet: ImportedLocalPetPackageV1 | undefined;
      if (pet.preview.status === 'available' && pet.inspection && expectedPetSourceKey) {
        importedPet = toImportedPetDtoFromInspection(pet.inspection, expectedPetSourceKey);
      }
      const state = stateSummary(await this.readTransaction().catch(() => null));
      return {
        ok: true,
        v: 1,
        changed: false,
        result: {
          addedSources: 0,
          addedSessions: 0,
          addedEvents: 0,
          mergedAliases: 0,
          mergedReadMarkers: 0,
          mergedManualEnds: 0,
          mergedNotificationKeys: 0,
        },
        preview: this.fullPreview(plan, state),
        ...(importedPet ? { importedPet } : {}),
        petExistedBefore,
        devicePreferences: plan.preview.devicePreferences,
        state,
      };
    }

    const devicePrevious = parsed.data.deviceSnapshot ?? undefined;
    const deviceApplied = parsed.data.deviceAppliedSnapshot ?? undefined;
    if ((devicePrevious && !deviceApplied) || (!devicePrevious && deviceApplied)) {
      return { ok: false, errorCode: 'invalid_request', error: 'Starting and applied device snapshots must be supplied together.' };
    }

    let snapshotFile: string;
    try {
      await mkdir(this.migrationDirectory(), { recursive: true, mode: 0o700 });
      const dirStats = await lstat(this.migrationDirectory());
      if (!dirStats.isDirectory() || dirStats.isSymbolicLink()) throw new Error('unsafe');
      snapshotFile = this.importStateFile();
      const stateFile = resolve(snapshotFile);
      if (isWithinRoot(stateFile, rootInfo.resolved) || isWithinRoot(stateFile, rootInfo.supplied)) throw new Error('unsafe');
    } catch {
      return { ok: false, errorCode: 'unsafe_source', error: 'Legacy migration state path is unsafe.' };
    }
    let legacyState: LegacyS0ImportStateV1;
    try {
      const imported = await importLegacyS0Data({ sourceRoot: rootInfo.resolved, stateFile: snapshotFile, now: this.nowMs });
      legacyState = imported.state;
    } catch {
      return { ok: false, errorCode: 'invalid_legacy_data', error: 'Legacy import snapshot could not be written.' };
    }
    // Replan from the persisted snapshot so repeated imports merge deterministically.
    const snapshotScan = {
      sourceRoot: legacyState.sourceRoot,
      data: legacyState.data,
      stages: legacyState.stages,
      diagnostics: legacyState.diagnostics,
    };
    const snapshotPlan = buildLegacyMigrationPlan({
      scan: snapshotScan,
      current: {
        ...current,
        sessions: previousSessions,
        notificationKeys: journal.keys,
        notificationLedgerAvailable: journal.available,
      },
      petAsset: pet.preview,
    });
    if (!snapshotPlan.changed && !petNeedsImport) {
      let importedPet: ImportedLocalPetPackageV1 | undefined;
      if (pet.preview.status === 'available' && pet.inspection && expectedPetSourceKey) {
        importedPet = toImportedPetDtoFromInspection(pet.inspection, expectedPetSourceKey);
      }
      const state = stateSummary(await this.readTransaction().catch(() => null));
      return {
        ok: true,
        v: 1,
        changed: false,
        result: snapshotPlan.result,
        preview: this.fullPreview(snapshotPlan, state),
        ...(importedPet ? { importedPet } : {}),
        petExistedBefore,
        devicePreferences: snapshotPlan.preview.devicePreferences,
        state,
      };
    }

    const now = this.nowMs();
    const plannedAddedKeys = snapshotPlan.nextNotificationKeys.filter((key) => !journal.keys.includes(key));
    const transaction: LegacyMigrationTransactionV2 = {
      version: 2,
      id: randomUUID(),
      status: 'applying',
      sourceRoot: legacyState.sourceRoot,
      startedAtMs: now,
      ...(devicePrevious ? { deviceSnapshot: clone(devicePrevious as LegacyMigrationDeviceSnapshot) } : {}),
      ...(deviceApplied ? { deviceAppliedSnapshot: clone(deviceApplied as LegacyMigrationDeviceSnapshot) } : {}),
      ...(parsed.data.petSourceMetadataExistedBefore === undefined
        ? {}
        : { petSourceMetadataExistedBefore: parsed.data.petSourceMetadataExistedBefore }),
      previous: {
        preferences: clone(current.preferences),
        sources: clone(current.sources),
        ...(current.sourcesConfigured === false ? { sourcesConfigured: false } : {}),
        monitoring: previousMonitoring,
        experience: previousExperience,
        sessions: clone(previousSessions),
        notificationKeys: [...journal.keys],
        notificationJournalExisted: journal.existed,
      },
      applied: {
        preferences: clone(snapshotPlan.nextPreferences),
        sources: clone(snapshotPlan.nextSources),
        monitoring: clone(snapshotPlan.nextMonitoring),
        experience: clone(snapshotPlan.nextExperience),
        sessions: clone(snapshotPlan.nextSessions),
        notificationKeys: [...snapshotPlan.nextNotificationKeys],
      },
      addedNotificationKeys: plannedAddedKeys,
      ...(pet.preview.status === 'available' && expectedPetSourceKey
        ? { pet: { expectedSourceKey: expectedPetSourceKey, existedBefore: petExistedBefore } }
        : {}),
    };
    try {
      await writePrivateJsonAtomic(this.transactionFile(), transaction);
    } catch {
      return { ok: false, errorCode: 'internal_error', error: 'Legacy migration transaction could not be prepared.' };
    }

    let actualAddedKeys = [...plannedAddedKeys];
    let importedPet: ImportedLocalPetPackageV1 | undefined;
    let preferencesWritten = false;
    let sourcesWritten = false;
    let sessionsWritten = false;
    let ledgerMerged = false;
    let importedPetWritten = false;
    try {
      if (
        !sameJson(snapshotPlan.nextPreferences, current.preferences)
        && !sameJson(transaction.previous.preferences, snapshotPlan.nextPreferences)
      ) {
        await this.config.backupForMigration('preferences');
        await this.config.savePreferences(snapshotPlan.nextPreferences);
        preferencesWritten = true;
      }
      if (
        !sameJson(snapshotPlan.nextSources, current.sources)
        && !sameJson(transaction.previous.sources, snapshotPlan.nextSources)
      ) {
        await this.config.backupForMigration('sources');
        await this.config.saveSources(snapshotPlan.nextSources);
        sourcesWritten = true;
      }
      if (!sameJson(snapshotPlan.nextSessions, previousSessions)) {
        await this.store.writeMigrationSnapshot(snapshotPlan.nextSessions);
        sessionsWritten = true;
      }
      if (legacyState.data.notificationKeys.length > 0) {
        const merged = await this.ledger.mergeReservedKeys(legacyState.data.notificationKeys);
        if (!merged.ok) throw new Error('notification_ledger_failed');
        actualAddedKeys = merged.addedKeys;
        ledgerMerged = true;
      }
      if (pet.preview.status === 'available' && pet.inspection && expectedPetSourceKey) {
        if (petExistedBefore) {
          // Pre-existing managed asset: never re-import, copy or rewrite it.
          importedPet = toImportedPetDtoFromInspection(pet.inspection, expectedPetSourceKey);
        } else if (pet.packagePath) {
          const imported = await importLocalPetDirectory({
            packagePath: pet.packagePath,
            managedRoot: this.managedRoot,
          });
          if (!imported.ok) throw new Error('pet_import_failed');
          if (imported.target !== 'local' || imported.source.kind !== 'happierManagedLocal') {
            throw new Error('pet_import_failed');
          }
          importedPet = toImportedLocalPetPackageDto({
            sourceKey: imported.source.sourceKey,
            petId: imported.manifest.id,
            displayName: imported.manifest.displayName,
            description: imported.manifest.description,
            digest: imported.digest,
            sizeBytes: imported.sizeBytes,
            mediaType: imported.mediaType,
            manifest: imported.manifest,
          });
          importedPetWritten = true;
        }
      }
      const appliedAtMs = this.nowMs();
      const appliedTransaction: LegacyMigrationTransactionV2 = {
        ...transaction,
        status: 'applied',
        appliedAtMs,
        addedNotificationKeys: actualAddedKeys,
        ...(importedPet || transaction.pet
          ? {
            pet: {
              ...(transaction.pet ?? { existedBefore: false }),
              ...(importedPet ? { importedPet } : {}),
              ...(importedPet ? { expectedSourceKey: importedPet.sourceKey } : {}),
            },
          }
          : {}),
      };
      await writePrivateJsonAtomic(this.transactionFile(), appliedTransaction);
      const state = stateSummary(appliedTransaction);
      const responsePreviewPlan = buildLegacyMigrationPlan({
        scan: snapshotScan,
        current: {
          ...current,
          preferences: snapshotPlan.nextPreferences,
          sources: snapshotPlan.nextSources,
          monitoring: snapshotPlan.nextMonitoring,
          experience: snapshotPlan.nextExperience,
          sessions: snapshotPlan.nextSessions,
          notificationKeys: snapshotPlan.nextNotificationKeys,
          notificationLedgerAvailable: true,
        },
        petAsset: { ...pet.preview },
      });
      return {
        ok: true,
        v: 1,
        changed: true,
        result: snapshotPlan.result,
        preview: this.fullPreview(responsePreviewPlan, state),
        ...(importedPet ? { importedPet } : {}),
        petExistedBefore,
        devicePreferences: snapshotPlan.preview.devicePreferences,
        state,
      };
    } catch {
      const failedTransaction: LegacyMigrationTransactionV2 = {
        ...transaction,
        addedNotificationKeys: actualAddedKeys,
        ...(importedPet || transaction.pet
          ? {
            pet: {
              ...(transaction.pet ?? { existedBefore: false }),
              ...(importedPet ? { importedPet, expectedSourceKey: importedPet.sourceKey } : {}),
            },
          }
          : {}),
      };
      const rollbackCurrentState: LegacyMigrationStateSnapshot & { notificationLedgerAvailable: boolean } = {
        preferences: preferencesWritten ? clone(snapshotPlan.nextPreferences) : clone(current.preferences),
        sources: sourcesWritten ? clone(snapshotPlan.nextSources) : clone(current.sources),
        monitoring: preferencesWritten ? clone(snapshotPlan.nextMonitoring) : clone(current.monitoring),
        experience: preferencesWritten ? clone(snapshotPlan.nextExperience) : clone(current.experience),
        sessions: sessionsWritten ? clone(snapshotPlan.nextSessions) : clone(previousSessions),
        notificationKeys: ledgerMerged ? clone(snapshotPlan.nextNotificationKeys) : [...journal.keys],
        notificationLedgerAvailable: true,
      };
      try {
        const rollbackPlan = planLegacyMigrationRollback({
          previous: failedTransaction.previous,
          applied: failedTransaction.applied,
          addedNotificationKeys: failedTransaction.addedNotificationKeys,
          current: rollbackCurrentState,
          ...(failedTransaction.deviceSnapshot && failedTransaction.deviceAppliedSnapshot
            ? {
              device: {
                previous: failedTransaction.deviceSnapshot,
                applied: failedTransaction.deviceAppliedSnapshot,
                petExistedBefore: failedTransaction.pet?.existedBefore ?? false,
                petSourceMetadataExistedBefore: failedTransaction.petSourceMetadataExistedBefore ?? false,
                ...(importedPet ? { importedPetSourceKey: importedPet.sourceKey } : {}),
              },
              ...(failedTransaction.deviceSnapshot ? { currentDeviceSnapshot: failedTransaction.deviceSnapshot } : {}),
            }
            : {}),
        });
        if (rollbackPlan.conflicts.length > 0) throw new Error('rollback_conflict');
        await this.executeRollbackPlan(failedTransaction, rollbackPlan, rollbackCurrentState);
        await writePrivateJsonAtomic(this.transactionFile(), {
          ...failedTransaction,
          status: 'failed-rolled-back',
          rolledBackAtMs: this.nowMs(),
        });
      } catch {
        // The transaction stays in `applying` so restart recovery can retry the rollback.
      }
      return { ok: false, errorCode: 'apply_failed', error: 'Legacy migration failed and was rolled back.' };
    }
  }

  async rollback(
    raw: unknown,
    current: LegacyMigrationCurrentState,
  ): Promise<ExternalSourcesLegacyMigrationRollbackResponseV1> {
    const parsedRequest = ExternalSourcesLegacyMigrationRollbackRequestV1Schema.safeParse(raw ?? {});
    if (!parsedRequest.success) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    let transaction: LegacyMigrationTransaction | null;
    try {
      transaction = await this.readTransaction();
    } catch {
      return { ok: false, errorCode: 'internal_error', error: 'Legacy migration state could not be read.' };
    }
    if (!transaction || (transaction.status !== 'applied' && transaction.status !== 'applying')) {
      return { ok: false, errorCode: 'nothing_to_rollback', error: 'No applied legacy migration is available to roll back.' };
    }
    if (transaction.version !== 2) {
      return {
        ok: false,
        errorCode: 'rollback_conflict',
        error: 'This legacy migration transaction lacks applied snapshots; rollback was refused to protect later data.',
        conflicts: [{ kind: 'transaction', code: 'incomplete-transaction' }],
      };
    }
    let currentSessions: CoreMigrationSnapshot;
    try {
      currentSessions = await this.store.readMigrationSnapshot();
    } catch {
      return {
        ok: false,
        errorCode: 'rollback_conflict',
        error: 'Session state could not be read; rollback was refused to protect later data.',
        conflicts: [{ kind: 'transaction', code: 'state-unavailable' }],
      };
    }
    const journal = await this.currentNotificationJournal();
    const currentState: LegacyMigrationStateSnapshot & { notificationLedgerAvailable: boolean } = {
      preferences: clone(current.preferences),
      sources: clone(current.sources),
      monitoring: clone(current.monitoring),
      experience: clone(current.experience),
      sessions: currentSessions,
      notificationKeys: journal.keys,
      notificationLedgerAvailable: journal.available,
    };
    const deviceInfo = transaction.deviceSnapshot || transaction.deviceAppliedSnapshot
      ? {
        ...(transaction.deviceSnapshot ? { previous: transaction.deviceSnapshot } : {}),
        ...(transaction.deviceAppliedSnapshot ? { applied: transaction.deviceAppliedSnapshot } : {}),
        petExistedBefore: transaction.pet?.existedBefore ?? false,
        petSourceMetadataExistedBefore: transaction.petSourceMetadataExistedBefore ?? false,
        ...(transaction.pet?.importedPet?.sourceKey
          ? { importedPetSourceKey: transaction.pet.importedPet.sourceKey }
          : transaction.pet?.expectedSourceKey
            ? { importedPetSourceKey: transaction.pet.expectedSourceKey }
            : {}),
      }
      : undefined;
    const plan = planLegacyMigrationRollback({
      previous: transaction.previous,
      applied: transaction.applied,
      addedNotificationKeys: transaction.addedNotificationKeys,
      current: currentState,
      ...(deviceInfo ? { device: deviceInfo } : {}),
      ...(parsedRequest.data.currentDeviceSnapshot
        ? { currentDeviceSnapshot: parsedRequest.data.currentDeviceSnapshot as LegacyMigrationDeviceSnapshot }
        : {}),
    });
    if (plan.conflicts.length > 0) {
      return {
        ok: false,
        errorCode: 'rollback_conflict',
        error: 'Later changes conflict with this legacy import; rollback was refused and state was preserved.',
        conflicts: plan.conflicts,
      };
    }
    try {
      await this.executeRollbackPlan(transaction, plan, currentState);
    } catch {
      return { ok: false, errorCode: 'internal_error', error: 'Legacy migration rollback failed.' };
    }
    const rolledBack: LegacyMigrationTransactionV2 = {
      ...transaction,
      status: transaction.status === 'applying' ? 'recovered' : 'rolled-back',
      rolledBackAtMs: this.nowMs(),
    };
    try {
      await writePrivateJsonAtomic(this.transactionFile(), rolledBack);
    } catch {
      // Owner state is restored; the idempotent three-way rollback can be retried after restart.
    }
    return {
      ok: true,
      v: 1,
      state: stateSummary(rolledBack),
      ...(rolledBack.pet?.importedPet ? { importedPet: rolledBack.pet.importedPet } : {}),
      petExistedBefore: rolledBack.pet?.existedBefore ?? false,
      ...(plan.deviceRollback ? { deviceRollback: plan.deviceRollback } : {}),
    };
  }

  async recoverInterrupted(current: LegacyMigrationCurrentState): Promise<
    | Readonly<{ restored: false }>
    | Readonly<{
      restored: true;
      preferences: Record<string, unknown>;
      sources: SourceConfig[];
      sourcesConfigured: boolean;
      monitoring: MonitoringSettings;
      experience: ExperienceSettings;
      transaction: LegacyMigrationTransaction;
    }>
  > {
    const transaction = await this.readTransaction();
    if (!transaction || transaction.status !== 'applying') return { restored: false };
    if (transaction.version !== 2) throw new Error('Legacy migration transaction lacks safe rollback snapshots');
    const currentSessions = await this.store.readMigrationSnapshot();
    const journal = await this.readReservedJournalForRecovery();
    if (!journal.available) throw new Error('Notification journal is unavailable during recovery');
    const currentState: LegacyMigrationStateSnapshot & { notificationLedgerAvailable: boolean } = {
      preferences: clone(current.preferences),
      sources: clone(current.sources),
      monitoring: clone(current.monitoring),
      experience: clone(current.experience),
      sessions: currentSessions,
      notificationKeys: journal.keys,
      notificationLedgerAvailable: true,
    };
    const deviceInfo = transaction.deviceSnapshot || transaction.deviceAppliedSnapshot
      ? {
        ...(transaction.deviceSnapshot ? { previous: transaction.deviceSnapshot } : {}),
        ...(transaction.deviceAppliedSnapshot ? { applied: transaction.deviceAppliedSnapshot } : {}),
        petExistedBefore: transaction.pet?.existedBefore ?? false,
        petSourceMetadataExistedBefore: transaction.petSourceMetadataExistedBefore ?? false,
        ...(transaction.pet?.expectedSourceKey ? { importedPetSourceKey: transaction.pet.expectedSourceKey } : {}),
      }
      : undefined;
    const plan = planLegacyMigrationRollback({
      previous: transaction.previous,
      applied: transaction.applied,
      addedNotificationKeys: transaction.addedNotificationKeys,
      current: currentState,
      ...(deviceInfo ? { device: deviceInfo } : {}),
      ...(transaction.deviceSnapshot ? { currentDeviceSnapshot: transaction.deviceSnapshot } : {}),
    });
    if (plan.conflicts.length > 0) throw new Error('Legacy migration recovery conflicts with current state');
    await this.executeRollbackPlan(transaction, plan, currentState);
    const recovered: LegacyMigrationTransactionV2 = {
      ...transaction,
      status: 'recovered',
      rolledBackAtMs: this.nowMs(),
    };
    await writePrivateJsonAtomic(this.transactionFile(), recovered);
    return {
      restored: true,
      preferences: plan.nextPreferences,
      sources: plan.nextSources,
      sourcesConfigured: !plan.removeSourcesConfiguration,
      monitoring: plan.nextMonitoring,
      experience: plan.nextExperience,
      transaction: recovered,
    };
  }

  private async readReservedJournalForRecovery(): Promise<Readonly<{ available: boolean; keys: string[] }>> {
    const read = await this.ledger.readReservedKeys();
    if (!read.ok) return { available: false, keys: [] };
    return { available: true, keys: read.keys };
  }

  private async executeRollbackPlan(
    transaction: LegacyMigrationTransaction,
    plan: LegacyMigrationRollbackPlan,
    current: LegacyMigrationStateSnapshot,
  ): Promise<void> {
    if (!sameJson(plan.nextPreferences, current.preferences)) {
      await this.config.restoreMigrationSnapshot('preferences', plan.nextPreferences);
    }
    if (plan.removeSourcesConfiguration) {
      await this.config.removeMigrationSources();
    } else if (!sameJson(plan.nextSources, current.sources)) {
      await this.config.restoreMigrationSnapshot('sources', plan.nextSources);
    }
    if (!sameJson(plan.nextSessions, current.sessions)) {
      await this.store.restoreMigrationSnapshot(plan.nextSessions);
    }
    if (plan.removeNotificationKeys.length > 0) {
      const removed = await this.ledger.removeReservedKeys(plan.removeNotificationKeys, {
        removeIfEmpty: !transaction.previous.notificationJournalExisted,
      });
      if (!removed.ok) throw new Error('notification_rollback_failed');
    }
    const pet = transaction.pet;
    if (pet && pet.existedBefore === false) {
      const sourceKey = pet.importedPet?.sourceKey ?? pet.expectedSourceKey;
      if (sourceKey) {
        const lookup = await resolveManagedLocalPetSourceBySourceKey({
          sourceKey,
          managedRoot: this.managedRoot,
        });
        if (lookup.ok) {
          const forgotten = await forgetManagedLocalPetSource({
            sourceKey,
            managedRoot: this.managedRoot,
          });
          if (!forgotten.ok && forgotten.errorCode !== 'not_found') {
            throw new Error('pet_rollback_failed');
          }
        }
      }
    }
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
