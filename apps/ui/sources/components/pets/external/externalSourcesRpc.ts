import {
    callDesktopLocalSourcePetRpc,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

export type ExternalSourcesCallTarget = Readonly<{
    machineId: string;
    serverId: string;
}>;

/**
 * External sources are a device-local desktop capability. Only the Tauri sidecar serves them;
 * web/mobile clients and remote account machine RPC never read this device's local sources or
 * drain its outbox. The target argument is kept for call-site scope metadata only.
 */
export async function callExternalSourcesRpc<T>(
    method: string,
    payload: unknown,
    _target: ExternalSourcesCallTarget,
): Promise<T> {
    if (!isDesktopLocalSourcePetTarget()) {
        throw new Error('desktop_local_sourcepet_unavailable');
    }
    return await callDesktopLocalSourcePetRpc<T>(method, payload);
}
