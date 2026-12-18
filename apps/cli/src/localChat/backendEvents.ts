import { randomUUID } from 'node:crypto';

import type { AgentMessage, AgentPromptAcceptance } from '@/agent/core/AgentBackend';
import { sanitizeErrorMessage } from './errors';
import {
  readNativeSessionIdForProvider,
  setProviderNativeSessionId,
  type ActiveTurn,
  type SessionRuntime,
} from './sessionState';

export type LocalChatBackendMessageHost = Readonly<{
  isDisposed: () => boolean;
  now: () => number;
  allocateSeq: () => number;
  announce: () => void;
  announceStreaming: () => void;
  acceptTurn: (turn: ActiveTurn, acceptance: AgentPromptAcceptance) => void;
  settleTurn: (turn: ActiveTurn, outcome: 'complete' | 'cancelled' | 'error', error?: unknown) => void;
  dropBackend: () => Promise<void>;
}>;

export function handleLocalBackendMessage(
  host: LocalChatBackendMessageHost,
  runtime: SessionRuntime,
  message: AgentMessage,
  backend: object,
  generation: number,
): void {
  if (host.isDisposed()) return;
  if (runtime.backend !== backend || runtime.backendGeneration !== generation) return;
  const turn = runtime.activeTurn;
  if (message.type === 'event' && message.name === 'vendor_session_id') {
    const payload = message.payload && typeof message.payload === 'object'
      ? message.payload as Record<string, unknown>
      : null;
    const vendorId = payload && typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
    if (!vendorId) return;
    const backendProvider = runtime.backendProvider ?? runtime.record.provider;
    if (
      turn
      && !turn.settled
      && turn.handoff
      && backendProvider === turn.handoff.targetProvider
      && runtime.record.provider !== turn.handoff.targetProvider
    ) {
      turn.handoff.vendorSessionId = vendorId;
      return;
    }
    if (runtime.record.provider === backendProvider) {
      const previousMapped = readNativeSessionIdForProvider(runtime.record, backendProvider);
      const previousTopLevel = runtime.record.nativeSessionId;
      setProviderNativeSessionId(runtime.record, backendProvider, vendorId);
      let transitionChanged = false;
      const transitions = runtime.record.transitions;
      if (transitions && transitions.length > 0) {
        for (let index = transitions.length - 1; index >= 0; index -= 1) {
          const transition = transitions[index]!;
          if (transition.toProvider !== backendProvider) continue;
          if (transition.toNativeSessionId !== vendorId) {
            transition.toNativeSessionId = vendorId;
            transitionChanged = true;
          }
          break;
        }
      }
      if (previousMapped !== vendorId || previousTopLevel !== vendorId || transitionChanged) {
        host.announce();
      }
    }
    return;
  }
  if (message.type === 'event' && message.name === 'provider_prompt_accepted') {
    if (!turn || turn.settled || turn.accepted) return;
    const payload = message.payload && typeof message.payload === 'object'
      ? message.payload as Record<string, unknown>
      : null;
    const runId = payload && typeof payload.runId === 'string' && payload.runId.trim().length > 0
      ? payload.runId.trim()
      : null;
    const basis = payload?.basis === 'provider_ack' || payload?.basis === 'provider_progress' || payload?.basis === 'provider_echo'
      ? payload.basis
      : 'provider_progress';
    host.acceptTurn(turn, { accepted: true, runId, basis });
    return;
  }
  if (message.type === 'model-output') {
    if (!turn || turn.settled) return;
    if (!turn.accepted) {
      host.acceptTurn(turn, { accepted: true, runId: null, basis: 'provider_progress' });
    }
    if (!turn.accepted || turn.settled) return;
    const fullText = typeof message.fullText === 'string' ? message.fullText : null;
    const delta = typeof message.textDelta === 'string' ? message.textDelta : '';
    if (!fullText && !delta) return;
    let assistant = turn.assistantMessageId
      ? runtime.record.messages.find((entry) => entry.id === turn.assistantMessageId) ?? null
      : null;
    if (!assistant) {
      assistant = {
        id: `msg_${randomUUID()}`,
        role: 'assistant',
        text: '',
        createdAtMs: host.now(),
        state: 'streaming',
        seq: host.allocateSeq(),
      };
      runtime.record.messages.push(assistant);
      turn.assistantMessageId = assistant.id;
    }
    if (fullText !== null && fullText.length > 0) {
      assistant.text = fullText;
    } else {
      assistant.text += delta;
    }
    assistant.state = 'streaming';
    if (runtime.record.status !== 'waiting_permission') {
      runtime.record.status = 'running';
    }
    host.announceStreaming();
    return;
  }
  if (message.type === 'status') {
    if (message.status === 'error') {
      if (turn && !turn.settled) {
        const detail = typeof message.detail === 'string' && message.detail.trim()
          ? message.detail
          : 'The local agent reported an error.';
        host.settleTurn(turn, turn.cancelRequested ? 'cancelled' : 'error', new Error(detail));
        void host.dropBackend();
      } else if (runtime.record.status !== 'idle') {
        runtime.record.status = 'error';
        runtime.record.errorCode = 'backend_error';
        runtime.record.error = sanitizeErrorMessage(
          typeof message.detail === 'string' && message.detail.trim()
            ? message.detail
            : 'The local agent reported an error.',
        );
        runtime.record.unread = true;
        host.announce();
      }
      return;
    }
    if (message.status === 'stopped') {
      if (turn && !turn.settled) {
        host.settleTurn(
          turn,
          turn.cancelRequested ? 'cancelled' : 'error',
          new Error(turn.cancelRequested ? 'Cancelled' : 'The local agent exited before completing the turn.'),
        );
        void host.dropBackend();
      }
      return;
    }
    if (message.status === 'idle') {
      if (turn && !turn.settled) {
        if (!turn.accepted) {
          if (turn.phase !== 'submitting') return;
          host.settleTurn(
            turn,
            turn.cancelRequested ? 'cancelled' : 'error',
            new Error(turn.cancelRequested ? 'Cancelled' : 'The local agent finished without acknowledging the request.'),
          );
          return;
        }
        if (runtime.record.pendingPermissions.length > 0) return;
        host.settleTurn(turn, turn.cancelRequested ? 'cancelled' : 'complete');
      }
      return;
    }
    if (message.status === 'running' || message.status === 'starting') {
      if (turn && !turn.settled && turn.accepted && runtime.record.status !== 'waiting_permission') {
        runtime.record.status = 'running';
        host.announce();
      }
    }
  }
}
