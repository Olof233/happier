//! Every local desktop menu id and the one id → action decision (pure: no tauri types).

/// Reveals the main window (recreating it if it was released).
pub const SHOW_MAIN_WINDOW_MENU_ID: &str = "show-main-window";
/// Reveals the main window at Settings.
pub const OPEN_SETTINGS_MENU_ID: &str = "open-settings";
/// Toggles the local desktop pet show/hide state from the tray menu.
pub const TOGGLE_DESKTOP_PET_MENU_ID: &str = "toggle-desktop-pet";
/// Quits the app through `app.exit`.
pub const QUIT_APP_MENU_ID: &str = "quit-app";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesktopMenuAction {
    ShowMainWindow,
    OpenSettings,
    ToggleDesktopPet,
    QuitApp,
}

/// `None` for every item this app does not own: predefined items act natively.
pub fn resolve_desktop_menu_action(menu_item_id: &str) -> Option<DesktopMenuAction> {
    match menu_item_id {
        SHOW_MAIN_WINDOW_MENU_ID => Some(DesktopMenuAction::ShowMainWindow),
        OPEN_SETTINGS_MENU_ID => Some(DesktopMenuAction::OpenSettings),
        TOGGLE_DESKTOP_PET_MENU_ID => Some(DesktopMenuAction::ToggleDesktopPet),
        QUIT_APP_MENU_ID => Some(DesktopMenuAction::QuitApp),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_menu_actions_route_only_local_targets() {
        assert_eq!(
            resolve_desktop_menu_action(SHOW_MAIN_WINDOW_MENU_ID),
            Some(DesktopMenuAction::ShowMainWindow)
        );
        assert_eq!(
            resolve_desktop_menu_action(OPEN_SETTINGS_MENU_ID),
            Some(DesktopMenuAction::OpenSettings)
        );
        assert_eq!(
            resolve_desktop_menu_action(TOGGLE_DESKTOP_PET_MENU_ID),
            Some(DesktopMenuAction::ToggleDesktopPet)
        );
        assert_eq!(
            resolve_desktop_menu_action(QUIT_APP_MENU_ID),
            Some(DesktopMenuAction::QuitApp)
        );
    }

    #[test]
    fn legacy_service_update_and_login_menu_ids_are_not_owned() {
        for legacy in [
            "stop-services-and-quit",
            "open-updates",
            "toggle-start-at-login",
            "service:restart:https://relay.example.com",
            "Paste",
            "",
        ] {
            assert_eq!(resolve_desktop_menu_action(legacy), None, "{legacy}");
        }
    }
}
