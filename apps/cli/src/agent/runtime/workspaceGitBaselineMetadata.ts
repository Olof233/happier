import { captureWorkspaceGitBaseline } from '@/session/agentTransition/workspaceHandoffFacts';

/**
 * Record the local workspace Git baseline once, for a brand-new Session, before
 * that Session's row is created and before any Agent runtime executes in it.
 *
 * The runner is the workspace owner: it runs on the machine and cwd where the
 * Agent will work. The capture is bounded and best-effort — non-Git directories,
 * timeouts and unavailable Git degrade to no baseline, so startup is never
 * blocked on repository inspection. Existing Sessions (resume/attach) must not
 * recapture: their original session-start baseline is the only truthful anchor.
 */
export async function attachWorkspaceGitBaselineToNewSessionMetadata(params: Readonly<{
  metadata: object;
  directory?: unknown;
  timeoutMs?: number;
  capture?: typeof captureWorkspaceGitBaseline;
}>): Promise<void> {
  const record = params.metadata as Record<string, unknown>;
  if (record.workspaceGitBaselineV1 !== undefined) return;
  const rawPath = typeof params.directory === 'string'
    ? params.directory
    : typeof record.path === 'string'
      ? record.path
      : '';
  const workspacePath = rawPath.trim();
  if (!workspacePath) return;
  const capture = params.capture ?? captureWorkspaceGitBaseline;
  const baseline = await capture({
    workspacePath,
    timeoutMs: params.timeoutMs ?? 1_000,
  }).catch(() => null);
  if (!baseline) return;
  record.workspaceGitBaselineV1 = baseline;
}
