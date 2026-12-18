import { afterEach, describe, expect, it } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDiagnosticsExportPreview, writeDiagnosticsExport } from './diagnosticsExport';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'happier-diagnostics-export-'));
  roots.push(root);
  return root;
}

describe('diagnostics export', () => {
  it('exports the exact previewed report into a private file without overwriting existing files', async () => {
    const directory = await fixture();
    const preview = createDiagnosticsExportPreview(
      { schemaVersion: 1, generatedAt: 'synthetic', counts: { started: 1 } },
      { token: () => 'abcdef1234567890', nowMs: () => Date.UTC(2026, 0, 2, 3, 4, 5, 6) },
    );
    expect(preview.fileName).toBe('happier-diagnostics-2026-01-02T03-04-05-006Z-abcdef12.json');
    const target = join(directory, preview.fileName);
    const existing = await writeDiagnosticsExport(preview, { token: preview.token, directory });
    expect(existing).toEqual({ ok: true, fileName: preview.fileName });
    expect(await readFile(target, 'utf8')).toBe(preview.content);
    expect((await lstat(target)).mode & 0o777).toBe(0o600);

    const second = await writeDiagnosticsExport(preview, { token: preview.token, directory });
    expect(second).toMatchObject({ ok: false, errorCode: 'output_unavailable' });
    expect(await readFile(target, 'utf8')).toBe(preview.content);
  });

  it('rejects invalid requests, wrong previews, missing or symlink directories and never follows a target symlink', async () => {
    const directory = await fixture();
    const outside = await fixture();
    const preview = createDiagnosticsExportPreview({ schemaVersion: 1 }, { token: () => 'token-12345678' });
    await expect(writeDiagnosticsExport(preview, { token: preview.token, directory: 'relative' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(writeDiagnosticsExport(preview, { token: preview.token, directory, extra: true }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(writeDiagnosticsExport(preview, { token: 'wrong', directory }))
      .resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
    await expect(writeDiagnosticsExport(null, { token: preview.token, directory }))
      .resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
    await expect(writeDiagnosticsExport(preview, { token: preview.token, directory: join(directory, 'missing') }))
      .resolves.toMatchObject({ ok: false, errorCode: 'output_unavailable' });

    const linkDir = join(directory, 'linked');
    await mkdir(outside, { recursive: true });
    await symlink(outside, linkDir);
    await expect(writeDiagnosticsExport(preview, { token: preview.token, directory: linkDir }))
      .resolves.toMatchObject({ ok: false, errorCode: 'output_unavailable' });

    // A pre-created symlink at the artifact path must not be followed.
    const target = join(outside, preview.fileName);
    const victim = join(outside, 'victim.txt');
    await writeFile(victim, 'do-not-overwrite', 'utf8');
    await symlink(victim, target);
    await expect(writeDiagnosticsExport(preview, { token: preview.token, directory: outside }))
      .resolves.toMatchObject({ ok: false, errorCode: 'output_unavailable' });
    expect(await readFile(victim, 'utf8')).toBe('do-not-overwrite');
  });
});
