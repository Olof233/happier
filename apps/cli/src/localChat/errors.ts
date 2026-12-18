import type { LocalChatErrorCodeV1, LocalChatProviderIdV1 } from '@happier-dev/protocol';

export const ERROR_MESSAGE_MAX = 2000;

export class ResumeNativeSessionError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Could not resume the previous native session: ${detail}`);
    this.name = 'ResumeNativeSessionError';
  }
}

export class NativeSessionLoadUnsupportedError extends Error {
  constructor() {
    super('The selected local provider does not support resuming this native session.');
    this.name = 'NativeSessionLoadUnsupportedError';
  }
}

export class CancelledLocalTurnError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledLocalTurnError';
  }
}

/**
 * Remove common credential shapes from provider/runtime diagnostics before they are
 * persisted, shown in the UI, or emitted to any other surface.
 */
export function redactSensitiveText(input: string): string {
  let text = input;
  text = text.replace(/(https?:\/\/)([^:@\s/]+):([^@\s/]+)@/gi, '$1[redacted]:[redacted]@');
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[redacted]');
  text = text.replace(/\b(sk-[A-Za-z0-9_-]{6,})\b/g, '[redacted]');
  text = text.replace(/\b(?:ghp|gho|github_pat|xox[baprs]|AKIA)[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  text = text.replace(
    /((?:"|')?(?:api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|token|secret|password|passwd|authorization|credential|private[-_]?key)(?:"|')?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    '$1[redacted]',
  );
  return text;
}

export function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const trimmed = redactSensitiveText(raw).trim();
  const message = trimmed.length > 0 ? trimmed : 'Local chat operation failed.';
  return message.length > ERROR_MESSAGE_MAX ? `${message.slice(0, ERROR_MESSAGE_MAX)}…` : message;
}

function providerDisplayName(provider: LocalChatProviderIdV1): string {
  switch (provider) {
    case 'codex':
      return 'Codex';
    case 'claude-code':
      return 'Claude Code';
    case 'opencode':
      return 'OpenCode';
  }
}

export function classifyFailure(
  provider: LocalChatProviderIdV1,
  error: unknown,
): Readonly<{ errorCode: LocalChatErrorCodeV1; error: string }> {
  if (error instanceof ResumeNativeSessionError) {
    return {
      errorCode: 'resume_failed',
      error: `${sanitizeErrorMessage(error)} You can create a new local session or retry.`,
    };
  }
  if (error instanceof NativeSessionLoadUnsupportedError) {
    return {
      errorCode: 'native_load_unsupported',
      error: `${sanitizeErrorMessage(error)} You can create a new local session or retry.`,
    };
  }
  if (error instanceof CancelledLocalTurnError) {
    return { errorCode: 'cancelled', error: 'Cancelled' };
  }
  const message = sanitizeErrorMessage(error);
  const lower = message.toLowerCase();
  if (lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('usage limit')) {
    return {
      errorCode: 'backend_error',
      error: message,
    };
  }
  const isProviderUnavailable = lower.includes('not installed')
    || lower.includes('not found on path')
    || lower.includes('not available on path')
    || lower.includes('unable to resolve')
    || lower.includes('executable not found')
    || lower.includes('enoent')
    || lower.includes('spawn codex')
    || lower.includes('spawn claude')
    || lower.includes('spawn opencode')
    || lower.includes('not logged in')
    || lower.includes('cli path is invalid')
    || lower.includes('not executable')
    || lower.includes('no runnable');
  if (isProviderUnavailable) {
    const label = providerDisplayName(provider);
    return {
      errorCode: 'provider_unavailable',
      error: `${label} CLI is not available or not ready on this computer. Install and sign in to ${label}, or set its local CLI path, then retry. (${message})`,
    };
  }
  return {
    errorCode: 'backend_error',
    error: message,
  };
}
