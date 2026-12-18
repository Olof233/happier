import * as React from 'react';

import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import { discoverDesktopLocalPets } from '@/components/pets/source/desktopLocalPetDiscovery';
import { subscribeCodexPetRefresh } from '@/components/settings/pets/petSettingsCommandEvents';
import { isDesktopLocalMode } from '@/utils/platform/desktopLocalMode';

/**
 * Desktop-local startup owner for the local Codex pet library. It runs without opening the pets
 * settings page or requiring an account, so the bundled desktop overlay can render the user's
 * existing jinzhen pet immediately. Explicit refresh commands and settings detection share the
 * same single-flight discovery owner.
 */
export function DesktopLocalPetRuntime(): null {
    React.useEffect(() => {
        if (!isDesktopLocalMode() || isDesktopPetOverlayWindowContext()) return undefined;
        void discoverDesktopLocalPets();
        return subscribeCodexPetRefresh(() => {
            void discoverDesktopLocalPets();
        });
    }, []);

    return null;
}
