import { z } from 'zod';
import { lazySchema } from './lazySchema.js';
import { SessionHandoffContextV1Schema, WorkspaceHandoffFactsV1Schema, WorkspaceGitBaselineV1Schema } from './sessionHandoffContext.js';

/**
 * Desktop-local chat is a fully local capability served by the bundled local sidecar. It never
 * uses the Happier relay, account credentials, web server, or a managed daemon.
 */
export const LOCAL_CHAT_RPC_METHODS = Object.freeze({
  GET_SNAPSHOT: 'localChat.getSnapshot',
  CHECK_PROVIDER: 'localChat.checkProvider',
  SAVE_PROVIDER_CONFIG: 'localChat.saveProviderConfig',
  CREATE_SESSION: 'localChat.createSession',
  SEND_MESSAGE: 'localChat.sendMessage',
  CANCEL: 'localChat.cancel',
  RESPOND_PERMISSION: 'localChat.respondPermission',
  MARK_READ: 'localChat.markRead',
  PREVIEW_HANDOFF: 'localChat.previewHandoff',
});

export const LOCAL_CHAT_EVENT_NAME = 'desktop-local-chat-event';
export const LOCAL_CHAT_EVENT_KIND = 'localChat';

export const LocalChatProviderIdV1Schema = lazySchema(() => z.enum([
  'codex',
  'claude-code',
  'opencode',
]));
export type LocalChatProviderIdV1 = z.infer<typeof LocalChatProviderIdV1Schema>;

export const LocalChatSessionStatusV1Schema = lazySchema(() => z.enum([
  'idle',
  'running',
  'waiting_permission',
  'error',
  'interrupted',
]));
export type LocalChatSessionStatusV1 = z.infer<typeof LocalChatSessionStatusV1Schema>;

export const LocalChatMessageStateV1Schema = lazySchema(() => z.enum([
  'streaming',
  'complete',
  'error',
  'cancelled',
]));
export type LocalChatMessageStateV1 = z.infer<typeof LocalChatMessageStateV1Schema>;

export const LocalChatMessageDeliveryStateV1Schema = lazySchema(() => z.enum([
  'pending',
  'accepted',
  'not_accepted',
]));
export type LocalChatMessageDeliveryStateV1 = z.infer<typeof LocalChatMessageDeliveryStateV1Schema>;

export const LocalChatMessageV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(200),
  role: z.enum(['user', 'assistant', 'divider']),
  text: z.string().max(500_000),
  createdAtMs: z.number().finite().nonnegative(),
  state: LocalChatMessageStateV1Schema,
  seq: z.number().int().positive().optional(),
  transitionId: z.string().min(1).max(200).optional(),
  /** User input delivery evidence; missing on legacy user messages means accepted. */
  deliveryState: LocalChatMessageDeliveryStateV1Schema.optional(),
}).strict());
export type LocalChatMessageV1 = z.infer<typeof LocalChatMessageV1Schema>;

export const LocalChatTitleSourceV1Schema = lazySchema(() => z.enum(['default', 'user', 'prompt']));
export type LocalChatTitleSourceV1 = z.infer<typeof LocalChatTitleSourceV1Schema>;

export const LocalChatRunStateV1Schema = lazySchema(() => z.enum([
  'pending',
  'running',
  'waiting_permission',
  'completed',
  'failed',
  'cancelled',
]));
export type LocalChatRunStateV1 = z.infer<typeof LocalChatRunStateV1Schema>;

export const LocalChatRunV1Schema = lazySchema(() => z.object({
  provider: LocalChatProviderIdV1Schema,
  nativeSessionId: z.string().min(1).max(4096).optional(),
  /** Provider-attributed run identity (for example Codex thread turn id). Absent until proven. */
  runId: z.string().min(1).max(1024).optional(),
  /** Stable local run ordinal for this logical session; never used as a provider credential. */
  sequence: z.number().int().positive(),
  state: LocalChatRunStateV1Schema,
  startedAtMs: z.number().finite().nonnegative(),
  updatedAtMs: z.number().finite().nonnegative(),
}).strict());
export type LocalChatRunV1 = z.infer<typeof LocalChatRunV1Schema>;

export const LocalChatPendingPermissionV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(200),
  toolName: z.string().min(1).max(200),
  summary: z.string().max(2000),
  createdAtMs: z.number().finite().nonnegative(),
}).strict());
export type LocalChatPendingPermissionV1 = z.infer<typeof LocalChatPendingPermissionV1Schema>;

export const LocalChatProviderSessionV1Schema = lazySchema(() => z.object({
  nativeSessionId: z.string().min(1).max(4096),
  departureSeqInclusive: z.number().int().nonnegative().optional(),
}).strict());
export type LocalChatProviderSessionV1 = z.infer<typeof LocalChatProviderSessionV1Schema>;

export const LocalChatProviderSessionsV1Schema = lazySchema(() => z.object({
  codex: LocalChatProviderSessionV1Schema.optional(),
  'claude-code': LocalChatProviderSessionV1Schema.optional(),
  opencode: LocalChatProviderSessionV1Schema.optional(),
}).strict());
export type LocalChatProviderSessionsV1 = z.infer<typeof LocalChatProviderSessionsV1Schema>;

export const LocalChatHandoffTransitionV1Schema = lazySchema(() => z.object({
  v: z.literal(1),
  id: z.string().min(1).max(200),
  fromProvider: LocalChatProviderIdV1Schema,
  toProvider: LocalChatProviderIdV1Schema,
  sourceCutoffSeqInclusive: z.number().int().nonnegative(),
  returningAgentLastSeenSeqInclusive: z.number().int().nonnegative().optional(),
  handoffContext: SessionHandoffContextV1Schema.optional(),
  workspaceFacts: WorkspaceHandoffFactsV1Schema.optional(),
  fromNativeSessionId: z.string().min(1).max(4096).optional(),
  toNativeSessionId: z.string().min(1).max(4096).optional(),
  createdAtMs: z.number().finite().nonnegative(),
}).strict());
export type LocalChatHandoffTransitionV1 = z.infer<typeof LocalChatHandoffTransitionV1Schema>;

export const LocalChatSessionV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  titleSource: LocalChatTitleSourceV1Schema.optional(),
  provider: LocalChatProviderIdV1Schema,
  cwd: z.string().min(1).max(4096),
  createdAtMs: z.number().finite().nonnegative(),
  updatedAtMs: z.number().finite().nonnegative(),
  status: LocalChatSessionStatusV1Schema,
  unread: z.boolean(),
  runSeq: z.number().int().nonnegative().optional(),
  lastRun: LocalChatRunV1Schema.optional(),
  nativeSessionId: z.string().min(1).max(4096).optional(),
  workspaceGitBaseline: WorkspaceGitBaselineV1Schema.optional(),
  handoffContext: SessionHandoffContextV1Schema.optional(),
  providerSessions: LocalChatProviderSessionsV1Schema.optional(),
  transitions: z.array(LocalChatHandoffTransitionV1Schema).max(200).optional(),
  errorCode: z.string().min(1).max(200).optional(),
  error: z.string().min(1).max(2000).optional(),
  messages: z.array(LocalChatMessageV1Schema).max(5000),
  pendingPermissions: z.array(LocalChatPendingPermissionV1Schema).max(100),
}).strict());
export type LocalChatSessionV1 = z.infer<typeof LocalChatSessionV1Schema>;

export const LocalChatProviderConfigV1Schema = lazySchema(() => z.object({
  cliPath: z.string().min(1).max(4096).optional(),
}).strict());
export type LocalChatProviderConfigV1 = z.infer<typeof LocalChatProviderConfigV1Schema>;

export const LocalChatProviderConfigsV1Schema = lazySchema(() => z.object({
  codex: LocalChatProviderConfigV1Schema,
  'claude-code': LocalChatProviderConfigV1Schema,
  opencode: LocalChatProviderConfigV1Schema,
}).strict());
export type LocalChatProviderConfigsV1 = z.infer<typeof LocalChatProviderConfigsV1Schema>;

export const LocalChatErrorCodeV1Schema = lazySchema(() => z.enum([
  'invalid_request',
  'not_found',
  'busy',
  'provider_unavailable',
  'resume_failed',
  'native_load_unsupported',
  'backend_error',
  'cancelled',
  'preview_stale',
  'persistence_failed',
  'stale_read',
  'internal_error',
]));
export type LocalChatErrorCodeV1 = z.infer<typeof LocalChatErrorCodeV1Schema>;

export const LocalChatErrorResponseV1Schema = lazySchema(() => z.object({
  ok: z.literal(false),
  errorCode: LocalChatErrorCodeV1Schema,
  error: z.string().min(1).max(4000),
}).strict());
export type LocalChatErrorResponseV1 = z.infer<typeof LocalChatErrorResponseV1Schema>;

export const LocalChatSnapshotRequestV1Schema = lazySchema(() => z.object({}).strict());
export type LocalChatSnapshotRequestV1 = z.infer<typeof LocalChatSnapshotRequestV1Schema>;
export const LocalChatSnapshotResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    v: z.literal(1),
    generatedAtMs: z.number().finite().nonnegative(),
    sessions: z.array(LocalChatSessionV1Schema).max(1000),
    providerConfigs: LocalChatProviderConfigsV1Schema,
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatSnapshotResponseV1 = z.infer<typeof LocalChatSnapshotResponseV1Schema>;

export const LocalChatSessionResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    session: LocalChatSessionV1Schema,
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatSessionResponseV1 = z.infer<typeof LocalChatSessionResponseV1Schema>;

export const LocalChatCheckProviderRequestV1Schema = lazySchema(() => z.object({
  provider: LocalChatProviderIdV1Schema,
}).strict());
export type LocalChatCheckProviderRequestV1 = z.infer<typeof LocalChatCheckProviderRequestV1Schema>;

export const LocalChatCheckProviderResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    provider: LocalChatProviderIdV1Schema,
    available: z.boolean(),
    source: z.enum(['override', 'system', 'managed', 'none']),
    envKey: z.string().min(1).max(200),
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatCheckProviderResponseV1 = z.infer<typeof LocalChatCheckProviderResponseV1Schema>;

export const LocalChatSaveProviderConfigRequestV1Schema = lazySchema(() => z.object({
  provider: LocalChatProviderIdV1Schema,
  cliPath: z.string().max(4096).nullable().optional(),
}).strict());
export type LocalChatSaveProviderConfigRequestV1 = z.infer<typeof LocalChatSaveProviderConfigRequestV1Schema>;

export const LocalChatSaveProviderConfigResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    providerConfigs: LocalChatProviderConfigsV1Schema,
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatSaveProviderConfigResponseV1 = z.infer<typeof LocalChatSaveProviderConfigResponseV1Schema>;

export const LocalChatCreateSessionRequestV1Schema = lazySchema(() => z.object({
  provider: LocalChatProviderIdV1Schema,
  cwd: z.string().min(1).max(4096),
  title: z.string().min(1).max(200).optional(),
}).strict());
export type LocalChatCreateSessionRequestV1 = z.infer<typeof LocalChatCreateSessionRequestV1Schema>;

export const LocalChatSendMessageRequestV1Schema = lazySchema(() => z
  .object({
    sessionId: z.string().min(1).max(200),
    requestId: z.string().min(1).max(128),
    text: z.string().min(1).max(100_000),
    targetProvider: LocalChatProviderIdV1Schema.optional(),
    handoffContext: SessionHandoffContextV1Schema.optional(),
    handoffContextMode: z.enum(['replace', 'merge']).optional(),
    previewToken: z.string().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.handoffContextMode !== undefined && value.handoffContext === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['handoffContextMode'],
        message: 'handoffContextMode requires handoffContext.',
      });
    }
  }));
export type LocalChatSendMessageRequestV1 = z.infer<typeof LocalChatSendMessageRequestV1Schema>;

export const LocalChatPreviewHandoffRequestV1Schema = lazySchema(() => z
  .object({
    sessionId: z.string().min(1).max(200),
    targetProvider: LocalChatProviderIdV1Schema,
    handoffContext: SessionHandoffContextV1Schema.optional(),
    handoffContextMode: z.enum(['replace', 'merge']).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.handoffContextMode !== undefined && value.handoffContext === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['handoffContextMode'],
        message: 'handoffContextMode requires handoffContext.',
      });
    }
  }));
export type LocalChatPreviewHandoffRequestV1 = z.infer<typeof LocalChatPreviewHandoffRequestV1Schema>;

export const LocalChatPreviewHandoffResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    currentProvider: LocalChatProviderIdV1Schema,
    targetProvider: LocalChatProviderIdV1Schema,
    requiresHandoff: z.boolean(),
    sourceCutoffSeqInclusive: z.number().int().nonnegative(),
    returningAgentLastSeenSeqInclusive: z.number().int().nonnegative().optional(),
    nativeResume: z.object({
      kind: z.enum(['same_provider', 'fresh', 'resume_native']),
      nativeSessionId: z.string().min(1).max(4096).optional(),
    }).strict(),
    workspaceFacts: WorkspaceHandoffFactsV1Schema.optional(),
    effectiveHandoffContext: SessionHandoffContextV1Schema.nullable(),
    previewText: z.string().max(1_000_000),
    hasHistory: z.boolean(),
    previewToken: z.string().min(1).max(200).optional(),
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatPreviewHandoffResponseV1 = z.infer<typeof LocalChatPreviewHandoffResponseV1Schema>;

export const LocalChatSendMessageResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    accepted: z.literal(true),
    duplicate: z.literal(true).optional(),
    session: LocalChatSessionV1Schema,
  }).strict(),
  LocalChatErrorResponseV1Schema,
]));
export type LocalChatSendMessageResponseV1 = z.infer<typeof LocalChatSendMessageResponseV1Schema>;

export const LocalChatCancelRequestV1Schema = lazySchema(() => z.object({
  sessionId: z.string().min(1).max(200),
}).strict());
export type LocalChatCancelRequestV1 = z.infer<typeof LocalChatCancelRequestV1Schema>;

export const LocalChatRespondPermissionRequestV1Schema = lazySchema(() => z.object({
  sessionId: z.string().min(1).max(200),
  permissionId: z.string().min(1).max(200),
  approved: z.boolean(),
}).strict());
export type LocalChatRespondPermissionRequestV1 = z.infer<typeof LocalChatRespondPermissionRequestV1Schema>;

export const LocalChatMarkReadRequestV1Schema = lazySchema(() => z.object({
  sessionId: z.string().min(1).max(200),
  /** The run round the person actually saw; stale confirmations must not clear a newer unread turn. */
  expectedRunSequence: z.number().int().positive(),
}).strict());
export type LocalChatMarkReadRequestV1 = z.infer<typeof LocalChatMarkReadRequestV1Schema>;

export const LocalChatEventV1Schema = lazySchema(() => z.object({
  v: z.literal(1),
  type: z.literal('session.updated'),
  session: LocalChatSessionV1Schema,
}).strict());
export type LocalChatEventV1 = z.infer<typeof LocalChatEventV1Schema>;
