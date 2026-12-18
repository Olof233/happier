import * as React from 'react';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { DesktopWindowChromeSetting } from '@/components/settings/desktop/DesktopWindowChromeSetting';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';

export function DesktopLocalSettingsScreen(): React.ReactElement {
    const { theme } = useUnistyles();
    const router = useRouter();

    const push = React.useCallback((route: string) => {
        router.push(route as never);
    }, [router]);

    return (
        <ItemList style={{ paddingTop: 0 }} testID="desktop-local-settings-screen">
            <ItemGroup title={t('settings.general')}>
                <Item
                    testID="desktop-local-settings-appearance"
                    title={t('settings.appearance')}
                    subtitle={t('settings.appearanceSubtitle')}
                    icon={<Icon name="palette" size={29} color={theme.colors.accent.indigo} />}
                    onPress={() => push('/settings/appearance')}
                />
                <Item
                    testID="desktop-local-settings-language"
                    title={t('settingsLanguage.currentLanguage')}
                    subtitle={t('settingsLanguage.description')}
                    icon={<Icon name="translate" size={29} color={theme.colors.accent.blue} />}
                    onPress={() => push('/settings/language')}
                />
                <DesktopWindowChromeSetting />
            </ItemGroup>

            <ItemGroup title={t('desktopLocalWorkspace.localFeaturesSection')}>
                <Item
                    testID="desktop-local-settings-pets"
                    title={t('settings.pets')}
                    subtitle={t('settings.petsSubtitle')}
                    icon={<Icon name="paw-print" size={29} color={theme.colors.accent.green} />}
                    onPress={() => push('/settings/pets')}
                />
                <Item
                    testID="desktop-local-settings-sources"
                    title={t('settingsPets.relatedSourcesTitle')}
                    subtitle={t('settingsPets.relatedSourcesSubtitle')}
                    icon={<Icon name="share" size={29} color="#689DC2" />}
                    onPress={() => push('/settings/external-sources?section=sources')}
                />
                <Item
                    testID="desktop-local-settings-reminders"
                    title={t('settings.notifications')}
                    subtitle={t('settingsNotifications.local.footer')}
                    icon={<Icon name="bell" size={29} color={theme.colors.accent.blue} />}
                    onPress={() => push('/settings/notifications')}
                />
                <Item
                    testID="desktop-local-settings-backups"
                    title={t('settingsPets.relatedBackupsTitle')}
                    subtitle={t('settingsPets.relatedBackupsSubtitle')}
                    icon={<Icon name="archive" size={29} color="#9A84BC" />}
                    onPress={() => push('/settings/external-sources?section=backups')}
                />
                <Item
                    testID="desktop-local-settings-diagnostics"
                    title={t('diagnosis.title')}
                    subtitle={t('settingsPets.relatedDiagnosticsSubtitle')}
                    icon={<Icon name="shield" size={29} color="#68A879" />}
                    onPress={() => push('/settings/external-sources?section=diagnostics')}
                />
                <Item
                    testID="desktop-local-settings-migration"
                    title={t('settingsPets.relatedLegacyMigrationTitle')}
                    subtitle={t('settingsPets.relatedLegacyMigrationSubtitle')}
                    icon={<Icon name="arrow-clockwise" size={29} color="#689DC2" />}
                    onPress={() => push('/settings/external-sources?section=legacy-migration')}
                />
            </ItemGroup>
        </ItemList>
    );
}
