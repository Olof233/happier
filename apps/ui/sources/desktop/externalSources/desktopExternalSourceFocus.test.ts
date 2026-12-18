import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    confirmDesktopExternalSourceFocus,
    getPendingDesktopExternalSourceFocus,
    rejectDesktopExternalSourceFocus,
    requestDesktopExternalSourceFocus,
    resetDesktopExternalSourceFocusForTests,
} from './desktopExternalSourceFocus';

describe('desktopExternalSourceFocus', () => {
    afterEach(() => {
        resetDesktopExternalSourceFocusForTests();
        vi.useRealTimers();
    });

    it('resolves true only after explicit confirmation and rejects stale or missing targets', async () => {
        const opening = requestDesktopExternalSourceFocus({
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        });
        const pending = getPendingDesktopExternalSourceFocus();
        expect(pending?.target).toEqual({ sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' });
        expect(confirmDesktopExternalSourceFocus((pending?.requestId ?? 0) + 1)).toBe(false);
        expect(confirmDesktopExternalSourceFocus(pending!.requestId)).toBe(true);
        await expect(opening).resolves.toBe(true);
        expect(getPendingDesktopExternalSourceFocus()).toBeNull();

        await expect(requestDesktopExternalSourceFocus({
            sourceId: '',
            sessionId: 'native-1',
            runId: 'run-1',
        })).resolves.toBe(false);
        await expect(requestDesktopExternalSourceFocus({
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: '   ',
        })).resolves.toBe(false);
    });

    it('supersedes an older request and times out without clearing newer unread state', async () => {
        vi.useFakeTimers();
        const first = requestDesktopExternalSourceFocus({
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-1',
        });
        const firstId = getPendingDesktopExternalSourceFocus()!.requestId;
        const second = requestDesktopExternalSourceFocus({
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-2',
        });
        await expect(first).resolves.toBe(false);
        expect(confirmDesktopExternalSourceFocus(firstId)).toBe(false);
        const secondId = getPendingDesktopExternalSourceFocus()!.requestId;
        expect(rejectDesktopExternalSourceFocus(secondId)).toBe(true);
        await expect(second).resolves.toBe(false);

        const third = requestDesktopExternalSourceFocus({
            sourceId: 'codex',
            sessionId: 'native-1',
            runId: 'run-3',
        });
        await vi.advanceTimersByTimeAsync(2_000);
        await expect(third).resolves.toBe(false);
        expect(getPendingDesktopExternalSourceFocus()).toBeNull();
    });
});
