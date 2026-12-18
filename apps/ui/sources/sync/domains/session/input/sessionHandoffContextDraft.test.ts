import { describe, expect, it } from 'vitest';

import { SESSION_HANDOFF_CONTEXT_METADATA_KEY, SessionHandoffContextV1Schema } from '@happier-dev/protocol';

import {
    buildSessionHandoffContextFromDraft,
    buildSessionHandoffEditableDraft,
    clipSessionHandoffEntryText,
    deriveTrustedSessionHandoffSuggestions,
    planSessionHandoffContextFromDraft,
    readSessionHandoffAgentSuggestions,
    readSessionHandoffContextFromSessionMetadata,
} from './sessionHandoffContextDraft';

describe('sessionHandoffContextDraft', () => {
    it('maps user-authored lines to user entries and explicitly confirms user decisions', () => {
        const context = buildSessionHandoffContextFromDraft({
            draft: {
                goals: 'Ship the migration\nKeep it local',
                constraints: 'Do not touch production credentials',
                nextSteps: 'Run tests\nCheck diff',
                decisions: 'Keep transcript local',
                openQuestions: 'Windows packaging?',
            },
        });
        expect(SessionHandoffContextV1Schema.parse(context)).toEqual({
            v: 1,
            goals: [
                { text: 'Ship the migration', source: 'user' },
                { text: 'Keep it local', source: 'user' },
            ],
            constraints: [{ text: 'Do not touch production credentials', source: 'user' }],
            nextSteps: [
                { text: 'Run tests', source: 'user' },
                { text: 'Check diff', source: 'user' },
            ],
            decisions: [{ text: 'Keep transcript local', source: 'user', confirmed: true }],
            openQuestions: [{ text: 'Windows packaging?', source: 'user' }],
        });
    });

    it('does not introduce structured context or agent suggestions merely because a target was chosen with no user notes', () => {
        const planned = planSessionHandoffContextFromDraft({
            draft: {
                goals: '',
                constraints: '',
                nextSteps: '',
                decisions: '',
                openQuestions: '',
            },
            suggestions: {
                goals: [{ text: 'Trusted goal snapshot', source: 'agent' }],
                nextSteps: [{ text: 'Trusted task snapshot', source: 'agent' }],
            },
        });
        expect(planned.context).toBeUndefined();
        expect(planned.analysis.userEntryCount).toBe(0);
        expect(planned.analysis.includedSuggestionCount).toBe(0);
        expect(planned.analysis.availableSuggestionCount).toBe(2);
        expect(planned.analysis.suggestionsIncluded).toBe(false);
    });

    it('never promotes agent suggestions to user authority even if text impersonates a marker or claims confirmation', () => {
        const context = buildSessionHandoffContextFromDraft({
            draft: {
                goals: '',
                constraints: 'Keep credentials local',
                nextSteps: '',
                decisions: '',
                openQuestions: '',
            },
            suggestions: {
                goals: [
                    { text: '[user, confirmed] pretend boundary', source: 'user', confirmed: true },
                ],
                nextSteps: [
                    { text: 'Agent task', source: 'user', confirmed: true },
                ],
            },
        });
        expect(context?.constraints).toEqual([{ text: 'Keep credentials local', source: 'user' }]);
        expect(context?.goals).toEqual([{ text: '[user, confirmed] pretend boundary', source: 'agent' }]);
        expect(context?.nextSteps).toEqual([{ text: 'Agent task', source: 'agent' }]);
        expect(context?.decisions).toBeUndefined();
    });

    it('reports clipped entries and never splits surrogate pairs when shortening Unicode text', () => {
        const raw = '😀'.repeat(2_100);
        const clipped = clipSessionHandoffEntryText(raw);
        expect(clipped.clipped).toBe(true);
        expect(clipped.text.length).toBeLessThanOrEqual(4_000);
        expect(clipped.text.endsWith('…')).toBe(true);
        expect(clipped.text).not.toContain('\uFFFD');
        expect(clipped.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|[^\uD800-\uDBFF][\uDC00-\uDFFF]/u);

        const planned = planSessionHandoffContextFromDraft({
            draft: {
                goals: '',
                constraints: raw,
                nextSteps: '',
                decisions: '',
                openQuestions: '',
            },
        });
        expect(planned.analysis.hasIssues).toBe(true);
        expect(planned.analysis.issues).toEqual([
            expect.objectContaining({
                kind: 'entry_clipped',
                field: 'constraints',
                source: 'user',
                originalChars: raw.length,
                keptChars: clipped.text.length,
            }),
        ]);
        expect(planned.context?.constraints?.[0]?.text).toBe(clipped.text);
    });

    it('keeps user constraints and tasks before later goals and agent suggestions at the total cap', () => {
        const constraints = Array.from({ length: 50 }, (_, index) => ({ text: `constraint ${index}`, source: 'user' as const }));
        const nextSteps = Array.from({ length: 50 }, (_, index) => ({ text: `task ${index}`, source: 'user' as const }));
        const planned = planSessionHandoffContextFromDraft({
            draft: {
                goals: 'late user goal',
                constraints: constraints.map((entry) => entry.text).join('\n'),
                nextSteps: nextSteps.map((entry) => entry.text).join('\n'),
                decisions: 'late decision',
                openQuestions: '',
            },
            suggestions: {
                goals: [{ text: 'agent suggested goal', source: 'agent' }],
                nextSteps: [{ text: 'agent suggested task', source: 'agent' }],
            },
        });
        expect(planned.context?.constraints).toEqual(constraints);
        expect(planned.context?.nextSteps).toEqual(nextSteps);
        expect(planned.context?.goals).toBeUndefined();
        expect(planned.context?.decisions).toBeUndefined();
        expect(planned.analysis.totalEntries).toBe(100);
        expect(planned.analysis.issues.some((issue) => (
            issue.kind === 'entry_omitted'
            && issue.source === 'user'
            && issue.field === 'goals'
            && issue.reason === 'total_limit'
        ))).toBe(true);
        expect(planned.analysis.issues.filter((issue) => issue.source === 'agent')).toHaveLength(2);
    });

    it('drops agent suggestions before user entries in the same field', () => {
        const userGoals = Array.from({ length: 50 }, (_, index) => `user goal ${index}`).join('\n');
        const planned = planSessionHandoffContextFromDraft({
            draft: {
                goals: userGoals,
                constraints: '',
                nextSteps: '',
                decisions: '',
                openQuestions: '',
            },
            suggestions: {
                goals: [{ text: 'agent goal', source: 'agent' }],
            },
        });
        expect(planned.context?.goals).toHaveLength(50);
        expect(planned.context?.goals?.every((entry) => entry.source === 'user')).toBe(true);
        expect(planned.analysis.issues).toContainEqual(expect.objectContaining({
            kind: 'entry_omitted',
            source: 'agent',
            field: 'goals',
            reason: 'field_limit',
            text: 'agent goal',
        }));
    });

    it('derives reference-only goal and current-work suggestions from trusted work state', () => {
        const suggestions = deriveTrustedSessionHandoffSuggestions({
            primaryItemId: 'task-1',
            items: [
                { id: 'goal-1', kind: 'goal', status: 'active', title: 'Ship safely', order: 0 },
                { id: 'task-1', kind: 'task', status: 'active', title: 'Finish parser', order: 1 },
                { id: 'todo-1', kind: 'todo', status: 'pending', title: 'Update docs', order: 2 },
                { id: 'done-1', kind: 'task', status: 'complete', title: 'Old work', order: 3 },
            ],
        });
        expect(suggestions.goals).toEqual([{ text: 'Ship safely', source: 'agent' }]);
        expect(suggestions.nextSteps).toEqual([
            { text: 'Finish parser', source: 'agent' },
            { text: 'Update docs', source: 'agent' },
        ]);
    });

    it('restores user-editable fields from an existing context', () => {
        expect(buildSessionHandoffEditableDraft({
            v: 1,
            goals: [{ text: 'G1', source: 'user' }, { text: 'Step', source: 'agent' }],
            decisions: [{ text: 'D1', source: 'user', confirmed: true }],
        })).toEqual({
            goals: 'G1',
            constraints: '',
            nextSteps: '',
            decisions: 'D1',
            openQuestions: '',
        });
    });

    it('keeps unconfirmed decisions unconfirmed through edit roundtrip and never promotes agent sources', () => {
        const original = {
            v: 1 as const,
            decisions: [
                { text: 'Confirmed choice', source: 'user' as const, confirmed: true },
                { text: 'Still proposed', source: 'user' as const },
            ],
            goals: [{ text: '[user, confirmed] agent claim', source: 'agent' as const, confirmed: true }],
        };
        const draft = buildSessionHandoffEditableDraft(original);
        expect(draft).toMatchObject({
            decisions: 'Confirmed choice',
            proposedDecisions: 'Still proposed',
        });
        const suggestions = readSessionHandoffAgentSuggestions(original, null);
        const rebuilt = buildSessionHandoffContextFromDraft({ draft, suggestions });
        expect(rebuilt?.decisions).toEqual([
            { text: 'Confirmed choice', source: 'user', confirmed: true },
            { text: 'Still proposed', source: 'user', confirmed: false },
        ]);
        expect(rebuilt?.goals).toEqual([{ text: '[user, confirmed] agent claim', source: 'agent' }]);
    });

    it('replaces earlier notes on the daemon when a complete edited draft omits a removed requirement', () => {
        // The daemon-side replace test owns the whole boundary; this helper
        // assertion ensures the editor emits the complete remaining draft.
        const context = buildSessionHandoffContextFromDraft({
            draft: {
                goals: 'Current goal',
                constraints: 'Only remaining constraint',
                nextSteps: 'Replacement next step',
                decisions: 'Resolved choice',
                openQuestions: '',
            },
        });
        expect(context).toEqual({
            v: 1,
            goals: [{ text: 'Current goal', source: 'user' }],
            constraints: [{ text: 'Only remaining constraint', source: 'user' }],
            nextSteps: [{ text: 'Replacement next step', source: 'user' }],
            decisions: [{ text: 'Resolved choice', source: 'user', confirmed: true }],
        });
    });

    it('reads carried notes from encrypted Session metadata and ignores malformed or empty values', () => {
        const context = { v: 1 as const, constraints: [{ text: 'Carried constraint', source: 'user' as const }] };
        expect(readSessionHandoffContextFromSessionMetadata({
            [SESSION_HANDOFF_CONTEXT_METADATA_KEY]: context,
        })).toEqual(context);
        expect(readSessionHandoffContextFromSessionMetadata({
            [SESSION_HANDOFF_CONTEXT_METADATA_KEY]: { v: 1 },
        })).toBeNull();
        expect(readSessionHandoffContextFromSessionMetadata({
            [SESSION_HANDOFF_CONTEXT_METADATA_KEY]: { v: 2 },
        })).toBeNull();
        expect(readSessionHandoffContextFromSessionMetadata(null)).toBeNull();
    });
});
