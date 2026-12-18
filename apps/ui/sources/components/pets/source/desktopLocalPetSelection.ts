export const DESKTOP_LOCAL_DEFAULT_CODEX_PET_ID = 'jinzhen' as const;

export function isDesktopLocalDefaultDetectedPetSource(source: Readonly<{
    kind?: string | null;
    petId?: string | null;
}>): boolean {
    return source.kind === 'detectedCodexHome'
        && typeof source.petId === 'string'
        && source.petId === DESKTOP_LOCAL_DEFAULT_CODEX_PET_ID;
}
