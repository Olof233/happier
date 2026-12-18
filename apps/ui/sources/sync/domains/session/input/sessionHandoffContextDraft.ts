import {
    SESSION_HANDOFF_CONTEXT_METADATA_KEY,
    SessionHandoffContextV1Schema,
    type SessionHandoffContextEntryV1,
    type SessionHandoffContextV1,
    type SessionWorkStateItemKindV1,
    type SessionWorkStateStatusV1,
} from '@happier-dev/protocol';

/**
 * Editable, user-authored portion of the optional structured handoff notes.
 * Each field is one entry per line. There is deliberately no stored "source"
 * toggle: text entered here is user-authored; trusted Session facts are always
 * shown and attached separately as agent suggestions, never promoted to user
 * authority by text or by a claimed `confirmed` flag.
 */
export type SessionHandoffEditableDraft = Readonly<{
    goals: string;
    constraints: string;
    nextSteps: string;
    decisions: string;
    proposedDecisions?: string;
    openQuestions: string;
}>;

export const EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT: SessionHandoffEditableDraft = Object.freeze({
    goals: '',
    constraints: '',
    nextSteps: '',
    decisions: '',
    proposedDecisions: '',
    openQuestions: '',
});

export type SessionHandoffFieldKey = 'goals' | 'constraints' | 'nextSteps' | 'decisions' | 'openQuestions';
export type SessionHandoffEntrySource = 'user' | 'agent';

type TrustedWorkStateItem = Readonly<{
    id: string;
    kind: SessionWorkStateItemKindV1 | string;
    status: SessionWorkStateStatusV1 | string;
    title: string;
    order?: number;
}>;

export type TrustedSessionHandoffFacts = Readonly<{
    items: readonly TrustedWorkStateItem[];
    primaryItemId?: string | null;
}> | null | undefined;

export const SESSION_HANDOFF_DRAFT_LIMITS = Object.freeze({
    maxFieldEntries: 50,
    maxTotalEntries: 100,
    maxEntryChars: 4_000,
});

const FIELD_KEYS: readonly SessionHandoffFieldKey[] = [
    'goals',
    'constraints',
    'nextSteps',
    'decisions',
    'openQuestions',
];

/**
 * Total-limit priority: user requirements outrank everything, and constraints
 * plus current work/next steps outrank optional prose. Agent suggestions are
 * always allocated last and can never displace a user entry.
 */
const USER_ALLOCATION_ORDER: readonly SessionHandoffFieldKey[] = [
    'constraints',
    'nextSteps',
    'goals',
    'decisions',
    'openQuestions',
];

const MAX_SUGGESTIONS = 20;
const ISSUE_PREVIEW_CHARS = 120;

export type SessionHandoffDraftIssue =
    | Readonly<{
        kind: 'entry_clipped';
        field: SessionHandoffFieldKey;
        source: SessionHandoffEntrySource;
        index: number;
        originalChars: number;
        keptChars: number;
        preview: string;
    }>
    | Readonly<{
        kind: 'entry_omitted';
        field: SessionHandoffFieldKey;
        source: SessionHandoffEntrySource;
        reason: 'field_limit' | 'total_limit';
        text: string;
        length: number;
    }>;

export type SessionHandoffDraftAnalysis = Readonly<{
    limits: typeof SESSION_HANDOFF_DRAFT_LIMITS;
    userEntryCount: number;
    includedSuggestionCount: number;
    availableSuggestionCount: number;
    totalEntries: number;
    fieldCounts: Readonly<Record<SessionHandoffFieldKey, Readonly<{
        user: number;
        suggestions: number;
        kept: number;
        omitted: number;
        clipped: number;
    }>>>;
    issues: readonly SessionHandoffDraftIssue[];
    hasIssues: boolean;
    suggestionsIncluded: boolean;
}>;

type PreparedEntry = Readonly<{
    field: SessionHandoffFieldKey;
    source: SessionHandoffEntrySource;
    index: number;
    text: string;
    originalChars: number;
    clipped: boolean;
    confirmed?: boolean;
}>;

function previewText(value: string): string {
    const chars = Array.from(value);
    if (chars.length <= ISSUE_PREVIEW_CHARS) return value;
    return `${chars.slice(0, ISSUE_PREVIEW_CHARS).join('')}…`;
}

/**
 * Shorten to a UTF-16 length the protocol accepts without splitting a Unicode
 * code point (including surrogate pairs such as emoji).
 */
export function clipSessionHandoffEntryText(
    value: string,
    maxChars: number = SESSION_HANDOFF_DRAFT_LIMITS.maxEntryChars,
): Readonly<{ text: string; clipped: boolean; originalChars: number }> {
    const originalChars = value.length;
    if (originalChars <= maxChars) return { text: value, clipped: false, originalChars };
    if (maxChars <= 0) return { text: '', clipped: true, originalChars };
    const marker = '…';
    const budget = Math.max(0, maxChars - marker.length);
    let out = '';
    for (const codePoint of value) {
        if (out.length + codePoint.length > budget) break;
        out += codePoint;
    }
    return {
        text: budget > 0 ? `${out}${marker}` : '',
        clipped: true,
        originalChars,
    };
}

function splitDraftLines(value: string | undefined): string[] {
    return (value ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
}

function prepareEntries(
    field: SessionHandoffFieldKey,
    source: SessionHandoffEntrySource,
    texts: readonly string[],
    issues: SessionHandoffDraftIssue[],
    confirmed?: boolean,
): PreparedEntry[] {
    return texts.map((rawText, index) => {
        const clipped = clipSessionHandoffEntryText(rawText);
        if (clipped.clipped) {
            issues.push({
                kind: 'entry_clipped',
                field,
                source,
                index,
                originalChars: clipped.originalChars,
                keptChars: clipped.text.length,
                preview: previewText(rawText),
            });
        }
        return {
            field,
            source,
            index,
            text: clipped.text,
            originalChars: clipped.originalChars,
            clipped: clipped.clipped,
            ...(confirmed !== undefined ? { confirmed } : {}),
        };
    });
}

function cloneAgentSuggestions(context: SessionHandoffContextV1 | null | undefined): Partial<SessionHandoffContextV1> {
    if (!context) return {};
    const clone = (key: SessionHandoffFieldKey): SessionHandoffContextEntryV1[] => (
        (context[key] ?? [])
            .filter((entry) => entry.source === 'agent')
            .flatMap((entry): SessionHandoffContextEntryV1[] => {
                const clipped = clipSessionHandoffEntryText(entry.text.trim());
                return clipped.text ? [{ text: clipped.text, source: 'agent' as const }] : [];
            })
    );
    const goals = clone('goals');
    const constraints = clone('constraints');
    const nextSteps = clone('nextSteps');
    const decisions = clone('decisions');
    const openQuestions = clone('openQuestions');
    return {
        ...(goals.length > 0 ? { goals } : {}),
        ...(constraints.length > 0 ? { constraints } : {}),
        ...(nextSteps.length > 0 ? { nextSteps } : {}),
        ...(decisions.length > 0 ? { decisions } : {}),
        ...(openQuestions.length > 0 ? { openQuestions } : {}),
    };
}

function readEntries(
    context: SessionHandoffContextV1 | null | undefined,
    key: SessionHandoffFieldKey,
    source: SessionHandoffEntrySource,
): SessionHandoffContextEntryV1[] {
    return (context?.[key] ?? []).filter((entry) => entry.source === source);
}

function hasAnyAgentSuggestion(context: SessionHandoffContextV1 | null | undefined): boolean {
    if (!context) return false;
    return FIELD_KEYS.some((key) => (context[key] ?? []).some((entry) => entry.source === 'agent'));
}

/** User-authored fields from an existing handoff note, if any. */
export function buildSessionHandoffEditableDraft(
    context?: SessionHandoffContextV1 | null,
): SessionHandoffEditableDraft {
    if (!context) return EMPTY_SESSION_HANDOFF_EDITABLE_DRAFT;
    const join = (key: SessionHandoffFieldKey): string => (
        (context[key] ?? [])
            .filter((entry) => entry.source === 'user')
            .map((entry) => entry.text.trim())
            .filter(Boolean)
            .join('\n')
    );
    const decisionEntries = readEntries(context, 'decisions', 'user');
    const confirmedDecisions = decisionEntries
        .filter((entry) => entry.confirmed === true)
        .map((entry) => entry.text.trim())
        .filter(Boolean)
        .join('\n');
    const proposedDecisions = decisionEntries
        .filter((entry) => entry.confirmed !== true)
        .map((entry) => entry.text.trim())
        .filter(Boolean)
        .join('\n');
    return {
        goals: join('goals'),
        constraints: join('constraints'),
        nextSteps: join('nextSteps'),
        decisions: confirmedDecisions,
        ...(proposedDecisions.length > 0 ? { proposedDecisions } : {}),
        openQuestions: join('openQuestions'),
    };
}

export function readSessionHandoffContextFromSessionMetadata(
    metadata: unknown,
): SessionHandoffContextV1 | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const parsed = SessionHandoffContextV1Schema.safeParse(
        (metadata as Record<string, unknown>)[SESSION_HANDOFF_CONTEXT_METADATA_KEY],
    );
    if (!parsed.success) return null;
    return hasSessionHandoffContextEntries(parsed.data) ? parsed.data : null;
}

/**
 * Derive reference-only suggestions from trusted Session facts (goalControls
 * work state): the active goal and current non-terminal tasks/todos. They are
 * explicitly agent-sourced because the work-state owner does not prove the user
 * authored them.
 */
export function deriveTrustedSessionHandoffSuggestions(
    snapshot: TrustedSessionHandoffFacts,
): Pick<SessionHandoffContextV1, 'goals' | 'nextSteps'> {
    if (!snapshot || !Array.isArray(snapshot.items)) return {};
    const primaryId = typeof snapshot.primaryItemId === 'string' ? snapshot.primaryItemId : null;
    const ordered = snapshot.items
        .map((item, index) => ({ item, index }))
        .sort((left, right) => {
            const leftPrimary = left.item.id === primaryId ? 1 : 0;
            const rightPrimary = right.item.id === primaryId ? 1 : 0;
            if (leftPrimary !== rightPrimary) return rightPrimary - leftPrimary;
            const leftOrder = typeof left.item.order === 'number' ? left.item.order : left.index;
            const rightOrder = typeof right.item.order === 'number' ? right.item.order : right.index;
            return leftOrder - rightOrder || left.index - right.index;
        })
        .map(({ item }) => item);

    const seen = new Set<string>();
    const goals: SessionHandoffContextEntryV1[] = [];
    for (const item of ordered) {
        if (goals.length + 1 > MAX_SUGGESTIONS) break;
        if (item.kind !== 'goal') continue;
        if (item.status !== 'active' && item.status !== 'paused' && item.status !== 'blocked') continue;
        const title = typeof item.title === 'string' ? clipSessionHandoffEntryText(item.title.trim()).text : '';
        if (!title || seen.has(`goal:${title}`)) continue;
        seen.add(`goal:${title}`);
        goals.push({ text: title, source: 'agent' });
    }
    const nextSteps: SessionHandoffContextEntryV1[] = [];
    for (const item of ordered) {
        if (goals.length + nextSteps.length >= MAX_SUGGESTIONS) break;
        if (item.kind !== 'task' && item.kind !== 'todo') continue;
        if (item.status !== 'active' && item.status !== 'pending' && item.status !== 'blocked' && item.status !== 'paused') continue;
        const title = typeof item.title === 'string' ? clipSessionHandoffEntryText(item.title.trim()).text : '';
        if (!title || seen.has(`${item.kind}:${title}`)) continue;
        seen.add(`${item.kind}:${title}`);
        nextSteps.push({ text: title, source: 'agent' });
    }
    return {
        ...(goals.length > 0 ? { goals } : {}),
        ...(nextSteps.length > 0 ? { nextSteps } : {}),
    };
}

function dedupeEntries(entries: readonly SessionHandoffContextEntryV1[]): SessionHandoffContextEntryV1[] {
    const seen = new Set<string>();
    const result: SessionHandoffContextEntryV1[] = [];
    for (const entry of entries) {
        const key = `${entry.source}\u0000${entry.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(entry);
    }
    return result;
}

export function readSessionHandoffAgentSuggestions(
    context: SessionHandoffContextV1 | null | undefined,
    snapshot: TrustedSessionHandoffFacts,
): Pick<SessionHandoffContextV1, 'goals' | 'nextSteps'> {
    const existing = hasAnyAgentSuggestion(context) ? cloneAgentSuggestions(context) : {};
    const derived = deriveTrustedSessionHandoffSuggestions(snapshot);
    const goals = dedupeEntries([...(existing.goals ?? []), ...(derived.goals ?? [])]).slice(0, MAX_SUGGESTIONS);
    const remaining = Math.max(0, MAX_SUGGESTIONS - goals.length);
    const nextSteps = dedupeEntries([...(existing.nextSteps ?? []), ...(derived.nextSteps ?? [])]).slice(0, remaining);
    return {
        ...(goals.length > 0 ? { goals } : {}),
        ...(nextSteps.length > 0 ? { nextSteps } : {}),
    };
}

export function planSessionHandoffContextFromDraft(params: Readonly<{
    draft: SessionHandoffEditableDraft;
    suggestions?: Pick<SessionHandoffContextV1, 'goals' | 'nextSteps'> | null;
}>): Readonly<{ context: SessionHandoffContextV1 | undefined; analysis: SessionHandoffDraftAnalysis }> {
    const issues: SessionHandoffDraftIssue[] = [];
    const userByField = {} as Record<SessionHandoffFieldKey, PreparedEntry[]>;
    for (const field of FIELD_KEYS) {
        if (field === 'decisions') {
            userByField[field] = [
                ...prepareEntries(
                    field,
                    'user',
                    splitDraftLines(params.draft.decisions),
                    issues,
                    true,
                ),
                ...prepareEntries(
                    field,
                    'user',
                    splitDraftLines(params.draft.proposedDecisions),
                    issues,
                    false,
                ),
            ];
            continue;
        }
        userByField[field] = prepareEntries(
            field,
            'user',
            splitDraftLines(params.draft[field]),
            issues,
        );
    }
    const userEntryCount = FIELD_KEYS.reduce((sum, field) => sum + userByField[field].length, 0);

    const rawSuggestions = {
        goals: (params.suggestions?.goals ?? []).map((entry) => ({ text: entry.text.trim(), source: 'agent' as const }))
            .filter((entry) => entry.text.length > 0),
        nextSteps: (params.suggestions?.nextSteps ?? []).map((entry) => ({ text: entry.text.trim(), source: 'agent' as const }))
            .filter((entry) => entry.text.length > 0),
    };
    const availableSuggestionCount = rawSuggestions.goals.length + rawSuggestions.nextSteps.length;
    // No user-authored notes means no structured handoff context: trusted
    // Session facts are offered in the editor, never silently attached merely
    // because a target Agent was chosen.
    const suggestionsIncluded = userEntryCount > 0 && availableSuggestionCount > 0;
    const suggestionByField: Partial<Record<SessionHandoffFieldKey, PreparedEntry[]>> = {};
    if (suggestionsIncluded) {
        for (const field of ['goals', 'nextSteps'] as const) {
            suggestionByField[field] = prepareEntries(
                field,
                'agent',
                rawSuggestions[field].map((entry) => entry.text),
                issues,
            );
        }
    }

    const keptByField: Record<SessionHandoffFieldKey, PreparedEntry[]> = {
        goals: [], constraints: [], nextSteps: [], decisions: [], openQuestions: [],
    };
    const fieldCounts = {} as Record<SessionHandoffFieldKey, {
        user: number; suggestions: number; kept: number; omitted: number; clipped: number;
    }>;
    for (const field of FIELD_KEYS) {
        fieldCounts[field] = {
            user: userByField[field].length,
            suggestions: suggestionByField[field]?.length ?? 0,
            kept: 0,
            omitted: 0,
            clipped: 0,
        };
        for (const entry of [...userByField[field], ...(suggestionByField[field] ?? [])]) {
            if (entry.clipped) fieldCounts[field].clipped += 1;
        }
    }

    let remainingTotal = SESSION_HANDOFF_DRAFT_LIMITS.maxTotalEntries;
    for (const field of USER_ALLOCATION_ORDER) {
        const entries = userByField[field];
        const fieldCapacity = Math.min(
            SESSION_HANDOFF_DRAFT_LIMITS.maxFieldEntries,
            remainingTotal,
        );
        const kept = entries.slice(0, fieldCapacity);
        keptByField[field].push(...kept);
        remainingTotal -= kept.length;
        fieldCounts[field].kept += kept.length;
        for (const [index, entry] of entries.entries()) {
            if (index < kept.length) continue;
            const reason = index >= SESSION_HANDOFF_DRAFT_LIMITS.maxFieldEntries ? 'field_limit' : 'total_limit';
            fieldCounts[field].omitted += 1;
            issues.push({
                kind: 'entry_omitted',
                field,
                source: 'user',
                reason,
                text: previewText(entry.text),
                length: entry.text.length,
            });
        }
    }

    for (const field of ['goals', 'nextSteps'] as const) {
        const entries = suggestionByField[field] ?? [];
        if (entries.length === 0) continue;
        const currentCount = keptByField[field].length;
        const fieldCapacity = Math.max(0, SESSION_HANDOFF_DRAFT_LIMITS.maxFieldEntries - currentCount);
        const capacity = Math.min(fieldCapacity, remainingTotal);
        const kept = entries.slice(0, capacity);
        keptByField[field].push(...kept);
        remainingTotal -= kept.length;
        fieldCounts[field].kept += kept.length;
        for (const [index, entry] of entries.entries()) {
            if (index < kept.length) continue;
            const reason = index >= fieldCapacity ? 'field_limit' : 'total_limit';
            fieldCounts[field].omitted += 1;
            issues.push({
                kind: 'entry_omitted',
                field,
                source: 'agent',
                reason,
                text: previewText(entry.text),
                length: entry.text.length,
            });
        }
    }

    const toEntry = (entry: PreparedEntry): SessionHandoffContextEntryV1 => ({
        text: entry.text,
        source: entry.source,
        ...(entry.field === 'decisions' && entry.source === 'user'
            ? { confirmed: entry.confirmed === true }
            : {}),
    });
    const contextCandidate: SessionHandoffContextV1 = {
        v: 1,
        ...(keptByField.goals.length > 0 ? { goals: keptByField.goals.map(toEntry) } : {}),
        ...(keptByField.constraints.length > 0 ? { constraints: keptByField.constraints.map(toEntry) } : {}),
        ...(keptByField.nextSteps.length > 0 ? { nextSteps: keptByField.nextSteps.map(toEntry) } : {}),
        ...(keptByField.decisions.length > 0 ? { decisions: keptByField.decisions.map(toEntry) } : {}),
        ...(keptByField.openQuestions.length > 0 ? { openQuestions: keptByField.openQuestions.map(toEntry) } : {}),
    };
    const totalEntries = FIELD_KEYS.reduce((sum, field) => sum + keptByField[field].length, 0);
    const context = totalEntries > 0 ? contextCandidate : undefined;
    const analysis: SessionHandoffDraftAnalysis = {
        limits: SESSION_HANDOFF_DRAFT_LIMITS,
        userEntryCount,
        includedSuggestionCount: FIELD_KEYS.reduce((sum, field) => sum + (keptByField[field].filter((entry) => entry.source === 'agent').length), 0),
        availableSuggestionCount,
        totalEntries,
        fieldCounts,
        issues,
        hasIssues: issues.length > 0,
        suggestionsIncluded,
    };
    return { context, analysis };
}

/**
 * Build the wire handoff context from the editable draft plus trusted
 * reference-only suggestions. User-entered decisions are explicitly marked
 * confirmed (authored here); agent suggestions never carry `confirmed`, are
 * included only alongside user-authored notes, and yield capacity to every user
 * entry. Over-limit/clipped entries are reported by `analysis`, never silently
 * discarded without a pre-save warning in the editor.
 */
export function buildSessionHandoffContextFromDraft(params: Readonly<{
    draft: SessionHandoffEditableDraft;
    suggestions?: Pick<SessionHandoffContextV1, 'goals' | 'nextSteps'> | null;
}>): SessionHandoffContextV1 | undefined {
    return planSessionHandoffContextFromDraft(params).context;
}

export function hasSessionHandoffContextEntries(context: SessionHandoffContextV1 | null | undefined): boolean {
    if (!context) return false;
    return FIELD_KEYS.some((key) => (context[key]?.length ?? 0) > 0);
}
