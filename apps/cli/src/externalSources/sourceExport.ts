import { createHash } from 'node:crypto';

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { buildCoworkPlugin } from './coworkPlugin';
import { generateHookConfig } from './hookConfig';
import {
  OPENCODE_V1_HOOKS_RUNTIME_SOURCE,
  OPENCODE_V2_RUNTIME_SOURCE,
} from './opencodePluginRuntimeSource';

export type SourceAccessExportVariant =
  | 'codex-hooks'
  | 'claude-code-hooks'
  | 'claude-cowork-plugin'
  | 'opencode-v1'
  | 'opencode-v2';

export type SourceAccessExportArtifact = Readonly<{
  variant: SourceAccessExportVariant;
  fileName: string;
  mediaType: 'application/json' | 'application/zip';
  encoding: 'utf8' | 'base64';
  content: string;
  preview: string;
  bridgePath: string;
  root: string;
}>;

export type BuildSourceAccessExportInput = Readonly<{
  sourceId: string;
  adapter: string;
  bridgePath: string;
  root: string;
  platform: NodeJS.Platform;
  opencodeVariant?: 'v1' | 'v2';
}>;

function sourceHash(sourceId: string, adapter: string): string {
  return createHash('sha256').update(`${adapter}\0${sourceId}`).digest('hex').slice(0, 10);
}

function bridgeConfig(options: Readonly<{ bridgePath: string; sourceId: string; root: string }>) {
  return {
    bridge: options.bridgePath,
    bridgeArgs: ['--bridge'],
    source: options.sourceId,
    root: options.root,
  };
}

const OPENCODE_V1_MAPPER_SOURCE = `import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
${OPENCODE_V1_HOOKS_RUNTIME_SOURCE}
export { createHooks };
`;

const OPENCODE_V1_PLUGIN_SOURCE = `// OpenCode v1 plugin. Only native terminal assistant evidence completes a run.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute } from 'node:path';
import { createHooks } from './mapper.mjs';

const execute = promisify(execFile);
export const DEFAULT_OPTIONS = __DEFAULT_OPTIONS__;

export function bridgeInvocation(options, event) {
  if (typeof options.bridge !== 'string' || !isAbsolute(options.bridge)) throw new Error('SourcePet requires an absolute bridge path');
  const prefix = options.bridgeArgs ?? [];
  if (!Array.isArray(prefix) || !prefix.every((value) => typeof value === 'string')) throw new Error('SourcePet bridgeArgs must be strings');
  const args = [...prefix, 'emit', '--source', options.source ?? 'opencode', '--session', event.sessionId, '--run', event.runId, '--sequence', String(event.sequence), '--kind', event.kind];
  if (options.root) args.push('--root', options.root);
  return { file: options.bridge, args };
}

export default async function SourcePetPlugin(input, options = {}) {
  const supplied = options && typeof options === 'object' ? options : {};
  const config = {
    ...DEFAULT_OPTIONS,
    ...supplied,
    bridge: supplied.bridge ?? process.env.SOURCEPET_BRIDGE ?? DEFAULT_OPTIONS.bridge,
    bridgeArgs: supplied.bridgeArgs ?? DEFAULT_OPTIONS.bridgeArgs,
    source: supplied.source ?? process.env.SOURCEPET_SOURCE ?? DEFAULT_OPTIONS.source ?? 'opencode',
    root: supplied.root ?? process.env.SOURCEPET_ROOT ?? DEFAULT_OPTIONS.root,
  };
  bridgeInvocation(config, { sessionId: 'validation', runId: 'validation', sequence: 1, kind: 'started' });
  const getSession = async (id) => {
    try {
      const response = await input?.client?.session?.get({ path: { id } });
      return response?.data ?? response ?? null;
    } catch {
      return null;
    }
  };
  const workspaceDirectories = [input?.directory, input?.worktree]
    .filter((value) => typeof value === 'string' && value.trim().length > 0);
  return createHooks(async (event) => {
    const { file, args } = bridgeInvocation(config, event);
    await execute(file, args, { timeout: 2000, maxBuffer: 4096, shell: false, windowsHide: true });
  }, {
    workspaceDirectories,
    resolveSession: async (id) => {
      const info = await getSession(id);
      if (!info) return null;
      return {
        sessionId: id,
        parentID: typeof info.parentID === 'string' ? info.parentID : null,
        directory: typeof info.directory === 'string' ? info.directory : null,
      };
    },
  });
}
`;

const OPENCODE_V2_PLUGIN_SOURCE = `// OpenCode 2.2.6 server plugin. Only native execution terminal events complete a run.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
export const DEFAULT_OPTIONS = __DEFAULT_OPTIONS__;
${OPENCODE_V2_RUNTIME_SOURCE}
export { createV2Mapper, createLocationFilter };
export function bridgeInvocation(options, event) {
  if (typeof options.bridge !== 'string' || !isAbsolute(options.bridge)) throw new Error('SourcePet requires an absolute bridge path');
  const prefix = options.bridgeArgs ?? [];
  if (!Array.isArray(prefix) || !prefix.every((value) => typeof value === 'string')) throw new Error('SourcePet bridgeArgs must be strings');
  const args = [...prefix, 'emit', '--source', options.source ?? 'opencode', '--session', event.sessionId, '--run', event.runId, '--sequence', String(event.sequence), '--kind', event.kind];
  if (options.root) args.push('--root', options.root);
  return { file: options.bridge, args };
}
export default {
  id: 'source-pet',
  setup(ctx) {
    const supplied = ctx.options && typeof ctx.options === 'object' ? ctx.options : {};
    const options = { ...DEFAULT_OPTIONS, ...supplied };
    options.bridge ??= process.env.SOURCEPET_BRIDGE ?? DEFAULT_OPTIONS.bridge;
    options.root ??= process.env.SOURCEPET_ROOT ?? DEFAULT_OPTIONS.root;
    options.source ??= process.env.SOURCEPET_SOURCE ?? DEFAULT_OPTIONS.source ?? 'opencode';
    bridgeInvocation(options, { sessionId: 'validation', runId: 'validation', sequence: 1, kind: 'started' });
    const controller = new AbortController();
    const belongs = createLocationFilter(ctx.location.directory, (id) => ctx.session.get({ sessionID: id }, { signal: controller.signal }));
    const handle = createV2Mapper(async (event) => {
      const { file, args } = bridgeInvocation(options, event);
      await execute(file, args, { shell: false, timeout: 2000, maxBuffer: 4096, windowsHide: true });
    });
    void (async () => {
      let backoff = 250;
      while (!controller.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ types: Object.keys(lifecycle), signal: controller.signal })) {
            if (controller.signal.aborted) break;
            backoff = 250;
            try { if (await belongs(event)) await handle(event); } catch { console.error('[SourcePet] state delivery failed'); }
          }
        } catch {
          if (!controller.signal.aborted) console.error('[SourcePet] event stream disconnected');
        }
        if (controller.signal.aborted) break;
        try { await delay(backoff, undefined, { signal: controller.signal }); } catch { break; }
        backoff = Math.min(backoff * 2, 30000);
      }
    })();
    return () => controller.abort();
  },
};
`;

function withDefaultOptions(template: string, options: unknown): string {
  return template.replace('__DEFAULT_OPTIONS__', () => JSON.stringify(options));
}

function zipPreview(files: Readonly<Record<string, string>>): string {
  return Object.entries(files)
    .map(([name, content]) => `--- ${name} ---\n${content.trimEnd()}`)
    .join('\n\n') + '\n';
}

function base64Zip(files: Readonly<Record<string, string>>): { bytes: Uint8Array; preview: string } {
  const bytes = zipSync(Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name, strToU8(content)]),
  ), { level: 6 });
  return { bytes, preview: zipPreview(files) };
}

/**
 * Build a self-contained local source access artifact. The exported bridge path is the current
 * device's helper executable (which dispatches --bridge) and the root is either the user's
 * chosen shared inbox or the local external-sources root. Host settings are never edited.
 */
export function buildSourceAccessExport(input: BuildSourceAccessExportInput): SourceAccessExportArtifact | null {
  const bridge = bridgeConfig(input);
  const hash = sourceHash(input.sourceId, input.adapter);
  if (input.adapter === 'codex' || input.adapter === 'claude-code') {
    const config = generateHookConfig({
      source: input.adapter,
      sourceId: input.sourceId,
      bridgePath: input.bridgePath,
      bridgeArgs: ['--bridge'],
      root: input.root,
      platform: input.platform,
    });
    const content = `${JSON.stringify(config, null, 2)}\n`;
    const variant: SourceAccessExportVariant = input.adapter === 'codex' ? 'codex-hooks' : 'claude-code-hooks';
    return {
      variant,
      fileName: `sourcepet-${variant}-${hash}.json`,
      mediaType: 'application/json',
      encoding: 'utf8',
      content,
      preview: content,
      bridgePath: input.bridgePath,
      root: input.root,
    };
  }
  if (input.adapter === 'claude-cowork') {
    const bytes = buildCoworkPlugin({
      bridgePath: input.bridgePath,
      bridgeArgs: ['--bridge'],
      root: input.root,
      sourceId: input.sourceId,
      platform: input.platform,
    });
    const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, value]) => [name, strFromU8(value)]));
    return {
      variant: 'claude-cowork-plugin',
      fileName: `sourcepet-claude-cowork-plugin-${hash}.zip`,
      mediaType: 'application/zip',
      encoding: 'base64',
      content: Buffer.from(bytes).toString('base64'),
      preview: zipPreview(files),
      bridgePath: input.bridgePath,
      root: input.root,
    };
  }
  if (input.adapter === 'opencode') {
    const opencodeVariant = input.opencodeVariant ?? 'v2';
    if (opencodeVariant === 'v1') {
      const example = {
        plugin: [[
          'file:///absolute/path/to/source-pet.mjs',
          {
            bridge: input.bridgePath,
            bridgeArgs: ['--bridge'],
            source: input.sourceId,
            root: input.root,
          },
        ]],
      };
      const files = {
        'source-pet.mjs': withDefaultOptions(OPENCODE_V1_PLUGIN_SOURCE, bridge),
        'mapper.mjs': OPENCODE_V1_MAPPER_SOURCE,
        'opencode.json.example': `${JSON.stringify(example, null, 2)}\n`,
      };
      const { bytes, preview } = base64Zip(files);
      return {
        variant: 'opencode-v1',
        fileName: `sourcepet-opencode-v1-${hash}.zip`,
        mediaType: 'application/zip',
        encoding: 'base64',
        content: Buffer.from(bytes).toString('base64'),
        preview,
        bridgePath: input.bridgePath,
        root: input.root,
      };
    }
    const example = {
      plugins: [{
        package: '/absolute/path/to/v2',
        options: {
          bridge: input.bridgePath,
          bridgeArgs: ['--bridge'],
          source: input.sourceId,
          root: input.root,
        },
      }],
    };
    const files = {
      'v2/index.mjs': "export { default } from '../v2-plugin.mjs';\n",
      'v2-plugin.mjs': withDefaultOptions(OPENCODE_V2_PLUGIN_SOURCE, bridge),
      'v2/package.json': `${JSON.stringify({
        name: 'source-pet-opencode-v2',
        version: '0.1.0',
        type: 'module',
        exports: { '.': './index.mjs' },
      }, null, 2)}\n`,
      'opencode.json.example': `${JSON.stringify(example, null, 2)}\n`,
    };
    const { bytes, preview } = base64Zip(files);
    return {
      variant: 'opencode-v2',
      fileName: `sourcepet-opencode-v2-${hash}.zip`,
      mediaType: 'application/zip',
      encoding: 'base64',
      content: Buffer.from(bytes).toString('base64'),
      preview,
      bridgePath: input.bridgePath,
      root: input.root,
    };
  }
  return null;
}
