import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const native = vi.hoisted(() => ({
    isTauri: true,
    handler: null as null | ((activity: { visible: boolean; focused: boolean; minimized: boolean }) => void),
    cleanup: vi.fn(async () => {}),
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => native.isTauri,
}));

vi.mock('@/utils/platform/desktopWindowBridge', () => ({
    listenDesktopMainWindowActivity: async (
        handler: (activity: { visible: boolean; focused: boolean; minimized: boolean }) => void,
    ) => {
        native.handler = handler;
        return native.cleanup;
    },
}));

import { useDesktopLocalWorkspaceActivity, type DesktopLocalWorkspaceActivity } from './useDesktopLocalWorkspaceActivity';

function Probe(props: Readonly<{ onValue: (value: DesktopLocalWorkspaceActivity) => void }>): null {
    const value = useDesktopLocalWorkspaceActivity();
    props.onValue(value);
    return null;
}

describe('useDesktopLocalWorkspaceActivity', () => {
    afterEach(() => {
        standardCleanup();
        native.isTauri = true;
        native.handler = null;
        native.cleanup.mockClear();
        vi.unstubAllGlobals();
    });

    it('requires the native main-window boundary to be visible, unminimized and focused', async () => {
        const doc = new EventTarget() as EventTarget & { visibilityState: string; hasFocus: () => boolean };
        doc.visibilityState = 'visible';
        doc.hasFocus = () => true;
        vi.stubGlobal('document', doc);
        vi.stubGlobal('window', new EventTarget());
        let latest: DesktopLocalWorkspaceActivity | null = null;
        const readLatest = (): DesktopLocalWorkspaceActivity => latest as DesktopLocalWorkspaceActivity;
        const screen = await renderScreen(<Probe onValue={(value) => { latest = value; }} />);
        try {
            await act(async () => { await Promise.resolve(); });
            expect(native.handler).toBeTypeOf('function');

            await act(async () => {
                native.handler?.({ visible: false, focused: false, minimized: false });
            });
            expect(readLatest()).toEqual({ visible: false, focused: false, activelyViewed: false });

            await act(async () => {
                native.handler?.({ visible: true, focused: false, minimized: false });
            });
            expect(readLatest()).toEqual({ visible: true, focused: false, activelyViewed: false });

            await act(async () => {
                native.handler?.({ visible: true, focused: false, minimized: true });
            });
            expect(readLatest().activelyViewed).toBe(false);

            await act(async () => {
                native.handler?.({ visible: true, focused: true, minimized: false });
            });
            expect(readLatest()).toEqual({ visible: true, focused: true, activelyViewed: true });

            // Going hidden/focused-lost again immediately stops active viewing.
            await act(async () => {
                native.handler?.({ visible: false, focused: true, minimized: false });
            });
            expect(readLatest().activelyViewed).toBe(false);
        } finally {
            await screen.unmount();
        }
        expect(native.cleanup).toHaveBeenCalledTimes(1);
    });
});
