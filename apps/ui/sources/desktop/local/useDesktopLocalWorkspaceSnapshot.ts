import * as React from 'react';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesSnapshotResponseV1Schema,
} from '@happier-dev/protocol';

import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
} from '@/utils/platform/desktopLocalSourcePet';

export type DesktopLocalWorkspaceSnapshot = Extract<
    ReturnType<typeof ExternalSourcesSnapshotResponseV1Schema.parse>,
    { ok: true }
>;

export type DesktopLocalWorkspaceSnapshotState = Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    snapshot: DesktopLocalWorkspaceSnapshot | null;
    refresh: () => Promise<void>;
}>;

const DEFAULT_POLL_INTERVAL_MS = 3_000;

export function useDesktopLocalWorkspaceSnapshot(
    options?: Readonly<{ pollIntervalMs?: number | null }>,
): DesktopLocalWorkspaceSnapshotState {
    const pollIntervalMs = options?.pollIntervalMs === undefined
        ? DEFAULT_POLL_INTERVAL_MS
        : options.pollIntervalMs;
    const [state, setState] = React.useState<Readonly<{
        status: 'loading' | 'ready' | 'unavailable';
        snapshot: DesktopLocalWorkspaceSnapshot | null;
    }>>({ status: 'loading', snapshot: null });
    const mountedRef = React.useRef(true);
    const requestSeqRef = React.useRef(0);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const refresh = React.useCallback(async () => {
        const requestSeq = requestSeqRef.current + 1;
        requestSeqRef.current = requestSeq;
        try {
            const raw = await callExternalSourcesRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
                {},
                {
                    machineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
                    serverId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
                },
            );
            if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;
            const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse(raw);
            if (parsed.success && parsed.data.ok) {
                setState({ status: 'ready', snapshot: parsed.data });
            } else {
                setState((current) => ({
                    status: current.snapshot ? 'ready' : 'unavailable',
                    snapshot: current.snapshot,
                }));
            }
        } catch {
            if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;
            setState((current) => ({
                status: current.snapshot ? 'ready' : 'unavailable',
                snapshot: current.snapshot,
            }));
        }
    }, []);

    React.useEffect(() => {
        void refresh();
        if (pollIntervalMs === null || pollIntervalMs <= 0) return undefined;
        const timer = setInterval(() => {
            void refresh();
        }, pollIntervalMs);
        return () => clearInterval(timer);
    }, [pollIntervalMs, refresh]);

    return {
        status: state.status,
        snapshot: state.snapshot,
        refresh,
    };
}
