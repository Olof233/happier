import * as React from 'react';
import { View } from 'react-native';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesLegacyMigrationApplyResponseV1Schema,
    ExternalSourcesLegacyMigrationPreviewResponseV1Schema,
    ExternalSourcesLegacyMigrationRollbackResponseV1Schema,
    ExternalSourcesLegacyMigrationStateResponseV1Schema,
    type ExternalSourcesLegacyMigrationApplyResponseV1,
    type ExternalSourcesLegacyMigrationPreviewResponseV1,
    type ExternalSourcesLegacyMigrationStateV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text, TextInput } from '@/components/ui/text/Text';
import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import { setDesktopPetOverlayPositionOffset } from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { useLocalSettings } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storage';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';
import { t, type TranslationKey } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { pickDesktopPetDirectory } from '../pickDesktopPetDirectory';
import {
    buildLegacyDeviceApplicationPlan,
    buildLegacyDeviceAppliedSnapshot,
    buildLegacyDeviceRollback,
    resolveLegacyOverlayWorkArea,
    snapshotLegacyDeviceSettings,
} from './legacyS0MigrationDevice';

type Preview = Extract<ExternalSourcesLegacyMigrationPreviewResponseV1, { ok: true }>;
type ApplyResponse = Extract<ExternalSourcesLegacyMigrationApplyResponseV1, { ok: true }>;
type MigrationState = ExternalSourcesLegacyMigrationStateV1;

type LegacyErrorCode =
    | 'invalid_request'
    | 'unsafe_source'
    | 'not_found'
    | 'invalid_legacy_data'
    | 'future_version'
    | 'configuration_issue'
    | 'apply_failed'
    | 'nothing_to_rollback'
    | 'internal_error';

function resolveErrorKey(code: string): TranslationKey {
    switch (code as LegacyErrorCode) {
        case 'invalid_request':
            return 'settingsExternalSources.legacyErrorInvalid';
        case 'unsafe_source':
            return 'settingsExternalSources.legacyErrorUnsafe';
        case 'not_found':
            return 'settingsExternalSources.legacyErrorNotFound';
        case 'invalid_legacy_data':
            return 'settingsExternalSources.legacyErrorInvalidData';
        case 'future_version':
            return 'settingsExternalSources.legacyErrorFutureVersion';
        case 'configuration_issue':
            return 'settingsExternalSources.legacyErrorConfigurationIssue';
        case 'apply_failed':
            return 'settingsExternalSources.legacyErrorApplyFailed';
        case 'nothing_to_rollback':
            return 'settingsExternalSources.legacyErrorNothingToRollback';
        default:
            return 'settingsExternalSources.legacyErrorFailed';
    }
}

export type LegacyS0MigrationSectionProps = Readonly<{
    machineId: string;
    serverId: string;
    scopeKey: string;
    onChanged?: () => void | Promise<void>;
}>;

export function LegacyS0MigrationSection(props: LegacyS0MigrationSectionProps): React.ReactElement {
    const localSettings = useLocalSettings();
    const applyLocalSettings = useApplyLocalSettings();
    const [sourceRootDraft, setSourceRootDraft] = React.useState('');
    const [preview, setPreview] = React.useState<Preview | null>(null);
    const [migrationState, setMigrationState] = React.useState<MigrationState | null>(null);
    const [applyResult, setApplyResult] = React.useState<ApplyResponse | null>(null);
    const [rolledBack, setRolledBack] = React.useState(false);
    const [errorCode, setErrorCode] = React.useState<string | null>(null);
    const [errorDiagnostics, setErrorDiagnostics] = React.useState<readonly { file: string; code: string }[]>([]);
    const [errorConflicts, setErrorConflicts] = React.useState<readonly string[]>([]);
    const [busy, setBusy] = React.useState(false);
    const mountedRef = React.useRef(true);
    const activeScopeKeyRef = React.useRef(props.scopeKey);
    activeScopeKeyRef.current = props.scopeKey;
    const requestSeqRef = React.useRef(0);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const call = React.useCallback(async <T,>(method: string, payload: unknown): Promise<T | null> => {
        try {
            return await callExternalSourcesRpc<T>(method, payload, {
                machineId: props.machineId,
                serverId: props.serverId,
            });
        } catch {
            return null;
        }
    }, [props.machineId, props.serverId]);

    const loadState = React.useCallback(async () => {
        const requestScopeKey = props.scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE, {});
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesLegacyMigrationStateResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) setMigrationState(parsed.data.state);
    }, [call, props.scopeKey]);

    React.useEffect(() => {
        requestSeqRef.current += 1;
        setSourceRootDraft('');
        setPreview(null);
        setMigrationState(null);
        setApplyResult(null);
        setRolledBack(false);
        setErrorCode(null);
        setErrorDiagnostics([]);
        setErrorConflicts([]);
        setBusy(false);
        void loadState();
    }, [loadState, props.scopeKey]);

    const devicePlan = React.useMemo(() => {
        if (!preview) return null;
        return buildLegacyDeviceApplicationPlan({
            currentLocalSettings: localSettings,
            devicePreferences: preview.devicePreferences,
            importedPetSourceKey: preview.petAsset.sourceKey,
            workArea: resolveLegacyOverlayWorkArea(),
        });
    }, [localSettings, preview]);

    const displayedConflicts = React.useMemo(() => {
        if (!preview) return [];
        const combined = [
            ...preview.conflicts.map((conflict) => `${conflict.kind}:${conflict.code}${conflict.sourceId ? `:${conflict.sourceId}` : ''}`),
            ...(devicePlan?.conflicts ?? []).map((conflict) => `${conflict.kind}:${conflict.code}`),
        ];
        return [...new Set(combined)];
    }, [devicePlan, preview]);

    const displayedSkipped = React.useMemo(() => {
        if (!preview) return [];
        const combined = [
            ...preview.skipped.map((item) => item.file ? `${item.file}:${item.code}` : item.code),
            ...preview.diagnostics.map((item) => `${item.file}:${item.code}`),
        ];
        return [...new Set(combined)];
    }, [preview]);

    const chooseDirectory = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopPetDirectory();
            if (picked) {
                setSourceRootDraft(picked);
                setPreview(null);
                setApplyResult(null);
                setErrorCode(null);
                setErrorDiagnostics([]);
                setErrorConflicts([]);
            }
        } catch {
            // Typing the absolute source path remains possible.
        }
    }, [busy]);

    const previewMigration = React.useCallback(async () => {
        if (busy) return;
        const sourceRoot = sourceRootDraft.trim();
        if (!sourceRoot) return;
        const requestScopeKey = props.scopeKey;
        const requestSeq = ++requestSeqRef.current;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        setErrorCode(null);
        setErrorDiagnostics([]);
        setErrorConflicts([]);
        setApplyResult(null);
        setRolledBack(false);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION, { sourceRoot });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey || requestSeqRef.current !== requestSeq) return;
        const parsed = ExternalSourcesLegacyMigrationPreviewResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            setPreview(null);
            setErrorCode('internal_error');
        } else if (!parsed.data.ok) {
            setPreview(null);
            setErrorCode(parsed.data.errorCode);
            setErrorDiagnostics(parsed.data.diagnostics ?? []);
            setErrorConflicts((parsed.data.conflicts ?? []).map((conflict) => `${conflict.kind}:${conflict.code}`));
        } else {
            setPreview(parsed.data);
            setMigrationState(parsed.data.state);
        }
        setBusy(false);
    }, [busy, call, props.scopeKey, sourceRootDraft]);

    const applyMigration = React.useCallback(async () => {
        if (busy || !preview || !preview.canApply) return;
        const sourceRoot = sourceRootDraft.trim();
        if (!sourceRoot) return;
        const requestScopeKey = props.scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const workArea = resolveLegacyOverlayWorkArea();
        const beforeSnapshot = snapshotLegacyDeviceSettings(localSettings);
        const previewPlan = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: localSettings,
            devicePreferences: preview.devicePreferences,
            importedPetSourceKey: preview.petAsset.sourceKey,
            workArea,
        });
        const appliedSnapshot = buildLegacyDeviceAppliedSnapshot(localSettings, previewPlan.localSettingsPatch);
        const currentPetSources = (storage.getState() as unknown as {
            localPetSourcesBySourceKey?: Record<string, unknown>;
        }).localPetSourcesBySourceKey;
        const petSourceMetadataExistedBefore = Boolean(
            preview.petAsset.sourceKey && currentPetSources && Object.hasOwn(currentPetSources, preview.petAsset.sourceKey),
        );
        setBusy(true);
        setErrorCode(null);
        setErrorDiagnostics([]);
        setErrorConflicts([]);
        setRolledBack(false);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION, {
            sourceRoot,
            deviceSnapshot: beforeSnapshot,
            deviceAppliedSnapshot: appliedSnapshot,
            petSourceMetadataExistedBefore,
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesLegacyMigrationApplyResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            setErrorCode('internal_error');
            setBusy(false);
            return;
        }
        if (!parsed.data.ok) {
            setErrorCode(parsed.data.errorCode);
            setErrorDiagnostics(parsed.data.diagnostics ?? []);
            setErrorConflicts((parsed.data.conflicts ?? []).map((conflict) => `${conflict.kind}:${conflict.code}`));
            setBusy(false);
            return;
        }
        const next = parsed.data;
        if (!next.changed) {
            // Repeat imports must not re-import, rewrite or re-apply modified device preferences.
            setApplyResult(next);
            setPreview(next.preview);
            setMigrationState(next.state);
            setBusy(false);
            return;
        }
        const plan = buildLegacyDeviceApplicationPlan({
            currentLocalSettings: localSettings,
            devicePreferences: next.devicePreferences,
            importedPet: next.importedPet ?? null,
            importedPetSourceKey: next.importedPet?.sourceKey ?? preview.petAsset.sourceKey,
            workArea,
        });
        if (Object.keys(plan.localSettingsPatch).length > 0) {
            applyLocalSettings(plan.localSettingsPatch);
        }
        if (plan.upsertPetSource) {
            storage.getState().upsertLocalPetSource(plan.upsertPetSource);
        }
        if (plan.overlayOffset) {
            fireAndForget(setDesktopPetOverlayPositionOffset(plan.overlayOffset), {
                tag: 'LegacyS0MigrationSection.applyOverlayOffset',
            });
        }
        setApplyResult(next);
        setPreview(next.preview);
        setMigrationState(next.state);
        setBusy(false);
        await props.onChanged?.();
    }, [applyLocalSettings, busy, call, localSettings, preview, props, sourceRootDraft]);

    const rollbackMigration = React.useCallback(async () => {
        if (busy) return;
        const requestScopeKey = props.scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        setErrorCode(null);
        setErrorDiagnostics([]);
        setErrorConflicts([]);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION, {
            currentDeviceSnapshot: snapshotLegacyDeviceSettings(localSettings),
        });
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        const parsed = ExternalSourcesLegacyMigrationRollbackResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            setErrorCode('internal_error');
            setBusy(false);
            return;
        }
        if (!parsed.data.ok) {
            setErrorCode(parsed.data.errorCode);
            setErrorDiagnostics(parsed.data.diagnostics ?? []);
            setErrorConflicts((parsed.data.conflicts ?? []).map((conflict) => `${conflict.kind}:${conflict.code}`));
            setBusy(false);
            return;
        }
        if (parsed.data.deviceRollback) {
            const rollback = buildLegacyDeviceRollback({
                deviceRollback: parsed.data.deviceRollback,
                importedPet: parsed.data.importedPet ?? null,
            });
            if (Object.keys(rollback.localSettingsPatch).length > 0) {
                applyLocalSettings(rollback.localSettingsPatch);
            }
            if (rollback.removePetSourceKey) {
                storage.getState().removeLocalPetSource(rollback.removePetSourceKey);
            }
            if (rollback.overlayOffset) {
                fireAndForget(setDesktopPetOverlayPositionOffset(rollback.overlayOffset), {
                    tag: 'LegacyS0MigrationSection.rollbackOverlayOffset',
                });
            }
        }
        setRolledBack(true);
        setApplyResult(null);
        setPreview(null);
        setMigrationState(parsed.data.state);
        setBusy(false);
        await props.onChanged?.();
    }, [applyLocalSettings, busy, call, localSettings, props]);

    const previewTestId = 'settings-external-sources-legacy-preview-panel';
    const canApply = Boolean(preview?.canApply) && !busy;

    return (
        <ItemGroup title={t('settingsExternalSources.legacyMigrationTitle')}>
            <View style={{ padding: 12, gap: 8 }}>
                <Text>{t('settingsExternalSources.legacyMigrationIntro')}</Text>
                <Text>{t('settingsExternalSources.legacySourceRootLabel')}</Text>
                <TextInput
                    testID="settings-external-sources-legacy-source-root"
                    value={sourceRootDraft}
                    onChangeText={(text) => {
                        setSourceRootDraft(text);
                        setPreview(null);
                        setApplyResult(null);
                        setErrorCode(null);
                        setErrorDiagnostics([]);
                    }}
                    placeholder={t('settingsExternalSources.legacySourceRootPlaceholder')}
                    style={{ fontSize: 14, padding: 8 }}
                />
                <Item
                    testID="settings-external-sources-legacy-choose-directory"
                    title={t('settingsExternalSources.legacyChooseDirectory')}
                    icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                    onPress={() => void chooseDirectory()}
                    disabled={busy}
                />
                <Item
                    testID="settings-external-sources-legacy-preview"
                    title={t('settingsExternalSources.legacyPreviewAction')}
                    icon={<Icon name="file-text" size={20} color="#689DC2" />}
                    onPress={() => void previewMigration()}
                    disabled={busy || sourceRootDraft.trim().length === 0}
                />
                {errorCode ? (
                    <View testID="settings-external-sources-legacy-error">
                        <Text>{t(resolveErrorKey(errorCode))}</Text>
                        {errorCode === 'rollback_conflict' ? (
                            <Text testID="settings-external-sources-legacy-error-conflict">
                                {t('settingsExternalSources.legacyRollbackConflictMessage')}
                            </Text>
                        ) : null}
                        {errorDiagnostics.length > 0 ? (
                            <Text testID="settings-external-sources-legacy-error-diagnostics">
                                {errorDiagnostics.map((item) => `${item.file}:${item.code}`).join(', ')}
                            </Text>
                        ) : null}
                        {errorConflicts.length > 0 ? (
                            <Text testID="settings-external-sources-legacy-error-conflicts">
                                {errorConflicts.join(', ')}
                            </Text>
                        ) : null}
                    </View>
                ) : null}
                {preview ? (
                    <View testID={previewTestId} style={{ gap: 6 }}>
                        <Text testID="settings-external-sources-legacy-importable-counts">
                            {[
                                `${t('settingsExternalSources.legacySourcesLabel')}: ${preview.importable.sources}`,
                                `${t('settingsExternalSources.legacySessionsLabel')}: ${preview.importable.sessions}`,
                                `${t('settingsExternalSources.legacyEventsLabel')}: ${preview.importable.events}`,
                                `${t('settingsExternalSources.legacyAliasesLabel')}: ${preview.importable.aliases}`,
                                `${t('settingsExternalSources.legacyReadMarkersLabel')}: ${preview.importable.readMarkers}`,
                                `${t('settingsExternalSources.legacyManualEndsLabel')}: ${preview.importable.manualEnds}`,
                                `${t('settingsExternalSources.legacyNotificationsLabel')}: ${preview.importable.notificationKeys}`,
                            ].join(' · ')}
                        </Text>
                        {preview.sources.map((source) => (
                            <Text
                                key={source.id}
                                testID={`settings-external-sources-legacy-source-${toTestIdSafeValue(source.id)}`}
                            >
                                {`${source.name} · ${source.adapter} · ${t(`settingsExternalSources.legacySourceStatus${source.status === 'add' ? 'Add' : source.status === 'existing' ? 'Existing' : 'Conflict'}` as TranslationKey)}`}
                            </Text>
                        ))}
                        <Text testID="settings-external-sources-legacy-conflicts">
                            {displayedConflicts.length > 0
                                ? `${t('settingsExternalSources.legacyConflictsLabel')}: ${displayedConflicts.join(', ')}`
                                : t('settingsExternalSources.legacyNoConflicts')}
                        </Text>
                        <Text testID="settings-external-sources-legacy-skipped">
                            {displayedSkipped.length > 0
                                ? `${t('settingsExternalSources.legacySkippedLabel')}: ${displayedSkipped.join(', ')}`
                                : t('settingsExternalSources.legacyNoSkipped')}
                        </Text>
                        <Text testID="settings-external-sources-legacy-pet-asset">
                            {`${t('settingsExternalSources.legacyPetAssetLabel')}: ${preview.petAsset.displayName ?? preview.petAsset.status}`}
                        </Text>
                        <Item
                            testID="settings-external-sources-legacy-apply"
                            title={t('settingsExternalSources.legacyApplyAction')}
                            icon={<Icon name="check" size={20} color="#68A879" />}
                            onPress={() => void applyMigration()}
                            disabled={!canApply}
                        />
                    </View>
                ) : null}
                {!preview && applyResult ? (
                    <View testID={previewTestId}>
                        <Item
                            testID="settings-external-sources-legacy-apply"
                            title={t('settingsExternalSources.legacyApplyAction')}
                            icon={<Icon name="check" size={20} color="#68A879" />}
                            onPress={() => void applyMigration()}
                            disabled={true}
                        />
                    </View>
                ) : null}
                {applyResult ? (
                    <View testID="settings-external-sources-legacy-result">
                        <Text>
                            {applyResult.changed
                                ? t('settingsExternalSources.legacyAppliedMessage')
                                : t('settingsExternalSources.legacyUnchangedMessage')}
                        </Text>
                        <Text testID="settings-external-sources-legacy-result-counts">
                            {`${t('settingsExternalSources.legacySourcesLabel')}: ${applyResult.result.addedSources} · ${t('settingsExternalSources.legacySessionsLabel')}: ${applyResult.result.addedSessions} · ${t('settingsExternalSources.legacyEventsLabel')}: ${applyResult.result.addedEvents} · ${t('settingsExternalSources.legacyAliasesLabel')}: ${applyResult.result.mergedAliases}`}
                        </Text>
                    </View>
                ) : null}
                {rolledBack ? (
                    <Text testID="settings-external-sources-legacy-rolled-back">
                        {t('settingsExternalSources.legacyRolledBackMessage')}
                    </Text>
                ) : null}
                {migrationState?.canRollback ? (
                    <Item
                        testID="settings-external-sources-legacy-rollback"
                        title={t('settingsExternalSources.legacyRollbackAction')}
                        icon={<Icon name="arrow-arc-left" size={20} color="#D28B66" />}
                        onPress={() => void rollbackMigration()}
                        disabled={busy}
                    />
                ) : null}
            </View>
        </ItemGroup>
    );
}
