import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import {
  OPENCODE_V1_HOOKS_RUNTIME_SOURCE,
  OPENCODE_V2_RUNTIME_SOURCE,
} from './opencodePluginRuntimeSource';

export type OpenCodeExternalEventKind =
  | 'started'
  | 'waiting'
  | 'resumed'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type OpenCodeExternalBridgeEvent = Readonly<{
  sessionId: string;
  runId: string;
  sequence: number;
  kind: OpenCodeExternalEventKind;
}>;

type SessionIdPayload = Readonly<{ sessionID?: string; messageID?: string }>;

export type OpenCodeV1SessionInfo = Readonly<{
  sessionId: string;
  parentID?: string | null;
  directory?: string | null;
}>;

export type OpenCodeV1HookOptions = Readonly<{
  /** When set, events from another canonical workspace are ignored. */
  workspaceDirectories?: readonly string[];
  /** Optional session metadata lookup for workspace/parent isolation. */
  resolveSession?: (sessionId: string) => Promise<OpenCodeV1SessionInfo | null> | OpenCodeV1SessionInfo | null;
}>;

export type OpenCodeV1Hooks = Readonly<{
  'chat.message': (input: SessionIdPayload, output?: unknown) => Promise<void>;
  event: (input: Readonly<{ event: Readonly<{ type?: string; properties?: Record<string, unknown> }> }>) => Promise<void>;
}>;

export type OpenCodeV2Event = Readonly<{
  type?: string;
  id?: string;
  location?: Readonly<{ directory?: string }>;
  data?: Record<string, unknown>;
}>;

export function bridgeInvocation(
  options: Readonly<{ bridge?: string; bridgeArgs?: readonly string[]; source?: string; root?: string }>,
  event: OpenCodeExternalBridgeEvent,
): { file: string; args: string[] } {
  if (typeof options.bridge !== 'string' || !isAbsolute(options.bridge)) {
    throw new Error('SourcePet requires an absolute bridge path');
  }
  const prefix = options.bridgeArgs ?? [];
  if (!Array.isArray(prefix) || !prefix.every((value) => typeof value === 'string')) {
    throw new Error('SourcePet bridgeArgs must be strings');
  }
  const args = [
    ...prefix,
    'emit',
    '--source',
    options.source ?? 'opencode',
    '--session',
    event.sessionId,
    '--run',
    event.runId,
    '--sequence',
    String(event.sequence),
    '--kind',
    event.kind,
  ];
  if (options.root) args.push('--root', options.root);
  return { file: options.bridge, args };
}

const v1Runtime = new Function(
  'randomUUID',
  'realpathSync',
  'resolve',
  `${OPENCODE_V1_HOOKS_RUNTIME_SOURCE}\nreturn { createHooks };`,
)(randomUUID, realpathSync, resolve) as Readonly<{
  createHooks: (send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>, options?: OpenCodeV1HookOptions) => OpenCodeV1Hooks;
}>;

const v2Runtime = new Function(
  'realpathSync',
  'resolve',
  `${OPENCODE_V2_RUNTIME_SOURCE}\nreturn { createV2Mapper, createLocationFilter };`,
)(realpathSync, resolve) as Readonly<{
  createV2Mapper: (send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>) => (event: OpenCodeV2Event) => Promise<void>;
  createLocationFilter: (directory: string, getSession: (sessionId: string) => Promise<unknown>) => (event: OpenCodeV2Event) => Promise<boolean>;
}>;

/**
 * OpenCode v1 plugin contract. Only native terminal assistant evidence can complete a run:
 * session.idle, disconnects, missing sessions and session.deleted never infer success.
 * No message content leaves the process. Behavior is evaluated from the same canonical
 * runtime source that is embedded in exported .mjs packages.
 */
export function createOpenCodeV1Hooks(
  send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>,
  options: OpenCodeV1HookOptions = {},
): OpenCodeV1Hooks {
  return v1Runtime.createHooks(send, options);
}

/** OpenCode 2.2.6 server plugin mapper. Duplicate event IDs never restart or finish another run. */
export function createOpenCodeV2Mapper(
  send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>,
): (event: OpenCodeV2Event) => Promise<void> {
  return v2Runtime.createV2Mapper(send);
}

export function createOpenCodeV2LocationFilter(
  directory: string,
  getSession: (sessionId: string) => Promise<unknown>,
): (event: OpenCodeV2Event) => Promise<boolean> {
  return v2Runtime.createLocationFilter(directory, getSession);
}
