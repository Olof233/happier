import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { validatePetPackageWithLegacySourcePet } from './validatePetPackageWithLegacySourcePet';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'happier-pets-legacy-validate-'));
  roots.push(root);
  return root;
}

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

async function writeLegacyPackage(packagePath: string, options: Readonly<{
  id?: string;
  sheetName?: string;
  width?: number;
  height?: number;
  spriteVersionNumber?: number;
}> = {}): Promise<{ sheet: Buffer; manifest: Buffer }> {
  await mkdir(packagePath, { recursive: true });
  const sheetName = options.sheetName ?? 'spritesheet.png';
  const manifest = Buffer.from(JSON.stringify({
    id: options.id ?? 'jinzhen',
    displayName: 'Legacy fixture',
    description: 'Synthetic SourcePet v2 fixture',
    spriteVersionNumber: options.spriteVersionNumber ?? 2,
    spritesheetPath: sheetName,
  }));
  const sheet = pngHeader(options.width ?? 1536, options.height ?? 2288);
  await writeFile(join(packagePath, 'pet.json'), manifest);
  await writeFile(join(packagePath, sheetName), sheet);
  return { sheet, manifest };
}

describe('validatePetPackageWithLegacySourcePet', () => {
  it('accepts an unmodified SourcePet v2 1536x2288 package directly without changing files', async () => {
    const root = tempRoot();
    const packagePath = join(root, 'jinzhen');
    const { sheet, manifest } = await writeLegacyPackage(packagePath, { id: 'jinzhen' });

    const result = await validatePetPackageWithLegacySourcePet({ packagePath });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected legacy package to validate');
    expect(result.manifest.id).toBe('jinzhen');
    expect(result.width).toBe(1536);
    expect(result.height).toBe(2288);
    expect(result.mediaType).toBe('image/png');
    expect(result.atlasHeight).toBe(2288);
    expect(result.digest).toBe(`sha256:${createHash('sha256').update(manifest).update(sheet).digest('hex')}`);
    expect(result.manifest.spritesheetPath).toBe('spritesheet.png');
  });

  it('rejects non-v2 legacy manifests and non-2288 legacy dimensions', async () => {
    const root = tempRoot();
    const wrongVersion = join(root, 'wrong-version');
    await writeLegacyPackage(wrongVersion, { spriteVersionNumber: 1 });
    const wrongDimensions = join(root, 'wrong-dimensions');
    await writeLegacyPackage(wrongDimensions, { width: 1536, height: 1872 });

    expect((await validatePetPackageWithLegacySourcePet({ packagePath: wrongVersion })).ok).toBe(false);
    expect((await validatePetPackageWithLegacySourcePet({ packagePath: wrongDimensions })).ok).toBe(false);
  });

  it('rejects a legacy spritesheet symlink escape', async () => {
    const root = tempRoot();
    const packagePath = join(root, 'jinzhen');
    await writeLegacyPackage(packagePath);
    const outside = join(root, 'outside.png');
    await writeFile(outside, pngHeader(1536, 2288));
    const sheetPath = join(packagePath, 'spritesheet.png');
    rmSync(sheetPath);
    await symlink(outside, sheetPath);

    const result = await validatePetPackageWithLegacySourcePet({ packagePath });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected symlink to fail');
    expect(result.issues.map((issue) => issue.code)).toContain('symlink_escape');
  });
});
