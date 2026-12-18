import { z } from 'zod';
import { lazySchema } from './lazySchema.js';
import { ImportedLocalPetPackageV1Schema } from './pets/daemonRpc.js';

export const EXTERNAL_SOURCES_RPC_METHODS = Object.freeze({
  GET_SNAPSHOT: 'externalSources.getSnapshot',
  OPEN_SESSION: 'externalSources.openSession',
  MARK_READ: 'externalSources.markRead',
  MANUAL_END: 'externalSources.manualEnd',
  CLEAR_MANUAL_END: 'externalSources.clearManualEnd',
  GET_DIAGNOSTICS: 'externalSources.getDiagnostics',
  EXPORT_DIAGNOSTICS: 'externalSources.exportDiagnostics',
  LIST_BACKUPS: 'externalSources.listBackups',
  RESTORE_BACKUP: 'externalSources.restoreBackup',
  SAVE_NOTIFICATIONS: 'externalSources.saveNotifications',
  TAKE_NOTICES: 'externalSources.takeNotices',
  SAVE_SOURCES: 'externalSources.saveSources',
  SAVE_SOURCE_INBOX: 'externalSources.saveSourceInbox',
  SAVE_STALE_AFTER: 'externalSources.saveStaleAfter',
  SAVE_SOURCE_PROFILE: 'externalSources.saveSourceProfile',
  SET_ALIAS: 'externalSources.setAlias',
  CHECK_SOURCE: 'externalSources.checkSource',
  SET_LAUNCH_APP: 'externalSources.setLaunchApp',
  VERIFY_LAUNCH_APP: 'externalSources.verifyLaunchApp',
  PREPARE_SESSION_JUMP: 'externalSources.prepareSessionJump',
  CONFIRM_SESSION_JUMP: 'externalSources.confirmSessionJump',
  EXPORT_SOURCE_CONFIG: 'externalSources.exportSourceConfig',
  PREVIEW_LEGACY_MIGRATION: 'externalSources.previewLegacyMigration',
  APPLY_LEGACY_MIGRATION: 'externalSources.applyLegacyMigration',
  GET_LEGACY_MIGRATION_STATE: 'externalSources.getLegacyMigrationState',
  ROLLBACK_LEGACY_MIGRATION: 'externalSources.rollbackLegacyMigration',
  MIGRATE_LEGACY_HOOK_CONFIG: 'externalSources.migrateLegacyHookConfig',
});

export const ExternalSourcePresentationKindV1Schema = lazySchema(() => z.enum([
  'started',
  'waiting',
  'resumed',
  'completed',
  'failed',
  'cancelled',
  'unconfirmed',
  'tracking-ended',
]));
export type ExternalSourcePresentationKindV1 = z.infer<typeof ExternalSourcePresentationKindV1Schema>;

export const ExternalSourceConfigV1Schema = lazySchema(() => z
  .object({
    id: z.string().min(1).max(1024),
    name: z.string().min(1).max(200),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    adapter: z.string().min(1).max(200),
    enabled: z.boolean(),
  })
  .strict());
export type ExternalSourceConfigV1 = z.infer<typeof ExternalSourceConfigV1Schema>;

export const ExternalSourceSessionV1Schema = lazySchema(() => z
  .object({
    id: z.string().min(1).max(1024),
    sourceId: z.string().min(1).max(1024),
    sourceName: z.string().min(1).max(200),
    sourceColor: z.string().regex(/^#[0-9a-f]{6}$/i),
    sourceAdapter: z.string().min(1).max(200),
    sessionId: z.string().min(1).max(1024),
    runId: z.string().min(1).max(1024),
    sequence: z.number().int().positive(),
    kind: z.enum(['started', 'waiting', 'resumed', 'completed', 'failed', 'cancelled']),
    presentation: ExternalSourcePresentationKindV1Schema,
    presentationReason: z.enum(['manual', 'unavailable', 'clock-skew', 'stale']).optional(),
    updatedAtMs: z.number().finite().nonnegative(),
    title: z.string().min(1).max(200),
    unread: z.boolean(),
    waiting: z.boolean(),
  })
  .strict());
export type ExternalSourceSessionV1 = z.infer<typeof ExternalSourceSessionV1Schema>;

export const ExternalSourceNoticeKindV1Schema = lazySchema(() => z.enum([
  'completed',
  'failed',
  'cancelled',
  'waiting',
  'unconfirmed',
]));
export type ExternalSourceNoticeKindV1 = z.infer<typeof ExternalSourceNoticeKindV1Schema>;

export const ExternalSourceNoticeV1Schema = lazySchema(() => z
  .object({
    key: z.string().min(1).max(4096),
    sourceId: z.string().min(1).max(1024),
    sourceAdapter: z.string().min(1).max(200),
    sessionId: z.string().min(1).max(1024),
    sessionKey: z.string().min(1).max(2048),
    runId: z.string().min(1).max(1024),
    kind: ExternalSourceNoticeKindV1Schema,
    sequence: z.number().int().positive(),
    sourceName: z.string().min(1).max(500),
    title: z.string().min(1).max(500).optional(),
    localChatSessionId: z.string().min(1).max(200).optional(),
    /** Local chat run round that produced this reminder, used to bind read acknowledgement. */
    localChatRunSequence: z.number().int().positive().optional(),
  })
  .strict());
export type ExternalSourceNoticeV1 = z.infer<typeof ExternalSourceNoticeV1Schema>;

export const ExternalSourcesTakeNoticesRequestV1Schema = lazySchema(() => z.object({}).strict());
export type ExternalSourcesTakeNoticesRequestV1 = z.infer<typeof ExternalSourcesTakeNoticesRequestV1Schema>;

export const ExternalSourcesTakeNoticesResponseV1Schema = lazySchema(() => z.union([
  z
    .object({
      ok: z.literal(true),
      v: z.literal(1),
      notices: z.array(ExternalSourceNoticeV1Schema).max(1000),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      errorCode: z.enum(['invalid_request', 'internal_error']),
      error: z.string().min(1),
    })
    .strict(),
]));
export type ExternalSourcesTakeNoticesResponseV1 = z.infer<typeof ExternalSourcesTakeNoticesResponseV1Schema>;

export const ExternalSourceProfileV1Schema = lazySchema(() => z.object({
  entrypoint: z.enum(['desktop', 'cli']),
  cliPath: z.string().min(1).max(4096).optional(),
}).strict());
export type ExternalSourceProfileV1 = z.infer<typeof ExternalSourceProfileV1Schema>;

export const ExternalSourceAuthReportV1Schema = lazySchema(() => z.object({
  adapter: z.string().min(1).max(200),
  entrypoint: z.enum(['desktop', 'cli']),
  cliPath: z.string().max(4096).optional(),
  state: z.enum(['unchecked', 'credentials-present', 'unauthenticated', 'unsupported', 'error']),
  checkedAt: z.number().finite().optional(),
  code: z.enum(['missing-binary', 'invalid-binary', 'timeout', 'unrecognized-output', 'spawn-error']).optional(),
}).strict());
export type ExternalSourceAuthReportV1 = z.infer<typeof ExternalSourceAuthReportV1Schema>;

export const ExternalSourceTransportHealthV1Schema = lazySchema(() => z.object({
  state: z.enum(['disabled', 'unavailable', 'unseen', 'recent', 'quiet']),
  lastEventAt: z.number().finite().optional(),
}).strict());
export type ExternalSourceTransportHealthV1 = z.infer<typeof ExternalSourceTransportHealthV1Schema>;

export const ExternalSourceHealthV1Schema = lazySchema(() => z.object({
  transport: ExternalSourceTransportHealthV1Schema,
  auth: ExternalSourceAuthReportV1Schema,
  launch: z.object({ level: z.enum(['unsupported', 'application']) }).strict(),
}).strict());
export type ExternalSourceHealthV1 = z.infer<typeof ExternalSourceHealthV1Schema>;

export const ExternalSourcesSettingsSnapshotV1Schema = lazySchema(() => z.object({
  staleAfterSeconds: z.number().int().min(30).max(86400),
  inboxes: z.record(z.string(), z.string()),
  profiles: z.record(z.string(), ExternalSourceProfileV1Schema),
  launches: z.record(z.string(), z.object({
    appPath: z.string().min(1).max(4096),
    verified: z.boolean(),
    verifiedSessionIds: z.array(z.string().min(1).max(1024)).max(1000),
  }).strict()),
}).strict());
export type ExternalSourcesSettingsSnapshotV1 = z.infer<typeof ExternalSourcesSettingsSnapshotV1Schema>;

export const ExternalSourcesSnapshotRequestV1Schema = lazySchema(() => z.object({}).strict());
export type ExternalSourcesSnapshotRequestV1 = z.infer<typeof ExternalSourcesSnapshotRequestV1Schema>;

export const ExternalSourcesSnapshotResponseV1Schema = lazySchema(() => z.union([
  z
    .object({
      ok: z.literal(true),
      v: z.literal(1),
      generatedAtMs: z.number().finite().nonnegative(),
      sources: z.array(ExternalSourceConfigV1Schema).max(1000),
      sessions: z.array(ExternalSourceSessionV1Schema).max(1000),
      notifications: z.object({
        enabled: z.boolean(),
        attention: z.boolean(),
        terminal: z.boolean(),
        showTitles: z.boolean(),
      }).strict(),
      configurationIssues: z.array(z.object({
        file: z.enum(['preferences', 'sources']),
        code: z.enum(['invalid', 'future-version', 'io']),
        backups: z.array(z.string()),
      }).strict()).max(10),
      settings: ExternalSourcesSettingsSnapshotV1Schema.optional(),
      aliases: z.record(z.string(), z.string()).optional(),
      sourceHealth: z.record(z.string(), ExternalSourceHealthV1Schema).optional(),
      stoppedSessions: z.array(ExternalSourceSessionV1Schema).max(1000).optional(),
      /** Additive full non-archived history for management UI; capsules remain in sessions/stoppedSessions. */
      historySessions: z.array(ExternalSourceSessionV1Schema).max(1000).optional(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      errorCode: z.enum(['invalid_request', 'rate_limited', 'not_found', 'internal_error']),
      error: z.string().min(1),
    })
    .passthrough(),
]));
export type ExternalSourcesSnapshotResponseV1 = z.infer<typeof ExternalSourcesSnapshotResponseV1Schema>;

export const ExternalSourceSessionActionRequestV1Schema = lazySchema(() => z
  .object({
    sourceId: z.string().min(1).max(1024),
    sessionId: z.string().min(1).max(1024),
    runId: z.string().min(1).max(1024).optional(),
  })
  .strict());
export type ExternalSourceSessionActionRequestV1 = z.infer<typeof ExternalSourceSessionActionRequestV1Schema>;

export const ExternalSourceSessionActionResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourceSessionActionResponseV1 = z.infer<typeof ExternalSourceSessionActionResponseV1Schema>;

export const ExternalSourceSessionOpenResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true), opened: z.enum(['session', 'application']) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'launch_failed', 'unsupported', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourceSessionOpenResponseV1 = z.infer<typeof ExternalSourceSessionOpenResponseV1Schema>;

export const ExternalSourcesDiagnosticsResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    report: z.object({
      schemaVersion: z.literal(1),
      generatedAt: z.string(),
      version: z.string(),
      platform: z.string(),
      arch: z.string(),
      sources: z.array(z.record(z.string(), z.unknown())).max(1000),
      sessions: z.array(z.record(z.string(), z.unknown())).max(1000),
      counts: z.record(z.string(), z.number().int().nonnegative()),
      errors: z.array(z.string()).max(100),
    }).strict(),
    /** One-time token bound to this exact previewed report for an explicit local save. */
    exportToken: z.string().min(1).max(200).optional(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesDiagnosticsResponseV1 = z.infer<typeof ExternalSourcesDiagnosticsResponseV1Schema>;

export const ExternalSourcesExportDiagnosticsRequestV1Schema = lazySchema(() => z.object({
  token: z.string().min(1).max(200),
  directory: z.string().min(1).max(4096),
}).strict());
export type ExternalSourcesExportDiagnosticsRequestV1 = z.infer<typeof ExternalSourcesExportDiagnosticsRequestV1Schema>;

export const ExternalSourcesExportDiagnosticsResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    fileName: z.string().min(1).max(255),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'output_unavailable', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesExportDiagnosticsResponseV1 = z.infer<typeof ExternalSourcesExportDiagnosticsResponseV1Schema>;

export const ExternalConfigurationBackupV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(500),
  createdAt: z.string().min(1).max(100),
}).strict());
export type ExternalConfigurationBackupV1 = z.infer<typeof ExternalConfigurationBackupV1Schema>;

export const ExternalSourcesBackupsResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    preferences: z.array(ExternalConfigurationBackupV1Schema).max(1000),
    sources: z.array(ExternalConfigurationBackupV1Schema).max(1000),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesBackupsResponseV1 = z.infer<typeof ExternalSourcesBackupsResponseV1Schema>;

export const ExternalSourcesRestoreBackupRequestV1Schema = lazySchema(() => z.object({
  file: z.enum(['preferences', 'sources']),
  id: z.string().min(1).max(1000),
}).strict());
export type ExternalSourcesRestoreBackupRequestV1 = z.infer<typeof ExternalSourcesRestoreBackupRequestV1Schema>;

export const ExternalSourcesSaveNotificationsRequestV1Schema = lazySchema(() => z.object({
  notifications: z.object({
    enabled: z.boolean(),
    attention: z.boolean(),
    terminal: z.boolean(),
    showTitles: z.boolean(),
  }).strict(),
}).strict());
export type ExternalSourcesSaveNotificationsRequestV1 = z.infer<typeof ExternalSourcesSaveNotificationsRequestV1Schema>;

export const ExternalSourcesConfigMutationResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'unsupported', 'launch_failed', 'stale_target', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesConfigMutationResponseV1 = z.infer<typeof ExternalSourcesConfigMutationResponseV1Schema>;

export const ExternalSourcesCheckSourceResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    report: z.object({
      sourceId: z.string().min(1).max(1024),
      adapter: z.string().min(1).max(200),
      transport: ExternalSourceTransportHealthV1Schema,
      auth: ExternalSourceAuthReportV1Schema,
      launch: z.object({ level: z.enum(['unsupported', 'application']) }).strict(),
    }).strict(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesCheckSourceResponseV1 = z.infer<typeof ExternalSourcesCheckSourceResponseV1Schema>;

export const ExternalSourceSessionJumpPrepareResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true), token: z.string().min(1).max(200) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'unsupported', 'launch_failed', 'stale_target', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourceSessionJumpPrepareResponseV1 = z.infer<typeof ExternalSourceSessionJumpPrepareResponseV1Schema>;

export const ExternalSourceAccessExportVariantV1Schema = lazySchema(() => z.enum([
  'codex-hooks',
  'claude-code-hooks',
  'claude-cowork-plugin',
  'opencode-v1',
  'opencode-v2',
]));
export type ExternalSourceAccessExportVariantV1 = z.infer<typeof ExternalSourceAccessExportVariantV1Schema>;

export const ExternalSourceAccessExportArtifactV1Schema = lazySchema(() => z.object({
  variant: ExternalSourceAccessExportVariantV1Schema,
  fileName: z.string().min(1).max(255),
  mediaType: z.enum(['application/json', 'application/zip']),
  encoding: z.enum(['utf8', 'base64']),
  content: z.string().max(2_000_000),
  preview: z.string().max(200_000),
  bridgePath: z.string().min(1).max(4096),
  root: z.string().min(1).max(4096),
}).strict());
export type ExternalSourceAccessExportArtifactV1 = z.infer<typeof ExternalSourceAccessExportArtifactV1Schema>;

export const ExternalSourcesExportSourceConfigResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    artifact: ExternalSourceAccessExportArtifactV1Schema,
    saved: z.boolean(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum([
      'invalid_request',
      'not_found',
      'unsupported',
      'bridge_unavailable',
      'inbox_unavailable',
      'output_unavailable',
      'internal_error',
    ]),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesExportSourceConfigResponseV1 = z.infer<typeof ExternalSourcesExportSourceConfigResponseV1Schema>;


export const ExternalSourcesLegacyMigrationFileV1Schema = lazySchema(() => z.enum([
  'preferences',
  'sources',
  'sessions',
  'notifications',
  'inbox',
]));

export const ExternalSourcesLegacyMigrationDiagnosticV1Schema = lazySchema(() => z.object({
  file: ExternalSourcesLegacyMigrationFileV1Schema,
  code: z.enum(['invalid', 'future-version', 'unsafe', 'io']),
}).strict());

export const ExternalSourcesLegacyMigrationConflictV1Schema = lazySchema(() => z.object({
  kind: z.enum(['source', 'preference', 'session', 'notification', 'device', 'asset', 'transaction']),
  code: z.string().min(1).max(120),
  sourceId: z.string().min(1).max(1024).optional(),
}).strict());

export const ExternalSourcesLegacyMigrationSkippedV1Schema = lazySchema(() => z.object({
  code: z.string().min(1).max(120),
  file: ExternalSourcesLegacyMigrationFileV1Schema.optional(),
}).strict());

export const ExternalSourcesLegacyMigrationSourcePreviewV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(1024),
  name: z.string().min(1).max(200),
  adapter: z.string().min(1).max(200),
  enabled: z.boolean(),
  status: z.enum(['add', 'existing', 'conflict']),
}).strict());

export const ExternalSourcesLegacyMigrationDevicePreferencesV1Schema = lazySchema(() => z.object({
  width: z.number().finite().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  capsuleOpacity: z.number().finite().optional(),
  theme: z.enum(['system', 'light', 'dark']).optional(),
  animationSpeeds: z.record(z.string(), z.number().finite()).optional(),
}).strict());

export type ExternalSourcesLegacyMigrationDevicePreferencesV1 = z.infer<typeof ExternalSourcesLegacyMigrationDevicePreferencesV1Schema>;

export const ExternalSourcesLegacyMigrationPetAssetPreviewV1Schema = lazySchema(() => z.object({
  status: z.enum(['available', 'not-configured', 'missing', 'invalid', 'unsafe']),
  displayName: z.string().min(1).max(200).optional(),
  petId: z.string().min(1).max(200).optional(),
  sourceKey: z.string().min(1).max(1024).optional(),
}).strict());

export const ExternalSourcesLegacyMigrationStateV1Schema = lazySchema(() => z.object({
  status: z.enum(['none', 'applying', 'applied', 'rolled-back', 'failed-rolled-back', 'recovered']),
  canRollback: z.boolean(),
  appliedAtMs: z.number().finite().nonnegative().optional(),
  rolledBackAtMs: z.number().finite().nonnegative().optional(),
}));

export type ExternalSourcesLegacyMigrationStateV1 = z.infer<typeof ExternalSourcesLegacyMigrationStateV1Schema>;

export const ExternalSourcesLegacyMigrationPreviewV1Schema = lazySchema(() => z.object({
  ok: z.literal(true),
  v: z.literal(1),
  importable: z.object({
    sources: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    events: z.number().int().nonnegative(),
    notificationKeys: z.number().int().nonnegative(),
    aliases: z.number().int().nonnegative(),
    readMarkers: z.number().int().nonnegative(),
    manualEnds: z.number().int().nonnegative(),
    notificationPreferences: z.boolean(),
    monitoring: z.boolean(),
  }).strict(),
  sources: z.array(ExternalSourcesLegacyMigrationSourcePreviewV1Schema).max(1000),
  conflicts: z.array(ExternalSourcesLegacyMigrationConflictV1Schema).max(1000),
  skipped: z.array(ExternalSourcesLegacyMigrationSkippedV1Schema).max(1000),
  diagnostics: z.array(ExternalSourcesLegacyMigrationDiagnosticV1Schema).max(100),
  petAsset: ExternalSourcesLegacyMigrationPetAssetPreviewV1Schema,
  devicePreferences: ExternalSourcesLegacyMigrationDevicePreferencesV1Schema,
  state: ExternalSourcesLegacyMigrationStateV1Schema,
  canApply: z.boolean(),
}).strict());

export const ExternalSourcesLegacyMigrationDeviceSnapshotV1Schema = lazySchema(() => z.object({
  petsCompanionWidthPx: z.number().finite().optional(),
  petsCompanionSizeScale: z.number().finite(),
  desktopPetOverlayCapsuleOpacity: z.number().finite(),
  petsAnimationSpeeds: z.record(z.string(), z.number().finite()),
  themePreference: z.enum(['light', 'dark', 'adaptive']),
  desktopPetOverlayAnchor: z.enum(['bottomRight', 'bottomLeft', 'topRight', 'topLeft']),
  desktopPetOverlayOffset: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
  petsSelectedPetOverride: z.union([
    z.object({ kind: z.literal('inherit') }).strict(),
    z.object({ kind: z.literal('builtIn'), petId: z.string().min(1).max(200) }).strict(),
    z.object({ kind: z.literal('detectedCodexHome'), sourceKey: z.string().min(1).max(1024) }).strict(),
    z.object({ kind: z.literal('happierManagedLocal'), sourceKey: z.string().min(1).max(1024) }).strict(),
  ]),
}).strict());

export const ExternalSourcesLegacyMigrationRequestV1Schema = lazySchema(() => z.object({
  sourceRoot: z.string().min(1).max(4096),
}).strict());

export const ExternalSourcesLegacyMigrationApplyRequestV1Schema = lazySchema(() => z.object({
  sourceRoot: z.string().min(1).max(4096),
  deviceSnapshot: ExternalSourcesLegacyMigrationDeviceSnapshotV1Schema.optional(),
  deviceAppliedSnapshot: ExternalSourcesLegacyMigrationDeviceSnapshotV1Schema.optional(),
  petSourceMetadataExistedBefore: z.boolean().optional(),
}).strict());

export const ExternalSourcesLegacyMigrationDeviceRollbackV1Schema = lazySchema(() => z.object({
  localSettingsPatch: z.object({
    petsCompanionWidthPx: z.number().finite().optional(),
    petsCompanionSizeScale: z.number().finite().optional(),
    desktopPetOverlayCapsuleOpacity: z.number().finite().optional(),
    petsAnimationSpeeds: z.record(z.string(), z.number().finite()).optional(),
    themePreference: z.enum(['light', 'dark', 'adaptive']).optional(),
    desktopPetOverlayAnchor: z.enum(['bottomRight', 'bottomLeft', 'topRight', 'topLeft']).optional(),
    desktopPetOverlayOffset: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
    petsSelectedPetOverride: z.union([
      z.object({ kind: z.literal('inherit') }).strict(),
      z.object({ kind: z.literal('builtIn'), petId: z.string().min(1).max(200) }).strict(),
      z.object({ kind: z.literal('detectedCodexHome'), sourceKey: z.string().min(1).max(1024) }).strict(),
      z.object({ kind: z.literal('happierManagedLocal'), sourceKey: z.string().min(1).max(1024) }).strict(),
    ]).optional(),
  }).strict(),
  removePetSourceMetadata: z.boolean(),
}).strict());

export const ExternalSourcesLegacyMigrationRollbackRequestV1Schema = lazySchema(() => z.object({
  currentDeviceSnapshot: ExternalSourcesLegacyMigrationDeviceSnapshotV1Schema.optional(),
}).strict());

export const ExternalSourcesLegacyMigrationErrorResponseV1Schema = lazySchema(() => z.object({
  ok: z.literal(false),
  errorCode: z.enum([
    'invalid_request',
    'unsafe_source',
    'not_found',
    'invalid_legacy_data',
    'future_version',
    'configuration_issue',
    'apply_failed',
    'nothing_to_rollback',
    'rollback_conflict',
    'internal_error',
  ]),
  error: z.string().min(1),
  diagnostics: z.array(ExternalSourcesLegacyMigrationDiagnosticV1Schema).max(100).optional(),
  conflicts: z.array(ExternalSourcesLegacyMigrationConflictV1Schema).max(1000).optional(),
}).strict());

export const ExternalSourcesLegacyMigrationPreviewResponseV1Schema = lazySchema(() => z.union([
  ExternalSourcesLegacyMigrationPreviewV1Schema,
  ExternalSourcesLegacyMigrationErrorResponseV1Schema,
]));
export type ExternalSourcesLegacyMigrationPreviewResponseV1 = z.infer<typeof ExternalSourcesLegacyMigrationPreviewResponseV1Schema>;

export const ExternalSourcesLegacyMigrationApplyResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    v: z.literal(1),
    changed: z.boolean(),
    result: z.object({
      addedSources: z.number().int().nonnegative(),
      addedSessions: z.number().int().nonnegative(),
      addedEvents: z.number().int().nonnegative(),
      mergedAliases: z.number().int().nonnegative(),
      mergedReadMarkers: z.number().int().nonnegative(),
      mergedManualEnds: z.number().int().nonnegative(),
      mergedNotificationKeys: z.number().int().nonnegative(),
    }).strict(),
    preview: ExternalSourcesLegacyMigrationPreviewV1Schema,
    importedPet: ImportedLocalPetPackageV1Schema.optional(),
    petExistedBefore: z.boolean(),
    devicePreferences: ExternalSourcesLegacyMigrationDevicePreferencesV1Schema,
    state: ExternalSourcesLegacyMigrationStateV1Schema,
  }).strict(),
  ExternalSourcesLegacyMigrationErrorResponseV1Schema,
]));
export type ExternalSourcesLegacyMigrationApplyResponseV1 = z.infer<typeof ExternalSourcesLegacyMigrationApplyResponseV1Schema>;

export const ExternalSourcesLegacyMigrationStateResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    v: z.literal(1),
    state: ExternalSourcesLegacyMigrationStateV1Schema,
  }).strict(),
  ExternalSourcesLegacyMigrationErrorResponseV1Schema,
]));
export type ExternalSourcesLegacyMigrationStateResponseV1 = z.infer<typeof ExternalSourcesLegacyMigrationStateResponseV1Schema>;

export const ExternalSourcesLegacyMigrationRollbackResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    v: z.literal(1),
    state: ExternalSourcesLegacyMigrationStateV1Schema,
    importedPet: ImportedLocalPetPackageV1Schema.optional(),
    petExistedBefore: z.boolean(),
    deviceSnapshot: ExternalSourcesLegacyMigrationDeviceSnapshotV1Schema.optional(),
    deviceRollback: ExternalSourcesLegacyMigrationDeviceRollbackV1Schema.optional(),
  }).strict(),
  ExternalSourcesLegacyMigrationErrorResponseV1Schema,
]));
export type ExternalSourcesLegacyMigrationRollbackResponseV1 = z.infer<typeof ExternalSourcesLegacyMigrationRollbackResponseV1Schema>;

export const ExternalSourcesLegacyHookMigrationModeV1Schema = lazySchema(() => z.enum(['migrate', 'merge', 'rollback']));
export type ExternalSourcesLegacyHookMigrationModeV1 = z.infer<typeof ExternalSourcesLegacyHookMigrationModeV1Schema>;

export const ExternalSourcesLegacyHookMigrationRequestV1Schema = lazySchema(() => z.object({
  sourceId: z.string().min(1).max(1024),
  existingConfig: z.string().min(1).max(120_000),
  mode: ExternalSourcesLegacyHookMigrationModeV1Schema.optional(),
  previousConfig: z.string().max(120_000).optional(),
  directory: z.string().min(1).max(4096).optional(),
}).strict());
export type ExternalSourcesLegacyHookMigrationRequestV1 = z.infer<typeof ExternalSourcesLegacyHookMigrationRequestV1Schema>;

export const ExternalSourcesLegacyHookMigrationResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    v: z.literal(1),
    mode: ExternalSourcesLegacyHookMigrationModeV1Schema,
    config: z.record(z.string(), z.unknown()),
    rollbackConfig: z.record(z.string(), z.unknown()),
    addedCount: z.number().int().nonnegative(),
    removedCount: z.number().int().nonnegative(),
    changed: z.boolean(),
    saved: z.boolean(),
    fileName: z.string().min(1).max(255).optional(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum([
      'invalid_request',
      'not_found',
      'unsupported',
      'bridge_unavailable',
      'inbox_unavailable',
      'output_unavailable',
      'internal_error',
    ]),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesLegacyHookMigrationResponseV1 = z.infer<typeof ExternalSourcesLegacyHookMigrationResponseV1Schema>;
