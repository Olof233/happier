import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Metadata } from '@/api/types';
import { attachWorkspaceGitBaselineToNewSessionMetadata } from './workspaceGitBaselineMetadata';

const execFileAsync = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return result.stdout;
}

describe('attachWorkspaceGitBaselineToNewSessionMetadata', () => {
  it('captures commit and dirty paths into new session metadata before the row is created', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-baseline-metadata-'));
    roots.push(root);
    await git(root, ['init', '-q']);
    await writeFile(join(root, 'tracked.txt'), 'initial\n');
    await git(root, ['add', 'tracked.txt']);
    await git(root, ['commit', '-qm', 'initial']);
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
    await writeFile(join(root, 'tracked.txt'), 'changed\n');
    await writeFile(join(root, 'new.txt'), 'untracked\n');

    const metadata = { path: root } as unknown as Metadata;
    await attachWorkspaceGitBaselineToNewSessionMetadata({ metadata });

    expect((metadata as Record<string, unknown>).workspaceGitBaselineV1).toMatchObject({
      v: 1,
      head,
      unstaged: ['tracked.txt'],
      untracked: ['new.txt'],
      workspacePath: root,
    });
  });

  it('does not overwrite an existing baseline and degrades capture failures to no baseline', async () => {
    const existing = { workspaceGitBaselineV1: { v: 1, head: null, staged: [], unstaged: [], untracked: [] } } as unknown as Metadata;
    const capture = vi.fn(async () => ({ v: 1 as const, head: null, staged: [], unstaged: [], untracked: [] }));
    await attachWorkspaceGitBaselineToNewSessionMetadata({ metadata: existing, directory: '/repo', capture });
    expect(capture).not.toHaveBeenCalled();

    const fresh = { path: '/non-git' } as unknown as Metadata;
    const failing = vi.fn(async () => null);
    await attachWorkspaceGitBaselineToNewSessionMetadata({ metadata: fresh, capture: failing });
    expect((fresh as Record<string, unknown>).workspaceGitBaselineV1).toBeUndefined();
  });
});
