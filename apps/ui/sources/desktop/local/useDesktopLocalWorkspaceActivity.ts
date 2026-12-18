import * as React from 'react';

import {
    listenDesktopMainWindowActivity,
    type DesktopMainWindowActivity,
} from '@/utils/platform/desktopWindowBridge';
import { readHostWindowFocus } from '@/utils/runtime/readHostWindowFocus';
import { isTauriDesktop } from '@/utils/platform/tauri';

export type DesktopLocalWorkspaceActivity = Readonly<{
    visible: boolean;
    focused: boolean;
    activelyViewed: boolean;
}>;

function readDocumentVisibility(): boolean {
    const doc = (globalThis as unknown as { document?: { visibilityState?: string } }).document;
    return doc?.visibilityState !== 'hidden';
}

function readDocumentFocus(): boolean {
    return readHostWindowFocus() !== false;
}

/**
 * Whether the main window is actually on screen and focused right now. The native main-window
 * boundary is authoritative on desktop; document visibility/focus is the fallback for hosts and
 * tests that do not provide native state. Read acknowledgements use this so a hidden, minimized
 * or background window never marks a fresh reminder read merely because its route is still `/`.
 */
export function useDesktopLocalWorkspaceActivity(): DesktopLocalWorkspaceActivity {
    const [documentTick, setDocumentTick] = React.useState(0);
    const [nativeActivity, setNativeActivity] = React.useState<DesktopMainWindowActivity | null>(null);

    React.useEffect(() => {
        const update = () => setDocumentTick((tick) => tick + 1);
        const doc = (globalThis as unknown as {
            document?: {
                addEventListener?: (event: string, listener: () => void) => void;
                removeEventListener?: (event: string, listener: () => void) => void;
            };
        }).document;
        const hostWindow = (globalThis as unknown as {
            window?: {
                addEventListener?: (event: string, listener: () => void) => void;
                removeEventListener?: (event: string, listener: () => void) => void;
            };
        }).window;
        doc?.addEventListener?.('visibilitychange', update);
        hostWindow?.addEventListener?.('focus', update);
        hostWindow?.addEventListener?.('blur', update);
        return () => {
            doc?.removeEventListener?.('visibilitychange', update);
            hostWindow?.removeEventListener?.('focus', update);
            hostWindow?.removeEventListener?.('blur', update);
        };
    }, []);

    React.useEffect(() => {
        if (!isTauriDesktop()) return undefined;
        let active = true;
        let stop: (() => Promise<void>) | null = null;
        void listenDesktopMainWindowActivity((next) => {
            if (!active) return;
            setNativeActivity((current) => (
                current
                && current.visible === next.visible
                && current.focused === next.focused
                && current.minimized === next.minimized
                    ? current
                    : next
            ));
        }).then((cleanup) => {
            if (!active) {
                void cleanup();
                return;
            }
            stop = cleanup;
        }).catch(() => {});
        return () => {
            active = false;
            void stop?.();
        };
    }, []);

    return React.useMemo(() => {
        void documentTick;
        const documentVisible = readDocumentVisibility();
        const documentFocused = readDocumentFocus();
        const visible = documentVisible && (nativeActivity ? nativeActivity.visible && !nativeActivity.minimized : true);
        const focused = documentFocused && (nativeActivity ? nativeActivity.focused : true);
        return {
            visible,
            focused,
            activelyViewed: visible && focused,
        };
    }, [documentTick, nativeActivity]);
}
