/**
 * Canonical OpenCode v1/v2 plugin event semantics shared by:
 * - exported standalone .mjs packages in sourceExport.ts
 * - the TypeScript contract wrappers in opencodePlugins.ts (tested in-process)
 *
 * Keep these sources dependency-free apart from the identifiers injected by the
 * surrounding module/loader (randomUUID, realpathSync, resolve). Only bounded
 * status metadata (session/run/sequence/kind) ever leaves the plugin.
 */
export const OPENCODE_V1_HOOKS_RUNTIME_SOURCE = `
function canonicalDirectory(directory) {
  try { return realpathSync(directory); } catch { return resolve(directory); }
}
function readString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}
function readRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function createHooks(send, options = {}) {
  const runs = new Map();
  const sessions = new Map();
  const localSessions = new Set();
  const seenMessageIds = new Set();
  const seenCompletedMessageIds = new Set();
  const workspaceDirectories = new Set((options.workspaceDirectories ?? [])
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .map((value) => canonicalDirectory(value)));
  let queue = Promise.resolve();

  const rememberSession = (info) => {
    const previous = sessions.get(info.sessionId);
    sessions.set(info.sessionId, {
      sessionId: info.sessionId,
      parentID: info.parentID !== undefined ? info.parentID : previous?.parentID,
      directory: info.directory !== undefined ? info.directory : previous?.directory,
    });
    if (sessions.size > 1000) sessions.delete(sessions.keys().next().value);
  };
  const getSessionInfo = async (sessionId) => {
    const cached = sessions.get(sessionId);
    if (cached && (cached.directory !== undefined || cached.parentID !== undefined)) return cached;
    if (!options.resolveSession) return cached ?? null;
    try {
      const resolved = await options.resolveSession(sessionId);
      if (resolved) {
        rememberSession(resolved);
        return sessions.get(sessionId) ?? resolved;
      }
    } catch {}
    return null;
  };
  const resolveRootSessionId = async (sessionId) => {
    let current = sessionId;
    for (let depth = 0; depth < 8; depth += 1) {
      const info = await getSessionInfo(current);
      if (!info?.parentID || info.parentID === current) break;
      current = info.parentID;
    }
    return current;
  };
  const workspaceAllows = async (sessionId, explicitDirectory) => {
    if (workspaceDirectories.size === 0) return true;
    if (explicitDirectory) return workspaceDirectories.has(canonicalDirectory(explicitDirectory));
    if (localSessions.has(sessionId)) return true;
    const info = await getSessionInfo(sessionId);
    if (info?.directory) return workspaceDirectories.has(canonicalDirectory(info.directory));
    return false;
  };
  const emit = (rootSessionId, kind) => {
    if (kind === 'started') runs.set(rootSessionId, { runId: randomUUID(), sequence: 0, permissions: new Set() });
    const run = runs.get(rootSessionId);
    if (!run) return queue;
    const event = { sessionId: rootSessionId, runId: run.runId, sequence: ++run.sequence, kind };
    queue = queue.then(() => send(event)).catch(() => {
      console.error('[SourcePet] state delivery failed');
    });
    if (kind === 'completed' || kind === 'failed' || kind === 'cancelled') runs.delete(rootSessionId);
    return queue;
  };
  const rememberSeen = (set, key) => {
    if (set.has(key)) return false;
    set.add(key);
    if (set.size > 4096) set.delete(set.values().next().value);
    return true;
  };
  const observeEventSession = (properties) => {
    const info = readRecord(properties.info);
    const id = readString(info?.id) ?? readString(info?.sessionID) ?? readString(properties.sessionID);
    if (!id) return;
    const parentID = readString(info?.parentID);
    const directory = readString(info?.directory)
      ?? readString(readRecord(info?.path)?.cwd)
      ?? readString(readRecord(info?.path)?.root)
      ?? readString(readRecord(properties.location)?.directory);
    if (parentID !== null || directory !== null || properties.info !== undefined) {
      rememberSession({ sessionId: id, parentID: parentID ?? null, ...(directory ? { directory } : {}) });
    }
  };

  return {
    'chat.message': async (input) => {
      const rawId = readString(input?.sessionID);
      if (!rawId) return;
      const messageId = readString(input?.messageID);
      if (messageId && !rememberSeen(seenMessageIds, rawId + ':' + messageId)) return;
      if (!(await workspaceAllows(rawId))) return;
      localSessions.add(rawId);
      if (localSessions.size > 1000) localSessions.delete(localSessions.values().next().value);
      const rootId = await resolveRootSessionId(rawId);
      if (rootId !== rawId) {
        localSessions.add(rootId);
        return;
      }
      await emit(rootId, 'started');
    },
    event: async ({ event }) => {
      const type = event?.type;
      const properties = event?.properties ?? {};
      observeEventSession(properties);
      const info = readRecord(properties.info);
      const rawId = readString(properties.sessionID) ?? readString(info?.sessionID) ?? readString(info?.id);
      if (!rawId) return;
      const explicitDirectory = readString(info?.directory)
        ?? readString(readRecord(info?.path)?.cwd)
        ?? readString(readRecord(info?.path)?.root)
        ?? readString(readRecord(properties.location)?.directory);
      if (!(await workspaceAllows(rawId, explicitDirectory))) return;
      const rootId = await resolveRootSessionId(rawId);
      const isChild = rootId !== rawId;

      if (type === 'permission.updated' || type === 'permission.asked') {
        if (isChild) localSessions.add(rootId);
        const run = runs.get(rootId);
        if (!run) return;
        const permissionId = readString(properties.id) ?? readString(info?.id) ?? '__anonymous__';
        if (run.permissions.has(permissionId)) return;
        run.permissions.add(permissionId);
        await emit(rootId, 'waiting');
      } else if (type === 'permission.replied') {
        const run = runs.get(rootId);
        if (!run) return;
        const requestId = readString(properties.permissionID)
          ?? readString(properties.requestID)
          ?? readString(properties.id)
          ?? '__anonymous__';
        if (!run.permissions.delete(requestId) || run.permissions.size) return;
        await emit(rootId, 'resumed');
      } else if (type === 'message.updated') {
        if (isChild) return;
        const message = info ?? readRecord(properties.message);
        if (!message || message.role !== 'assistant') return;
        const run = runs.get(rootId);
        if (!run) return;
        const messageId = readString(message.id) ?? '';
        const error = readRecord(message.error);
        if (error) {
          if (messageId && !rememberSeen(seenCompletedMessageIds, rootId + ':' + messageId)) return;
          const errorName = readString(error.name);
          await emit(rootId, errorName === 'MessageAbortedError' ? 'cancelled' : 'failed');
          return;
        }
        const time = readRecord(message.time);
        const completed = typeof time?.completed === 'number' && Number.isFinite(time.completed);
        if (!completed || message.finish !== 'stop') return;
        if (messageId && !rememberSeen(seenCompletedMessageIds, rootId + ':' + messageId)) return;
        await emit(rootId, 'completed');
      } else if (type === 'session.error') {
        if (isChild) return;
        const errorName = readString(readRecord(properties.error)?.name);
        await emit(rootId, errorName === 'MessageAbortedError' ? 'cancelled' : 'failed');
      }
      // session.idle, session.status, session.deleted, disconnect and missing sessions never
      // imply success; the task remains last-known/stale until a native terminal event arrives.
    },
  };
}
`;

export const OPENCODE_V2_RUNTIME_SOURCE = `
const lifecycle = {
  'session.execution.started': 'started',
  'session.execution.succeeded': 'completed',
  'session.execution.failed': 'failed',
  'session.execution.interrupted': 'cancelled',
  'permission.asked': 'waiting',
  'permission.replied': 'resumed',
};
function canonicalDirectory(directory) {
  try { return realpathSync(directory); } catch { return resolve(directory); }
}
function createV2Mapper(send) {
  const runs = new Map();
  const seen = new Set();
  return async (event) => {
    const kind = event && typeof event.type === 'string' ? lifecycle[event.type] : undefined;
    const sessionId = typeof event?.data?.sessionID === 'string' && event.data.sessionID ? event.data.sessionID : undefined;
    if (!kind || !sessionId || typeof event?.id !== 'string' || !event.id || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 4096) seen.delete(seen.values().next().value);
    if (kind === 'started') {
      runs.set(sessionId, { runId: event.id, sequence: 0, permissions: new Set() });
      if (runs.size > 1000) runs.delete(runs.keys().next().value);
    }
    const run = runs.get(sessionId);
    if (!run) return;
    if (kind === 'waiting') {
      if (typeof event.data?.id !== 'string' || !event.data.id) return;
      if (run.permissions.has(event.data.id)) return;
      run.permissions.add(event.data.id);
    }
    if (kind === 'resumed') {
      const requestId = typeof event.data?.requestID === 'string' ? event.data.requestID : '';
      if (!run.permissions.delete(requestId) || run.permissions.size) return;
    }
    const mapped = { sessionId, runId: run.runId, sequence: ++run.sequence, kind };
    if (kind === 'completed' || kind === 'failed' || kind === 'cancelled') runs.delete(sessionId);
    await send(mapped);
  };
}
function createLocationFilter(directory, getSession) {
  const ownDirectory = canonicalDirectory(directory);
  const cache = new Map();
  const readMeta = async (id) => {
    if (cache.has(id)) return cache.get(id);
    let session = null;
    try {
      const response = await getSession(id);
      session = response?.data ?? response ?? null;
    } catch {}
    const rawDirectory = typeof session?.location?.directory === 'string' && session.location.directory.trim()
      ? session.location.directory
      : null;
    const parentID = typeof session?.parentID === 'string' && session.parentID.trim()
      ? session.parentID.trim()
      : null;
    const meta = { directory: rawDirectory, parentID };
    cache.set(id, meta);
    if (cache.size > 1000) cache.delete(cache.keys().next().value);
    return meta;
  };
  return async (event) => {
    const location = typeof event?.location?.directory === 'string' && event.location.directory.trim()
      ? event.location.directory
      : null;
    if (location && canonicalDirectory(location) !== ownDirectory) return false;
    const id = typeof event?.data?.sessionID === 'string' && event.data.sessionID ? event.data.sessionID : undefined;
    if (!id) return Boolean(location);
    const meta = await readMeta(id);
    // A sub-session is part of its parent conversation and must never become its own capsule or
    // report a terminal execution state as the parent's completion.
    if (meta.parentID) return false;
    if (meta.directory) return canonicalDirectory(meta.directory) === ownDirectory;
    return Boolean(location);
  };
}
`;
