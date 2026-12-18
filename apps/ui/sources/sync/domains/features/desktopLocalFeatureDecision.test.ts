import { describe, expect, it, vi } from 'vitest';

import { settingsDefaults } from '@/sync/domains/settings/settings';

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => true,
}));

describe('desktop local feature decisions', () => {
    it('enables the local companion and disables remote/account surfaces without probing', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        try {
            const {
                resolveDesktopLocalFeatureDecision,
            } = await import('./featureDecisionRuntime');
            const settings = {
                experiments: settingsDefaults.experiments,
                featureToggles: settingsDefaults.featureToggles,
            };
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'pets.companion', settings }).state).toBe('enabled');
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'pets.sync', settings }).state).toBe('disabled');
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'connectedServices', settings }).state).toBe('disabled');
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'connectedServices.quotas', settings }).state).toBe('disabled');
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'social.friends', settings }).state).toBe('disabled');
            expect(resolveDesktopLocalFeatureDecision({ featureId: 'updates.ota', settings }).state).toBe('disabled');
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('disables every server feature probe strategy in desktop local mode', async () => {
        const { resolveFeatureDecisionSnapshotStrategy } = await import('./featureDecisionProbeStrategy');
        expect(resolveFeatureDecisionSnapshotStrategy({
            featureId: 'voice',
            settings: {
                experiments: true,
                featureToggles: { voice: true },
            },
            scopeKind: 'main_selection',
            hasMainSelectionServerIds: true,
        })).toEqual({
            probesEnabled: false,
            runtimeEnabled: false,
            spawnEnabled: false,
            mainSelectionEnabled: false,
        });
    });
});
