import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import {
  ExternalSourcesLegacyHookMigrationRequestV1Schema,
  type ExternalSourcesLegacyHookMigrationResponseV1,
} from '@happier-dev/protocol';

import { generateHookConfig } from './hookConfig';
import {
  isLegacySourcePetHookHandler,
  mergeHookConfig,
  migrateSourcePetHookConfig,
  removeGeneratedHookConfig,
  rollbackMigratedHookConfig,
} from './hookConfigMigration';
import { writePrivateFile } from './privateFile';
import type { SourceConfig } from './types';

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseConfigObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) return null;
    if (Object.hasOwn(parsed, 'hooks') && !isRecord(parsed.hooks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hooksOnlyConfig(input: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(input.hooks)) return {};
  return { hooks: JSON.parse(JSON.stringify(input.hooks)) as Record<string, unknown> };
}

export async function buildLegacyHookMigration(
  raw: unknown,
  deps: Readonly<{
    source: (sourceId: string) => SourceConfig | undefined;
    bridgeExecutablePath: string;
    resolveRoot: (sourceId: string) => Promise<string>;
    platform: NodeJS.Platform;
    root: string;
  }>,
): Promise<ExternalSourcesLegacyHookMigrationResponseV1> {
  const parsed = ExternalSourcesLegacyHookMigrationRequestV1Schema.safeParse(raw);
  if (!parsed.success) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
  const request = parsed.data;
  const mode = request.mode ?? 'migrate';
  const source = deps.source(request.sourceId);
  if (!source) return { ok: false, errorCode: 'not_found', error: 'Source was not found.' };
  if (source.adapter !== 'codex' && source.adapter !== 'claude-code') {
    return { ok: false, errorCode: 'unsupported', error: 'This source has no JSON hook configuration migration.' };
  }
  const existingRaw = parseConfigObject(request.existingConfig);
  if (!existingRaw) return { ok: false, errorCode: 'invalid_request', error: 'Hook configuration must be a JSON object.' };
  // Host configurations can contain unrelated private settings. Only hooks are ever
  // processed, returned to the client, or written to an export file.
  const existing = hooksOnlyConfig(existingRaw);
  let previous: Record<string, unknown> | undefined;
  if (request.previousConfig !== undefined) {
    const parsedPrevious = parseConfigObject(request.previousConfig);
    if (!parsedPrevious) return { ok: false, errorCode: 'invalid_request', error: 'Previous hook configuration must be a JSON object.' };
    previous = hooksOnlyConfig(parsedPrevious);
  }
  let outputDirectory: string | null = null;
  if (request.directory !== undefined) {
    if (!request.directory.trim() || CONTROL_CHARS.test(request.directory) || !isAbsolute(request.directory)) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    outputDirectory = request.directory;
  }

  const bridgePath = deps.bridgeExecutablePath;
  if (
    typeof bridgePath !== 'string' || !bridgePath || bridgePath.length > 4096
    || CONTROL_CHARS.test(bridgePath) || !isAbsolute(bridgePath)
  ) {
    return { ok: false, errorCode: 'bridge_unavailable', error: 'Bridge executable path is unavailable.' };
  }
  try {
    const info = await lstat(bridgePath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('not_file');
    await access(bridgePath, deps.platform === 'win32' ? constants.F_OK : constants.X_OK);
  } catch {
    return { ok: false, errorCode: 'bridge_unavailable', error: 'Bridge executable path is unavailable.' };
  }

  let root: string;
  try {
    root = await deps.resolveRoot(source.id);
  } catch {
    return { ok: false, errorCode: 'inbox_unavailable', error: 'Inbox directory is unavailable.' };
  }
  if (!root || !isAbsolute(root) || root.length > 4096 || CONTROL_CHARS.test(root)) {
    return { ok: false, errorCode: 'inbox_unavailable', error: 'Inbox directory is unavailable.' };
  }
  try {
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
  } catch {
    if (root !== deps.root) return { ok: false, errorCode: 'inbox_unavailable', error: 'Inbox directory is unavailable.' };
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const info = await lstat(root);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
    } catch {
      return { ok: false, errorCode: 'inbox_unavailable', error: 'Inbox directory is unavailable.' };
    }
  }

  const generated = generateHookConfig({
    source: source.adapter,
    sourceId: source.id,
    bridgePath,
    bridgeArgs: ['--bridge'],
    root,
    platform: deps.platform,
  });
  let config: Record<string, unknown>;
  let rollbackConfig: Record<string, unknown>;
  let addedCount = 0;
  let removedCount = 0;
  if (mode === 'migrate') {
    const migration = migrateSourcePetHookConfig({
      existing,
      generated,
      matchLegacyHandler: isLegacySourcePetHookHandler,
    });
    config = hooksOnlyConfig(migration.config);
    rollbackConfig = hooksOnlyConfig(rollbackMigratedHookConfig(migration, generated));
    addedCount = migration.addedCount;
    removedCount = migration.removedCount;
  } else if (mode === 'merge') {
    const merged = mergeHookConfig(existing, generated);
    config = hooksOnlyConfig(merged.config);
    rollbackConfig = hooksOnlyConfig(removeGeneratedHookConfig(config, generated).config);
    addedCount = merged.addedCount;
    removedCount = 0;
  } else if (previous) {
    config = rollbackMigratedHookConfig({
      config: existing,
      removedCount: 0,
      previousConfig: previous,
    }, generated);
    rollbackConfig = hooksOnlyConfig(config);
  } else {
    const removed = removeGeneratedHookConfig(existing, generated);
    config = hooksOnlyConfig(removed.config);
    rollbackConfig = hooksOnlyConfig(removed.config);
    removedCount = removed.removedCount;
  }
  const changed = JSON.stringify(config) !== JSON.stringify(existing);
  let saved = false;
  let fileName: string | undefined;
  if (outputDirectory !== null) {
    try {
      const info = await lstat(outputDirectory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not_directory');
    } catch {
      return { ok: false, errorCode: 'output_unavailable', error: 'Export directory is unavailable.' };
    }
    const variant = source.adapter === 'codex' ? 'codex-hooks' : 'claude-code-hooks';
    const hash = createHash('sha256').update(`${source.adapter}\0${source.id}\0${mode}`).digest('hex').slice(0, 10);
    fileName = `sourcepet-${variant}-${mode}-${hash}.json`;
    try {
      await writePrivateFile(join(outputDirectory, fileName), Buffer.from(`${JSON.stringify(config, null, 2)}\n`, 'utf8'));
      saved = true;
    } catch {
      return { ok: false, errorCode: 'output_unavailable', error: 'Unable to write export file.' };
    }
  }
  return {
    ok: true,
    v: 1,
    mode,
    config,
    rollbackConfig,
    addedCount,
    removedCount,
    changed,
    saved,
    ...(fileName ? { fileName } : {}),
  };
}
