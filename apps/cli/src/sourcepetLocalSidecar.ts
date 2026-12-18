#!/usr/bin/env node
import './utils/sourcepet/sourcepetLocalProcessModeBootstrap';
import { isSourcePetLocalExplicitEntrypoint } from '@/utils/sourcepet/sourcepetLocalProcessMode';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  DaemonPetImportAccountPackageRequestV1Schema,
  EXTERNAL_SOURCES_RPC_METHODS,
  LOCAL_CHAT_RPC_METHODS,
  PET_DAEMON_RPC_METHODS,
} from '@happier-dev/protocol';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createPetPackageDiscoveryCache } from '@/pets/discovery/petPackageDiscoveryCache';
import { handleDiscoverPets } from '@/pets/rpc/handleDiscoverPets';
import { handleForgetLocalPetPackage } from '@/pets/rpc/handleForgetLocalPetPackage';
import { handleImportLocalPetPackage } from '@/pets/rpc/handleImportPetPackage';
import { handleInspectLocalDirectoryPetPackage } from '@/pets/rpc/handleInspectLocalDirectoryPetPackage';
import { handleReadPetPreviewAsset } from '@/pets/rpc/handleReadPetAsset';
import { handleValidatePetPackage } from '@/pets/rpc/handleValidatePetPackage';
import { createPetRpcRateLimiter } from '@/pets/rpc/petRpcRateLimiter';
import { validatePetPackage } from '@/pets/validation/validatePetPackage';
import { importPinnedInbox } from '@/externalSources/importInbox';
import { registerExternalSourcesRpcHandlers } from '@/externalSources/rpcHandlers';
import { runExternalSourcesBridgeFromArgv } from '@/externalSources/bridgeEntry';
import type { ExternalSourcesServiceDeps } from '@/externalSources/service';
import type { SourceObservationOptions } from '@/externalSources/sourceMonitor';
import { claudeDesktopSessionsRoot } from '@/externalSources/claudeDesktopSessions';
import { claudeCoworkSessionsRoot } from '@/externalSources/claudeCoworkSessions';
import { frontmostApplicationPath } from '@/externalSources/frontmostApp';
import { resolveCliHappyHomeDir } from '@/utils/path/resolveCliHappyHomeDir';
import { LocalChatRuntime, type LocalChatBackendFactory } from '@/localChat/runtime';

type LocalHandler = (raw: unknown) => Promise<unknown>;

function hasNonEmptyEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = env[key];
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Hidden automation is selected by the desktop shell's isolated data root, or by the hidden
 * audit channel used by native test harnesses. Every hidden mode must keep the sidecar away from
 * real host applications (discovery, authentication probes and launching).
 */
export function isSourcePetHiddenAutomation(env: NodeJS.ProcessEnv = process.env): boolean {
  return hasNonEmptyEnv(env, 'SOURCEPET_DATA_ROOT')
    || hasNonEmptyEnv(env, 'HAPPIER_TAURI_HIDDEN_AUDIT_FILE')
    || hasNonEmptyEnv(env, 'SOURCEPET_HIDDEN_AUTOMATION');
}

export type SourcePetLocalSidecarOptions = Readonly<{
  localChat?: Readonly<{
    root?: string;
    env?: Readonly<Record<string, string | undefined>>;
    emitEvent?: (event: unknown) => void;
    createBackend?: LocalChatBackendFactory;
    now?: () => number;
  }>;
  pet?: Readonly<{
    discoveryCache?: ReturnType<typeof createPetPackageDiscoveryCache>;
    rateLimiter?: ReturnType<typeof createPetRpcRateLimiter>;
    managedRoot?: string;
    happyHomeDir?: string;
    activeServerDir?: string;
    env?: NodeJS.ProcessEnv;
  }>;
  externalSources?: Readonly<{
    root?: string;
    deps?: ExternalSourcesServiceDeps;
    bridgePath?: string;
  }>;
}>;

export type SourcePetLocalSidecarRequest = Readonly<{
  id: string | number;
  method: string;
  payload?: unknown;
}>;

export type SourcePetLocalSidecarResponse =
  | Readonly<{ id: string | number; ok: true; result: unknown }>
  | Readonly<{ id: string | number; ok: false; error: Readonly<{ code: string; message: string }> }>;

/**
 * The sole handler table for the desktop-local sidecar. Only deterministic pet and external
 * source operations are reachable; there is no generic command, shell, or arbitrary path API.
 */
export function createSourcePetLocalSidecarHandlers(
  options: SourcePetLocalSidecarOptions = {},
): ReadonlyMap<string, LocalHandler> {
  return createSourcePetLocalSidecarRuntime(options).handlers;
}

export function createSourcePetLocalSidecarRuntime(
  options: SourcePetLocalSidecarOptions = {},
): Readonly<{
  handlers: ReadonlyMap<string, LocalHandler>;
  dispose: () => Promise<void>;
}> {
  const handlers = new Map<string, LocalHandler>();
  const discoveryCache = options.pet?.discoveryCache ?? createPetPackageDiscoveryCache();
  const rateLimiter = options.pet?.rateLimiter ?? createPetRpcRateLimiter();
  const managedRoot = options.pet?.managedRoot;
  const optionEnv = options.pet?.env;
  const hiddenAutomation = isSourcePetHiddenAutomation(process.env)
    || (optionEnv !== undefined && isSourcePetHiddenAutomation(optionEnv));
  const hiddenRoot = hiddenAutomation
    ? (hasNonEmptyEnv(process.env, 'SOURCEPET_DATA_ROOT')
      ? process.env.SOURCEPET_DATA_ROOT!.trim()
      : optionEnv && hasNonEmptyEnv(optionEnv, 'SOURCEPET_DATA_ROOT')
        ? optionEnv.SOURCEPET_DATA_ROOT!.trim()
        : hasNonEmptyEnv(process.env, 'HAPPIER_TAURI_HIDDEN_AUDIT_FILE')
          ? dirname(process.env.HAPPIER_TAURI_HIDDEN_AUDIT_FILE!.trim())
          : optionEnv && hasNonEmptyEnv(optionEnv, 'HAPPIER_TAURI_HIDDEN_AUDIT_FILE')
            ? dirname(optionEnv.HAPPIER_TAURI_HIDDEN_AUDIT_FILE!.trim())
            : join(tmpdir(), 'sourcepet-hidden-automation'))
    : null;
  const localHappyHomeDir = options.pet?.happyHomeDir
    ?? (hiddenRoot ? join(hiddenRoot, 'home', '.happier') : resolveCliHappyHomeDir(process.env));
  // Local desktop has no account/relay server association: keep connected-service pet discovery
  // scoped to a deterministic local directory instead of reading old CLI server settings.
  const happyHomeDir = localHappyHomeDir;
  const activeServerDir = options.pet?.activeServerDir ?? join(localHappyHomeDir, 'servers', 'local');
  const env: NodeJS.ProcessEnv | undefined = hiddenRoot
    ? {
      ...process.env,
      ...(optionEnv ?? {}),
      // Hidden automation must never discover the host user's Codex/Claude material.
      HOME: join(hiddenRoot, 'home'),
      HAPPIER_HOME_DIR: join(hiddenRoot, 'home'),
      CODEX_HOME: join(hiddenRoot, 'sourcepet', 'codex'),
      SOURCEPET_CODEX_HOME: join(hiddenRoot, 'sourcepet', 'codex'),
      SOURCEPET_CLAUDE_HOME: join(hiddenRoot, 'sourcepet', 'claude'),
      SOURCEPET_CLAUDE_DESKTOP_SESSIONS: join(hiddenRoot, 'sourcepet', 'claude-desktop'),
      SOURCEPET_CLAUDE_COWORK_SESSIONS: join(hiddenRoot, 'sourcepet', 'claude-cowork'),
      CLAUDE_CONFIG_DIR: join(hiddenRoot, 'sourcepet', 'claude'),
    }
    : optionEnv;
  const hiddenSourceObservation: SourceObservationOptions | undefined = hiddenAutomation
    ? {
      ...(env?.SOURCEPET_CODEX_HOME ? { codexHome: env.SOURCEPET_CODEX_HOME } : {}),
      ...(env?.SOURCEPET_CLAUDE_HOME ? { claudeHome: env.SOURCEPET_CLAUDE_HOME } : {}),
      ...(env?.SOURCEPET_CLAUDE_DESKTOP_SESSIONS ? { claudeDesktopSessionsRoot: env.SOURCEPET_CLAUDE_DESKTOP_SESSIONS } : {}),
      ...(env?.SOURCEPET_CLAUDE_COWORK_SESSIONS ? { claudeCoworkSessionsRoot: env.SOURCEPET_CLAUDE_COWORK_SESSIONS } : {}),
      focus: { enabled: false },
    }
    : undefined;
  const localDeps = {
    discoveryCache,
    rateLimiter,
    ...(managedRoot ? { managedRoot } : {}),
  };
  handlers.set(PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES, (raw) => handleDiscoverPets(raw, {
    discoveryCache,
    rateLimiter,
    ...(happyHomeDir ? { happyHomeDir } : {}),
    ...(activeServerDir ? { activeServerDir } : {}),
    ...(env ? { env } : {}),
  }));
  handlers.set(PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE, (raw) => handleValidatePetPackage(raw, {
    rateLimiter,
  }));
  handlers.set(PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE, (raw) => handleImportLocalPetPackage(raw, localDeps));
  handlers.set(PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE, (raw) => handleForgetLocalPetPackage(raw, localDeps));
  handlers.set(PET_DAEMON_RPC_METHODS.INSPECT_LOCAL_DIRECTORY, (raw) => handleInspectLocalDirectoryPetPackage(raw, localDeps));
  handlers.set(PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET, (raw) => handleReadPetPreviewAsset(raw, localDeps));
  handlers.set('pets.prepareAccountImport', async (raw) => {
    const parsed = DaemonPetImportAccountPackageRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    const cached = discoveryCache.get(parsed.data.sourceKey);
    if (!cached) {
      return { ok: false, errorCode: 'not_found', error: 'Pet package source was not found.' };
    }
    const validation = await validatePetPackage({ packagePath: cached.packagePath, strict: true });
    if (!validation.ok) {
      return { ok: false, errorCode: 'validation_failed', error: 'Pet package validation failed.' };
    }
    const spritesheetBytes = await readFile(validation.spritesheetPath);
    const digest = `sha256:${createHash('sha256').update(spritesheetBytes).digest('hex')}`;
    return {
      ok: true,
      request: {
        manifest: validation.manifest,
        spritesheet: {
          mediaType: validation.mediaType,
          encoding: 'base64',
          data: spritesheetBytes.toString('base64'),
          sizeBytes: spritesheetBytes.byteLength,
          digest,
        },
        origin: { kind: 'manualImport' },
      },
    };
  });

  const externalHandlers = new Map<string, LocalHandler>();
  const registry = {
    registerHandler(method: string, handler: LocalHandler) {
      externalHandlers.set(method, handler);
    },
  } as unknown as RpcHandlerManager;
  const hiddenAutomationDeps: ExternalSourcesServiceDeps = hiddenAutomation
    ? {
      // Hidden automation must never inspect host applications, run host CLI status
      // commands, or ask the OS to open one.
      inspectApplication: async () => {
        throw new Error('Hidden automation external application inspection is disabled.');
      },
      resolveInstalledApplication: async () => undefined,
      openExternal: async () => false,
      inspectAuthentication: async (adapter, profile) => ({
        adapter,
        entrypoint: profile.entrypoint,
        ...(profile.cliPath === undefined ? {} : { cliPath: profile.cliPath }),
        state: 'error',
        code: 'spawn-error',
        checkedAt: Date.now() / 1000,
      }),
      ...(hiddenSourceObservation ? { sourceObservation: hiddenSourceObservation } : {}),
    }
    : {};
  const baseExternalDeps = options.externalSources?.deps ?? {};
  const externalDeps: ExternalSourcesServiceDeps = {
    ...baseExternalDeps,
    bridgeExecutablePath: options.externalSources?.bridgePath
      ?? baseExternalDeps.bridgeExecutablePath
      ?? process.execPath,
    // Hidden guards are spread last so injected test/caller deps cannot bypass them.
    ...hiddenAutomationDeps,
    // The compiled desktop sidecar has no Node/tsx worker executable. Run the same pinned
    // owner in-process under the sidecar's serialized request queue instead of spawning a
    // process on every poll; restore cwd defensively after the pinned traversal completes.
    ...((options.pet?.managedRoot || options.pet?.happyHomeDir)
      ? {
        legacyMigration: {
          ...(options.pet?.managedRoot ? { managedRoot: options.pet.managedRoot } : {}),
          ...(options.pet?.happyHomeDir ? { happyHomeDir: options.pet.happyHomeDir } : {}),
        },
      }
      : {}),
    importInbox: baseExternalDeps.importInbox ?? (async (externalRoot, sourceId, destinationRoot, afterCursor) => {
      const previousCwd = process.cwd();
      try {
        return await importPinnedInbox(externalRoot, sourceId, destinationRoot, afterCursor);
      } finally {
        try {
          process.chdir(previousCwd);
        } catch {
          // The original working directory may have been removed; later operations use absolute paths.
        }
      }
    }),
  };
  const service = registerExternalSourcesRpcHandlers({
    rpcHandlerManager: registry,
    ...(options.externalSources?.root ? { root: options.externalSources.root } : {}),
    deps: externalDeps,
  });
  for (const method of Object.values(EXTERNAL_SOURCES_RPC_METHODS)) {
    const handler = externalHandlers.get(method);
    if (handler) handlers.set(method, handler);
  }
  const localChatRoot = options.localChat?.root
    ?? join(localHappyHomeDir, 'local-chat');
  const localChatEventSink = options.localChat?.emitEvent;
  const localChat = new LocalChatRuntime({
    root: localChatRoot,
    ...(options.localChat?.env ? { env: options.localChat.env } : hiddenRoot && env ? { env } : {}),
    emitEvent: (event: any) => {
      if (event && event.type === 'session.updated' && event.session) {
        service.observeLocalChatSession(event.session);
      }
      localChatEventSink?.(event);
    },
    ...(options.localChat?.createBackend ? { createBackend: options.localChat.createBackend } : {}),
    ...(options.localChat?.now ? { now: options.localChat.now } : {}),
  });
  for (const method of Object.values(LOCAL_CHAT_RPC_METHODS)) {
    const handler = localChat.handlerFor(method);
    if (handler) handlers.set(method, handler);
  }
  return {
    handlers,
    dispose: async () => {
      service.dispose();
      await localChat.dispose();
    },
  };
}

function createRequestHandlerFromHandlers(
  handlers: ReadonlyMap<string, LocalHandler>,
): (request: SourcePetLocalSidecarRequest) => Promise<SourcePetLocalSidecarResponse> {
  return async (request) => {
    const handler = handlers.get(request.method);
    if (!handler) {
      return {
        id: request.id,
        ok: false,
        error: { code: 'unsupported_method', message: 'Unsupported local source operation.' },
      };
    }
    try {
      const result = await handler(request.payload);
      return { id: request.id, ok: true, result };
    } catch {
      return {
        id: request.id,
        ok: false,
        error: { code: 'internal_error', message: 'Local source operation failed.' },
      };
    }
  };
}

export function createSourcePetLocalSidecarRequestHandler(
  options: SourcePetLocalSidecarOptions = {},
): (request: SourcePetLocalSidecarRequest) => Promise<SourcePetLocalSidecarResponse> {
  return createRequestHandlerFromHandlers(createSourcePetLocalSidecarHandlers(options));
}

function isRequest(value: unknown): value is SourcePetLocalSidecarRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const id = record.id;
  const validId = (typeof id === 'string' && id.length > 0 && id.length <= 128)
    || (typeof id === 'number' && Number.isFinite(id));
  return validId
    && typeof record.method === 'string'
    && record.method.length > 0
    && record.method.length <= 200
    && Object.keys(record).every((key) => key === 'id' || key === 'method' || key === 'payload');
}

export async function runSourcePetLocalSidecar(
  io: Readonly<{
    input?: NodeJS.ReadableStream;
    output?: Pick<NodeJS.WritableStream, 'write'>;
    options?: SourcePetLocalSidecarOptions;
    signal?: AbortSignal;
  }> = {},
): Promise<void> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const runtime = createSourcePetLocalSidecarRuntime({
    ...io.options,
    localChat: {
      ...io.options?.localChat,
      emitEvent: (event) => {
        output.write(`${JSON.stringify({ event: 'localChat', payload: event })}\n`);
      },
    },
  });
  const handleRequest = createRequestHandlerFromHandlers(runtime.handlers);
  const writeResponse = (response: SourcePetLocalSidecarResponse) => {
    output.write(`${JSON.stringify(response)}\n`);
  };
  const rl = createInterface({ input, crlfDelay: Infinity });
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  const closeInput = () => {
    if (closed) return;
    closed = true;
    try {
      rl.close();
    } catch {
      // Already closed.
    }
  };
  const onAbort = () => closeInput();
  const closedPromise = new Promise<void>((resolve) => {
    rl.once('close', () => resolve());
  });
  if (io.signal?.aborted) closeInput();
  else io.signal?.addEventListener('abort', onAbort, { once: true });
  rl.on('line', (line) => {
    queue = queue.then(async () => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeResponse({
          id: 'invalid',
          ok: false,
          error: { code: 'invalid_request', message: 'Invalid local source request.' },
        });
        return;
      }
      if (!isRequest(parsed)) {
        writeResponse({
          id: typeof (parsed as { id?: unknown })?.id === 'string' || typeof (parsed as { id?: unknown })?.id === 'number'
            ? (parsed as { id: string | number }).id
            : 'invalid',
          ok: false,
          error: { code: 'invalid_request', message: 'Invalid local source request.' },
        });
        return;
      }
      writeResponse(await handleRequest(parsed));
    }).catch(() => {
      // Keep serving later requests even if one write fails.
    });
  });
  try {
    await closedPromise;
    await queue;
  } finally {
    io.signal?.removeEventListener('abort', onAbort);
    await runtime.dispose();
  }
}

function productionSourceObservation(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): SourceObservationOptions {
  const hidden = isSourcePetHiddenAutomation(env);
  const home = hidden ? '' : homedir();
  const codexHome = env.SOURCEPET_CODEX_HOME?.trim() || (hidden ? undefined : home);
  const claudeHome = env.SOURCEPET_CLAUDE_HOME?.trim() || (hidden ? undefined : home);
  const desktopRoot = env.SOURCEPET_CLAUDE_DESKTOP_SESSIONS?.trim()
    || (hidden ? undefined : claudeDesktopSessionsRoot(platform, home));
  const coworkRoot = env.SOURCEPET_CLAUDE_COWORK_SESSIONS?.trim()
    || (hidden ? undefined : claudeCoworkSessionsRoot(platform, home));
  return {
    ...(codexHome ? { codexHome } : {}),
    ...(claudeHome ? { claudeHome } : {}),
    ...(desktopRoot ? { claudeDesktopSessionsRoot: desktopRoot } : {}),
    ...(coworkRoot ? { claudeCoworkSessionsRoot: coworkRoot } : {}),
    focus: hidden
      ? { enabled: false }
      : {
        enabled: platform === 'darwin',
        frontmostApplicationPath: () => frontmostApplicationPath(platform),
      },
  };
}

export async function runSourcePetLocalSidecarProcess(): Promise<void> {
  // The same compiled helper is also the hook/plugin bridge entry; dispatch --bridge before
  // entering the JSON-lines protocol so it is reachable without Node, tsx or a repository.
  if (await runExternalSourcesBridgeFromArgv(process.argv.slice(2))) {
    return;
  }
  // The protocol owns stdout. Route accidental diagnostic logs to stderr so they cannot corrupt
  // JSON-lines responses.
  console.log = (...args: unknown[]) => {
    process.stderr.write(`${args.map(String).join(' ')}\n`);
  };
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    await runSourcePetLocalSidecar({
      signal: shutdown.signal,
      options: {
        externalSources: {
          deps: {
            sourceObservation: productionSourceObservation(),
          },
        },
      },
    });
  } finally {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
const isMain = !isSourcePetLocalExplicitEntrypoint() && (
  (import.meta as unknown as { main?: boolean }).main === true
  || (entrypoint.length > 0 && import.meta.url === entrypoint)
  || (entrypoint.length > 0 && fileURLToPath(import.meta.url) === process.argv[1])
);

if (isMain) {
  void runSourcePetLocalSidecarProcess().catch(() => {
    process.exitCode = 1;
  });
}
