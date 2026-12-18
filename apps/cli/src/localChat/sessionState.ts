import {
  LocalChatProviderSessionsV1Schema,
  type LocalChatMessageV1,
  type LocalChatPendingPermissionV1,
  type LocalChatProviderIdV1,
  type LocalChatProviderSessionsV1,
  type LocalChatSessionV1,
  type SessionHandoffContextV1,
} from '@happier-dev/protocol';
import type { AgentBackend, AgentPromptAcceptance } from '@/agent/core/AgentBackend';
import type { PermissionResult } from '@/agent/permissions/permissionResult';

export function cloneSession(session: LocalChatSessionV1): LocalChatSessionV1 {
  return JSON.parse(JSON.stringify(session)) as LocalChatSessionV1;
}

export function maxMessageSeq(session: LocalChatSessionV1): number {
  let max = 0;
  for (const message of session.messages) {
    if (typeof message.seq === 'number' && Number.isInteger(message.seq) && message.seq > max) {
      max = message.seq;
    }
  }
  return max;
}

/** Backfill monotonic seq numbers for sessions created before seq-addressed local handoff. */
export function normalizeSessionMessageSeqs(session: LocalChatSessionV1): boolean {
  let changed = false;
  let nextSeq = 1;
  for (const message of session.messages) {
    if (typeof message.seq === 'number' && Number.isInteger(message.seq) && message.seq >= nextSeq) {
      nextSeq = message.seq + 1;
      continue;
    }
    message.seq = nextSeq;
    nextSeq += 1;
    changed = true;
  }
  return changed;
}

export function providerSessionsOf(session: LocalChatSessionV1): LocalChatProviderSessionsV1 {
  const parsed = LocalChatProviderSessionsV1Schema.safeParse(session.providerSessions);
  return parsed.success ? parsed.data : {};
}

export function readNativeSessionIdForProvider(
  session: LocalChatSessionV1,
  provider: LocalChatProviderIdV1,
): string | undefined {
  const mapped = providerSessionsOf(session)[provider]?.nativeSessionId;
  if (typeof mapped === 'string' && mapped.trim().length > 0) return mapped;
  if (provider === session.provider && typeof session.nativeSessionId === 'string' && session.nativeSessionId.trim().length > 0) {
    return session.nativeSessionId;
  }
  return undefined;
}

export function setProviderNativeSessionId(
  session: LocalChatSessionV1,
  provider: LocalChatProviderIdV1,
  nativeSessionId: string,
): void {
  const sessions = { ...providerSessionsOf(session) };
  const existing = sessions[provider];
  const nextEntry = existing?.departureSeqInclusive !== undefined && provider !== session.provider
    ? { nativeSessionId, departureSeqInclusive: existing.departureSeqInclusive }
    : { nativeSessionId };
  sessions[provider] = nextEntry;
  session.providerSessions = LocalChatProviderSessionsV1Schema.parse(sessions);
  if (session.provider === provider) {
    session.nativeSessionId = nativeSessionId;
  }
}

export function appendLocalMessage(
  session: LocalChatSessionV1,
  message: Omit<LocalChatMessageV1, 'seq'>,
  allocateSeq: () => number,
): LocalChatMessageV1 {
  const next: LocalChatMessageV1 = { ...message, seq: allocateSeq() };
  session.messages.push(next);
  if (session.messages.length > 5000) {
    session.messages.splice(0, session.messages.length - 5000);
  }
  return next;
}

export function insertLocalMessageBySeq(
  session: LocalChatSessionV1,
  message: LocalChatMessageV1,
): void {
  const index = session.messages.findIndex((entry) => typeof entry.seq === 'number' && typeof message.seq === 'number' && entry.seq > message.seq);
  if (index < 0) session.messages.push(message);
  else session.messages.splice(index, 0, message);
  if (session.messages.length > 5000) {
    session.messages.splice(0, session.messages.length - 5000);
  }
}


export type PendingHandoffState = {
  targetProvider: LocalChatProviderIdV1;
  fromProvider: LocalChatProviderIdV1;
  sourceCutoffSeqInclusive: number;
  dividerSeq: number;
  transitionId: string;
  vendorSessionId?: string;
};

export type ActiveTurn = {
  requestId: string;
  userMessageId: string;
  assistantMessageId: string | null;
  runSequence: number;
  sentAtMs: number;
  accepted: boolean;
  providerRunId: string | null;
  phase: 'preparing' | 'submitting' | 'submitted';
  cancelRequested: boolean;
  settled: boolean;
  done: Promise<void>;
  resolveDone: () => void;
  resolveAcceptance?: (value: AgentPromptAcceptance) => void;
  rejectAcceptance?: (error: Error) => void;
  targetProvider: LocalChatProviderIdV1;
  handoff: PendingHandoffState | null;
  preflightPlan?: import('./handoff').LocalChatHandoffPlan | null;
  requestedHandoffContext?: SessionHandoffContextV1;
  requestedHandoffContextMode?: 'replace' | 'merge';
};

export type PendingPermission = {
  record: LocalChatPendingPermissionV1;
  resolve: (result: PermissionResult) => void;
};

export type SessionRuntime = {
  record: LocalChatSessionV1;
  handledRequestIds: string[];
  backend: AgentBackend | null;
  backendSessionId: string | null;
  backendProvider: LocalChatProviderIdV1 | null;
  backendGeneration: number;
  activeTurn: ActiveTurn | null;
  pendingPermissions: Map<string, PendingPermission>;
  persistChain: Promise<void>;
  nextSeq: number;
  baselineAttempted: boolean;
  streamingAnnounceTimer: ReturnType<typeof setTimeout> | null;
};
