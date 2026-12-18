import * as React from 'react';

import { ensureDesktopLocalChatOwner } from './desktopLocalChatStore';

/**
 * Keeps the single trusted local-chat owner alive for the whole main window, independent of
 * which route is mounted or whether the window is hidden.
 */
export function DesktopLocalChatOwnerRuntime(): null {
    React.useEffect(() => {
        ensureDesktopLocalChatOwner();
    }, []);
    return null;
}
