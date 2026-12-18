import * as React from 'react';

import {
    desktopLocalChatActions,
    ensureDesktopLocalChatOwner,
    getDesktopLocalChatSnapshot,
    subscribeDesktopLocalChat,
    type DesktopLocalChatActions,
    type DesktopLocalChatSnapshot,
} from './desktopLocalChatStore';

export type DesktopLocalChatState = DesktopLocalChatSnapshot & DesktopLocalChatActions;

export function useDesktopLocalChat(options?: Readonly<{ pollIntervalMs?: number | null }>): DesktopLocalChatState {
    void options;
    React.useEffect(() => {
        ensureDesktopLocalChatOwner();
    }, []);

    const snapshot = React.useSyncExternalStore(
        subscribeDesktopLocalChat,
        getDesktopLocalChatSnapshot,
        getDesktopLocalChatSnapshot,
    );

    return {
        ...snapshot,
        ...desktopLocalChatActions,
    };
}
