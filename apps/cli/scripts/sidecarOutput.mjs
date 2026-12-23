import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

async function removeAbandonedBuilds(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const match = /^\.sidecar-(\d+)-[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    try {
      if (Date.now() - (await stat(path)).mtimeMs < 86400000) continue;
      process.kill(Number(match[1]), 0);
    } catch (error) {
      if (error.code === 'ESRCH') await rm(path, { recursive: true, force: true });
    }
  }
}

export async function publishSidecar(dir, name, compile) {
  await mkdir(dir, { recursive: true });
  await removeAbandonedBuilds(dir).catch(error => console.warn('[sidecar cleanup]', error.message));
  const cwd = await mkdtemp(join(dir, `.sidecar-${process.pid}-`));
  try {
    const outfile = join(cwd, name);
    await compile({ cwd, outfile });
    if (!(await stat(outfile)).size) throw new Error('Empty sidecar output');
    await rename(outfile, join(dir, name));
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 2 })
      .catch(error => console.warn('[sidecar cleanup]', error.message));
  }
}
