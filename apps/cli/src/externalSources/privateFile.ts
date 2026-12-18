import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** Create a new private export file without overwriting existing user files or following symlinks. */
export async function writePrivateFile(file: string, content: string | Uint8Array) {
  const handle = await open(
    file,
    constants.O_WRONLY
      | constants.O_CREAT
      | constants.O_EXCL
      | (constants.O_NONBLOCK ?? 0)
      | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Export must be a regular file');
    await handle.chmod(0o600);
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}
