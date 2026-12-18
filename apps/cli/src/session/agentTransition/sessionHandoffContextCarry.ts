import {
  SESSION_HANDOFF_CONTEXT_METADATA_KEY,
  SessionHandoffContextV1Schema,
  type SessionHandoffContextEntryV1,
  type SessionHandoffContextModeV1,
  type SessionHandoffContextV1,
} from '@happier-dev/protocol';

type HandoffField = 'goals' | 'constraints' | 'nextSteps' | 'decisions' | 'openQuestions';

const FIELDS: readonly HandoffField[] = ['goals', 'constraints', 'nextSteps', 'decisions', 'openQuestions'];
const USER_PRIORITY: readonly HandoffField[] = ['constraints', 'nextSteps', 'goals', 'decisions', 'openQuestions'];
const MAX_PER_FIELD = 50;
const MAX_TOTAL = 100;

export function hasStructuredHandoffEntries(context: SessionHandoffContextV1 | null | undefined): boolean {
  if (!context) return false;
  return FIELDS.some((field) => (context[field]?.length ?? 0) > 0);
}

/** Read the current carried handoff notes from encrypted Session metadata. */
export function readStoredSessionHandoffContextFromMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): SessionHandoffContextV1 | null {
  if (!metadata) return null;
  const parsed = SessionHandoffContextV1Schema.safeParse(metadata[SESSION_HANDOFF_CONTEXT_METADATA_KEY]);
  if (!parsed.success) return null;
  return hasStructuredHandoffEntries(parsed.data) ? parsed.data : null;
}

function dedupeEntries(entries: readonly SessionHandoffContextEntryV1[]): SessionHandoffContextEntryV1[] {
  const seen = new Set<string>();
  const result: SessionHandoffContextEntryV1[] = [];
  for (const entry of entries) {
    const key = `${entry.source}\u0000${entry.confirmed === true ? '1' : '0'}\u0000${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

function boundedContext(combined: Record<HandoffField, SessionHandoffContextEntryV1[]>): SessionHandoffContextV1 | null {
  const kept: Record<HandoffField, SessionHandoffContextEntryV1[]> = {
    goals: [], constraints: [], nextSteps: [], decisions: [], openQuestions: [],
  };
  let remaining = MAX_TOTAL;
  for (const field of USER_PRIORITY) {
    const userEntries = combined[field].filter((entry) => entry.source === 'user');
    const keptUser = userEntries.slice(0, Math.min(MAX_PER_FIELD, remaining));
    kept[field].push(...keptUser);
    remaining -= keptUser.length;
  }
  for (const field of FIELDS) {
    const agentEntries = combined[field].filter((entry) => entry.source !== 'user');
    const room = Math.max(0, Math.min(MAX_PER_FIELD - kept[field].length, remaining));
    const keptAgent = agentEntries.slice(0, room);
    kept[field].push(...keptAgent);
    remaining -= keptAgent.length;
  }
  const entriesTotal = FIELDS.reduce((sum, field) => sum + kept[field].length, 0);
  if (entriesTotal === 0) return null;
  const candidate: SessionHandoffContextV1 = {
    v: 1,
    ...(kept.goals.length > 0 ? { goals: kept.goals } : {}),
    ...(kept.constraints.length > 0 ? { constraints: kept.constraints } : {}),
    ...(kept.nextSteps.length > 0 ? { nextSteps: kept.nextSteps } : {}),
    ...(kept.decisions.length > 0 ? { decisions: kept.decisions } : {}),
    ...(kept.openQuestions.length > 0 ? { openQuestions: kept.openQuestions } : {}),
  };
  const parsed = SessionHandoffContextV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Resolve the structured notes that actually cross this boundary.
 *
 * - No request field: carry the Session's existing notes unchanged.
 * - An explicit empty context (`{ v: 1 }`): clear them for this and later
 *   boundaries.
 * - Notes supplied with mode `replace`: the supplied context is the COMPLETE
 *   edited draft and replaces the carried notes entirely, so removing a
 *   constraint or resolving a question really removes it and old entries can
 *   never crowd newly edited requirements.
 * - Notes supplied without a mode (or `merge`, for legacy partial callers):
 *   additive, deduped supplement to the existing notes.
 */
export function resolveEffectiveSessionHandoffContext(params: Readonly<{
  previous: SessionHandoffContextV1 | null | undefined;
  request: SessionHandoffContextV1 | undefined;
  mode?: SessionHandoffContextModeV1;
}>): SessionHandoffContextV1 | null {
  const previous = params.previous
    ? SessionHandoffContextV1Schema.parse(params.previous)
    : null;
  if (params.request === undefined) return previous;
  if (!hasStructuredHandoffEntries(params.request)) return null;
  const incoming = SessionHandoffContextV1Schema.parse(params.request);
  if (params.mode === 'replace' || !previous) return boundedContext({
    goals: incoming.goals ?? [],
    constraints: incoming.constraints ?? [],
    nextSteps: incoming.nextSteps ?? [],
    decisions: incoming.decisions ?? [],
    openQuestions: incoming.openQuestions ?? [],
  });
  const combined = {} as Record<HandoffField, SessionHandoffContextEntryV1[]>;
  for (const field of FIELDS) {
    combined[field] = dedupeEntries([...(previous[field] ?? []), ...(incoming[field] ?? [])]);
  }
  return boundedContext(combined);
}

export function applySessionHandoffContextToMetadata(
  metadata: Record<string, unknown>,
  context: SessionHandoffContextV1 | null,
): void {
  if (context) metadata[SESSION_HANDOFF_CONTEXT_METADATA_KEY] = context;
  else delete metadata[SESSION_HANDOFF_CONTEXT_METADATA_KEY];
}
