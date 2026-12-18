import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function candidatePackageNames(platform: NodeJS.Platform, arch: string): string[] {
  const normalizedArch = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null;
  if (!normalizedArch) return [];
  if (platform === 'darwin' || platform === 'win32') {
    return [`claude-agent-sdk-${platform}-${normalizedArch}`];
  }
  if (platform === 'linux') {
    const isMusl = (() => {
      try {
        const report = (process as NodeJS.Process & { report?: { getReport?: () => unknown } }).report?.getReport?.();
        const header = report && typeof report === 'object' && 'header' in report
          ? (report as { header?: { glibcVersionRuntime?: unknown } }).header
          : undefined;
        return !(typeof header?.glibcVersionRuntime === 'string' && header.glibcVersionRuntime.trim().length > 0);
      } catch {
        return false;
      }
    })();
    return isMusl
      ? [`claude-agent-sdk-linux-${normalizedArch}-musl`, `claude-agent-sdk-linux-${normalizedArch}`]
      : [`claude-agent-sdk-linux-${normalizedArch}`, `claude-agent-sdk-linux-${normalizedArch}-musl`];
  }
  return [];
}

/** Resolves the repository's platform/architecture Claude Agent SDK native executable when present. */
export function resolveBundledClaudeAgentSdkExecutable(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const executableName = platform === 'win32' ? 'claude.exe' : 'claude';
  const packageNames = candidatePackageNames(platform, arch);
  if (packageNames.length === 0) return null;
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '..', '..', '..', '..');
  const roots = [...new Set([
    repoRoot,
    dirname(repoRoot),
    process.cwd(),
    resolve(process.cwd(), '..'),
    resolve(process.cwd(), '..', '..'),
    resolve(process.cwd(), '..', '..', '..'),
  ])];
  for (const root of roots) {
    for (const packageName of packageNames) {
      const candidate = join(root, 'node_modules', '@anthropic-ai', packageName, executableName);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}
