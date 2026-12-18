import { defaultNotifications } from './notificationPreferences';
import type { CoreMigrationSnapshot } from './eventStore';
import type { LegacyS0Diagnostic, LegacyS0ImportFile, LegacyS0ScanResult } from './legacyImport';
import type { ExperienceSettings as ExperienceSettingsType } from './experience';
import { validateMonitoring } from './monitoring';
import type { MonitoringSettings } from './monitoringTypes';
import type { PetEvent, SessionState, SourceConfig } from './types';
import { defaultExternalSourcePresetSources } from './sourcePresets';

type LegacyDiagnostic = LegacyS0Diagnostic;
export interface LegacyMigrationConflict {
  kind: 'source' | 'preference' | 'session' | 'notification' | 'device' | 'asset';
  code: string;
  sourceId?: string;
}
export interface LegacyMigrationSkipped {
  code: string;
  file?: LegacyS0ImportFile;
}
export interface LegacyMigrationSourcePreview {
  id: string;
  name: string;
  adapter: string;
  enabled: boolean;
  status: 'add' | 'existing' | 'conflict';
}
export interface LegacyMigrationDevicePreferences {
  width?: number;
  x?: number;
  y?: number;
  capsuleOpacity?: number;
  theme?: 'system' | 'light' | 'dark';
  animationSpeeds?: Record<string, number>;
}
export interface LegacyMigrationPetAssetPreview {
  status: 'available' | 'not-configured' | 'missing' | 'invalid' | 'unsafe';
  displayName?: string;
  petId?: string;
  sourceKey?: string;
}
export interface LegacyMigrationPreviewData {
  importable: {
    sources: number;
    sessions: number;
    events: number;
    notificationKeys: number;
    aliases: number;
    readMarkers: number;
    manualEnds: number;
    notificationPreferences: boolean;
    monitoring: boolean;
  };
  sources: LegacyMigrationSourcePreview[];
  conflicts: LegacyMigrationConflict[];
  skipped: LegacyMigrationSkipped[];
  diagnostics: LegacyDiagnostic[];
  petAsset: LegacyMigrationPetAssetPreview;
  devicePreferences: LegacyMigrationDevicePreferences;
}

export interface LegacyMigrationPlanInput {
  scan: LegacyS0ScanResult;
  current: {
    preferences: Record<string, unknown>;
    sources: SourceConfig[];
    /** False only for untouched clean-install virtual presets that were never saved by the user. */
    sourcesConfigured?: boolean;
    monitoring: MonitoringSettings;
    experience: ExperienceSettingsType;
    sessions: CoreMigrationSnapshot;
    notificationKeys: string[];
    notificationLedgerAvailable: boolean;
    configurationIssues: readonly string[];
  };
  petAsset: LegacyMigrationPetAssetPreview;
}

export interface LegacyMigrationPlan {
  nextPreferences: Record<string, unknown>;
  nextSources: SourceConfig[];
  nextMonitoring: MonitoringSettings;
  nextExperience: ExperienceSettingsType;
  nextSessions: CoreMigrationSnapshot;
  nextNotificationKeys: string[];
  preview: LegacyMigrationPreviewData;
  result: {
    addedSources: number;
    addedSessions: number;
    addedEvents: number;
    mergedAliases: number;
    mergedReadMarkers: number;
    mergedManualEnds: number;
    mergedNotificationKeys: number;
  };
  changed: boolean;
  canApply: boolean;
}

const controlChars = /[\u0000-\u001f\u007f-\u009f]/;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function safeRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function conflictKey(conflict: LegacyMigrationConflict): string {
  return `${conflict.kind}\0${conflict.code}\0${conflict.sourceId ?? ''}`;
}

function addConflict(list: LegacyMigrationConflict[], seen: Set<string>, conflict: LegacyMigrationConflict): void {
  const key = conflictKey(conflict);
  if (seen.has(key)) return;
  seen.add(key);
  if (list.length < 1000) list.push(conflict);
}

function sanitizeNativeDevicePreferences(preferences: Record<string, unknown>): LegacyMigrationDevicePreferences {
  const result: LegacyMigrationDevicePreferences = {};
  for (const key of ['width', 'x', 'y', 'capsuleOpacity'] as const) {
    const value = preferences[key];
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = value;
  }
  if (preferences.theme === 'system' || preferences.theme === 'light' || preferences.theme === 'dark') {
    result.theme = preferences.theme;
  }
  if (isRecord(preferences.animationSpeeds)) {
    const speeds: Record<string, number> = {};
    for (const [key, value] of Object.entries(preferences.animationSpeeds)) {
      if (!controlChars.test(key) && key.length > 0 && key.length <= 80 && typeof value === 'number' && Number.isFinite(value)) {
        speeds[key] = value;
      }
    }
    if (Object.keys(speeds).length > 0) result.animationSpeeds = speeds;
  }
  return result;
}

function mergeExperience(input: Readonly<{
  current: ExperienceSettingsType;
  currentPreferences: Record<string, unknown>;
  legacy: Record<string, unknown>;
}>): Readonly<{
  next: ExperienceSettingsType;
  mergedAliases: number;
  mergedReadMarkers: number;
  conflicts: LegacyMigrationConflict[];
  skipped: LegacyMigrationSkipped[];
  changed: boolean;
}> {
  const conflicts: LegacyMigrationConflict[] = [];
  const skipped: LegacyMigrationSkipped[] = [];
  const legacyExperience = safeRecord(input.legacy.experience);
  if (Object.keys(legacyExperience).length === 0) {
    return { next: input.current, mergedAliases: 0, mergedReadMarkers: 0, conflicts, skipped, changed: false };
  }
  let mergedAliases = 0;
  let mergedReadMarkers = 0;
  const next = clone(input.current);
  const legacyAliases = safeRecord(legacyExperience.aliases);
  for (const [key, value] of Object.entries(legacyAliases)) {
    if (typeof value !== 'string') continue;
    if (Object.hasOwn(next.aliases, key)) {
      if (next.aliases[key] !== value) conflicts.push({ kind: 'preference', code: 'existing-alias' });
    } else if (Object.keys(next.aliases).length < 1000) {
      next.aliases[key] = value;
      mergedAliases += 1;
    }
  }
  const legacyTerminalRead = safeRecord(legacyExperience.terminalRead);
  for (const [key, value] of Object.entries(legacyTerminalRead)) {
    if (!isRecord(value) || typeof value.runId !== 'string' || typeof value.kind !== 'string') continue;
    const marker = { runId: value.runId, kind: value.kind };
    if (Object.hasOwn(next.terminalRead, key)) {
      if (!same(next.terminalRead[key], marker)) conflicts.push({ kind: 'preference', code: 'existing-read-marker' });
    } else if (Object.keys(next.terminalRead).length < 1000) {
      next.terminalRead[key] = marker as typeof next.terminalRead[string];
      mergedReadMarkers += 1;
    }
  }
  const legacyConversationRead = safeRecord(legacyExperience.conversationRead);
  for (const [key, value] of Object.entries(legacyConversationRead)) {
    if (!isRecord(value) || typeof value.runId !== 'string' || typeof value.sequence !== 'number') continue;
    const marker = { runId: value.runId, sequence: value.sequence };
    if (Object.hasOwn(next.conversationRead ?? {}, key)) {
      if (!same(next.conversationRead?.[key], marker)) conflicts.push({ kind: 'preference', code: 'existing-read-marker' });
    } else if (Object.keys(next.conversationRead ?? {}).length < 1000) {
      next.conversationRead = { ...(next.conversationRead ?? {}), [key]: marker };
      mergedReadMarkers += 1;
    }
  }
  if (legacyExperience.baselineEstablished === true && next.baselineEstablished !== true) {
    next.baselineEstablished = true;
  }
  const legacyNotifications = safeRecord(legacyExperience.notifications);
  if (Object.keys(legacyNotifications).length > 0) {
    const currentNotifications = input.current.notifications;
    const defaults = defaultNotifications();
    const legacyNotificationsValue = {
      ...defaults,
      ...Object.fromEntries(Object.entries(legacyNotifications).filter(([, value]) => typeof value === 'boolean')),
    };
    const currentIsDefault = same(currentNotifications, defaults);
    if (same(currentNotifications, legacyNotificationsValue)) {
      // already equal
    } else if (currentIsDefault) {
      next.notifications = legacyNotificationsValue;
    } else {
      conflicts.push({ kind: 'preference', code: 'existing-notification-preferences' });
    }
  }
  if (Object.hasOwn(input.legacy, 'launches')) skipped.push({ code: 'untrusted_launch_paths' });
  if (Object.hasOwn(input.legacy, 'inboxes')) skipped.push({ code: 'untrusted_inbox_paths' });
  if (Object.hasOwn(input.legacy, 'openCodeBridge')) skipped.push({ code: 'unsupported_open_code_bridge_preference' });
  if (Object.hasOwn(input.legacy, 'petDirectory')) {
    const pathValue = input.legacy.petDirectory;
    if (typeof pathValue !== 'string' || !pathValue.trim() || controlChars.test(pathValue)) {
      skipped.push({ code: 'legacy_pet_path_invalid' });
    }
  }
  return {
    next,
    mergedAliases,
    mergedReadMarkers,
    conflicts,
    skipped,
    changed: !same(next, input.current),
  };
}

function mergeMonitoring(input: Readonly<{
  current: MonitoringSettings;
  currentPreferences: Record<string, unknown>;
  legacy: Record<string, unknown>;
}>): Readonly<{
  next: MonitoringSettings;
  mergedManualEnds: number;
  conflicts: LegacyMigrationConflict[];
  skipped: LegacyMigrationSkipped[];
  changed: boolean;
}> {
  const conflicts: LegacyMigrationConflict[] = [];
  const skipped: LegacyMigrationSkipped[] = [];
  if (!Object.hasOwn(input.legacy, 'monitoring')) {
    return { next: input.current, mergedManualEnds: 0, conflicts, skipped, changed: false };
  }
  const rawLegacyMonitoring = safeRecord(input.legacy.monitoring);
  if (Object.keys(rawLegacyMonitoring).length === 0) {
    return { next: input.current, mergedManualEnds: 0, conflicts, skipped, changed: false };
  }
  let legacyMonitoring: MonitoringSettings;
  try {
    legacyMonitoring = validateMonitoring(rawLegacyMonitoring);
  } catch {
    skipped.push({ code: 'legacy_monitoring_invalid' });
    return { next: input.current, mergedManualEnds: 0, conflicts, skipped, changed: false };
  }
  const hadExplicitMonitoring = isRecord(input.currentPreferences.monitoring);
  const next = clone(input.current);
  if (!hadExplicitMonitoring && legacyMonitoring.staleAfterSeconds !== next.staleAfterSeconds) {
    next.staleAfterSeconds = legacyMonitoring.staleAfterSeconds;
  } else if (hadExplicitMonitoring && legacyMonitoring.staleAfterSeconds !== next.staleAfterSeconds) {
    conflicts.push({ kind: 'preference', code: 'existing-stale-threshold' });
  }
  for (const [sourceId, profile] of Object.entries(legacyMonitoring.profiles)) {
    if (Object.hasOwn(next.profiles, sourceId)) {
      const currentProfile = next.profiles[sourceId];
      const legacyWithoutPath = { entrypoint: profile.entrypoint };
      if (profile.cliPath !== undefined) skipped.push({ code: 'untrusted_cli_paths' });
      if (!same({ entrypoint: currentProfile.entrypoint }, legacyWithoutPath)) {
        conflicts.push({ kind: 'preference', code: 'existing-source-profile' });
      }
      continue;
    }
    if (profile.cliPath !== undefined) skipped.push({ code: 'untrusted_cli_paths' });
    if (Object.keys(next.profiles).length < 1000) {
      next.profiles[sourceId] = { entrypoint: profile.entrypoint };
    }
  }
  let mergedManualEnds = 0;
  for (const [sessionId, end] of Object.entries(legacyMonitoring.manualEnds)) {
    if (Object.hasOwn(next.manualEnds, sessionId)) {
      if (!same(next.manualEnds[sessionId], end)) conflicts.push({ kind: 'preference', code: 'existing-manual-end' });
    } else if (Object.keys(next.manualEnds).length < 1000) {
      next.manualEnds[sessionId] = end;
      mergedManualEnds += 1;
    }
  }
  return { next, mergedManualEnds, conflicts, skipped, changed: !same(next, input.current) };
}

function mergeSessionsAndEvents(input: Readonly<{
  current: CoreMigrationSnapshot;
  legacySessions: readonly SessionState[];
  legacyEvents: readonly PetEvent[];
  sources: readonly SourceConfig[];
}>): Readonly<{
  next: CoreMigrationSnapshot;
  addedSessions: number;
  addedEvents: number;
  conflicts: LegacyMigrationConflict[];
  skipped: LegacyMigrationSkipped[];
  changed: boolean;
}> {
  const conflicts: LegacyMigrationConflict[] = [];
  const skipped: LegacyMigrationSkipped[] = [];
  const next = clone(input.current);
  let addedSessions = 0;
  let addedEvents = 0;
  const sessionById = () => new Map(next.sessions.map((session) => [session.id, session]));
  for (const legacy of input.legacySessions) {
    const map = sessionById();
    const existing = map.get(legacy.id);
    if (!existing) {
      next.sessions.push(clone(legacy));
      addedSessions += 1;
      continue;
    }
    if (same(existing, legacy)) continue;
    if (
      existing.updatedAt > legacy.updatedAt
      || (existing.updatedAt === legacy.updatedAt && existing.sequence >= legacy.sequence)
    ) {
      conflicts.push({ kind: 'session', code: 'existing-newer' });
      continue;
    }
    const merged: SessionState = {
      ...clone(legacy),
      retiredRuns: [...new Set([...(existing.retiredRuns ?? []), ...(legacy.retiredRuns ?? [])])].slice(-128),
      eventIds: [...new Set([...(existing.eventIds ?? []), ...(legacy.eventIds ?? [])])].slice(-128),
    };
    next.sessions = next.sessions.map((session) => session.id === legacy.id ? merged : session);
    addedSessions += 1;
  }
  const knownSources = new Set(input.sources.map((source) => source.id));
  const pendingIds = new Set(next.pending.map((event) => event.eventId));
  const events = [...input.legacyEvents]
    .sort((a, b) => Number(a.occurredAt) - Number(b.occurredAt) || a.sequence - b.sequence || a.eventId.localeCompare(b.eventId));
  for (const legacyEvent of events) {
    const event = clone(legacyEvent);
    if (!knownSources.has(event.sourceId)) {
      skipped.push({ code: 'event_source_unavailable' });
      continue;
    }
    const map = sessionById();
    const session = map.get(`${event.sourceId}\0${event.sessionId}`);
    if (session?.eventIds?.includes(event.eventId)) continue;
    if (pendingIds.has(event.eventId)) continue;
    const occurredAt = Number(event.occurredAt);
    if (session && session.updatedAt > occurredAt) {
      conflicts.push({ kind: 'session', code: 'existing-newer' });
      continue;
    }
    if (!session) {
      if (event.kind === 'started') {
        next.sessions.push({
          id: `${event.sourceId}\0${event.sessionId}`,
          sourceId: event.sourceId,
          sessionId: event.sessionId,
          runId: event.runId,
          sequence: event.sequence,
          kind: event.kind,
          updatedAt: occurredAt,
          retiredRuns: [],
          eventIds: [event.eventId],
          ...('title' in event && typeof event.title === 'string' ? { title: event.title } : {}),
        });
        addedEvents += 1;
      } else if (next.pending.length < 1000) {
        next.pending.push(event);
        pendingIds.add(event.eventId);
        addedEvents += 1;
      } else {
        skipped.push({ code: 'pending_event_limit' });
      }
      continue;
    }
    if (session.runId === event.runId) {
      if (event.sequence <= session.sequence) continue;
      session.kind = event.kind;
      session.sequence = event.sequence;
      session.updatedAt = occurredAt;
      session.eventIds = [...session.eventIds, event.eventId].slice(-128);
      if ('title' in event && typeof event.title === 'string') session.title = event.title;
      addedEvents += 1;
      continue;
    }
    if (session.retiredRuns?.includes(event.runId) || occurredAt <= session.updatedAt) {
      continue;
    }
    if (event.kind !== 'started') {
      if (next.pending.length < 1000) {
        next.pending.push(event);
        pendingIds.add(event.eventId);
        addedEvents += 1;
      } else {
        skipped.push({ code: 'pending_event_limit' });
      }
      continue;
    }
    session.retiredRuns = [...(session.retiredRuns ?? []), session.runId].slice(-128);
    session.runId = event.runId;
    session.sequence = event.sequence;
    session.kind = event.kind;
    session.updatedAt = occurredAt;
    session.eventIds = [...session.eventIds, event.eventId].slice(-128);
    if ('title' in event && typeof event.title === 'string') session.title = event.title;
    addedEvents += 1;
  }
  return {
    next,
    addedSessions,
    addedEvents,
    conflicts,
    skipped,
    changed: !same(next, input.current),
  };
}

export function legacyMigrationImportable(scan: LegacyS0ScanResult): LegacyMigrationPreviewData['importable'] {
  const preferences = scan.data.preferences;
  const experience = safeRecord(preferences.experience);
  const monitoring = safeRecord(preferences.monitoring);
  return {
    sources: scan.data.sources.length,
    sessions: scan.data.sessions.length,
    events: scan.data.events.length,
    notificationKeys: scan.data.notificationKeys.length,
    aliases: Object.keys(safeRecord(experience.aliases)).length,
    readMarkers: Object.keys(safeRecord(experience.terminalRead)).length
      + Object.keys(safeRecord(experience.conversationRead)).length,
    manualEnds: Object.keys(safeRecord(safeRecord(monitoring).manualEnds)).length,
    notificationPreferences: Object.keys(safeRecord(experience.notifications)).length > 0,
    monitoring: Object.keys(monitoring).length > 0,
  };
}

export function buildLegacyMigrationPlan(input: LegacyMigrationPlanInput): LegacyMigrationPlan {
  const { scan, current } = input;
  const conflicts: LegacyMigrationConflict[] = [];
  const skipped: LegacyMigrationSkipped[] = [];
  const conflictSeen = new Set<string>();
  const add = (conflict: LegacyMigrationConflict) => addConflict(conflicts, conflictSeen, conflict);

  const sourcesConfigured = current.sourcesConfigured !== false;
  const currentSourceById = new Map(current.sources.map((source) => [source.id, source]));
  const nextSources = sourcesConfigured
    ? clone(current.sources)
    : defaultExternalSourcePresetSources();
  const previewSources: LegacyMigrationSourcePreview[] = [];
  let addedSources = 0;
  for (const legacySource of scan.data.sources) {
    const existing = currentSourceById.get(legacySource.id);
    if (!sourcesConfigured) {
      const presetIndex = nextSources.findIndex((source) => source.id === legacySource.id);
      if (presetIndex >= 0 && same(nextSources[presetIndex], legacySource)) {
        previewSources.push({ id: legacySource.id, name: legacySource.name, adapter: legacySource.adapter, enabled: legacySource.enabled, status: 'existing' });
        continue;
      }
      if (presetIndex >= 0) nextSources[presetIndex] = clone(legacySource);
      else nextSources.push(clone(legacySource));
      addedSources += 1;
      previewSources.push({ id: legacySource.id, name: legacySource.name, adapter: legacySource.adapter, enabled: legacySource.enabled, status: 'add' });
      continue;
    }
    if (!existing) {
      nextSources.push(clone(legacySource));
      addedSources += 1;
      previewSources.push({ id: legacySource.id, name: legacySource.name, adapter: legacySource.adapter, enabled: legacySource.enabled, status: 'add' });
    } else if (same(existing, legacySource)) {
      previewSources.push({ id: legacySource.id, name: legacySource.name, adapter: legacySource.adapter, enabled: legacySource.enabled, status: 'existing' });
    } else {
      previewSources.push({ id: legacySource.id, name: legacySource.name, adapter: legacySource.adapter, enabled: legacySource.enabled, status: 'conflict' });
      add({ kind: 'source', code: 'existing-config', sourceId: legacySource.id });
    }
  }

  const experienceMerge = mergeExperience({
    current: current.experience,
    currentPreferences: current.preferences,
    legacy: scan.data.preferences,
  });
  for (const conflict of experienceMerge.conflicts) add(conflict);
  for (const item of experienceMerge.skipped) skipped.push(item);

  const monitoringMerge = mergeMonitoring({
    current: current.monitoring,
    currentPreferences: current.preferences,
    legacy: scan.data.preferences,
  });
  for (const conflict of monitoringMerge.conflicts) add(conflict);
  for (const item of monitoringMerge.skipped) skipped.push(item);

  const sessionMerge = mergeSessionsAndEvents({
    current: current.sessions,
    legacySessions: scan.data.sessions,
    legacyEvents: scan.data.events,
    sources: nextSources,
  });
  for (const conflict of sessionMerge.conflicts) add(conflict);
  for (const item of sessionMerge.skipped) skipped.push(item);

  const nextKeys = [...current.notificationKeys];
  const keySet = new Set(nextKeys);
  let mergedNotificationKeys = 0;
  for (const key of scan.data.notificationKeys) {
    if (keySet.has(key)) continue;
    keySet.add(key);
    nextKeys.push(key);
    mergedNotificationKeys += 1;
  }
  if (!current.notificationLedgerAvailable) {
    add({ kind: 'notification', code: 'ledger-unavailable' });
  }

  if (input.petAsset.status === 'invalid') skipped.push({ code: 'pet_asset_invalid' });
  if (input.petAsset.status === 'unsafe') skipped.push({ code: 'pet_asset_unsafe' });
  if (input.petAsset.status === 'missing') skipped.push({ code: 'pet_asset_missing' });

  const nextPreferences = clone(current.preferences);
  if (experienceMerge.changed) nextPreferences.experience = experienceMerge.next;
  if (monitoringMerge.changed) nextPreferences.monitoring = monitoringMerge.next;
  const preferencesChanged = !same(nextPreferences, current.preferences);
  const sourcesChanged = !same(nextSources, current.sources);
  const changed = preferencesChanged
    || sourcesChanged
    || experienceMerge.changed
    || monitoringMerge.changed
    || sessionMerge.changed
    || mergedNotificationKeys > 0;

  const preview: LegacyMigrationPreviewData = {
    importable: legacyMigrationImportable(scan),
    sources: previewSources,
    conflicts,
    skipped,
    diagnostics: scan.diagnostics,
    petAsset: input.petAsset,
    devicePreferences: sanitizeNativeDevicePreferences(scan.data.preferences),
  };

  return {
    nextPreferences,
    nextSources,
    nextMonitoring: monitoringMerge.next,
    nextExperience: experienceMerge.next,
    nextSessions: sessionMerge.next,
    nextNotificationKeys: nextKeys,
    preview,
    result: {
      addedSources,
      addedSessions: sessionMerge.addedSessions,
      addedEvents: sessionMerge.addedEvents,
      mergedAliases: experienceMerge.mergedAliases,
      mergedReadMarkers: experienceMerge.mergedReadMarkers,
      mergedManualEnds: monitoringMerge.mergedManualEnds,
      mergedNotificationKeys,
    },
    changed,
    canApply: scan.diagnostics.length === 0
      && current.notificationLedgerAvailable
      && current.configurationIssues.length === 0,
  };
}
