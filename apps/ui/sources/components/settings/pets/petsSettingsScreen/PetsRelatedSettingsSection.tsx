import * as React from 'react';
import { router } from 'expo-router';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { isTauriDesktop } from '@/utils/platform/tauri';

export function PetsRelatedSettingsSection(): React.ReactElement | null {
    if (!isTauriDesktop()) {
        return null;
    }
    return (
        <ItemGroup title={t('settingsPets.relatedSettingsTitle')}>
            <Item
                testID="settings-pets-related-sources"
                title={t('settingsPets.relatedSourcesTitle')}
                subtitle={t('settingsPets.relatedSourcesSubtitle')}
                icon={<Icon name="bell" size={24} color="#689DC2" />}
                onPress={() => router.push('/settings/external-sources?section=sources' as never)}
            />
            <Item
                testID="settings-pets-related-reminders"
                title={t('settingsPets.relatedRemindersTitle')}
                subtitle={t('settingsPets.relatedRemindersSubtitle')}
                icon={<Icon name="bell" size={24} color="#D28B66" />}
                onPress={() => router.push('/settings/external-sources?section=notifications' as never)}
            />
            <Item
                testID="settings-pets-related-backups"
                title={t('settingsPets.relatedBackupsTitle')}
                subtitle={t('settingsPets.relatedBackupsSubtitle')}
                icon={<Icon name="archive" size={24} color="#9A84BC" />}
                onPress={() => router.push('/settings/external-sources?section=backups' as never)}
            />
            <Item
                testID="settings-pets-related-diagnostics"
                title={t('diagnosis.title')}
                subtitle={t('settingsPets.relatedDiagnosticsSubtitle')}
                icon={<Icon name="shield" size={24} color="#68A879" />}
                onPress={() => router.push('/settings/external-sources?section=diagnostics' as never)}
            />
            <Item
                testID="settings-pets-related-legacy-migration"
                title={t('settingsPets.relatedLegacyMigrationTitle')}
                subtitle={t('settingsPets.relatedLegacyMigrationSubtitle')}
                icon={<Icon name="arrow-clockwise" size={24} color="#689DC2" />}
                onPress={() => router.push('/settings/external-sources?section=legacy-migration' as never)}
            />
        </ItemGroup>
    );
}
