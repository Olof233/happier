import { describe, expect, it } from 'vitest';

import { resolveDesktopLocalSourcePetAssociation } from './desktopLocalSourcePetAssociation';
import type { DesktopLocalInspection, DesktopLocalReadinessFacts } from '@/setup/deriveDesktopLocalSetupSnapshot';

function facts(partial: Partial<DesktopLocalReadinessFacts> = {}): DesktopLocalReadinessFacts {
    const base = {
        acquisition: { command: 'happier', provenance: 'managed' as const, version: null, channel: null },
        server: {
            serverUrl: 'https://relay.example.test',
            publicServerUrl: null,
            localServerUrl: null,
            comparableKey: null,
        },
        auth: {
            credentialState: 'valid' as const,
            validatedAccountId: 'account-a',
            accountId: 'account-a',
            accountLabel: null,
            machineId: 'machine-this',
        },
        service: {
            installed: true,
            running: true,
            autostart: 'at-login' as const,
            targetMode: 'default-following' as const,
            managedBy: 'desktop' as const,
        },
        runtimeConvergence: {
            controlReachable: true,
            serviceOwnsRunningDaemon: true,
            machineIdMatches: true,
            cliVersionMatches: true,
        },
        cliUpdate: null,
        cliChoice: { mode: null, otherCli: null },
    } satisfies DesktopLocalReadinessFacts;
    return { ...base, ...partial, auth: { ...base.auth, ...(partial.auth ?? {}) }, server: { ...base.server, ...(partial.server ?? {}) }, runtimeConvergence: partial.runtimeConvergence === undefined ? base.runtimeConvergence : partial.runtimeConvergence } as DesktopLocalReadinessFacts;
}

function resolved(f: DesktopLocalReadinessFacts, rows?: DesktopLocalInspection extends infer _ ? any : never): DesktopLocalInspection {
    return {
        status: 'resolved',
        facts: f,
        ...(rows ?? {
            serviceRows: [{
                relayUrl: 'https://relay.example.test',
                state: 'connected',
                appManaged: true,
                serving: 'default-following',
                actions: ['restart', 'stop'],
            }],
        }),
    };
}

const activeServer = {
    serverId: 'server-a',
    serverUrl: 'https://relay.example.test',
    activeLocalRelayUrl: null,
    generation: 1,
};
const accountScope = { serverId: 'server-a', accountId: 'account-a' };

describe('resolveDesktopLocalSourcePetAssociation', () => {
    it('associates only with a converged local daemon proving the active relay, account and machine id', () => {
        const association = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts()),
            activeServer,
            accountScope,
        });
        expect(association).toMatchObject({
            localDesktop: true,
            rpcMachineId: 'desktop-local',
            rpcServerId: 'desktop-local',
            itemMachineId: 'machine-this',
            associatedMachineId: 'machine-this',
        });
        expect(association.scopeKey).toContain('machine-this');
    });

    it('stays unassociated without converged local evidence and never picks another active machine', () => {
        const offline = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts({
                runtimeConvergence: {
                    controlReachable: false,
                    serviceOwnsRunningDaemon: false,
                    machineIdMatches: true,
                    cliVersionMatches: true,
                },
            })),
            activeServer,
            accountScope,
        });
        expect(offline.associatedMachineId).toBeNull();
        expect(offline.itemMachineId).toBe('desktop-local');

        const pending = resolveDesktopLocalSourcePetAssociation({
            inspection: { status: 'pending' },
            activeServer,
            accountScope,
        });
        expect(pending.associatedMachineId).toBeNull();
        expect(pending.itemMachineId).toBe('desktop-local');

        const missingMachine = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts({ auth: { machineId: null } as never })),
            activeServer,
            accountScope,
        });
        expect(missingMachine.associatedMachineId).toBeNull();
    });

    it('rejects relay or account mismatches and changes scope on account switch', () => {
        const otherAccount = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts()),
            activeServer,
            accountScope: { serverId: 'server-a', accountId: 'account-b' },
        });
        expect(otherAccount.associatedMachineId).toBeNull();
        expect(otherAccount.itemMachineId).toBe('desktop-local');

        const otherRelay = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts()),
            activeServer: { ...activeServer, serverUrl: 'https://other.example.test' },
            accountScope,
        });
        expect(otherRelay.associatedMachineId).toBeNull();

        const associatedA = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts()),
            activeServer,
            accountScope,
        });
        const switchedB = resolveDesktopLocalSourcePetAssociation({
            inspection: resolved(facts()),
            activeServer: { ...activeServer, generation: 2 },
            accountScope: { serverId: 'server-a', accountId: 'account-b' },
        });
        expect(switchedB.scopeKey).not.toBe(associatedA.scopeKey);
    });
});
