import * as React from 'react';

import type { LocalChatProviderIdV1, LocalChatSessionV1 } from '@happier-dev/protocol';

import {
    PET_COMPANION_ACTIVITY_PRIORITY,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { useDesktopLocalSourcePetAssociation } from '@/components/pets/external/desktopLocalSourcePetAssociation';
import { isDesktopLocalSourcePetTarget } from '@/utils/platform/desktopLocalSourcePet';

import { providerLabel } from './desktopLocalChatPresentation';
import {
    getDesktopLocalChatSnapshot,
    subscribeDesktopLocalChat,
} from './desktopLocalChatStore';

type LocalChatActivityStatus = Exclude<PetCompanionTrayItem['status'], never>;

function resolveLocalChatStatus(session: LocalChatSessionV1): LocalChatActivityStatus | null {
    if (session.status === 'waiting_permission') return 'waiting';
    if (session.status === 'running') return 'running';
    // A read error/interrupted session must not keep a failed capsule forever; only an unread
    // failure needs the person's attention.
    if (session.status === 'error' || session.status === 'interrupted') {
        return session.unread ? 'failed' : null;
    }
    if (session.status !== 'idle' || !session.unread) return null;
    if (session.lastRun?.state === 'failed' || session.lastRun?.state === 'cancelled') return 'failed';
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
        const message = session.messages[index]!;
        if (message.role !== 'assistant') continue;
        if (message.state === 'error' || message.state === 'cancelled') return 'failed';
        break;
    }
    return 'review';
}

function resolveLocalChatRunIdentity(session: LocalChatSessionV1): Readonly<{
    provider: LocalChatProviderIdV1;
    nativeSessionId: string | null;
    runId: string | null;
    runSequence: number;
}> {
    const run = session.lastRun;
    const provider = run?.provider ?? session.provider;
    const mappedNative = session.providerSessions?.[provider]?.nativeSessionId;
    const topLevelNative = provider === session.provider ? session.nativeSessionId : undefined;
    const nativeSessionId = mappedNative ?? topLevelNative ?? run?.nativeSessionId ?? null;
    const runSequence = Math.max(1, run?.sequence ?? session.runSeq ?? 1);
    return {
        provider,
        nativeSessionId: typeof nativeSessionId === 'string' && nativeSessionId.trim() ? nativeSessionId : null,
        runId: typeof run?.runId === 'string' && run.runId.trim() ? run.runId : null,
        runSequence,
    };
}

export function buildLocalChatTrayItems(
    sessions: readonly LocalChatSessionV1[],
    machineId: string,
): PetCompanionTrayItem[] {
    const items: PetCompanionTrayItem[] = [];
    for (const session of sessions) {
        const status = resolveLocalChatStatus(session);
        if (!status) continue;
        const identity = resolveLocalChatRunIdentity(session);
        const providerName = providerLabel(identity.provider);
        // Prompt-derived titles stay private; only an explicitly chosen title may appear on the
        // overlay capsule payload.
        const title = session.titleSource === 'user' ? session.title : providerName;
        const dismissKey = [
            'local',
            machineId,
            identity.provider,
            identity.nativeSessionId ?? session.id,
            identity.runId ?? `seq:${identity.runSequence}`,
            status,
        ].join(':');
        items.push({
            id: dismissKey,
            dismissKey,
            sessionId: session.id,
            status,
            priority: PET_COMPANION_ACTIVITY_PRIORITY[status],
            title,
            subtitle: null,
            activityAtMs: status === 'running' || status === 'waiting' ? null : session.updatedAtMs,
            expiresAtMs: null,
            actions: {
                open: true,
                dismiss: true,
                quickReply: false,
            },
            origin: 'local',
            machineId,
            sourceId: identity.provider,
            sourceAdapter: identity.provider,
            sourceName: providerName,
            ...(identity.nativeSessionId ? { nativeSessionId: identity.nativeSessionId } : {}),
            ...(identity.runId ? { runId: identity.runId } : {}),
            runSequence: identity.runSequence,
            unread: session.unread === true,
            waiting: status === 'waiting',
        });
    }
    return items;
}

export function useLocalChatActivityItems(): PetCompanionTrayItem[] {
    const association = useDesktopLocalSourcePetAssociation();
    const snapshot = React.useSyncExternalStore(
        subscribeDesktopLocalChat,
        getDesktopLocalChatSnapshot,
        getDesktopLocalChatSnapshot,
    );
    const localDesktop = isDesktopLocalSourcePetTarget();
    return React.useMemo(() => (
        localDesktop
            ? buildLocalChatTrayItems(snapshot.sessions, association.itemMachineId)
            : []
    ), [association.itemMachineId, localDesktop, snapshot.sessions]);
}
