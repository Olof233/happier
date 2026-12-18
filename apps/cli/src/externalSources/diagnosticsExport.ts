import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { writePrivateFile } from './privateFile';

export type DiagnosticsExportPreview = Readonly<{
  token: string;
  fileName: string;
  content: string;
}>;

export type DiagnosticsExportWriteResult =
  | Readonly<{ ok: true; fileName: string }>
  | Readonly<{ ok: false; errorCode: 'invalid_request' | 'not_found' | 'output_unavailable' | 'internal_error'; error: string }>;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Create a one-time preview bound to the exact serialized report that the user reviewed. */
export function createDiagnosticsExportPreview(
  report: unknown,
  deps: Readonly<{ token?: () => string; nowMs?: () => number }> = {},
): DiagnosticsExportPreview {
  const token = deps.token ? deps.token() : randomUUID();
  const timestamp = new Date(deps.nowMs ? deps.nowMs() : Date.now()).toISOString().replace(/[:.]/g, '-');
  const fileName = `happier-diagnostics-${timestamp}-${token.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
  return {
    token,
    fileName,
    content: `${JSON.stringify(report, null, 2)}\n`,
  };
}

export function validateDiagnosticsExportRequest(raw: unknown): Readonly<{ token: string; directory: string }> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['token', 'directory'].includes(key))) return null;
  if (typeof record.token !== 'string' || record.token.length < 1 || record.token.length > 200) return null;
  if (
    typeof record.directory !== 'string'
    || !record.directory.trim()
    || record.directory.length > 4096
    || CONTROL_CHARS.test(record.directory)
    || !isAbsolute(record.directory)
  ) return null;
  return { token: record.token, directory: record.directory };
}

/**
 * Write a previously previewed diagnostics report into an existing non-symlink directory without
 * overwriting any existing file. The token must still match the current preview.
 */
export async function writeDiagnosticsExport(
  preview: DiagnosticsExportPreview | null,
  request: unknown,
): Promise<DiagnosticsExportWriteResult> {
  const parsed = validateDiagnosticsExportRequest(request);
  if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
  if (!preview || preview.token !== parsed.token) {
    return { ok: false, errorCode: 'not_found', error: 'Diagnostics preview is missing or expired.' };
  }
  try {
    const info = await lstat(parsed.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
  } catch {
    return { ok: false, errorCode: 'output_unavailable', error: 'Export directory is unavailable.' };
  }
  try {
    // O_EXCL in writePrivateFile refuses existing regular files and symlinks alike.
    await writePrivateFile(join(parsed.directory, preview.fileName), preview.content);
  } catch {
    return { ok: false, errorCode: 'output_unavailable', error: 'Unable to write diagnostics export.' };
  }
  return { ok: true, fileName: preview.fileName };
}
