import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writePrivateFile } from './privateFile';

const testRoots: string[] = [];
afterEach(async () => {
  for (const root of testRoots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

test('exports create private files once and refuse to overwrite existing user files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepet-private-'));
  testRoots.push(root);
  const target = path.join(root, 'export.json');
  await writePrivateFile(target, 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'new');
  if (process.platform !== 'win32') assert.equal((await fs.stat(target)).mode & 0o777, 0o600);

  await fs.writeFile(target, 'user-owned');
  if (process.platform !== 'win32') await fs.chmod(target, 0o644);
  await assert.rejects(() => writePrivateFile(target, 'replacement'), (error: NodeJS.ErrnoException) => error.code === 'EEXIST');
  assert.equal(await fs.readFile(target, 'utf8'), 'user-owned');
  if (process.platform !== 'win32') assert.equal((await fs.stat(target)).mode & 0o777, 0o644);
});

test('FIFO exports fail without blocking the process', { skip: process.platform === 'win32' }, async () => {
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const execute = promisify(execFile);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepet-fifo-'));
  testRoots.push(root);
  const target = path.join(root, 'export');
  await execute('mkfifo', [target]);
  const { pathToFileURL } = await import('node:url');
  const modulePath = path.resolve('src/externalSources/privateFile.ts');
  const script = `const{writePrivateFile}=await import(${JSON.stringify(pathToFileURL(modulePath).href)});try{await writePrivateFile(${JSON.stringify(target)},'never');process.exit(2);}catch{console.log('rejected');}`;
  const result = await execute(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], { timeout: 4000 });
  assert.match(result.stdout, /rejected/);
});
