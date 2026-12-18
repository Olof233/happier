import * as React from 'react';
import { View } from 'react-native';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesExportSourceConfigResponseV1Schema,
    type ExternalSourceAccessExportArtifactV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text, TextInput } from '@/components/ui/text/Text';
import { callExternalSourcesRpc } from '@/components/pets/external/externalSourcesRpc';
import { t, type TranslationKey } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { pickDesktopPetDirectory } from '../pickDesktopPetDirectory';

type ExportErrorCode =
    | 'invalid_request'
    | 'not_found'
    | 'unsupported'
    | 'bridge_unavailable'
    | 'inbox_unavailable'
    | 'output_unavailable'
    | 'internal_error';

const SUPPORTED_ADAPTERS = new Set(['codex', 'claude-code', 'claude-cowork', 'opencode']);

function resolveGuidanceKey(adapter: string, variant: 'v1' | 'v2'): TranslationKey {
    if (adapter === 'codex') return 'settingsExternalSources.exportGuidanceCodex';
    if (adapter === 'claude-code') return 'settingsExternalSources.exportGuidanceClaudeCode';
    if (adapter === 'claude-cowork') return 'settingsExternalSources.exportGuidanceCowork';
    return variant === 'v1'
        ? 'settingsExternalSources.exportGuidanceOpenCodeV1'
        : 'settingsExternalSources.exportGuidanceOpenCodeV2';
}

function resolveErrorKey(code: ExportErrorCode): TranslationKey {
    switch (code) {
        case 'bridge_unavailable':
            return 'settingsExternalSources.exportErrorBridgeUnavailable';
        case 'inbox_unavailable':
            return 'settingsExternalSources.exportErrorInboxUnavailable';
        case 'output_unavailable':
            return 'settingsExternalSources.exportErrorOutputUnavailable';
        case 'unsupported':
            return 'settingsExternalSources.exportErrorUnsupported';
        case 'not_found':
            return 'settingsExternalSources.exportErrorNotFound';
        case 'invalid_request':
            return 'settingsExternalSources.exportErrorInvalid';
        default:
            return 'settingsExternalSources.exportErrorFailed';
    }
}

export type ExternalSourceAccessExportSectionProps = Readonly<{
    sourceId: string;
    sourceAdapter: string;
    sourceEnabled: boolean;
    machineId: string;
    serverId: string;
    scopeKey: string;
}>;

export function ExternalSourceAccessExportSection(
    props: ExternalSourceAccessExportSectionProps,
): React.ReactElement | null {
    const safe = toTestIdSafeValue(props.sourceId);
    const supported = SUPPORTED_ADAPTERS.has(props.sourceAdapter);
    const [variant, setVariant] = React.useState<'v1' | 'v2'>('v2');
    const [directoryDraft, setDirectoryDraft] = React.useState('');
    const [artifact, setArtifact] = React.useState<ExternalSourceAccessExportArtifactV1 | null>(null);
    const [saved, setSaved] = React.useState(false);
    const [errorCode, setErrorCode] = React.useState<ExportErrorCode | null>(null);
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
        setArtifact(null);
        setSaved(false);
        setErrorCode(null);
        setBusy(false);
    }, [props.scopeKey, props.sourceId, props.sourceAdapter, variant]);

    const runExport = React.useCallback(async (directory?: string) => {
        if (!supported || busy) return;
        const requestScopeKey = props.scopeKey;
        if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
        setBusy(true);
        setErrorCode(null);
        const payload = {
            sourceId: props.sourceId,
            ...(props.sourceAdapter === 'opencode' ? { variant } : {}),
            ...(directory ? { directory } : {}),
        };
        try {
            const raw = await callExternalSourcesRpc<unknown>(
                EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG,
                payload,
                { machineId: props.machineId, serverId: props.serverId },
            );
            if (!mountedRef.current || activeScopeKeyRef.current !== requestScopeKey) return;
            const parsed = ExternalSourcesExportSourceConfigResponseV1Schema.safeParse(raw);
            if (!parsed.success) {
                setSaved(false);
                setErrorCode('internal_error');
            } else if (!parsed.data.ok) {
                setSaved(false);
                setErrorCode(parsed.data.errorCode);
            } else {
                setArtifact(parsed.data.artifact);
                setSaved(parsed.data.saved);
            }
        } catch {
            if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) {
                setSaved(false);
                setErrorCode('internal_error');
            }
        } finally {
            if (mountedRef.current && activeScopeKeyRef.current === requestScopeKey) setBusy(false);
        }
    }, [busy, props.machineId, props.scopeKey, props.serverId, props.sourceAdapter, props.sourceId, supported, variant]);

    const chooseDirectory = React.useCallback(async () => {
        if (busy) return;
        try {
            const picked = await pickDesktopPetDirectory();
            if (picked) setDirectoryDraft(picked);
        } catch {
            // Typing the absolute path remains possible when the picker is unavailable.
        }
    }, [busy]);

    if (!supported) return null;

    return (
        <View testID={`settings-external-sources-access-export-${safe}`} style={{ padding: 12, gap: 8 }}>
            <Text>{t('settingsExternalSources.accessExportIntro')}</Text>
            {!props.sourceEnabled ? (
                <Text testID={`settings-external-sources-export-disabled-notice-${safe}`}>
                    {t('settingsExternalSources.exportDisabledNotice')}
                </Text>
            ) : null}
            {props.sourceAdapter === 'opencode' ? (
                <>
                    <Item
                        testID={`settings-external-sources-export-variant-v1-${safe}`}
                        title={t('settingsExternalSources.exportVariantV1')}
                        subtitle={variant === 'v1' ? t('settingsExternalSources.selected') : undefined}
                        icon={<Icon name="circle" size={18} color={variant === 'v1' ? '#68A879' : '#8C9AAE'} />}
                        onPress={() => setVariant('v1')}
                        disabled={busy}
                    />
                    <Item
                        testID={`settings-external-sources-export-variant-v2-${safe}`}
                        title={t('settingsExternalSources.exportVariantV2')}
                        subtitle={variant === 'v2' ? t('settingsExternalSources.selected') : undefined}
                        icon={<Icon name="circle" size={18} color={variant === 'v2' ? '#68A879' : '#8C9AAE'} />}
                        onPress={() => setVariant('v2')}
                        disabled={busy}
                    />
                </>
            ) : null}
            <Text>{t(resolveGuidanceKey(props.sourceAdapter, variant))}</Text>
            <Item
                testID={`settings-external-sources-export-preview-${safe}`}
                title={t('settingsExternalSources.exportPreviewAction')}
                icon={<Icon name="file-text" size={20} color="#689DC2" />}
                onPress={() => void runExport()}
                disabled={busy}
            />
            <Text>{t('settingsExternalSources.exportDirectoryLabel')}</Text>
            <TextInput
                testID={`settings-external-sources-export-dir-${safe}`}
                value={directoryDraft}
                onChangeText={setDirectoryDraft}
                placeholder={t('settingsExternalSources.exportDirectoryPlaceholder')}
                style={{ fontSize: 14, padding: 8 }}
            />
            <Item
                testID={`settings-external-sources-export-choose-dir-${safe}`}
                title={t('settingsExternalSources.exportChooseDirectory')}
                icon={<Icon name="folder-open" size={20} color="#689DC2" />}
                onPress={() => void chooseDirectory()}
                disabled={busy}
            />
            <Item
                testID={`settings-external-sources-export-save-${safe}`}
                title={t('settingsExternalSources.exportSaveAction')}
                icon={<Icon name="download" size={20} color="#68A879" />}
                onPress={() => void runExport(directoryDraft.trim() || undefined)}
                disabled={busy}
            />
            {errorCode ? (
                <View testID={`settings-external-sources-export-error-${safe}`}>
                    <Text>{t(resolveErrorKey(errorCode))}</Text>
                </View>
            ) : null}
            {artifact ? (
                <View testID={`settings-external-sources-export-preview-panel-${safe}`} style={{ gap: 6 }}>
                    <Text testID={`settings-external-sources-export-file-name-${safe}`}>{artifact.fileName}</Text>
                    <Text selectable style={{ fontSize: 12 }}>{artifact.preview}</Text>
                    {saved ? (
                        <Text testID={`settings-external-sources-export-saved-${safe}`}>
                            {t('settingsExternalSources.exportSaved')}
                        </Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}
