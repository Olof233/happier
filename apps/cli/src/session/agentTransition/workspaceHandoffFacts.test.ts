import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
  captureWorkspaceGitBaseline,
  collectWorkspaceHandoffFacts,
  readWorkspaceGitBaselineV1,
} from './workspaceHandoffFacts';

const execFileAsync = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
  });
  return result.stdout;
}

async function createRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'happier-workspace-facts-'));
  roots.push(root);
  await git(root, ['init', '-q']);
  await writeFile(join(root, 'tracked.txt'), 'initial content THAT_MUST_NOT_APPEAR\n');
  await git(root, ['add', 'tracked.txt']);
  await git(root, ['commit', '-qm', 'initial']);
  return root;
}

describe('workspaceHandoffFacts', () => {
  it('collects commit, staged/unstaged/untracked paths without file contents', async () => {
    const root = await createRepo();
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
    await writeFile(join(root, 'tracked.txt'), 'modified SECRET_CONTENT\n');
    await writeFile(join(root, 'new-staged.txt'), 'staged content\n');
    await git(root, ['add', 'new-staged.txt']);
    await writeFile(join(root, 'untracked file.txt'), 'untracked SECRET_CONTENT\n');

    const facts = await collectWorkspaceHandoffFacts({ workspacePath: root });

    expect(facts).toEqual({
      v: 1,
      status: 'ok',
      head,
      staged: { count: 1, files: ['new-staged.txt'] },
      unstaged: { count: 1, files: ['tracked.txt'] },
      untracked: { count: 1, files: ['untracked file.txt'] },
      truncated: false,
      baseline: { available: false },
    });
    expect(JSON.stringify(facts)).not.toContain('SECRET_CONTENT');
    expect(JSON.stringify(facts)).not.toContain('initial content');
  });

  it('classifies pre-existing dirty files against a recorded session baseline without attributing changes to the Agent', async () => {
    const root = await createRepo();
    await writeFile(join(root, 'tracked.txt'), 'preexisting modification\n');
    await writeFile(join(root, 'pre-existing-untracked.txt'), 'old\n');
    const baseline = await captureWorkspaceGitBaseline({ workspacePath: root });
    expect(baseline).toMatchObject({
      v: 1,
      staged: [],
      unstaged: ['tracked.txt'],
      untracked: ['pre-existing-untracked.txt'],
    });

    await writeFile(join(root, 'new-staged.txt'), 'new\n');
    await git(root, ['add', 'new-staged.txt']);
    await writeFile(join(root, 'added-after.txt'), 'new\n');

    const facts = await collectWorkspaceHandoffFacts({
      workspacePath: root,
      baseline,
    });

    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.baseline).toMatchObject({
      available: true,
      headChanged: false,
      preExisting: {
        unstaged: { count: 1, files: ['tracked.txt'] },
        untracked: { count: 1, files: ['pre-existing-untracked.txt'] },
        staged: { count: 0, files: [] },
      },
      changedSinceBaseline: {
        staged: { count: 1, files: ['new-staged.txt'] },
        unstaged: { count: 0, files: [] },
        untracked: { count: 1, files: ['added-after.txt'] },
      },
    });
  });

  it('degrades non-git directories, timeouts and unavailable git commands to explicit statuses', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-workspace-nongit-'));
    roots.push(root);
    await mkdir(join(root, 'nested'));
    await expect(collectWorkspaceHandoffFacts({ workspacePath: join(root, 'nested') }))
      .resolves.toEqual({ v: 1, status: 'not_git' });
    await expect(collectWorkspaceHandoffFacts({
      workspacePath: root,
      runGit: async () => ({ ok: false, reason: 'timeout' }),
    })).resolves.toEqual({ v: 1, status: 'timeout' });
    await expect(collectWorkspaceHandoffFacts({
      workspacePath: root,
      runGit: async (args) => args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree'
        ? { ok: true, stdout: 'true\n' }
        : { ok: false, reason: 'unavailable' },
    })).resolves.toEqual({ v: 1, status: 'unavailable' });
  });

  it('bounds file lists and marks truncation', async () => {
    const root = await createRepo();
    for (let index = 0; index < 6; index += 1) {
      await writeFile(join(root, `file-${index}.txt`), `content ${index}\n`);
    }
    const facts = await collectWorkspaceHandoffFacts({
      workspacePath: root,
      maxFiles: 3,
    });
    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.untracked.count).toBe(6);
    expect(facts.untracked.files).toHaveLength(3);
    expect(facts.truncated).toBe(true);
  });


  it('records the workspace path and refuses attribution after the workspace directory changes', async () => {
    const root = await createRepo();
    await mkdir(join(root, 'changed-dir'));
    await writeFile(join(root, 'changed-dir', 'tracked.txt'), 'changed dir file\n');
    const baseline = await captureWorkspaceGitBaseline({ workspacePath: root });
    expect(baseline?.workspacePath).toBe(root);
    const facts = await collectWorkspaceHandoffFacts({
      workspacePath: join(root, 'changed-dir'),
      baseline,
    });
    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.baseline).toEqual({ available: false, reason: 'workspace_changed' });
  });

  it('captures more than 200 baseline paths instead of misclassifying omitted old files as new', async () => {
    const root = await createRepo();
    for (let index = 0; index < 220; index += 1) {
      await writeFile(join(root, `old-${String(index).padStart(3, '0')}.txt`), 'old\n');
    }
    const baseline = await captureWorkspaceGitBaseline({ workspacePath: root });
    expect(baseline?.untracked).toHaveLength(220);
    expect(baseline?.truncated).toBeUndefined();

    await writeFile(join(root, 'added-after.txt'), 'new\n');
    const facts = await collectWorkspaceHandoffFacts({ workspacePath: root, baseline });
    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.baseline.available).toBe(true);
    if (!facts.baseline.available) throw new Error('expected baseline comparison');
    expect(facts.baseline.preExisting?.untracked.count).toBe(220);
    expect(facts.baseline.changedSinceBaseline?.untracked.count).toBe(1);
    expect(facts.baseline.changedSinceBaseline?.untracked.files).toEqual(['added-after.txt']);
  });

  it('marks a baseline beyond the 500-path bound truncated and withholds attribution', async () => {
    const statusOutput = Array.from({ length: 600 }, (_, index) => `?? old-${index}.txt\0`).join('');
    const runGit = async (args: readonly string[]) => {
      if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') return { ok: true as const, stdout: 'true\n' };
      if (args[0] === 'rev-parse' && args[1] === '--verify') return { ok: true as const, stdout: 'abcdef1234567890\n' };
      if (args[0] === 'status') return { ok: true as const, stdout: statusOutput };
      return { ok: false as const, reason: 'unavailable' as const };
    };
    const baseline = await captureWorkspaceGitBaseline({ workspacePath: '/fake/repo', runGit });
    expect(baseline?.truncated).toBe(true);
    expect(baseline?.untracked).toHaveLength(500);
    const facts = await collectWorkspaceHandoffFacts({ workspacePath: '/fake/repo', baseline, runGit });
    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.baseline).toEqual({ available: false, reason: 'baseline_truncated' });
  });

  it('records no HEAD honestly for a Git repository without commits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-workspace-no-head-'));
    roots.push(root);
    await git(root, ['init', '-q']);
    await writeFile(join(root, 'first.txt'), 'untracked\n');
    const baseline = await captureWorkspaceGitBaseline({ workspacePath: root });
    expect(baseline?.head).toBeNull();
    await writeFile(join(root, 'added-after.txt'), 'new\n');
    const facts = await collectWorkspaceHandoffFacts({ workspacePath: root, baseline });
    expect(facts.status).toBe('ok');
    if (facts.status !== 'ok') throw new Error('expected ok facts');
    expect(facts.head).toBeNull();
    expect(facts.baseline).toMatchObject({
      available: true,
      headBefore: null,
      headChanged: false,
      preExisting: { untracked: { count: 1, files: ['first.txt'] } },
      changedSinceBaseline: { untracked: { count: 1, files: ['added-after.txt'] } },
    });
  });

  it('validates stored baseline metadata strictly', () => {
    expect(readWorkspaceGitBaselineV1({ v: 1, head: null, staged: [], unstaged: [], untracked: [] })).not.toBeNull();
    expect(readWorkspaceGitBaselineV1({ v: 1, head: 'abc', staged: 'bad' })).toBeNull();
    expect(readWorkspaceGitBaselineV1({ v: 2, head: null, staged: [], unstaged: [], untracked: [] })).toBeNull();
  });
});
