import { invokeTauri, isTauriDesktop } from './tauri';

export const DESKTOP_LOCAL_SOURCEPET_RPC_COMMAND = 'desktop_sourcepet_local_request';

/** Synthetic local scope identity; never derived from the first active account machine. */
export const DESKTOP_LOCAL_SCOPE_MACHINE_ID = 'desktop-local';
export const DESKTOP_LOCAL_SCOPE_SERVER_ID = 'desktop-local';

export function isDesktopLocalSourcePetTarget(): boolean {
    return isTauriDesktop();
}

/**
 * Calls one allowlisted local SourcePet operation over the Tauri desktop bridge. Web/mobile
 * clients have no bridge and cannot consume this device's local outbox or local files.
 */
export async function callDesktopLocalSourcePetRpc<T>(
    method: string,
    payload: unknown = {},
): Promise<T> {
    if (!isTauriDesktop()) {
        throw new Error('desktop_local_sourcepet_unavailable');
    }
    return await invokeTauri<T>(DESKTOP_LOCAL_SOURCEPET_RPC_COMMAND, { method, payload });
}
