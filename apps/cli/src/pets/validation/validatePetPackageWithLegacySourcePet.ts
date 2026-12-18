import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

import {
  PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
  PET_PACKAGE_LIMITS_V1,
  type PetPackageManifestV1,
  type PetPackageValidationIssueV1,
  type PetPackageValidationResultV1,
} from '@happier-dev/protocol';

import { validatePetPackage } from './validatePetPackage';
import { readPngInfo, readWebpInfo } from './validatePetAtlas';

export type PetPackageValidationWithAtlasResult =
  | (Extract<PetPackageValidationResultV1, { ok: true }> & Readonly<{ atlasHeight: number }>)
  | Extract<PetPackageValidationResultV1, { ok: false }>;

type LegacyValidationInput = Readonly<{
  packagePath: string;
  maxManifestBytes?: number;
  maxSpritesheetBytes?: number;
  maxPackageBytes?: number;
}>;

const LEGACY_SOURCEPET_VERSION = 2;
const LEGACY_SOURCEPET_WIDTH = 1536;
const LEGACY_SOURCEPET_HEIGHT = 2288;
const CANONICAL_ATLAS_HEIGHT = 1872;

function issue(code: PetPackageValidationIssueV1['code'], message: string, path?: string): PetPackageValidationIssueV1 {
  return path ? { code, message, path } : { code, message };
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const rel = relative(rootPath, targetPath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isSafeLegacySheetBasename(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && !value.includes('..')
    && !/[/\\\x00-\x1f\x7f:]/u.test(value)
    && basename(value) === value;
}

function sanitizeText(value: unknown, fallback: string, maxCodePoints: number): string {
  if (typeof value !== 'string') return fallback;
  const sanitized = value
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim();
  const bounded = Array.from(sanitized).slice(0, maxCodePoints).join('');
  return bounded || fallback;
}

function derivePetId(packageRoot: string): string {
  const base = basename(packageRoot)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const bounded = Array.from(base || 'pet').slice(0, 200).join('');
  return bounded || 'pet';
}

function normalizeLegacyManifest(raw: Record<string, unknown>, packageRoot: string, mediaType: 'image/png' | 'image/webp'): PetPackageManifestV1 {
  const rawId = typeof raw.id === 'string'
    ? raw.id.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
    : '';
  const id = rawId && Array.from(rawId).length <= 200 ? rawId : derivePetId(packageRoot);
  const displayName = sanitizeText(raw.displayName, 'SourcePet pet', 80);
  const description = sanitizeText(raw.description, 'SourcePet v2 pet', 2000);
  return {
    id,
    displayName,
    description,
    spritesheetPath: mediaType === 'image/png' ? 'spritesheet.png' : 'spritesheet.webp',
  };
}

async function readSafeRegularFile(input: Readonly<{
  root: string;
  relativePath: string;
  maxBytes: number;
  missingCode: PetPackageValidationIssueV1['code'];
  tooLargeCode: PetPackageValidationIssueV1['code'];
}>): Promise<
  | Readonly<{ ok: true; bytes: Buffer; realPath: string }>
  | Readonly<{ ok: false; issue: PetPackageValidationIssueV1 }>
> {
  const candidate = resolve(input.root, input.relativePath);
  if (!isWithinRoot(candidate, input.root)) {
    return { ok: false, issue: issue('symlink_escape', 'Pet package file resolves outside the package root.', candidate) };
  }
  const linkStats = await lstat(candidate).catch(() => null);
  if (!linkStats) {
    return { ok: false, issue: issue(input.missingCode, 'Pet package file is missing.', candidate) };
  }
  if (linkStats.isSymbolicLink() || !linkStats.isFile()) {
    return { ok: false, issue: issue('symlink_escape', 'Pet package file must be a regular non-symlink file.', candidate) };
  }
  const resolved = await realpath(candidate).catch(() => null);
  if (!resolved || !isWithinRoot(resolved, input.root)) {
    return { ok: false, issue: issue('symlink_escape', 'Pet package file resolves outside the package root.', candidate) };
  }
  const fileStats = await stat(resolved).catch(() => null);
  if (!fileStats?.isFile()) {
    return { ok: false, issue: issue(input.missingCode, 'Pet package file is not readable.', candidate) };
  }
  if (fileStats.size > input.maxBytes) {
    return { ok: false, issue: issue(input.tooLargeCode, 'Pet package file exceeds maximum size.', candidate) };
  }
  const bytes = await readFile(resolved).catch(() => null);
  if (!bytes) {
    return { ok: false, issue: issue(input.missingCode, 'Pet package file is not readable.', candidate) };
  }
  if (bytes.byteLength > input.maxBytes) {
    return { ok: false, issue: issue(input.tooLargeCode, 'Pet package file exceeds maximum size.', candidate) };
  }
  return { ok: true, bytes, realPath: resolved };
}

async function validateLegacySourcePetPackage(
  input: LegacyValidationInput,
  canonicalFailure: Extract<PetPackageValidationResultV1, { ok: false }>,
): Promise<PetPackageValidationWithAtlasResult> {
  const maxManifestBytes = input.maxManifestBytes ?? PET_PACKAGE_LIMITS_V1.maxManifestBytes;
  const maxSpritesheetBytes = input.maxSpritesheetBytes ?? PET_PACKAGE_LIMITS_V1.maxPreCanonicalImportBytes;
  const maxPackageBytes = input.maxPackageBytes ?? PET_PACKAGE_LIMITS_V1.maxPreCanonicalImportBytes;
  const packagePath = resolve(input.packagePath);
  const packageStats = await stat(packagePath).catch(() => null);
  if (!packageStats?.isDirectory()) return canonicalFailure;
  const packageRoot = await realpath(packagePath).catch(() => null);
  if (!packageRoot) return canonicalFailure;

  const manifestFile = await readSafeRegularFile({
    root: packageRoot,
    relativePath: 'pet.json',
    maxBytes: maxManifestBytes,
    missingCode: 'manifest_missing',
    tooLargeCode: 'manifest_too_large',
  });
  if (!manifestFile.ok) {
    return manifestFile.issue.code === 'symlink_escape' ? { ok: false, issues: [manifestFile.issue] } : canonicalFailure;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(manifestFile.bytes.toString('utf8'));
  } catch {
    return canonicalFailure;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return canonicalFailure;
  const descriptor = raw as Record<string, unknown>;
  if (descriptor.spriteVersionNumber !== LEGACY_SOURCEPET_VERSION) return canonicalFailure;
  if (!isSafeLegacySheetBasename(descriptor.spritesheetPath)) {
    return { ok: false, issues: [issue('spritesheet_path_unsafe', 'Spritesheet path must be a safe top-level PNG or WebP filename.')] };
  }

  const sheetFile = await readSafeRegularFile({
    root: packageRoot,
    relativePath: descriptor.spritesheetPath,
    maxBytes: maxSpritesheetBytes,
    missingCode: 'spritesheet_missing',
    tooLargeCode: 'spritesheet_too_large',
  });
  if (!sheetFile.ok) return { ok: false, issues: [sheetFile.issue] };

  const header = readPngInfo(sheetFile.bytes) ?? readWebpInfo(sheetFile.bytes);
  if (!header) {
    return { ok: false, issues: [issue('spritesheet_invalid_media_type', 'Spritesheet must be PNG or WebP.')] };
  }
  if (header.width !== LEGACY_SOURCEPET_WIDTH || header.height !== LEGACY_SOURCEPET_HEIGHT) {
    return { ok: false, issues: [issue('spritesheet_invalid_dimensions', 'Spritesheet dimensions do not match the SourcePet v2 atlas contract.')] };
  }
  if (manifestFile.bytes.byteLength + sheetFile.bytes.byteLength > maxPackageBytes) {
    return { ok: false, issues: [issue('package_too_large', 'Pet package exceeds maximum size.')] };
  }

  const manifest = normalizeLegacyManifest(descriptor, packageRoot, header.mediaType);
  const digest = `sha256:${createHash('sha256')
    .update(manifestFile.bytes)
    .update(sheetFile.bytes)
    .digest('hex')}`;

  return {
    ok: true,
    packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
    manifest,
    spritesheetPath: sheetFile.realPath,
    mediaType: header.mediaType,
    width: LEGACY_SOURCEPET_WIDTH,
    height: LEGACY_SOURCEPET_HEIGHT,
    digest,
    sizeBytes: manifestFile.bytes.byteLength + sheetFile.bytes.byteLength,
    atlasHeight: LEGACY_SOURCEPET_HEIGHT,
  };
}

/**
 * Validate Happier's canonical pet package first. When that fails, accept an unmodified SourcePet
 * desktop v2 package (1536x2288 atlas + spriteVersionNumber) directly from the user's Codex pets
 * directory without copying or altering the source files. The returned atlasHeight lets the UI
 * display the original 2288px atlas with the canonical 192x208 cell grid.
 */
export async function validatePetPackageWithLegacySourcePet(
  input: LegacyValidationInput,
): Promise<PetPackageValidationWithAtlasResult> {
  const canonical = await validatePetPackage(input);
  if (canonical.ok) {
    return {
      ...canonical,
      atlasHeight: canonical.height === CANONICAL_ATLAS_HEIGHT ? CANONICAL_ATLAS_HEIGHT : canonical.height,
    };
  }
  return await validateLegacySourcePetPackage(input, canonical);
}
