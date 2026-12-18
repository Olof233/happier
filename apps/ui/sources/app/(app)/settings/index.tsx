import { SettingsView } from "@/components/settings/SettingsView";
import { DesktopLocalSettingsScreen } from '@/desktop/local/DesktopLocalSettingsScreen';
import { isDesktopLocalMode } from '@/utils/platform/desktopLocalMode';

export default function SettingsRoute() {
    return isDesktopLocalMode() ? <DesktopLocalSettingsScreen /> : <SettingsView />;
}
