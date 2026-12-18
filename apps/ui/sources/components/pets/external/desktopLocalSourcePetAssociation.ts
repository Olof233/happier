import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useDesktopLocalInspection } from '@/setup/useDesktopLocalInspection';
import {
    daemonRelayMatchesExpectation,
    resolveThisComputerService,
    type DesktopLocalInspection,
    type DesktopLocalReadinessFacts,
} from '@/setup/deriveDesktopLocalSetupSnapshot';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import {
    DESKTOP_LOCAL_SCOPE_MACHINE_ID,
    DESKTOP_LOCAL_SCOPE_SERVER_ID,
    isDesktopLocalSourcePetTarget,
} from '@/utils/platform/desktopLocalSourcePet';

export type DesktopLocalSourcePetAssociation = Readonly<{
    /** Whether the local sidecar transport is active (Tauri desktop). */
    localDesktop: boolean;
    /** Synthetic RPC scope; never derived from account machines. */
    rpcMachineId: string;
    /** Synthetic server scope for sidecar calls. */
    rpcServerId: string;
    /**
     * Machine id attached to local external items. It is the real account machine id only when
     * this computer's running daemon proves the active relay + account identity; otherwise it
     * stays the unassociated synthetic marker so nothing guesses or matches a managed device.
     */
    itemMachineId: string;
    associatedMachineId: string | null;
    /** Changes on relay/account/daemon identity switches so late responses are rejected. */
    scopeKey: string;
}>;

export type DesktopLocalInspectionAssociationInput = Readonly<{
    inspection: DesktopLocalInspection;
    activeServer: Readonly<{
        serverId?: string | null;
        serverUrl?: string | null;
        activeLocalRelayUrl?: string | null;
        generation?: number | null;
    }>;
    accountScope: Readonly<{ serverId?: string | null; accountId?: string | null }> | null;
}>;

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function hasConvergedRuntime(facts: DesktopLocalReadinessFacts): boolean {
    const convergence = facts.runtimeConvergence;
    return Boolean(
        convergence
        && convergence.controlReachable
        && convergence.serviceOwnsRunningDaemon
        && convergence.machineIdMatches
        && convergence.cliVersionMatches,
    );
}

/**
 * Resolve the trusted identity association for this computer's local sidecar from the ambient
 * local-daemon facts that are already observed. It never probes the network, installs a service,
 * or falls back to the first active account machine: absent a converged local daemon on the
 * active relay and account, the result stays explicitly unassociated.
 */
export function resolveDesktopLocalSourcePetAssociation(
    input: DesktopLocalInspectionAssociationInput,
): DesktopLocalSourcePetAssociation {
    const serverId = readNonEmptyString(input.activeServer.serverId);
    const accountId = readNonEmptyString(input.accountScope?.accountId);
    const generation = typeof input.activeServer.generation === 'number' ? input.activeServer.generation : null;
    const baseScope = [
        'desktopLocal',
        serverId ?? '',
        generation,
        accountId ?? '',
    ] as const;
    const unassociated = (): DesktopLocalSourcePetAssociation => ({
        localDesktop: true,
        rpcMachineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
        rpcServerId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
        itemMachineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
        associatedMachineId: null,
        scopeKey: JSON.stringify(baseScope),
    });

    if (!serverId || !accountId) return unassociated();
    const accountServerId = readNonEmptyString(input.accountScope?.serverId);
    if (accountServerId && accountServerId !== serverId) return unassociated();
    const relayUrl = readNonEmptyString(input.activeServer.serverUrl);
    if (!relayUrl) return unassociated();
    if (input.inspection.status !== 'resolved') return unassociated();

    const expected = {
        relayUrl,
        localRelayUrl: readNonEmptyString(input.activeServer.activeLocalRelayUrl),
        accountId,
    };
    const service = resolveThisComputerService(input.inspection, expected);
    if (!service) return unassociated();
    const facts = service.facts;
    if (!daemonRelayMatchesExpectation(facts, expected)) return unassociated();
    if (facts.auth.credentialState !== 'valid') return unassociated();
    if (facts.auth.validatedAccountId !== accountId) return unassociated();
    const machineId = readNonEmptyString(facts.auth.machineId);
    if (!machineId) return unassociated();
    if (!hasConvergedRuntime(facts)) return unassociated();

    return {
        localDesktop: true,
        rpcMachineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
        rpcServerId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
        itemMachineId: machineId,
        associatedMachineId: machineId,
        scopeKey: JSON.stringify([...baseScope, 'associated', machineId]),
    };
}

/**
 * Passive association hook: reads the already-published inspection snapshot without starting a
 * fresh inspection, so offline pet/source surfaces never trigger active probing or installation.
 */
export function useDesktopLocalSourcePetAssociation(): DesktopLocalSourcePetAssociation {
    const localDesktop = isDesktopLocalSourcePetTarget();
    const { inspection } = useDesktopLocalInspection(false);
    const activeServer = useActiveServerSnapshot();
    const accountScope = useActiveServerAccountScope();
    return React.useMemo(() => {
        if (!localDesktop) {
            const serverId = readNonEmptyString(activeServer.serverId) ?? '';
            const accountId = readNonEmptyString(accountScope?.accountId) ?? '';
            const machineId = DESKTOP_LOCAL_SCOPE_MACHINE_ID;
            return {
                localDesktop: false,
                rpcMachineId: DESKTOP_LOCAL_SCOPE_MACHINE_ID,
                rpcServerId: DESKTOP_LOCAL_SCOPE_SERVER_ID,
                itemMachineId: machineId,
                associatedMachineId: null,
                scopeKey: JSON.stringify([
                    'remote',
                    serverId,
                    activeServer.generation ?? null,
                    accountId,
                ]),
            } satisfies DesktopLocalSourcePetAssociation;
        }
        return resolveDesktopLocalSourcePetAssociation({
            inspection,
            activeServer: {
                serverId: activeServer.serverId,
                serverUrl: activeServer.serverUrl,
                activeLocalRelayUrl: activeServer.activeLocalRelayUrl,
                generation: activeServer.generation,
            },
            accountScope,
        });
    }, [accountScope, activeServer, inspection, localDesktop]);
}
