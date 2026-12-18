import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';

import { expandHomeDirPath } from '@happier-dev/cli-common/providers';

import type {
  LocalChatCheckProviderResponseV1,
  LocalChatProviderConfigsV1,
  LocalChatProviderIdV1,
} from '@happier-dev/protocol';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AgentBackend } from '@/agent/core/AgentBackend';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { resolveProviderCliCommand } from '@/runtime/managedTools/providerCliResolution';

export type LocalChatBackendFactoryContext = Readonly<{
  provider: LocalChatProviderIdV1;
  cwd: string;
  env: Record<string, string>;
  permissionHandler: AcpPermissionHandler;
}>;

export type LocalChatBackendFactory = (context: LocalChatBackendFactoryContext) => AgentBackend;

export function providerDisplayName(provider: LocalChatProviderIdV1): string {
  switch (provider) {
    case 'codex':
      return 'Codex';
    case 'claude-code':
      return 'Claude Code';
    case 'opencode':
      return 'OpenCode';
  }
}

export function providerCatalogId(provider: LocalChatProviderIdV1): 'codex' | 'claude' | 'opencode' {
  return provider === 'claude-code' ? 'claude' : provider;
}

export function providerEnvKey(provider: LocalChatProviderIdV1): string {
  switch (provider) {
    case 'codex':
      return 'HAPPIER_CODEX_PATH';
    case 'claude-code':
      return 'HAPPIER_CLAUDE_PATH';
    case 'opencode':
      return 'HAPPIER_OPENCODE_PATH';
  }
}

export function normalizeCliPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\0\r\n]/.test(trimmed)) return null;
  return trimmed;
}

export function isValidCliPathInput(normalized: string): boolean {
  // A configured local CLI is always an absolute executable path. Relative paths could resolve
  // against a selected chat working directory and execute an unrelated same-named program.
  return isAbsolute(normalized);
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const info = statSync(filePath);
    if (!info.isFile()) return false;
    if (process.platform !== 'win32') accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string, env: Readonly<Record<string, string>>): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  if (!pathValue) return null;
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
  for (const entry of pathValue.split(delimiter)) {
    const dir = entry.trim();
    if (!dir) continue;
    for (const candidateName of names) {
      const candidate = join(dir, candidateName);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

const PROVIDER_CLI_ENV_OVERRIDE_KEYS = [
  'HAPPIER_CLAUDE_PATH',
  'HAPPY_CLAUDE_PATH',
  'HAPPIER_CODEX_PATH',
  'HAPPIER_CODEX_APP_SERVER_BIN',
  'HAPPIER_CODEX_TUI_BIN',
  'HAPPY_CODEX_TUI_BIN',
  'HAPPIER_CODEX_ACP_BIN',
  'HAPPIER_OPENCODE_PATH',
] as const;

function normalizeAbsoluteProviderOverride(raw: string | undefined, env: Readonly<Record<string, string>>): string | null {
  const normalized = typeof raw === 'string' ? normalizeCliPath(raw) : null;
  if (!normalized) return null;
  const expanded = expandHomeDirPath(normalized, env);
  return expanded && isAbsolute(expanded) ? expanded : null;
}

export function buildProviderEnv(
  baseEnv: Readonly<Record<string, string>>,
  providerConfigs: LocalChatProviderConfigsV1,
  provider: LocalChatProviderIdV1,
): Record<string, string> {
  const env: Record<string, string> = { ...baseEnv };
  // Never mutate process.env from a provider request: concurrent local sessions with different
  // user-selected paths must stay isolated, and child processes must only inherit their own env.
  for (const key of PROVIDER_CLI_ENV_OVERRIDE_KEYS) {
    if (!(key in env)) continue;
    const normalized = normalizeAbsoluteProviderOverride(env[key], baseEnv);
    if (normalized) env[key] = normalized;
    else delete env[key];
  }
  const config = providerConfigs[provider];
  const configuredRaw = typeof config.cliPath === 'string' ? normalizeCliPath(config.cliPath) : null;
  const configuredPath = configuredRaw && isAbsolute(configuredRaw) ? configuredRaw : null;
  if (configuredPath) {
    if (provider === 'codex') {
      if (basename(configuredPath).toLowerCase().includes('codex-acp')) {
        env.HAPPIER_CODEX_ACP_BIN = configuredPath;
        env.HAPPIER_CODEX_EXECUTION_RUN_TRANSPORT = 'acp';
      } else {
        env.HAPPIER_CODEX_PATH = configuredPath;
      }
    } else if (provider === 'claude-code') {
      env.HAPPIER_CLAUDE_PATH = configuredPath;
    } else {
      env.HAPPIER_OPENCODE_PATH = configuredPath;
    }
  }
  // OpenCode's stdio ACP mode is the provider-native path for desktop local chat; it avoids
  // managing a localhost server and routes approvals through our interactive handler.
  if (provider === 'opencode') {
    env.HAPPIER_OPENCODE_BACKEND_MODE = 'acp';
  }
  // The bundled local sidecar has no implicit network permission to bootstrap a JS runtime.
  env.HAPPIER_LOCAL_CHAT_NO_RUNTIME_DOWNLOAD = '1';
  return env;
}

export function checkProviderAvailability(
  provider: LocalChatProviderIdV1,
  providerConfigs: LocalChatProviderConfigsV1,
  env: Record<string, string>,
): LocalChatCheckProviderResponseV1 {
  const envKey = providerEnvKey(provider);
  const config = providerConfigs[provider];
  const configuredPath = typeof config.cliPath === 'string' ? normalizeCliPath(config.cliPath) : null;
  if (configuredPath) {
    const usable = isAbsolute(configuredPath) && isExecutableFile(configuredPath);
    if (usable && provider === 'codex' && basename(configuredPath).toLowerCase().includes('codex-acp')) {
      return {
        ok: true,
        provider,
        available: true,
        source: 'override',
        envKey: 'HAPPIER_CODEX_ACP_BIN',
      };
    }
    return {
      ok: true,
      provider,
      available: usable,
      source: usable ? 'override' : 'none',
      envKey,
    };
  }
  const resolved = resolveProviderCliCommand(providerCatalogId(provider), { processEnv: env });
  if (resolved) {
    return {
      ok: true,
      provider,
      available: true,
      source: resolved.source,
      envKey,
    };
  }
  if (provider === 'codex') {
    const acpOverride = typeof env.HAPPIER_CODEX_ACP_BIN === 'string' ? env.HAPPIER_CODEX_ACP_BIN.trim() : '';
    if (acpOverride) {
      const available = isExecutableFile(acpOverride);
      return {
        ok: true,
        provider,
        available,
        source: available ? 'override' : 'none',
        envKey: 'HAPPIER_CODEX_ACP_BIN',
      };
    }
    const acpOnPath = findOnPath('codex-acp', env);
    if (acpOnPath) {
      return {
        ok: true,
        provider,
        available: true,
        source: 'system',
        envKey: 'HAPPIER_CODEX_ACP_BIN',
      };
    }
  }
  return {
    ok: true,
    provider,
    available: false,
    source: 'none',
    envKey,
  };
}

export function defaultCreateBackend(context: LocalChatBackendFactoryContext): AgentBackend {
  return createExecutionRunBackend({
    cwd: context.cwd,
    backendId: context.provider,
    permissionMode: 'default',
    nativePermissions: true,
    localRuntime: true,
    runtimeEnv: context.env,
    accountSettings: {},
    resolveMcpServers: async () => ({}),
    interactivePermissionHandler: context.permissionHandler,
    start: null,
  });
}
