import { describe, expect, it } from 'vitest';

import { SESSION_HANDOFF_CONTEXT_METADATA_KEY } from '@happier-dev/protocol';

import {
  applySessionHandoffContextToMetadata,
  readStoredSessionHandoffContextFromMetadata,
  resolveEffectiveSessionHandoffContext,
} from './sessionHandoffContextCarry';

describe('sessionHandoffContextCarry', () => {
  const original = {
    v: 1 as const,
    constraints: [{ text: 'Do not touch production credentials', source: 'user' as const }],
    goals: [{ text: 'Ship safely', source: 'user' as const }],
    decisions: [{ text: 'Keep transcript local', source: 'user' as const, confirmed: true }],
    openQuestions: [{ text: 'Windows packaging?', source: 'user' as const }],
  };

  it('carries existing notes unchanged when the next request supplies none', () => {
    expect(resolveEffectiveSessionHandoffContext({ previous: original, request: undefined })).toEqual(original);
  });

  it('merges new user notes with earlier constraints, decisions and open questions without duplicates', () => {
    const merged = resolveEffectiveSessionHandoffContext({
      previous: original,
      request: {
        v: 1,
        constraints: [
          { text: 'Do not touch production credentials', source: 'user' },
          { text: 'Use isolated fixtures', source: 'user' },
        ],
        nextSteps: [{ text: 'Run roundtrip regression', source: 'user' }],
        decisions: [{ text: 'Keep transcript local', source: 'user', confirmed: true }],
      },
    });
    expect(merged).toEqual({
      v: 1,
      constraints: [
        { text: 'Do not touch production credentials', source: 'user' },
        { text: 'Use isolated fixtures', source: 'user' },
      ],
      goals: [{ text: 'Ship safely', source: 'user' }],
      nextSteps: [{ text: 'Run roundtrip regression', source: 'user' }],
      decisions: [{ text: 'Keep transcript local', source: 'user', confirmed: true }],
      openQuestions: [{ text: 'Windows packaging?', source: 'user' }],
    });
  });

  it('replaces carried notes entirely for an explicitly saved complete draft', () => {
    const replacement = {
      v: 1 as const,
      goals: [{ text: 'Ship the revised goal', source: 'user' as const }],
      constraints: [{ text: 'Use isolated fixtures', source: 'user' as const }],
      nextSteps: [{ text: 'Replaced next step', source: 'user' as const }],
      decisions: [{ text: 'Keep transcript local', source: 'user' as const, confirmed: true }],
      openQuestions: [],
    };
    expect(resolveEffectiveSessionHandoffContext({
      previous: original,
      request: replacement,
      mode: 'replace',
    })).toEqual({
      v: 1,
      goals: [{ text: 'Ship the revised goal', source: 'user' }],
      constraints: [{ text: 'Use isolated fixtures', source: 'user' }],
      nextSteps: [{ text: 'Replaced next step', source: 'user' }],
      decisions: [{ text: 'Keep transcript local', source: 'user', confirmed: true }],
    });
  });

  it('does not let an old full carried context crowd out a new replacement requirement', () => {
    const oldContext = {
      v: 1 as const,
      constraints: Array.from({ length: 50 }, (_, index) => ({
        text: `old constraint ${index}`,
        source: 'user' as const,
      })),
      nextSteps: Array.from({ length: 50 }, (_, index) => ({
        text: `old next step ${index}`,
        source: 'user' as const,
      })),
    };
    const replaced = resolveEffectiveSessionHandoffContext({
      previous: oldContext,
      request: {
        v: 1,
        constraints: [{ text: 'new requirement must survive', source: 'user' }],
      },
      mode: 'replace',
    });
    expect(replaced?.constraints).toEqual([{ text: 'new requirement must survive', source: 'user' }]);
  });

  it('keeps legacy partial supplement semantics when no replace mode is supplied', () => {
    const merged = resolveEffectiveSessionHandoffContext({
      previous: original,
      request: {
        v: 1,
        nextSteps: [{ text: 'legacy partial addition', source: 'user' }],
      },
    });
    expect(merged?.constraints).toEqual(original.constraints);
    expect(merged?.goals).toEqual(original.goals);
    expect(merged?.openQuestions).toEqual(original.openQuestions);
    expect(merged?.nextSteps).toEqual([{ text: 'legacy partial addition', source: 'user' }]);
  });

  it('clears carried notes for an explicit empty request context', () => {
    expect(resolveEffectiveSessionHandoffContext({ previous: original, request: { v: 1 } })).toBeNull();
  });

  it('stores, reads and removes the carried notes in Session metadata', () => {
    const metadata: Record<string, unknown> = {};
    applySessionHandoffContextToMetadata(metadata, original);
    expect(metadata[SESSION_HANDOFF_CONTEXT_METADATA_KEY]).toEqual(original);
    expect(readStoredSessionHandoffContextFromMetadata(metadata)).toEqual(original);
    applySessionHandoffContextToMetadata(metadata, null);
    expect(metadata[SESSION_HANDOFF_CONTEXT_METADATA_KEY]).toBeUndefined();
    expect(readStoredSessionHandoffContextFromMetadata({ [SESSION_HANDOFF_CONTEXT_METADATA_KEY]: { v: 2 } })).toBeNull();
  });

  it('keeps user constraints and tasks before agent suggestions when merging reaches the entry cap', () => {
    const many = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
      text: `${prefix} ${index}`,
      source: 'user' as const,
    }));
    const merged = resolveEffectiveSessionHandoffContext({
      previous: {
        v: 1,
        constraints: many('old constraint', 50),
      },
      request: {
        v: 1,
        constraints: many('new constraint', 10),
        nextSteps: many('task', 50),
        goals: [{ text: 'Agent goal', source: 'agent' }],
      },
    });
    expect(merged?.constraints).toHaveLength(50);
    expect(merged?.constraints?.every((entry) => entry.text.startsWith('old constraint'))).toBe(true);
    expect(merged?.nextSteps).toHaveLength(50);
    expect(merged?.goals).toBeUndefined();
  });
});
