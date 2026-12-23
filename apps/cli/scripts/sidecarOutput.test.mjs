import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishSidecar } from './sidecarOutput.mjs';

test('isolates compiler scratch files and preserves the last good executable on failure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'helper-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const live = join(dir, 'helper');
  const active = `.sidecar-${process.pid}-abc123`;
  for (const name of [active, '.sidecar-999999-abc123']) {
    await mkdir(join(dir, name));
    await utimes(join(dir, name), 1, 1);
  }
  await writeFile(live, 'old');
  await assert.rejects(publishSidecar(dir, 'helper', async ({ cwd }) => {
    await writeFile(join(cwd, '.temp.bun-build'), 'temp');
    throw new Error('failed');
  }), /failed/);
  assert.equal(await readFile(live, 'utf8'), 'old');
  const paths = new Set();
  await Promise.all([1, 2].map(() => publishSidecar(dir, 'helper', async ({ cwd, outfile }) => {
    paths.add(cwd);
    await writeFile(join(cwd, '.temp.bun-build'), 'temp');
    await writeFile(outfile, 'new');
  })));
  assert.equal(paths.size, 2);
  assert.deepEqual((await readdir(dir)).sort(), [active, 'helper']);
  assert.equal(await readFile(live, 'utf8'), 'new');
});
