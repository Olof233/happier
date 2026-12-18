import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const { SessionHandoffNotesContent } = await import('./SessionHandoffNotesContent');

const SNAPSHOT = {
    primaryItemId: 'task-1',
    items: [
        { id: 'goal-1', kind: 'goal', origin: 'vendor', status: 'active', title: 'Ship safely', updatedAt: 1 },
        { id: 'task-1', kind: 'task', origin: 'vendor', status: 'active', title: 'Finish parser', updatedAt: 1 },
    ],
};

describe('SessionHandoffNotesContent', () => {
    it('saves user-authored notes with trusted facts kept as agent suggestions', async () => {
        const onSave = vi.fn();
        const requestClose = vi.fn();
        const screen = await renderScreen(
            <SessionHandoffNotesContent
                value={undefined}
                snapshot={SNAPSHOT}
                editable
                onSave={onSave}
                requestClose={requestClose}
            />,
        );
        const constraints = screen.findByTestId('handoff-notes-constraints');
        expect(constraints).not.toBeNull();
        await act(async () => {
            constraints?.props.onChangeText?.('Do not touch production credentials');
        });
        await screen.pressByTestIdAsync('handoff-notes-save');
        expect(onSave).toHaveBeenCalledWith({
            v: 1,
            goals: [{ text: 'Ship safely', source: 'agent' }],
            constraints: [{ text: 'Do not touch production credentials', source: 'user' }],
            nextSteps: [{ text: 'Finish parser', source: 'agent' }],
        });
        expect(requestClose).toHaveBeenCalledTimes(1);
    });

    it('keeps an unconfirmed decision in the proposed list instead of upgrading it to confirmed', async () => {
        const onSave = vi.fn();
        const screen = await renderScreen(
            <SessionHandoffNotesContent
                value={{ v: 1, decisions: [{ text: 'Still unconfirmed', source: 'user' }] }}
                snapshot={null}
                editable
                onSave={onSave}
                requestClose={() => {}}
            />,
        );
        expect(screen.findByTestId('handoff-notes-proposedDecisions')?.props.value).toBe('Still unconfirmed');
        expect(screen.findByTestId('handoff-notes-decisions')?.props.value).toBe('');
        await screen.pressByTestIdAsync('handoff-notes-save');
        expect(onSave).toHaveBeenCalledWith({
            v: 1,
            decisions: [{ text: 'Still unconfirmed', source: 'user', confirmed: false }],
        });
    });

    it('shows a pre-save warning for overlong or over-limit notes and does not silently add suggestions with no user input', async () => {
        const onSave = vi.fn();
        const screen = await renderScreen(
            <SessionHandoffNotesContent
                value={undefined}
                snapshot={SNAPSHOT}
                editable
                onSave={onSave}
                requestClose={() => {}}
            />,
        );
        await screen.pressByTestIdAsync('handoff-notes-save');
        expect(onSave).toHaveBeenCalledWith(undefined);

        const many = Array.from({ length: 51 }, (_, index) => `constraint ${index}`).join('\n');
        await act(async () => {
            screen.findByTestId('handoff-notes-constraints')?.props.onChangeText?.(many);
        });
        expect(screen.findByTestId('handoff-notes-limit-warning')).not.toBeNull();
        expect(screen.findByTestId('handoff-notes-limit-issue-0')).not.toBeNull();
    });

    it('clears optional notes without persisting anything', async () => {
        const onSave = vi.fn();
        const screen = await renderScreen(
            <SessionHandoffNotesContent
                value={{ v: 1, constraints: [{ text: 'Keep local', source: 'user' }] }}
                snapshot={null}
                editable
                onSave={onSave}
                requestClose={() => {}}
            />,
        );
        await screen.pressByTestIdAsync('handoff-notes-clear');
        expect(onSave).toHaveBeenCalledWith(undefined);
    });
});
