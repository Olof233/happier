import { createHash } from 'node:crypto';
import {
  buildHappierReplayPromptFromDialog,
  type HappierReplayDialogItem,
} from '@happier-dev/agents';
import type {
  LocalChatPreviewHandoffResponseV1,
  LocalChatProviderIdV1,
  LocalChatSessionV1,
  SessionHandoffContextV1,
  WorkspaceHandoffFactsV1,
} from '@happier-dev/protocol';

import { resolveEffectiveSessionHandoffContext } from '@/session/agentTransition/sessionHandoffContextCarry';
import { collectWorkspaceHandoffFacts } from '@/session/agentTransition/workspaceHandoffFacts';
import { providerDisplayName } from './providers';
import { maxMessageSeq, providerSessionsOf } from './sessionState';

export const LOCAL_CHAT_REPLAY_MAX_PROMPT_CHARS = 120_000;

export type LocalChatNativeResumePlan =
  | Readonly<{ kind: 'same_provider'; nativeSessionId?: string }>
  | Readonly<{ kind: 'fresh' }>
  | Readonly<{ kind: 'resume_native'; nativeSessionId: string }>;

function canonicalPreviewValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalPreviewValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonicalPreviewValue(record[key])]));
  }
  return value;
}

export function computeLocalChatPreviewToken(plan: LocalChatHandoffPlan): string {
  const payload = {
    v: 1,
    currentProvider: plan.currentProvider,
    targetProvider: plan.targetProvider,
    requiresHandoff: plan.requiresHandoff,
    sourceCutoffSeqInclusive: plan.sourceCutoffSeqInclusive,
    returningAgentLastSeenSeqInclusive: plan.returningAgentLastSeenSeqInclusive ?? null,
    nativeResume: plan.nativeResume,
    workspaceFacts: plan.workspaceFacts ?? null,
    effectiveHandoffContext: plan.effectiveHandoffContext,
    previewText: plan.previewText,
    hasHistory: plan.hasHistory,
  };
  return `pt_${createHash('sha256').update(JSON.stringify(canonicalPreviewValue(payload))).digest('hex').slice(0, 48)}`;
}

export type LocalChatHandoffPlan = Readonly<{
  currentProvider: LocalChatProviderIdV1;
  targetProvider: LocalChatProviderIdV1;
  requiresHandoff: boolean;
  sourceCutoffSeqInclusive: number;
  returningAgentLastSeenSeqInclusive?: number;
  nativeResume: LocalChatNativeResumePlan;
  workspaceFacts?: WorkspaceHandoffFactsV1;
  effectiveHandoffContext: SessionHandoffContextV1 | null;
  previewText: string;
  hasHistory: boolean;
}>;

function dialogueItems(
  session: LocalChatSessionV1,
  sourceCutoffSeqInclusive: number,
  afterSeqExclusive?: number,
): HappierReplayDialogItem[] {
  const items: HappierReplayDialogItem[] = [];
  for (const message of session.messages) {
    if (message.role === 'divider') continue;
    if (typeof message.seq !== 'number') continue;
    if (message.seq > sourceCutoffSeqInclusive) continue;
    if (afterSeqExclusive !== undefined && message.seq <= afterSeqExclusive) continue;
    if (message.role === 'user' && message.deliveryState !== undefined && message.deliveryState !== 'accepted') continue;
    if (message.role === 'assistant' && message.state === 'streaming') continue;
    const text = message.text.trim();
    if (!text) continue;
    items.push({
      role: message.role === 'user' ? 'User' : 'Assistant',
      createdAt: message.createdAtMs,
      seq: message.seq,
      text: message.text,
    });
  }
  return items;
}

export function buildLocalChatHandoffPromptText(params: Readonly<{
  session: LocalChatSessionV1;
  sourceCutoffSeqInclusive: number;
  returningAgentLastSeenSeqInclusive?: number;
  effectiveHandoffContext: SessionHandoffContextV1 | null;
  workspaceFacts?: WorkspaceHandoffFactsV1;
}>): Readonly<{ text: string; hasHistory: boolean }> {
  const allHistory = dialogueItems(params.session, params.sourceCutoffSeqInclusive);
  const deltaHistory = params.returningAgentLastSeenSeqInclusive === undefined
    ? allHistory
    : allHistory.filter((item) => typeof item.seq === 'number' && item.seq > params.returningAgentLastSeenSeqInclusive!);
  if (deltaHistory.length === 0) {
    return { text: '', hasHistory: allHistory.length > 0 };
  }
  const text = buildHappierReplayPromptFromDialog({
    previousSessionId: params.session.id,
    continuity: 'same_session_agent_change',
    dialog: deltaHistory,
    strategy: 'recent_messages',
    recentMessagesCount: null,
    sessionTitle: params.session.title,
    sourceAgentLabel: providerDisplayName(params.session.provider),
    returningAgentLastSeenSeq: params.returningAgentLastSeenSeqInclusive ?? null,
    handoffContext: params.effectiveHandoffContext,
    workspaceFacts: params.workspaceFacts ?? null,
    maxPromptChars: LOCAL_CHAT_REPLAY_MAX_PROMPT_CHARS,
  }).trim();
  return { text, hasHistory: allHistory.length > 0 };
}

export async function planLocalChatHandoff(params: Readonly<{
  session: LocalChatSessionV1;
  targetProvider: LocalChatProviderIdV1;
  handoffContext?: SessionHandoffContextV1;
  handoffContextMode?: 'replace' | 'merge';
  sourceCutoffSeqInclusive?: number;
  workspaceFacts?: WorkspaceHandoffFactsV1 | null;
  collectWorkspaceFacts?: typeof collectWorkspaceHandoffFacts;
}>): Promise<LocalChatHandoffPlan> {
  const session = params.session;
  const currentProvider = session.provider;
  const targetProvider = params.targetProvider;
  const requiresHandoff = targetProvider !== currentProvider;
  const sourceCutoffSeqInclusive = params.sourceCutoffSeqInclusive ?? maxMessageSeq(session);
  const effectiveHandoffContext = resolveEffectiveSessionHandoffContext({
    previous: session.handoffContext,
    request: params.handoffContext,
    mode: params.handoffContextMode,
  });
  const mappings = providerSessionsOf(session);
  const currentNativeSessionId = mappings[currentProvider]?.nativeSessionId ?? session.nativeSessionId;

  let nativeResume: LocalChatNativeResumePlan;
  let returningAgentLastSeenSeqInclusive: number | undefined;
  if (!requiresHandoff) {
    nativeResume = {
      kind: 'same_provider',
      ...(currentNativeSessionId ? { nativeSessionId: currentNativeSessionId } : {}),
    };
  } else {
    const targetMapping = mappings[targetProvider];
    if (targetMapping?.nativeSessionId) {
      nativeResume = { kind: 'resume_native', nativeSessionId: targetMapping.nativeSessionId };
      returningAgentLastSeenSeqInclusive = targetMapping.departureSeqInclusive;
    } else {
      nativeResume = { kind: 'fresh' };
    }
  }

  let workspaceFacts = params.workspaceFacts === undefined
    ? undefined
    : params.workspaceFacts ?? undefined;
  if (requiresHandoff && params.workspaceFacts === undefined) {
    const collect = params.collectWorkspaceFacts ?? collectWorkspaceHandoffFacts;
    workspaceFacts = await collect({
      workspacePath: session.cwd,
      baseline: session.workspaceGitBaseline ?? null,
    });
  }

  const prompt = requiresHandoff
    ? buildLocalChatHandoffPromptText({
      session,
      sourceCutoffSeqInclusive,
      ...(returningAgentLastSeenSeqInclusive !== undefined ? { returningAgentLastSeenSeqInclusive } : {}),
      effectiveHandoffContext,
      ...(workspaceFacts ? { workspaceFacts } : {}),
    })
    : { text: '', hasHistory: dialogueItems(session, sourceCutoffSeqInclusive).length > 0 };

  return {
    currentProvider,
    targetProvider,
    requiresHandoff,
    sourceCutoffSeqInclusive,
    ...(returningAgentLastSeenSeqInclusive !== undefined ? { returningAgentLastSeenSeqInclusive } : {}),
    nativeResume,
    ...(workspaceFacts ? { workspaceFacts } : {}),
    effectiveHandoffContext,
    previewText: prompt.text,
    hasHistory: prompt.hasHistory,
  };
}

export function handoffPlanToPreviewResponse(plan: LocalChatHandoffPlan): Extract<LocalChatPreviewHandoffResponseV1, { ok: true }> {
  return {
    ok: true,
    currentProvider: plan.currentProvider,
    targetProvider: plan.targetProvider,
    requiresHandoff: plan.requiresHandoff,
    sourceCutoffSeqInclusive: plan.sourceCutoffSeqInclusive,
    ...(plan.returningAgentLastSeenSeqInclusive !== undefined
      ? { returningAgentLastSeenSeqInclusive: plan.returningAgentLastSeenSeqInclusive }
      : {}),
    nativeResume: plan.nativeResume,
    ...(plan.workspaceFacts ? { workspaceFacts: plan.workspaceFacts } : {}),
    effectiveHandoffContext: plan.effectiveHandoffContext,
    previewText: plan.previewText,
    hasHistory: plan.hasHistory,
    previewToken: computeLocalChatPreviewToken(plan),
  };
}

export function buildPromptForLocalTurn(plan: LocalChatHandoffPlan | null, text: string): string {
  if (plan && plan.requiresHandoff && plan.previewText.length > 0) {
    return `${plan.previewText}\n\n${text}`;
  }
  return text;
}
