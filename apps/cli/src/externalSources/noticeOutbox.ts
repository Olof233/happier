import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Notice } from './notifications';

type StoredNoticeOutbox = Readonly<{ version: 1; notices: Notice[] }>;

const NOTICE_KINDS = new Set(['completed', 'failed', 'cancelled', 'waiting', 'unconfirmed']);

function isBoundedNonEmptyString(value: unknown, maxBytes = 4096): value is string {
  return typeof value === 'string'
    && value.length > 0
    && Buffer.byteLength(value) <= maxBytes;
}

function isNonEmptyString(value: unknown, maxBytes = 4096): value is string {
  return isBoundedNonEmptyString(value, maxBytes) && !value.includes('\0');
}

function validateStoredNotice(value: unknown): Notice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid notice outbox');
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => ![
    'key', 'sourceId', 'sourceAdapter', 'sessionId', 'sessionKey', 'runId',
    'kind', 'sequence', 'sourceName', 'title', 'localChatSessionId', 'localChatRunSequence',
  ].includes(key))) throw new Error('Invalid notice outbox');
  if (
    !isNonEmptyString(record.key)
    || !isNonEmptyString(record.sourceId, 1024)
    || !isNonEmptyString(record.sourceAdapter, 200)
    || !isNonEmptyString(record.sessionId, 1024)
    || !isBoundedNonEmptyString(record.sessionKey)
    || !isNonEmptyString(record.runId, 1024)
    || typeof record.kind !== 'string'
    || !NOTICE_KINDS.has(record.kind)
    || !Number.isSafeInteger(record.sequence)
    || (record.sequence as number) < 1
    || !isNonEmptyString(record.sourceName, 500)
  ) throw new Error('Invalid notice outbox');
  if (record.title !== undefined && !isNonEmptyString(record.title, 500)) {
    throw new Error('Invalid notice outbox');
  }
  if (record.localChatSessionId !== undefined && !isNonEmptyString(record.localChatSessionId, 200)) {
    throw new Error('Invalid notice outbox');
  }
  if (
    record.localChatRunSequence !== undefined
    && (!Number.isSafeInteger(record.localChatRunSequence) || (record.localChatRunSequence as number) < 1)
  ) {
    throw new Error('Invalid notice outbox');
  }
  return {
    key: record.key,
    sourceId: record.sourceId,
    sourceAdapter: record.sourceAdapter,
    sessionId: record.sessionId,
    sessionKey: record.sessionKey,
    runId: record.runId,
    kind: record.kind as Notice['kind'],
    sequence: record.sequence as number,
    sourceName: record.sourceName,
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.localChatSessionId === undefined ? {} : { localChatSessionId: record.localChatSessionId }),
    ...(record.localChatRunSequence === undefined ? {} : { localChatRunSequence: record.localChatRunSequence as number }),
  };
}

function validateStoredOutbox(input: unknown, limit: number): Notice[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid notice outbox');
  const record = input as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2
    || record.version !== 1
    || !Array.isArray(record.notices)
    || record.notices.length > limit
  ) throw new Error('Invalid notice outbox');
  return record.notices.map(validateStoredNotice);
}

async function readOutbox(filePath: string, limit: number): Promise<Notice[]> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return validateStoredOutbox(JSON.parse(raw), limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function writeOutbox(filePath: string, notices: Notice[]): Promise<void> {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(
      temporary,
      JSON.stringify({ version: 1, notices } satisfies StoredNoticeOutbox),
      { mode: 0o600, flag: 'wx' },
    );
    await rename(temporary, filePath);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/** Durable pending-notice handoff between the daemon ledger and desktop UI polling. */
export class NoticeOutbox {
  private readonly filePath: string;
  private readonly limit: number;

  constructor(root: string, limit = 1000) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid notice outbox limit');
    this.filePath = path.join(root, 'notice-outbox.json');
    this.limit = limit;
  }

  async append(notice: Notice): Promise<void> {
    const validated = validateStoredNotice(notice);
    const current = await readOutbox(this.filePath, this.limit);
    if (current.some((entry) => entry.key === validated.key)) return;
    if (current.length + 1 > this.limit) throw new Error('Notice outbox limit exceeded');
    await writeOutbox(this.filePath, [...current, validated]);
  }

  async take(): Promise<Notice[]> {
    const current = await readOutbox(this.filePath, this.limit);
    if (current.length === 0) return [];
    await writeOutbox(this.filePath, []);
    return current;
  }

  /** Drop queued notices that must never be replayed after preferences change or a session is read. */
  async clear(): Promise<void> {
    try {
      await unlink(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
