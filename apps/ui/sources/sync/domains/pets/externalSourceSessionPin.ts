import { z } from 'zod';

const ExternalSourceSessionPinPartSchema = z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => !value.includes('\0'));

/** Complete stable identity of an external source session; never a title or body. */
export const ExternalSourceSessionPinSchema = z.object({
    sourceId: ExternalSourceSessionPinPartSchema,
    sessionId: ExternalSourceSessionPinPartSchema,
}).strict();

export type ExternalSourceSessionPin = z.infer<typeof ExternalSourceSessionPinSchema>;

/** Malformed or legacy values degrade to "no pin" without resetting other local settings. */
export const PetExternalSourcePinnedSessionSchema = ExternalSourceSessionPinSchema.nullable().catch(null);

export const PET_EXTERNAL_SOURCE_PINNED_SESSION_DEFAULT: ExternalSourceSessionPin | null = null;

export function isSameExternalSourceSessionIdentity(
    left: Readonly<{ sourceId: string; sessionId: string }> | null | undefined,
    right: Readonly<{ sourceId: string; sessionId: string }> | null | undefined,
): boolean {
    return Boolean(left && right)
        && left!.sourceId === right!.sourceId
        && left!.sessionId === right!.sessionId;
}

export function createExternalSourceSessionPin(
    session: Readonly<{ sourceId: string; sessionId: string }>,
): ExternalSourceSessionPin {
    return { sourceId: session.sourceId, sessionId: session.sessionId };
}
