import { z } from 'zod';
import { lazySchema } from './lazySchema.js';

/**
 * Session metadata key carrying the current accumulated structured handoff
 * notes across in-place Agent transitions. Per-boundary snapshots remain on
 * each transition divider; this metadata slot is only the current notes the
 * next boundary inherits unless the caller explicitly replaces/clears them.
 */
export const SESSION_HANDOFF_CONTEXT_METADATA_KEY = 'sessionHandoffContextV1' as const;

/**
 * How a request's structured handoff context applies to the Session's carried
 * notes: `replace` means the supplied context is the complete edited draft;
 * `merge` (or absent, for legacy partial callers) supplements what is carried.
 * Absence of `handoffContext` always inherits the carried notes unchanged.
 */
export const SessionHandoffContextModeV1Schema = lazySchema(() => z.enum(['replace', 'merge']));
export type SessionHandoffContextModeV1 = z.infer<typeof SessionHandoffContextModeV1Schema>;

export const SessionHandoffEntrySourceV1Schema = lazySchema(() => z.enum(['user', 'agent']));
export type SessionHandoffEntrySourceV1 = z.infer<typeof SessionHandoffEntrySourceV1Schema>;

export const SessionHandoffContextEntryV1Schema = lazySchema(() => z
  .object({
    text: z.string().trim().min(1).max(4000),
    source: SessionHandoffEntrySourceV1Schema,
    confirmed: z.boolean().optional(),
  })
  .strict());
export type SessionHandoffContextEntryV1 = z.infer<typeof SessionHandoffContextEntryV1Schema>;

const HANDOFF_ENTRY_LISTS = ['goals', 'constraints', 'nextSteps', 'decisions', 'openQuestions'] as const;
const MAX_HANDOFF_ENTRIES_TOTAL = 100;

export const SessionHandoffContextV1Schema = lazySchema(() => z
  .object({
    v: z.literal(1),
    goals: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    constraints: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    nextSteps: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    decisions: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    openQuestions: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const total = HANDOFF_ENTRY_LISTS.reduce((sum, key) => sum + (value[key]?.length ?? 0), 0);
    if (total > MAX_HANDOFF_ENTRIES_TOTAL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: `Handoff context exceeds ${MAX_HANDOFF_ENTRIES_TOTAL} entries.`,
      });
    }
  }));
export type SessionHandoffContextV1 = z.infer<typeof SessionHandoffContextV1Schema>;

export const WorkspaceGitBaselineV1Schema = lazySchema(() => z
  .object({
    v: z.literal(1),
    head: z.string().min(1).max(200).nullable(),
    staged: z.array(z.string().min(1).max(4000)).max(500),
    unstaged: z.array(z.string().min(1).max(4000)).max(500),
    untracked: z.array(z.string().min(1).max(4000)).max(500),
    /**
     * The normalized workspace directory the baseline was captured for.
     * Optional for backwards compatibility; when present, a transition from a
     * different directory refuses attribution instead of comparing unrelated Git
     * states.
     */
    workspacePath: z.string().min(1).max(4000).optional(),
    /** True when the baseline itself had to omit paths beyond its file bound. */
    truncated: z.boolean().optional(),
  })
  .strict());
export type WorkspaceGitBaselineV1 = z.infer<typeof WorkspaceGitBaselineV1Schema>;

const WorkspaceFileSummaryV1Schema = lazySchema(() => z
  .object({
    count: z.number().int().nonnegative(),
    files: z.array(z.string().max(4000)).max(200),
  })
  .strict());

const WorkspaceAttributionBucketV1Schema = lazySchema(() => z
  .object({
    staged: WorkspaceFileSummaryV1Schema,
    unstaged: WorkspaceFileSummaryV1Schema,
    untracked: WorkspaceFileSummaryV1Schema,
  })
  .strict());

const WorkspaceBaselineComparisonV1Schema = lazySchema(() => z
  .object({
    available: z.boolean(),
    /** Why attribution was withheld, when the baseline itself was unusable. */
    reason: z.enum(['workspace_changed', 'baseline_truncated']).optional(),
    headBefore: z.string().min(1).max(200).nullable().optional(),
    headChanged: z.boolean().optional(),
    preExisting: WorkspaceAttributionBucketV1Schema.optional(),
    changedSinceBaseline: WorkspaceAttributionBucketV1Schema.optional(),
  })
  .strict());

export const WorkspaceHandoffFactsV1Schema = lazySchema(() => z.discriminatedUnion('status', [
  z
    .object({
      v: z.literal(1),
      status: z.literal('ok'),
      head: z.string().min(1).max(200).nullable(),
      staged: WorkspaceFileSummaryV1Schema,
      unstaged: WorkspaceFileSummaryV1Schema,
      untracked: WorkspaceFileSummaryV1Schema,
      truncated: z.boolean(),
      baseline: WorkspaceBaselineComparisonV1Schema,
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      status: z.enum(['not_git', 'timeout', 'unavailable']),
    })
    .strict(),
]));
export type WorkspaceHandoffFactsV1 = z.infer<typeof WorkspaceHandoffFactsV1Schema>;
