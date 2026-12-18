import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    EXTERNAL_SOURCES_RPC_METHODS,
    type ExternalSourcesLegacyMigrationApplyResponseV1,
    type ExternalSourcesLegacyMigrationPreviewResponseV1,
    type ExternalSourcesLegacyMigrationRollbackResponseV1,
    type ExternalSourcesLegacyHookMigrationResponseV1,
} from '@happier-dev/protocol';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyLocalSettings, localSettingsDefaults } from '@/sync/domains/settings/localSettings';

const rpcMock = vi.hoisted(() => vi.fn());
const pickDirectoryMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const overlayOffsetMock = vi.hoisted(() => vi.fn(async () => {}));
const applyLocalSettingsSpy = vi.hoisted(() => vi.fn());
const upsertPetSourceSpy = vi.hoisted(() => vi.fn());
const removePetSourceSpy = vi.hoisted(() => vi.fn());
const localSettingsState = vi.hoisted(() => ({ current: null as any }));
const localPetSourcesState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/components/pets/external/externalSourcesRpc', () => ({
    callExternalSourcesRpc: rpcMock,
}));
vi.mock('@/components/pets/desktop/bridge/desktopPetOverlayBridge', () => ({
    setDesktopPetOverlayPositionOffset: overlayOffsetMock,
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    const { localSettingsDefaults: defaults } = await import('@/sync/domains/settings/localSettings');
    if (!localSettingsState.current) localSettingsState.current = { ...defaults };
    return {
        ...actual,
        useLocalSettings: () => localSettingsState.current,
        storage: {
            ...actual.storage,
            getState: () => ({
                ...actual.storage.getState(),
                localPetSourcesBySourceKey: localPetSourcesState.current,
                upsertLocalPetSource: upsertPetSourceSpy,
                removeLocalPetSource: removePetSourceSpy,
            }),
        },
    };
});
vi.mock('@/sync/store/settingsWriters', () => ({
    useApplyLocalSettings: () => applyLocalSettingsSpy,
}));
vi.mock('@/components/settings/pets/pickDesktopPetDirectory', () => ({
    pickDesktopPetDirectory: pickDirectoryMock,
}));
vi.mock('@/utils/system/fireAndForget', () => ({
    fireAndForget: (task: Promise<unknown>) => { void task.catch(() => undefined); },
}));

import { LegacyS0MigrationSection } from './LegacyS0MigrationSection';
import { LegacyHookMigrationSection } from './LegacyHookMigrationSection';

const importedPet = {
    sourceKey: 'pet:0123456789abcdef0123456789abcdef',
    kind: 'happierManagedLocal' as const,
    petId: 'legacy-mochi',
    displayName: 'Legacy Mochi',
    description: 'Imported from SourcePet.',
    originLabel: 'This device',
    digest: 'sha256:abc',
    sizeBytes: 123,
    mediaType: 'image/png' as const,
    previewHandle: { kind: 'daemonSourceKey' as const, sourceKey: 'pet:0123456789abcdef0123456789abcdef' },
    manifest: {
        id: 'legacy-mochi',
        displayName: 'Legacy Mochi',
        description: 'Imported from SourcePet.',
        spritesheetPath: 'spritesheet.png' as const,
    },
};

const devicePreferences = {
    width: 144,
    x: 100,
    y: 50,
    capsuleOpacity: 0.55,
    theme: 'dark' as const,
    animationSpeeds: { idle: 0.5, completed: 0.4 },
};

const preview: Extract<ExternalSourcesLegacyMigrationPreviewResponseV1, { ok: true }> = {
    ok: true,
    v: 1,
    importable: {
        sources: 2,
        sessions: 4,
        events: 2,
        notificationKeys: 1,
        aliases: 2,
        readMarkers: 2,
        manualEnds: 1,
        notificationPreferences: true,
        monitoring: true,
    },
    sources: [
        { id: 'codex', name: 'Legacy Codex', adapter: 'codex', enabled: true, status: 'conflict' },
        { id: 'legacy-work', name: 'Legacy Work', adapter: 'custom', enabled: true, status: 'add' },
    ],
    conflicts: [{ kind: 'source', code: 'existing-config', sourceId: 'codex' }],
    skipped: [{ code: 'untrusted_cli_paths' }],
    diagnostics: [],
    petAsset: { status: 'available', displayName: 'Legacy Mochi', petId: 'legacy-mochi', sourceKey: importedPet.sourceKey },
    devicePreferences,
    state: { status: 'none', canRollback: false },
    canApply: true,
};

const applied: Extract<ExternalSourcesLegacyMigrationApplyResponseV1, { ok: true }> = {
    ok: true,
    v: 1,
    changed: true,
    result: {
        addedSources: 1,
        addedSessions: 3,
        addedEvents: 2,
        mergedAliases: 1,
        mergedReadMarkers: 2,
        mergedManualEnds: 1,
        mergedNotificationKeys: 1,
    },
    preview: {
        ...preview,
        state: { status: 'applied', canRollback: true, appliedAtMs: 1000 },
    },
    importedPet,
    petExistedBefore: false,
    devicePreferences,
    state: { status: 'applied', canRollback: true, appliedAtMs: 1000 },
};

const deviceSnapshot = {
    petsCompanionWidthPx: 92,
    petsCompanionSizeScale: 1,
    desktopPetOverlayCapsuleOpacity: 0.65,
    petsAnimationSpeeds: {
        idle: 1, 'running-right': 1, 'running-left': 1, waving: 1, jumping: 1,
        failed: 1, waiting: 1, running: 1, review: 1,
    },
    themePreference: 'adaptive' as const,
    desktopPetOverlayAnchor: 'bottomRight' as const,
    desktopPetOverlayOffset: { x: 0, y: 0 },
    petsSelectedPetOverride: { kind: 'inherit' as const },
};

const rolledBack: Extract<ExternalSourcesLegacyMigrationRollbackResponseV1, { ok: true }> = {
    ok: true,
    v: 1,
    state: { status: 'rolled-back', canRollback: false, rolledBackAtMs: 2000 },
    importedPet,
    petExistedBefore: false,
    deviceRollback: {
        localSettingsPatch: {
            petsCompanionWidthPx: 92,
            petsCompanionSizeScale: 1,
            desktopPetOverlayCapsuleOpacity: 0.65,
            petsAnimationSpeeds: deviceSnapshot.petsAnimationSpeeds,
            themePreference: 'adaptive',
            desktopPetOverlayAnchor: 'bottomRight',
            desktopPetOverlayOffset: { x: 0, y: 0 },
            petsSelectedPetOverride: { kind: 'inherit' },
        },
        removePetSourceMetadata: true,
    },
};

const hookResult: Extract<ExternalSourcesLegacyHookMigrationResponseV1, { ok: true }> = {
    ok: true,
    v: 1,
    mode: 'migrate',
    config: {
        hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/synthetic/sidecar', timeout: 3 }] }] },
        theme: 'dark',
    },
    rollbackConfig: {
        hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/old/sourcepet', timeout: 3 }] }] },
        theme: 'dark',
    },
    addedCount: 1,
    removedCount: 1,
    changed: true,
    saved: true,
    fileName: 'sourcepet-codex-hooks-migrate-1234567890.json',
};

async function changeText(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string, text: string) {
    await act(async () => {
        screen.findByTestId(testID)?.props.onChangeText?.(text);
    });
}

describe('LegacyS0MigrationSection', () => {
    afterEach(() => {
        standardCleanup();
        rpcMock.mockReset();
        pickDirectoryMock.mockReset();
        pickDirectoryMock.mockResolvedValue(null);
        overlayOffsetMock.mockReset();
        applyLocalSettingsSpy.mockReset();
        upsertPetSourceSpy.mockReset();
        removePetSourceSpy.mockReset();
        localSettingsState.current = { ...localSettingsDefaults };
        localPetSourcesState.current = {};
        delete (globalThis as unknown as { screen?: unknown }).screen;
    });

    it('previews, applies device preferences and pet selection, and rolls back through the local sidecar', async () => {
        rpcMock.mockImplementation(async (method: string) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE:
                    return { ok: true, v: 1, state: { status: 'none', canRollback: false } };
                case EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION:
                    return preview;
                case EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION:
                    return applied;
                case EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION:
                    return rolledBack;
                default:
                    throw new Error(`Unexpected ${method}`);
            }
        });
        (globalThis as unknown as { screen?: unknown }).screen = {
            availLeft: 0, availTop: 25, availWidth: 1440, availHeight: 875,
        };
        pickDirectoryMock.mockResolvedValueOnce('/synthetic/SourcePet Desktop');
        const onChanged = vi.fn();
        const screen = await renderScreen(
            <LegacyS0MigrationSection machineId="desktop-local" serverId="desktop-local" scopeKey="local" onChanged={onChanged} />,
        );
        await flushHookEffects();

        await screen.pressByTestIdAsync('settings-external-sources-legacy-choose-directory');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-legacy-source-root')?.props.value)
            .toBe('/synthetic/SourcePet Desktop');
        await screen.pressByTestIdAsync('settings-external-sources-legacy-preview');
        await flushHookEffects();
        expect(rpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION,
            { sourceRoot: '/synthetic/SourcePet Desktop' },
            expect.anything(),
        );
        expect(screen.findByTestId('settings-external-sources-legacy-preview-panel')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-legacy-importable-counts')?.props.children)
            .toContain('Sources: 2');
        expect(screen.findByTestId('settings-external-sources-legacy-conflicts')?.props.children)
            .toContain('source:existing-config:codex');
        expect(screen.findByTestId('settings-external-sources-legacy-skipped')?.props.children)
            .toContain('untrusted_cli_paths');
        expect(screen.findByTestId('settings-external-sources-legacy-pet-asset')?.props.children)
            .toContain('Legacy Mochi');

        await screen.pressByTestIdAsync('settings-external-sources-legacy-apply');
        await flushHookEffects();
        expect(rpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION,
            {
                sourceRoot: '/synthetic/SourcePet Desktop',
                deviceSnapshot,
                deviceAppliedSnapshot: {
                    ...deviceSnapshot,
                    petsCompanionWidthPx: 144,
                    petsCompanionSizeScale: 1.5,
                    desktopPetOverlayCapsuleOpacity: 0.55,
                    petsAnimationSpeeds: expect.objectContaining({ idle: 0.5, review: 0.4, running: 1 }),
                    themePreference: 'dark',
                    desktopPetOverlayOffset: { x: -1028, y: -498 },
                    petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: importedPet.sourceKey },
                },
                petSourceMetadataExistedBefore: false,
            },
            expect.anything(),
        );
        expect(applyLocalSettingsSpy).toHaveBeenCalledWith(expect.objectContaining({
            petsCompanionWidthPx: 144,
            petsCompanionSizeScale: 1.5,
            desktopPetOverlayCapsuleOpacity: 0.55,
            themePreference: 'dark',
            petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: importedPet.sourceKey },
        }));
        expect(upsertPetSourceSpy).toHaveBeenCalledWith(expect.objectContaining({
            sourceKey: importedPet.sourceKey,
            desktopLocal: true,
        }));
        expect(overlayOffsetMock).toHaveBeenCalledWith({ x: -1028, y: -498 });
        expect(onChanged).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('settings-external-sources-legacy-result')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-legacy-rollback');
        await flushHookEffects();
        expect(rpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION,
            { currentDeviceSnapshot: deviceSnapshot },
            expect.anything(),
        );
        expect(applyLocalSettingsSpy).toHaveBeenLastCalledWith({
            petsCompanionWidthPx: 92,
            petsCompanionSizeScale: 1,
            desktopPetOverlayCapsuleOpacity: 0.65,
            petsAnimationSpeeds: deviceSnapshot.petsAnimationSpeeds,
            themePreference: 'adaptive',
            desktopPetOverlayAnchor: 'bottomRight',
            desktopPetOverlayOffset: { x: 0, y: 0 },
            petsSelectedPetOverride: { kind: 'inherit' },
        });
        expect(removePetSourceSpy).toHaveBeenCalledWith(importedPet.sourceKey);
        expect(overlayOffsetMock).toHaveBeenLastCalledWith({ x: 0, y: 0 });
        expect(onChanged).toHaveBeenCalledTimes(2);
        expect(screen.findByTestId('settings-external-sources-legacy-rolled-back')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-legacy-rollback')).toBeNull();
    });

    it('shows legacy diagnostics and future-version errors without offering a false success', async () => {
        rpcMock.mockImplementation(async (method: string, payload: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE) {
                return { ok: true, v: 1, state: { status: 'none', canRollback: false } };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION) {
                return {
                    ...preview,
                    diagnostics: [{ file: 'preferences', code: 'future-version' }],
                    canApply: false,
                };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION) {
                return {
                    ok: false,
                    errorCode: 'future_version',
                    error: 'newer',
                    diagnostics: [{ file: 'preferences', code: 'future-version' }],
                };
            }
            throw new Error(`Unexpected ${method} ${String(payload?.sourceRoot)}`);
        });
        const screen = await renderScreen(
            <LegacyS0MigrationSection machineId="desktop-local" serverId="desktop-local" scopeKey="local" />,
        );
        await flushHookEffects();
        await changeText(screen, 'settings-external-sources-legacy-source-root', '/synthetic/future');
        await screen.pressByTestIdAsync('settings-external-sources-legacy-preview');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-legacy-skipped')?.props.children)
            .toContain('preferences:future-version');
        expect(screen.findByTestId('settings-external-sources-legacy-apply')?.props.disabled).toBe(true);
        expect(screen.findByTestId('settings-external-sources-legacy-result')).toBeNull();
    });

    it('previews and exports a migrated Hook configuration while preserving the host snapshot for rollback', async () => {
        rpcMock.mockImplementation(async (method: string, payload: any) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.MIGRATE_LEGACY_HOOK_CONFIG) {
                if (payload.directory === '/synthetic/missing') {
                    return { ok: false, errorCode: 'output_unavailable', error: 'missing' };
                }
                return hookResult;
            }
            throw new Error(`Unexpected ${method}`);
        });
        pickDirectoryMock.mockResolvedValueOnce('/synthetic/hooks-out');
        const screen = await renderScreen(
            <LegacyHookMigrationSection
                sourceId="codex"
                sourceAdapter="codex"
                machineId="desktop-local"
                serverId="desktop-local"
                scopeKey="local"
            />,
        );
        await flushHookEffects();
        await changeText(
            screen,
            'settings-external-sources-legacy-hook-existing-codex',
            JSON.stringify({ hooks: { Stop: [] }, theme: 'dark', privateHostToken: 'SYNTHETIC_PRIVATE_TOKEN' }),
        );
        await screen.pressByTestIdAsync('settings-external-sources-legacy-hook-preview-codex');
        await flushHookEffects();
        expect(rpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.MIGRATE_LEGACY_HOOK_CONFIG,
            {
                sourceId: 'codex',
                existingConfig: JSON.stringify({ hooks: { Stop: [] } }),
                mode: 'migrate',
            },
            expect.anything(),
        );
        expect(screen.findByTestId('settings-external-sources-legacy-hook-preview-panel-codex')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-legacy-hook-counts-codex')?.props.children)
            .toContain('Added: 1');
        expect(screen.findByTestId('settings-external-sources-legacy-hook-saved-codex')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-legacy-hook-choose-dir-codex');
        await flushHookEffects();
        await changeText(screen, 'settings-external-sources-legacy-hook-dir-codex', '/synthetic/missing');
        await screen.pressByTestIdAsync('settings-external-sources-legacy-hook-save-codex');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-legacy-hook-error-codex')).not.toBeNull();
    });

    it('does not re-apply device preferences or pet selection when a repeat import reports changed=false', async () => {
        localSettingsState.current = {
            ...localSettingsDefaults,
            themePreference: 'light',
            petsCompanionSizeScale: 1.15,
            petsSelectedPetOverride: { kind: 'inherit' },
        };
        rpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE) {
                return { ok: true, v: 1, state: { status: 'applied', canRollback: true, appliedAtMs: 1000 } };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION) return preview;
            if (method === EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION) {
                return {
                    ...applied,
                    changed: false,
                    result: {
                        addedSources: 0, addedSessions: 0, addedEvents: 0, mergedAliases: 0,
                        mergedReadMarkers: 0, mergedManualEnds: 0, mergedNotificationKeys: 0,
                    },
                };
            }
            throw new Error(`Unexpected ${method}`);
        });
        const screen = await renderScreen(
            <LegacyS0MigrationSection machineId="desktop-local" serverId="desktop-local" scopeKey="local" />,
        );
        await flushHookEffects();
        await changeText(screen, 'settings-external-sources-legacy-source-root', '/synthetic/SourcePet Desktop');
        await screen.pressByTestIdAsync('settings-external-sources-legacy-preview');
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-legacy-apply');
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-legacy-result')).not.toBeNull();
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        expect(upsertPetSourceSpy).not.toHaveBeenCalled();
        expect(overlayOffsetMock).not.toHaveBeenCalled();
        expect(localSettingsState.current).toMatchObject({ themePreference: 'light', petsCompanionSizeScale: 1.15 });
    });

    it('shows rollback conflicts and leaves device preferences and pet sources untouched when rollback is refused', async () => {
        rpcMock.mockImplementation(async (method: string) => {
            if (method === EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE) {
                return { ok: true, v: 1, state: { status: 'applied', canRollback: true, appliedAtMs: 1000 } };
            }
            if (method === EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION) {
                return {
                    ok: false,
                    errorCode: 'rollback_conflict',
                    error: 'conflict',
                    conflicts: [
                        { kind: 'device', code: 'modified-device-size' },
                        { kind: 'session', code: 'modified-after-import' },
                    ],
                };
            }
            throw new Error(`Unexpected ${method}`);
        });
        const screen = await renderScreen(
            <LegacyS0MigrationSection machineId="desktop-local" serverId="desktop-local" scopeKey="local" />,
        );
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-external-sources-legacy-rollback');
        await flushHookEffects();
        expect(rpcMock).toHaveBeenCalledWith(
            EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION,
            { currentDeviceSnapshot: deviceSnapshot },
            expect.anything(),
        );
        expect(screen.findByTestId('settings-external-sources-legacy-error-conflict')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-legacy-error-conflicts')?.props.children)
            .toContain('device:modified-device-size');
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        expect(removePetSourceSpy).not.toHaveBeenCalled();
        expect(overlayOffsetMock).not.toHaveBeenCalled();
    });
});
