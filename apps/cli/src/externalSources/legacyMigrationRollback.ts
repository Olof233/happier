import type { CoreMigrationSnapshot } from './eventStore';
import type { ExperienceSettings } from './experience';
import type { LegacyMigrationConflict } from './legacyMigrationPlan';
import type { MonitoringSettings } from './monitoringTypes';
import type { SourceConfig } from './types';

export interface LegacyMigrationStateSnapshot {
  preferences: Record<string, unknown>;
  sources: SourceConfig[];
  monitoring: MonitoringSettings;
  experience: ExperienceSettings;
  sessions: CoreMigrationSnapshot;
  notificationKeys: string[];
}

export interface LegacyMigrationDeviceSnapshot {
  petsCompanionWidthPx?: number;
  petsCompanionSizeScale: number;
  desktopPetOverlayCapsuleOpacity: number;
  petsAnimationSpeeds: Record<string, number>;
  themePreference: 'light' | 'dark' | 'adaptive';
  desktopPetOverlayAnchor: 'bottomRight' | 'bottomLeft' | 'topRight' | 'topLeft';
  desktopPetOverlayOffset: { x: number; y: number };
  petsSelectedPetOverride:
    | { kind: 'inherit' }
    | { kind: 'detectedCodexHome'; sourceKey: string }
    | { kind: 'happierManagedLocal'; sourceKey: string };
}

export interface LegacyMigrationDeviceRollbackPlan {
  localSettingsPatch: Partial<LegacyMigrationDeviceSnapshot>;
  removePetSourceMetadata: boolean;
}

export interface LegacyMigrationRollbackPlan {
  conflicts: LegacyMigrationConflict[];
  nextPreferences: Record<string, unknown>;
  nextSources: SourceConfig[];
  /** Restores the clean-install virtual presets by removing a sources file created only by the import. */
  removeSourcesConfiguration: boolean;
  nextMonitoring: MonitoringSettings;
  nextExperience: ExperienceSettings;
  nextSessions: CoreMigrationSnapshot;
  removeNotificationKeys: string[];
  removedSessionIds: string[];
  removedSourceIds: string[];
  deviceRollback?: LegacyMigrationDeviceRollbackPlan;
  changed: boolean;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

function addConflict(list: LegacyMigrationConflict[], seen: Set<string>, conflict: LegacyMigrationConflict): void {
  const key = `${conflict.kind}\0${conflict.code}\0${conflict.sourceId ?? ''}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (list.length < 1000) list.push(conflict);
}

function sameDeviceValue(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' && typeof right === 'number') return Math.abs(left - right) < 1e-9;
  return same(left, right);
}

function sameAnimationSpeeds(left: Record<string, number>, right: Record<string, number>): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameDeviceValue(left[key] ?? 1, right[key] ?? 1)) return false;
  }
  return true;
}

function deviceFieldEqual(field: keyof LegacyMigrationDeviceSnapshot, left: unknown, right: unknown): boolean {
  if (field === 'petsAnimationSpeeds') {
    return sameAnimationSpeeds(
      (left ?? {}) as Record<string, number>,
      (right ?? {}) as Record<string, number>,
    );
  }
  return sameDeviceValue(left, right);
}

export function planLegacyMigrationRollback(input: Readonly<{
  previous: LegacyMigrationStateSnapshot & {
    notificationJournalExisted: boolean;
    sourcesConfigured?: boolean;
  };
  applied: LegacyMigrationStateSnapshot;
  addedNotificationKeys: readonly string[];
  current: LegacyMigrationStateSnapshot & {
    notificationLedgerAvailable: boolean;
  };
  device?: Readonly<{
    previous?: LegacyMigrationDeviceSnapshot;
    applied?: LegacyMigrationDeviceSnapshot;
    petExistedBefore: boolean;
    petSourceMetadataExistedBefore: boolean;
    importedPetSourceKey?: string;
  }>;
  currentDeviceSnapshot?: LegacyMigrationDeviceSnapshot;
}>): LegacyMigrationRollbackPlan {
  const conflicts: LegacyMigrationConflict[] = [];
  const seen = new Set<string>();
  const add = (conflict: LegacyMigrationConflict) => addConflict(conflicts, seen, conflict);
  const { previous, applied, current } = input;
  if (!current.notificationLedgerAvailable) {
    add({ kind: 'notification', code: 'ledger-unavailable' });
  }

  // Experience three-way rollback: only undo keys/fields introduced by the import and still unchanged.
  const nextExperience = clone(current.experience);
  const experienceChangedKeys = {
    aliases: new Set<string>(),
    terminalRead: new Set<string>(),
    conversationRead: new Set<string>(),
  };
  const compareMap = <T>(
    kind: 'aliases' | 'terminalRead' | 'conversationRead',
    conflictCode: string,
  ) => {
    const prevMap = (previous.experience[kind] ?? {}) as Record<string, T>;
    const appliedMap = (applied.experience[kind] ?? {}) as Record<string, T>;
    const currentMap = (nextExperience[kind] ?? {}) as Record<string, T>;
    const keys = new Set([...Object.keys(prevMap), ...Object.keys(appliedMap)]);
    for (const key of keys) {
      if (same(prevMap[key], appliedMap[key])) continue;
      const hasCurrent = Object.hasOwn(currentMap, key);
      const currentValue = currentMap[key];
      if (same(currentValue, appliedMap[key])) {
        if (Object.hasOwn(prevMap, key)) currentMap[key] = clone(prevMap[key]);
        else delete currentMap[key];
        experienceChangedKeys[kind].add(key);
      } else if (same(currentValue, prevMap[key]) && hasCurrent === Object.hasOwn(prevMap, key)) {
        // Already restored or never changed from pre-import value.
      } else {
        add({ kind: 'preference', code: conflictCode });
      }
    }
    if (kind === 'aliases') nextExperience.aliases = currentMap as Record<string, string>;
    else if (kind === 'terminalRead') nextExperience.terminalRead = currentMap as ExperienceSettings['terminalRead'];
    else if (previous.experience.conversationRead === undefined && Object.keys(currentMap).length === 0) {
      delete nextExperience.conversationRead;
    } else {
      nextExperience.conversationRead = currentMap as NonNullable<ExperienceSettings['conversationRead']>;
    }
  };
  compareMap('aliases', 'modified-alias');
  compareMap('terminalRead', 'modified-read-marker');
  compareMap('conversationRead', 'modified-read-marker');
  if (!same(previous.experience.notifications, applied.experience.notifications)) {
    if (same(current.experience.notifications, applied.experience.notifications)) {
      nextExperience.notifications = clone(previous.experience.notifications);
    } else if (!same(current.experience.notifications, previous.experience.notifications)) {
      add({ kind: 'preference', code: 'modified-notification-preferences' });
    }
  }
  if (previous.experience.baselineEstablished !== applied.experience.baselineEstablished) {
    if (current.experience.baselineEstablished === applied.experience.baselineEstablished) {
      nextExperience.baselineEstablished = previous.experience.baselineEstablished;
    } else if (current.experience.baselineEstablished !== previous.experience.baselineEstablished) {
      add({ kind: 'preference', code: 'modified-experience-baseline' });
    }
  }

  // Monitoring three-way rollback.
  const nextMonitoring = clone(current.monitoring);
  if (previous.monitoring.staleAfterSeconds !== applied.monitoring.staleAfterSeconds) {
    if (current.monitoring.staleAfterSeconds === applied.monitoring.staleAfterSeconds) {
      nextMonitoring.staleAfterSeconds = previous.monitoring.staleAfterSeconds;
    } else if (current.monitoring.staleAfterSeconds !== previous.monitoring.staleAfterSeconds) {
      add({ kind: 'preference', code: 'modified-stale-threshold' });
    }
  }
  const rollbackRecordMap = <T>(
    prevMap: Record<string, T>,
    appliedMap: Record<string, T>,
    currentMap: Record<string, T>,
    conflictCode: string,
  ) => {
    const keys = new Set([...Object.keys(prevMap), ...Object.keys(appliedMap)]);
    for (const key of keys) {
      if (same(prevMap[key], appliedMap[key])) continue;
      const hasCurrent = Object.hasOwn(currentMap, key);
      const currentValue = currentMap[key];
      if (same(currentValue, appliedMap[key])) {
        if (Object.hasOwn(prevMap, key)) currentMap[key] = clone(prevMap[key]);
        else delete currentMap[key];
      } else if (same(currentValue, prevMap[key]) && hasCurrent === Object.hasOwn(prevMap, key)) {
        // Already restored or unchanged.
      } else {
        add({ kind: 'preference', code: conflictCode });
      }
    }
  };
  rollbackRecordMap(previous.monitoring.profiles, applied.monitoring.profiles, nextMonitoring.profiles, 'modified-source-profile');
  rollbackRecordMap(previous.monitoring.manualEnds, applied.monitoring.manualEnds, nextMonitoring.manualEnds, 'modified-manual-end');

  // Sources three-way rollback.
  const prevSources = new Map(previous.sources.map((source) => [source.id, source]));
  const appSources = new Map(applied.sources.map((source) => [source.id, source]));
  const currentSources = new Map(current.sources.map((source) => [source.id, source]));
  const removedSourceIds: string[] = [];
  const nextSources = clone(current.sources);
  const sourceIds = new Set([...prevSources.keys(), ...appSources.keys()]);
  for (const sourceId of sourceIds) {
    const prev = prevSources.get(sourceId);
    const app = appSources.get(sourceId);
    const cur = currentSources.get(sourceId);
    if (same(prev, app)) continue;
    if (same(cur, app)) {
      if (prev) {
        const index = nextSources.findIndex((source) => source.id === sourceId);
        if (index >= 0) nextSources[index] = clone(prev);
      } else {
        const index = nextSources.findIndex((source) => source.id === sourceId);
        if (index >= 0) nextSources.splice(index, 1);
        removedSourceIds.push(sourceId);
      }
    } else if (!same(cur, prev)) {
      add({ kind: 'source', code: 'modified-after-import', sourceId });
    }
  }

  // Sessions and pending events three-way rollback.
  const prevSessions = new Map(previous.sessions.sessions.map((session) => [session.id, session]));
  const appSessions = new Map(applied.sessions.sessions.map((session) => [session.id, session]));
  const currentSessions = new Map(current.sessions.sessions.map((session) => [session.id, session]));
  const removedSessionIds: string[] = [];
  const nextSessions: CoreMigrationSnapshot = clone(current.sessions);
  const sessionIds = new Set([...prevSessions.keys(), ...appSessions.keys()]);
  for (const sessionId of sessionIds) {
    const prev = prevSessions.get(sessionId);
    const app = appSessions.get(sessionId);
    const cur = currentSessions.get(sessionId);
    if (same(prev, app)) continue;
    if (same(cur, app)) {
      if (prev) {
        const index = nextSessions.sessions.findIndex((session) => session.id === sessionId);
        if (index >= 0) nextSessions.sessions[index] = clone(prev);
      } else {
        nextSessions.sessions = nextSessions.sessions.filter((session) => session.id !== sessionId);
        removedSessionIds.push(sessionId);
      }
    } else if (!same(cur, prev)) {
      add({ kind: 'session', code: 'modified-after-import' });
    }
  }
  const prevPending = new Map(previous.sessions.pending.map((event) => [event.eventId, event]));
  const appPending = new Map(applied.sessions.pending.map((event) => [event.eventId, event]));
  const currentPending = new Map(current.sessions.pending.map((event) => [event.eventId, event]));
  const pendingIds = new Set([...prevPending.keys(), ...appPending.keys()]);
  for (const eventId of pendingIds) {
    const prev = prevPending.get(eventId);
    const app = appPending.get(eventId);
    const cur = currentPending.get(eventId);
    if (same(prev, app)) continue;
    if (same(cur, app)) {
      nextSessions.pending = nextSessions.pending.filter((event) => event.eventId !== eventId);
    } else if (cur === undefined) {
      // Consumed or removed after import; preserve later resulting state.
    } else if (!same(cur, prev)) {
      add({ kind: 'session', code: 'pending-modified-after-import' });
    }
  }

  // Later read/manual-stop state on an imported session must not be discarded by rollback.
  for (const sessionId of removedSessionIds) {
    const laterTerminalRead = current.experience.terminalRead[sessionId];
    const appliedTerminalRead = applied.experience.terminalRead[sessionId];
    if (laterTerminalRead && !same(laterTerminalRead, appliedTerminalRead)) {
      add({ kind: 'session', code: 'referenced-by-later-read-state' });
    }
    const laterConversationRead = current.experience.conversationRead?.[sessionId];
    const appliedConversationRead = applied.experience.conversationRead?.[sessionId];
    if (laterConversationRead && !same(laterConversationRead, appliedConversationRead)) {
      add({ kind: 'session', code: 'referenced-by-later-read-state' });
    }
    const laterManualEnd = current.monitoring.manualEnds[sessionId];
    const appliedManualEnd = applied.monitoring.manualEnds[sessionId];
    if (laterManualEnd && !same(laterManualEnd, appliedManualEnd)) {
      add({ kind: 'session', code: 'referenced-by-later-manual-end' });
    }
  }

  // Removing an imported source referenced by later sessions/events is unsafe.
  for (const sourceId of removedSourceIds) {
    const laterSession = current.sessions.sessions.some((session) => (
      session.sourceId === sourceId && !appSessions.has(session.id)
    ));
    const laterPending = current.sessions.pending.some((event) => (
      event.sourceId === sourceId && !appPending.has(event.eventId)
    ));
    const laterAlias = Object.keys(current.experience.aliases).some((key) => (
      key.startsWith(`${sourceId}\0`) && !Object.hasOwn(applied.experience.aliases, key)
    ));
    if (laterSession || laterPending || laterAlias) {
      add({ kind: 'source', code: 'referenced-by-later-state', sourceId });
    }
  }

  // Remove notification transitions tied to sessions that rollback deletes.
  if (removedSessionIds.length > 0) {
    const removedSet = new Set(removedSessionIds);
    nextSessions.notificationTransitions = nextSessions.notificationTransitions.filter((transition) => (
      !removedSet.has(transition.id)
    ));
  }

  // Preferences reconstruction: only replace monitoring/experience keys touched by migration.
  const nextPreferences = clone(current.preferences);
  const prevHasMonitoring = Object.hasOwn(previous.preferences, 'monitoring');
  const appHasMonitoring = Object.hasOwn(applied.preferences, 'monitoring');
  const curHasMonitoring = Object.hasOwn(current.preferences, 'monitoring');
  const monitoringChanged = !same(nextMonitoring, current.monitoring);
  if (
    appHasMonitoring && !prevHasMonitoring
    && curHasMonitoring && same(current.preferences.monitoring, applied.preferences.monitoring)
    && same(nextMonitoring, previous.monitoring)
  ) {
    delete nextPreferences.monitoring;
  } else if (monitoringChanged) {
    nextPreferences.monitoring = nextMonitoring;
  }
  const prevHasExperience = Object.hasOwn(previous.preferences, 'experience');
  const appHasExperience = Object.hasOwn(applied.preferences, 'experience');
  const curHasExperience = Object.hasOwn(current.preferences, 'experience');
  const experienceChanged = !same(nextExperience, current.experience);
  if (
    appHasExperience && !prevHasExperience
    && curHasExperience && same(current.preferences.experience, applied.preferences.experience)
    && same(nextExperience, previous.experience)
  ) {
    delete nextPreferences.experience;
  } else if (experienceChanged) {
    nextPreferences.experience = nextExperience;
  }

  // Device/local settings three-way rollback.
  let deviceRollback: LegacyMigrationDeviceRollbackPlan | undefined;
  const deviceInfo = input.device;
  if (deviceInfo?.previous || deviceInfo?.applied) {
    if (!deviceInfo.previous || !deviceInfo.applied) {
      add({ kind: 'device', code: 'missing-device-state' });
    } else if (!input.currentDeviceSnapshot) {
      add({ kind: 'device', code: 'current-device-state-missing' });
    } else if (input.currentDeviceSnapshot) {
      const previousDevice = deviceInfo.previous;
      const appliedDevice = deviceInfo.applied;
      const currentDevice = input.currentDeviceSnapshot;
      const localSettingsPatch: Partial<LegacyMigrationDeviceSnapshot> = {};
      const fields: Array<readonly [keyof LegacyMigrationDeviceSnapshot, string]> = [
        ['petsCompanionWidthPx', 'modified-device-size'],
        ['petsCompanionSizeScale', 'modified-device-size'],
        ['desktopPetOverlayCapsuleOpacity', 'modified-device-opacity'],
        ['petsAnimationSpeeds', 'modified-device-animation-speeds'],
        ['themePreference', 'modified-device-theme'],
        ['petsSelectedPetOverride', 'modified-device-pet-selection'],
      ];
      for (const [field, conflictCode] of fields) {
        if (deviceFieldEqual(field, previousDevice[field], appliedDevice[field])) continue;
        if (deviceFieldEqual(field, currentDevice[field], appliedDevice[field])) {
          localSettingsPatch[field] = clone(previousDevice[field]) as never;
        } else if (!deviceFieldEqual(field, currentDevice[field], previousDevice[field])) {
          add({ kind: 'device', code: conflictCode });
        }
      }
      const positionTouched = !deviceFieldEqual(
        'desktopPetOverlayAnchor',
        previousDevice.desktopPetOverlayAnchor,
        appliedDevice.desktopPetOverlayAnchor,
      ) || !deviceFieldEqual(
        'desktopPetOverlayOffset',
        previousDevice.desktopPetOverlayOffset,
        appliedDevice.desktopPetOverlayOffset,
      );
      if (positionTouched) {
        const appliedMatches = deviceFieldEqual('desktopPetOverlayAnchor', currentDevice.desktopPetOverlayAnchor, appliedDevice.desktopPetOverlayAnchor)
          && deviceFieldEqual('desktopPetOverlayOffset', currentDevice.desktopPetOverlayOffset, appliedDevice.desktopPetOverlayOffset);
        const previousMatches = deviceFieldEqual('desktopPetOverlayAnchor', currentDevice.desktopPetOverlayAnchor, previousDevice.desktopPetOverlayAnchor)
          && deviceFieldEqual('desktopPetOverlayOffset', currentDevice.desktopPetOverlayOffset, previousDevice.desktopPetOverlayOffset);
        if (appliedMatches) {
          localSettingsPatch.desktopPetOverlayAnchor = previousDevice.desktopPetOverlayAnchor;
          localSettingsPatch.desktopPetOverlayOffset = clone(previousDevice.desktopPetOverlayOffset);
        } else if (!previousMatches) {
          add({ kind: 'device', code: 'modified-device-overlay-position' });
        }
      }
      const removePetSourceMetadata = Boolean(
        deviceInfo.importedPetSourceKey
        && !deviceInfo.petExistedBefore
        && !deviceInfo.petSourceMetadataExistedBefore,
      );
      deviceRollback = {
        localSettingsPatch,
        removePetSourceMetadata,
      };
    }
  }

  const removeNotificationKeys = input.addedNotificationKeys.filter((key) => (
    current.notificationKeys.includes(key)
  ));
  const removeSourcesConfiguration = previous.sourcesConfigured === false
    && same(nextSources, previous.sources);
  const changed = !same(nextPreferences, current.preferences)
    || !same(nextSources, current.sources)
    || removeSourcesConfiguration
    || !same(nextMonitoring, current.monitoring)
    || !same(nextExperience, current.experience)
    || !same(nextSessions, current.sessions)
    || removeNotificationKeys.length > 0
    || (deviceRollback ? Object.keys(deviceRollback.localSettingsPatch).length > 0 || deviceRollback.removePetSourceMetadata : false);

  return {
    conflicts,
    nextPreferences,
    nextSources,
    removeSourcesConfiguration,
    nextMonitoring,
    nextExperience,
    nextSessions,
    removeNotificationKeys,
    removedSessionIds,
    removedSourceIds,
    ...(deviceRollback ? { deviceRollback } : {}),
    changed,
  };
}
