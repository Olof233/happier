import type {
    ExternalSourceSessionV1,
    LocalChatProviderIdV1,
    LocalChatSessionV1,
} from '@happier-dev/protocol';


import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

export function newRequestId(): string {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return `req_${cryptoApi.randomUUID()}`;
    return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function providerLabel(provider: LocalChatProviderIdV1): string {
    switch (provider) {
        case 'codex':
            return t('desktopLocalChat.providerCodex');
        case 'claude-code':
            return t('desktopLocalChat.providerClaudeCode');
        case 'opencode':
            return t('desktopLocalChat.providerOpencode');
    }
}

export function statusLabel(status: LocalChatSessionV1['status']): string {
    switch (status) {
        case 'idle':
            return t('desktopLocalChat.statusIdle');
        case 'running':
            return t('desktopLocalChat.statusRunning');
        case 'waiting_permission':
            return t('desktopLocalChat.statusWaitingPermission');
        case 'error':
            return t('desktopLocalChat.statusError');
        case 'interrupted':
            return t('desktopLocalChat.statusInterrupted');
    }
}

/** Human-facing folder name; the full absolute path stays available on demand. */
export function formatLocalFolderName(cwd: string): string {
    const normalized = typeof cwd === 'string' ? cwd.trim() : '';
    if (!normalized) return '';
    const parts = normalized.split(/[\\/]+/).filter((part) => part.length > 0);
    return parts.length > 0 ? parts[parts.length - 1]! : normalized;
}

export function sessionErrorText(session: LocalChatSessionV1): string | null {
    if (!session.error && !session.errorCode) return null;
    switch (session.errorCode) {
        case 'interrupted':
            return t('desktopLocalChat.sessionErrorInterrupted');
        case 'resume_failed':
            return `${t('desktopLocalChat.sessionErrorResumeFailed')}${session.error ? `\n${session.error}` : ''}`;
        case 'provider_unavailable':
            return `${t('desktopLocalChat.sessionErrorProviderUnavailable')}${session.error ? `\n${session.error}` : ''}`;
        default:
            return session.error ?? t('desktopLocalChat.sessionErrorGeneric');
    }
}

export function resolveExternalSessionSubtitle(session: ExternalSourceSessionV1): string {
    const status = session.presentation === 'tracking-ended'
        ? t('desktopLocalWorkspace.sessionStopped')
        : session.presentation;
    return `${session.sourceName} · ${status}${session.unread ? ` · ${t('desktopLocalWorkspace.sessionUnread')}` : ''}`;
}

export function resolveExternalSessionTestId(session: ExternalSourceSessionV1): string {
    return `desktop-local-workspace-session-${toTestIdSafeValue(`${session.sourceId}-${session.sessionId}`)}`;
}
