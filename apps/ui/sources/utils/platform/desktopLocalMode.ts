import { isTauriDesktop } from './tauri';

/**
 * Desktop (Tauri) builds default to the fully local workspace. This is the one predicate every
 * startup/runtime gate reads so the desktop shell never implicitly restores credentials, connects
 * to a relay, probes server capabilities, installs managed CLI tooling, or reports telemetry.
 *
 * Web, iOS and Android keep their existing account-first behavior.
 */
export function isDesktopLocalMode(): boolean {
    return isTauriDesktop();
}
