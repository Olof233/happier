import { spawn } from 'node:child_process';
import { resolve as resolvePath } from 'node:path';

import {
  WorkspaceGitBaselineV1Schema,
  type WorkspaceGitBaselineV1,
  type WorkspaceHandoffFactsV1,
} from '@happier-dev/protocol';

export type GitCommandResult =
  | Readonly<{ ok: true; stdout: string }>
  | Readonly<{ ok: false; reason: 'timeout' | 'unavailable'; exitCode?: number }>;

export type GitCommandRunner = (
  args: readonly string[],
  options: Readonly<{ cwd: string; timeoutMs: number }>,
) => Promise<GitCommandResult>;

const DEFAULT_TIMEOUT_MS = 1500;
const DEFAULT_MAX_FILES = 100;
const MAX_FACTS_FILES = 200;
const MAX_BASELINE_FILES = 500;
const MAX_GIT_OUTPUT_BYTES = 512 * 1024;

function defaultGitRunner(args: readonly string[], options: Readonly<{ cwd: string; timeoutMs: number }>): Promise<GitCommandResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let bytes = 0;
    const stdoutChunks: Buffer[] = [];
    let child;
    const finish = (result: GitCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn('git', [...args], {
        cwd: options.cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          LC_ALL: 'C',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
        },
      });
    } catch {
      resolve({ ok: false, reason: 'unavailable' });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Best effort; finish below is still bounded by the close/error event.
      }
      finish({ ok: false, reason: 'timeout' });
    }, Math.max(1, Math.min(10_000, options.timeoutMs)));
    timer.unref?.();
    child.stdout.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > MAX_GIT_OUTPUT_BYTES) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({ ok: false, reason: 'unavailable' });
        return;
      }
      stdoutChunks.push(buffer);
    });
    child.stderr.on('data', () => undefined);
    child.on('error', () => finish({ ok: false, reason: 'unavailable' }));
    child.on('close', (code) => {
      if (timedOut) {
        finish({ ok: false, reason: 'timeout' });
        return;
      }
      if (code === 0) {
        finish({ ok: true, stdout: Buffer.concat(stdoutChunks).toString('utf8') });
        return;
      }
      finish({ ok: false, reason: 'unavailable', exitCode: typeof code === 'number' ? code : undefined });
    });
  });
}

function sanitizePathList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0 && entry.length <= 4000)
    .slice(0, MAX_BASELINE_FILES);
}

export function readWorkspaceGitBaselineV1(value: unknown): WorkspaceGitBaselineV1 | null {
  const parsed = WorkspaceGitBaselineV1Schema.safeParse(value);
  if (!parsed.success) return null;
  return {
    v: 1,
    head: parsed.data.head,
    staged: sanitizePathList(parsed.data.staged),
    unstaged: sanitizePathList(parsed.data.unstaged),
    untracked: sanitizePathList(parsed.data.untracked),
    ...(typeof parsed.data.workspacePath === 'string' ? { workspacePath: parsed.data.workspacePath } : {}),
    ...(parsed.data.truncated === true ? { truncated: true } : {}),
  };
}

function parsePorcelainStatus(stdout: string): {
  staged: string[];
  unstaged: string[];
  untracked: string[];
} {
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const untracked = new Set<string>();
  for (const token of stdout.split('\0')) {
    if (token.length < 4) continue;
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    if (!filePath) continue;
    if (xy === '??') {
      untracked.add(filePath);
      continue;
    }
    if (xy[0] && xy[0] !== ' ' && xy[0] !== '!') staged.add(filePath);
    if (xy[1] && xy[1] !== ' ' && xy[1] !== '!') unstaged.add(filePath);
  }
  return {
    staged: [...staged].sort(),
    unstaged: [...unstaged].sort(),
    untracked: [...untracked].sort(),
  };
}

function summarize(files: readonly string[], maxFiles: number): Readonly<{ count: number; files: string[] }> {
  return { count: files.length, files: files.slice(0, maxFiles) };
}

function normalizeWorkspacePath(workspacePath: string): string {
  return resolvePath(workspacePath);
}

type CollectedGitState =
  | Readonly<{
      status: 'ok';
      head: string | null;
      buckets: Readonly<{ staged: string[]; unstaged: string[]; untracked: string[] }>;
    }>
  | Readonly<{ status: 'not_git' | 'timeout' | 'unavailable' }>;

async function collectGitState(input: Readonly<{
  workspacePath: string;
  timeoutMs: number;
  runGit: GitCommandRunner;
}>): Promise<CollectedGitState> {
  const run = (args: readonly string[]) => input.runGit(args, {
    cwd: input.workspacePath,
    timeoutMs: input.timeoutMs,
  });

  // One bounded timeout value per command; the read-only commands after the
  // inside-work-tree proof run together so startup capture does not serialize
  // two Git invocations.
  const inside = await run(['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) {
    if (inside.reason === 'unavailable' && inside.exitCode === 128) return { status: 'not_git' };
    return { status: inside.reason };
  }
  if (inside.stdout.trim() !== 'true') return { status: 'not_git' };

  const [headResult, statusResult] = await Promise.all([
    run(['rev-parse', '--verify', 'HEAD']),
    run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
  ]);
  if ((!headResult.ok && headResult.reason === 'timeout') || (!statusResult.ok && statusResult.reason === 'timeout')) {
    return { status: 'timeout' };
  }
  if (!statusResult.ok) return { status: statusResult.reason };
  const head = headResult.ok
    ? headResult.stdout.trim().split(/\s+/)[0] || null
    : null;
  return {
    status: 'ok',
    head,
    buckets: parsePorcelainStatus(statusResult.stdout),
  };
}

function attributionBucket(
  buckets: Readonly<{ staged: string[]; unstaged: string[]; untracked: string[] }>,
  predicate: (file: string) => boolean,
  maxFiles: number,
) {
  const filter = (files: readonly string[]) => files.filter(predicate);
  const staged = filter(buckets.staged);
  const unstaged = filter(buckets.unstaged);
  const untracked = filter(buckets.untracked);
  return {
    staged: summarize(staged, maxFiles),
    unstaged: summarize(unstaged, maxFiles),
    untracked: summarize(untracked, maxFiles),
  };
}

/**
 * Read-only workspace summary for an Agent handoff.
 *
 * Only Git metadata is read: current HEAD commit and the staged/unstaged/untracked
 * path lists. File contents, diffs, remotes and credentials never leave this
 * collector. Failures and timeouts degrade to an explicit unavailable status so
 * the transition can continue with a plain transcript handoff.
 */
export async function collectWorkspaceHandoffFacts(input: Readonly<{
  workspacePath: string;
  baseline?: WorkspaceGitBaselineV1 | null;
  timeoutMs?: number;
  maxFiles?: number;
  runGit?: GitCommandRunner;
}>): Promise<WorkspaceHandoffFactsV1> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxFiles = Math.max(1, Math.min(MAX_FACTS_FILES, input.maxFiles ?? DEFAULT_MAX_FILES));
  const runGit = input.runGit ?? defaultGitRunner;
  const state = await collectGitState({ workspacePath: input.workspacePath, timeoutMs, runGit });
  if (state.status !== 'ok') return { v: 1, status: state.status };

  const { buckets, head } = state;
  const truncated = buckets.staged.length > maxFiles
    || buckets.unstaged.length > maxFiles
    || buckets.untracked.length > maxFiles;
  const baseline = readWorkspaceGitBaselineV1(input.baseline);
  let baselineComparison: Extract<WorkspaceHandoffFactsV1, { status: 'ok' }>['baseline'];
  if (!baseline) {
    baselineComparison = { available: false };
  } else if (
    typeof baseline.workspacePath === 'string'
    && normalizeWorkspacePath(input.workspacePath) !== baseline.workspacePath
  ) {
    baselineComparison = { available: false, reason: 'workspace_changed' };
  } else if (baseline.truncated === true) {
    // Missing paths in this state may simply have been beyond the recorded
    // baseline's file bound, so classifying them as new would fabricate
    // attribution. Refuse the comparison honestly instead.
    baselineComparison = { available: false, reason: 'baseline_truncated' };
  } else {
    const dirtyBefore = new Set([
      ...baseline.staged,
      ...baseline.unstaged,
      ...baseline.untracked,
    ]);
    baselineComparison = {
      available: true,
      headBefore: baseline.head,
      headChanged: baseline.head !== head,
      preExisting: attributionBucket(buckets, (file) => dirtyBefore.has(file), maxFiles),
      changedSinceBaseline: attributionBucket(buckets, (file) => !dirtyBefore.has(file), maxFiles),
    };
  }

  return {
    v: 1,
    status: 'ok',
    head,
    staged: summarize(buckets.staged, maxFiles),
    unstaged: summarize(buckets.unstaged, maxFiles),
    untracked: summarize(buckets.untracked, maxFiles),
    truncated,
    baseline: baselineComparison,
  };
}

/** Capture a session-start baseline using the same read-only metadata collector. */
export async function captureWorkspaceGitBaseline(input: Readonly<{
  workspacePath: string;
  timeoutMs?: number;
  runGit?: GitCommandRunner;
}>): Promise<WorkspaceGitBaselineV1 | null> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runGit = input.runGit ?? defaultGitRunner;
  const state = await collectGitState({ workspacePath: input.workspacePath, timeoutMs, runGit });
  if (state.status !== 'ok') return null;
  const { buckets, head } = state;
  const truncated = buckets.staged.length > MAX_BASELINE_FILES
    || buckets.unstaged.length > MAX_BASELINE_FILES
    || buckets.untracked.length > MAX_BASELINE_FILES;
  return {
    v: 1,
    head,
    staged: buckets.staged.slice(0, MAX_BASELINE_FILES),
    unstaged: buckets.unstaged.slice(0, MAX_BASELINE_FILES),
    untracked: buckets.untracked.slice(0, MAX_BASELINE_FILES),
    workspacePath: normalizeWorkspacePath(input.workspacePath),
    ...(truncated ? { truncated: true } : {}),
  };
}
