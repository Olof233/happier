import { ensureManagedJavaScriptRuntimeCommand } from './managedJavaScriptRuntime';
import { resolveJavaScriptRuntimeExecutable } from './resolveJavaScriptRuntimeExecutable';

export async function ensureJavaScriptRuntimeExecutable(params: Readonly<{
  isBunRuntime: boolean;
  processEnv?: NodeJS.ProcessEnv;
  currentExecPath?: string | null;
  /** Local offline surfaces must fail closed instead of downloading a managed runtime. */
  allowManagedDownload?: boolean;
}>): Promise<string | null> {
  const processEnv = params.processEnv ?? process.env;
  const resolved = resolveJavaScriptRuntimeExecutable({
    isBunRuntime: params.isBunRuntime,
    processEnv,
    currentExecPath: params.currentExecPath,
  });
  if (resolved) return resolved;
  if (params.allowManagedDownload === false) return null;
  return await ensureManagedJavaScriptRuntimeCommand(processEnv);
}
