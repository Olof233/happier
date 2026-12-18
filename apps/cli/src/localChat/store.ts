import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  LocalChatProviderConfigsV1Schema,
  LocalChatSessionV1Schema,
  type LocalChatProviderConfigsV1,
  type LocalChatSessionV1,
} from '@happier-dev/protocol';

const SESSION_FILE_VERSION = 1 as const;

export type PersistedLocalChatSession = Readonly<{
  v: typeof SESSION_FILE_VERSION;
  session: LocalChatSessionV1;
  handledRequestIds: readonly string[];
}>;

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return Boolean(error) && typeof error === 'object' && 'code' in (error as Record<string, unknown>);
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('Local chat storage directory is not a private directory.');
  }
  if (process.platform !== 'win32') {
    await chmod(directory, 0o700).catch(() => {});
  }
}

async function assertPrivateTarget(target: string): Promise<void> {
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error('Local chat storage target is not a private file.');
    }
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return;
    throw error;
  }
}

async function writePrivateJsonAtomically(target: string, value: unknown): Promise<void> {
  await assertPrivateTarget(target);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') {
      await chmod(temp, 0o600).catch(() => {});
    }
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export class LocalChatStore {
  readonly root: string;
  readonly sessionsDir: string;
  readonly configsFile: string;

  constructor(root: string) {
    this.root = root;
    this.sessionsDir = join(root, 'sessions');
    this.configsFile = join(root, 'provider-configs.json');
  }

  async initialize(): Promise<void> {
    await ensurePrivateDirectory(this.root);
    await ensurePrivateDirectory(this.sessionsDir);
  }

  private sessionPath(sessionId: string): string {
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(sessionId)) {
      throw new Error('Invalid local chat session identifier.');
    }
    return join(this.sessionsDir, `${sessionId}.json`);
  }

  async saveSession(session: LocalChatSessionV1, handledRequestIds: readonly string[]): Promise<void> {
    await this.initialize();
    const parsed = LocalChatSessionV1Schema.parse(session);
    const payload: PersistedLocalChatSession = {
      v: SESSION_FILE_VERSION,
      session: parsed,
      handledRequestIds: handledRequestIds.slice(-100),
    };
    await writePrivateJsonAtomically(this.sessionPath(parsed.id), payload);
  }

  async loadSessions(): Promise<Array<{ session: LocalChatSessionV1; handledRequestIds: string[] }>> {
    await this.initialize();
    let entries: string[] = [];
    try {
      entries = await readdir(this.sessionsDir);
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') return [];
      throw error;
    }
    const sessions: Array<{ session: LocalChatSessionV1; handledRequestIds: string[] }> = [];
    for (const entry of entries.sort()) {
      if (!entry.endsWith('.json') || entry.startsWith('.')) continue;
      const file = join(this.sessionsDir, entry);
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        const raw = JSON.parse(await readFile(file, 'utf8')) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const record = raw as Record<string, unknown>;
        const sessionCandidate = record.v === SESSION_FILE_VERSION && record.session && typeof record.session === 'object'
          ? record.session
          : raw;
        const parsed = LocalChatSessionV1Schema.safeParse(sessionCandidate);
        if (!parsed.success) continue;
        const requestIds = Array.isArray(record.handledRequestIds)
          ? record.handledRequestIds.filter((value): value is string => typeof value === 'string')
          : [];
        sessions.push({ session: parsed.data, handledRequestIds: requestIds });
      } catch {
        // A corrupt or unreadable session file is ignored without touching the rest of local history.
      }
    }
    return sessions;
  }

  async saveProviderConfigs(configs: LocalChatProviderConfigsV1): Promise<void> {
    await this.initialize();
    const parsed = LocalChatProviderConfigsV1Schema.parse(configs);
    await writePrivateJsonAtomically(this.configsFile, parsed);
  }

  async loadProviderConfigs(): Promise<LocalChatProviderConfigsV1> {
    await this.initialize();
    try {
      const info = await lstat(this.configsFile);
      if (!info.isFile() || info.isSymbolicLink()) {
        return LocalChatProviderConfigsV1Schema.parse({
          codex: {},
          'claude-code': {},
          opencode: {},
        });
      }
      const raw = JSON.parse(await readFile(this.configsFile, 'utf8')) as unknown;
      const parsed = LocalChatProviderConfigsV1Schema.safeParse(raw);
      if (parsed.success) return parsed.data;
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ENOENT') {
        // Fall through to defaults; corrupt provider config never blocks local chat startup.
      }
    }
    return LocalChatProviderConfigsV1Schema.parse({
      codex: {},
      'claude-code': {},
      opencode: {},
    });
  }
}
