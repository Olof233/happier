import * as React from 'react';

import { ThemeSelectionDropdown, type ThemeSelectionOption } from '@/components/settings/appearance/themeProfiles/ThemeSelectionDropdown';
import { useApplyThemeSelection } from '@/components/settings/appearance/useApplyThemeSelection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useLocalSettingMutable, useThemeProfilesMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';
import {
    DEFAULT_THEME_PROFILES_LOCAL_STATE,
    setActiveThemeProfileForMode,
} from '@/theme/profiles/themeProfilePersistence';

export function PetsThemeSettingsSection(): React.ReactElement {
    const [themePreference, setThemePreference] = useLocalSettingMutable('themePreference');
    const [themeProfiles, setThemeProfiles] = useThemeProfilesMutable();
    const reduceMotion = useReducedMotionPreference();
    const [open, setOpen] = React.useState(false);
    const safeThemeProfiles = themeProfiles ?? DEFAULT_THEME_PROFILES_LOCAL_STATE;
    const applyThemeSelection = useApplyThemeSelection({
        themePreference,
        setThemePreference,
        setThemeProfiles,
        reduceMotion,
    });

    const selectCurrentTheme = React.useCallback((option: ThemeSelectionOption) => {
        if (option.kind === 'adaptive') {
            applyThemeSelection('adaptive', safeThemeProfiles);
            return;
        }
        applyThemeSelection(
            option.preferredMode,
            setActiveThemeProfileForMode(
                safeThemeProfiles,
                option.preferredMode,
                option.kind === 'base' ? null : option.id,
            ),
        );
    }, [applyThemeSelection, safeThemeProfiles]);

    return (
        <ItemGroup
            title={t('settingsAppearance.theme')}
            footer={t('settingsAppearance.themeDescription')}
        >
            <ThemeSelectionDropdown
                open={open}
                onOpenChange={setOpen}
                variant="current"
                themePreference={themePreference}
                themeProfiles={safeThemeProfiles}
                onSelectTheme={selectCurrentTheme}
            />
        </ItemGroup>
    );
}
