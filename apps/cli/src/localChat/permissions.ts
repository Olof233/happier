import { randomUUID } from 'node:crypto';

import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { PermissionResult } from '@/agent/permissions/permissionResult';
import type { LocalChatPendingPermissionV1 } from '@happier-dev/protocol';
import type { SessionRuntime } from './sessionState';

function redactPermissionValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]';
  if (typeof value === 'string') {
    return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 8).map((item) => redactPermissionValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 12)) {
      if (/(token|secret|password|passwd|api[-_]?key|authorization|cookie|credential|private[-_]?key)/i.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = redactPermissionValue(entry, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function summarizePermissionRequest(toolName: string, input: unknown): string {
  try {
    const redacted = redactPermissionValue(input);
    const serialized = typeof redacted === 'string' ? redacted : JSON.stringify(redacted ?? null);
    const preview = serialized.length > 1200 ? `${serialized.slice(0, 1200)}…` : serialized;
    return preview === 'null' || preview === '{}' ? toolName : preview;
  } catch {
    return toolName;
  }
}

export type PendingPermissionLike<TRecord> = {
  record: TRecord;
  resolve: (result: PermissionResult) => void;
};


export function createLocalChatPermissionHandler(params: Readonly<{
  runtime: SessionRuntime;
  now: () => number;
  isDisposed: () => boolean;
  announce: () => void;
  onProviderProgress?: () => void;
}>): AcpPermissionHandler {
  const { runtime } = params;
  const resolvePending = (permissionId: string, result: PermissionResult): boolean => {
    const pending = runtime.pendingPermissions.get(permissionId);
    if (!pending) return false;
    runtime.pendingPermissions.delete(permissionId);
    runtime.record.pendingPermissions = runtime.record.pendingPermissions.filter((entry) => entry.id !== permissionId);
    pending.resolve(result);
    return true;
  };
  const abortAll = () => {
    for (const permissionId of Array.from(runtime.pendingPermissions.keys())) {
      resolvePending(permissionId, { decision: 'abort' });
    }
    runtime.record.pendingPermissions = [];
  };
  return {
    handleToolCall: async (toolCallId, toolName, input) => {
      if (params.isDisposed() || !runtime.activeTurn || runtime.activeTurn.settled) {
        return { decision: 'abort' };
      }
      params.onProviderProgress?.();
      const permissionId = String(toolCallId || '').trim() || `perm_${randomUUID()}`;
      // If a provider reuses an id, settle the previous waiter closed before replacing it.
      resolvePending(permissionId, { decision: 'abort' });
      const safeToolName = String(toolName || 'tool').slice(0, 200);
      const record: LocalChatPendingPermissionV1 = {
        id: permissionId,
        toolName: safeToolName,
        summary: summarizePermissionRequest(safeToolName, input),
        createdAtMs: params.now(),
      };
      const resultPromise = new Promise<PermissionResult>((resolve) => {
        runtime.pendingPermissions.set(permissionId, { record, resolve });
      });
      runtime.record.pendingPermissions.push(record);
      runtime.record.status = 'waiting_permission';
      runtime.record.unread = true;
      params.announce();
      return await resultPromise;
    },
    cancelPendingRequest: (requestId) => resolvePending(requestId, { decision: 'abort' }),
    abortPendingRequestsAndFlush: async () => {
      abortAll();
      if (runtime.activeTurn && !runtime.activeTurn.settled && runtime.record.pendingPermissions.length === 0) {
        runtime.record.status = 'running';
        params.announce();
      }
    },
    retainPendingRequestPastTurn: () => false,
  };
}
