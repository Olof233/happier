import * as React from 'react';
import { View } from 'react-native';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesLegacyHookMigrationResponseV1Schema,
    type ExternalSourcesLegacyHookMigrationModeV1,
    type ExternalSourcesLegacyHookMigrationResponseV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text, TextInput } from '@/components/ui/text/Text';
import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import { t, type TranslationKey } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { pickDesktopPetDirectory } from '../pickDesktopPetDirectory';

type HookMigrationSuccess = Extract<ExternalSourcesLegacyHookMigrationResponseV1, { ok: true }>;

function extractHookConfigPayload(text: string): string {
    try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;
        const record = parsed as Record<string, unknown>;
        if (!Object.hasOwn(record, 'hooks')) return '{}';
        if (!record.hooks || typeof record.hooks !== 'object' || Array.isArray(record.hooks)) {
            return JSON.stringify({ hooks: null });
        }
        return JSON.stringify({ hooks: record.hooks });
    } catch {
        return text;
    }
}

function resolveErrorKey(code: string): TranslationKey {
    switch (code) {
        case 'invalid_request':
            return 'settingsExternalSources.exportErrorInvalid';
        case 'not_found':
            return 'settingsExternalSources.exportErrorNotFound';
        case 'unsupported':
            return 'settingsExternalSources.exportErrorUnsupported';
        case 'bridge_unavailable':
            return 'settingsExternalSources.exportErrorBridgeUnavailable';
        case 'inbox_unavailable':
            return 'settingsExternalSources.exportErrorInboxUnavailable';
        case 'output_unavailable':
            return 'settingsExternalSources.exportErrorOutputUnavailable';
        default:
            return 'settingsExternalSources.exportErrorFailed';
    }
}

export type LegacyHookMigrationSectionProps = Readonly<{
    sourceId: string;
    sourceAdapter: string;
    machineId: string;
    serverId: string;
    scopeKey: string;
}>;

export function LegacyHookMigrationSection(props: LegacyHookMigrationSectionProps): React.ReactElement | null {
    const safe = toTestIdSafeValue(props.sourceId);
    const supported = props.sourceAdapter === 'codex' || props.sourceAdapter === 'claude-code';
    const [existingConfig, setExistingConfig] = React.useState('');
    const [mode, setMode] = React.useState<ExternalSourcesLegacyHookMigrationModeV1>('migrate');
    const [directoryDraft, setDirectoryDraft] = React.useState('');
    const [result, setResult] = React.useState<HookMigrationSuccess | null>(null);
    const [errorCode, setErrorCode] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const mountedRef = React.useRef(true);
    const activeScopeKeyRef = React.useRef(props.scopeKey);
    activeScopeKeyRef.current = props.scopeKey;

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        setExistingConfig('');
        setMode('migrate');
        setDirectoryDraft('');
        setResult(null);
        setErrorCode(null);
        setBusy(false);
    }, [props.scopeKey, props.sourceId, props.sourceAdapter]);

    const run = React.useCallback(async (directory?: string) => {
        if (busy || !supported || !existingConfig.trim()) return;
        const requestScopeKey = props.scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        setErrorCode(null);
        const payload = {
            sourceId: props.sourceId,
            existingConfig: extractHookConfigPayload(existingConfig.trim()),
            mode,
            ...(directory ? { directory } : {}),
        };
        try {
            const raw = await callExternalSourcesRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.MIGRATE_LEGACY_HOOK_CONFIG,
                payload,
                { machineId: props.machineId, serverId: props.serverId },
            );
            if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
            const parsed = ExternalSourcesLegacyHookMigrationResponseV1Schema.safeParse(raw);
            if (!parsed.success) {
                setResult(null);
                setErrorCode('internal_error');
            } else if (!parsed.data.ok) {
                setResult(null);
                setErrorCode(parsed.data.errorCode);
            } else {
                setResult(parsed.data);
            }
        } catch {
            if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) {
                setResult(null);
                setErrorCode('internal_error');
            }
        } finally {
            if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) setBusy(false);
        }
    }, [busy, existingConfig, mode, props.machineId, props.scopeKey, props.serverId, props.sourceId, supported]);

    const chooseDirectory = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopPetDirectory();
            if (picked) setDirectoryDraft(picked);
        } catch {
            // Typing the absolute export path remains possible.
        }
    }, [busy]);

    if (!supported) return null;

    return (
        <ItemGroup title={t('settingsExternalSources.legacyHookMigrationTitle')}>
            <View testID={`settings-external-sources-legacy-hook-${safe}`} style={{ padding: 12, gap: 8 }}>
                <Text>{t('settingsExternalSources.legacyHookMigrationIntro')}</Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                    {(['migrate', 'merge', 'rollback'] as const).map((candidate) => (
                        <Item
                            key={candidate}
                            testID={`settings-external-sources-legacy-hook-mode-${candidate}-${safe}`}
                            title={t(`settingsExternalSources.legacyHookMode${candidate === 'migrate' ? 'Migrate' : candidate === 'merge' ? 'Merge' : 'Rollback'}` as TranslationKey)}
                            subtitle={mode === candidate ? t('settingsExternalSources.selected') : undefined}
                            icon={<Icon name="circle" size={18} color={mode === candidate ? '#68A879' : '#8C9AAE'} />}
                            onPress={() => setMode(candidate)}
                            disabled={busy}
                        />
                    ))}
                </View>
                <TextInput
                    testID={`settings-external-sources-legacy-hook-existing-${safe}`}
                    value={existingConfig}
                    onChangeText={setExistingConfig}
                    placeholder={t('settingsExternalSources.legacyHookExistingPlaceholder')}
                    multiline
                    style={{ fontSize: 12, padding: 8, minHeight: 72 }}
                />
                <Item
                    testID={`settings-external-sources-legacy-hook-preview-${safe}`}
                    title={t('settingsExternalSources.legacyHookPreviewAction')}
                    icon={<Icon name="file-text" size={20} color="#689DC2" />}
                    onPress={() => void run()}
                    disabled={busy || existingConfig.trim().length === 0}
                />
                <Text>{t('settingsExternalSources.exportDirectoryLabel')}</Text>
                <TextInput
                    testID={`settings-external-sources-legacy-hook-dir-${safe}`}
                    value={directoryDraft}
                    onChangeText={setDirectoryDraft}
                    placeholder={t('settingsExternalSources.exportDirectoryPlaceholder')}
                    style={{ fontSize: 14, padding: 8 }}
                />
                <Item
                    testID={`settings-external-sources-legacy-hook-choose-dir-${safe}`}
                    title={t('settingsExternalSources.exportChooseDirectory')}
                    icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                    onPress={() => void chooseDirectory()}
                    disabled={busy}
                />
                <Item
                    testID={`settings-external-sources-legacy-hook-save-${safe}`}
                    title={t('settingsExternalSources.legacyHookExportAction')}
                    icon={<Icon name="download" size={20} color="#68A879" />}
                    onPress={() => void run(directoryDraft.trim() || undefined)}
                    disabled={busy || existingConfig.trim().length === 0}
                />
                {errorCode ? (
                    <View testID={`settings-external-sources-legacy-hook-error-${safe}`}>
                        <Text>{t(resolveErrorKey(errorCode))}</Text>
                    </View>
                ) : null}
                {result ? (
                    <View testID={`settings-external-sources-legacy-hook-preview-panel-${safe}`} style={{ gap: 6 }}>
                        <Text testID={`settings-external-sources-legacy-hook-counts-${safe}`}>
                            {`${t('settingsExternalSources.legacyHookAddedLabel')}: ${result.addedCount} · ${t('settingsExternalSources.legacyHookRemovedLabel')}: ${result.removedCount}`}
                        </Text>
                        <Text selectable style={{ fontSize: 12 }}>
                            {JSON.stringify(result.config, null, 2)}
                        </Text>
                        <Text selectable style={{ fontSize: 12 }}>
                            {JSON.stringify(result.rollbackConfig, null, 2)}
                        </Text>
                        {result.saved ? (
                            <Text testID={`settings-external-sources-legacy-hook-saved-${safe}`}>
                                {t('settingsExternalSources.exportSaved')}
                            </Text>
                        ) : null}
                    </View>
                ) : null}
            </View>
        </ItemGroup>
    );
}
