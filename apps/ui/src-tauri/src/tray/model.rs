//! The local tray menu as data (pure: std + serde only, no tauri types).
//!
//! Desktop builds are fully local: the tray never reads relay/service status, persisted relay
//! names, login-start settings or update availability. It renders only local actions — open,
//! settings, desktop pet show/hide and quit — from the labels pushed by the local web UI.

use serde::{Deserialize, Serialize};

use crate::menu::ids::{
    OPEN_SETTINGS_MENU_ID, QUIT_APP_MENU_ID, SHOW_MAIN_WINDOW_MENU_ID, TOGGLE_DESKTOP_PET_MENU_ID,
};

/// The tray's platform theme; macOS instead uses AppKit's template tint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayThemeSignal {
    /// Windows system/taskbar mode, independent of AppsUseLightTheme; None is unknown.
    WindowsSystemUsesLightTheme(Option<u32>),
    /// Freedesktop portal color-scheme: 1 dark, 2 light, anything else unknown.
    FreedesktopColorScheme(Option<u32>),
}

/// Unknown tray themes use the existing white silhouette.
pub fn tray_is_light(signal: TrayThemeSignal) -> bool {
    match signal {
        TrayThemeSignal::WindowsSystemUsesLightTheme(value) => {
            value.is_some_and(|value| value != 0)
        }
        TrayThemeSignal::FreedesktopColorScheme(value) => value == Some(2),
    }
}

/// Windows loses its window-owned theme events while the main window is absent. Sample on demand.
pub fn sample_tray_theme_on_pointer(
    platform: MenuPlatform,
    main_webview_exists: bool,
    sample: impl FnOnce() -> TrayThemeSignal,
) -> Option<TrayThemeSignal> {
    (platform == MenuPlatform::Windows && !main_webview_exists).then(sample)
}

#[cfg(test)]
mod theme_tests {
    use super::*;

    #[test]
    fn tray_only_windows_pointer_samples_current_theme_without_a_window_observer() {
        let system_theme = std::cell::Cell::new(Some(1));
        for (mode, expected_light) in [(Some(1), true), (Some(0), false), (None, false)] {
            system_theme.set(mode);
            let sampled = sample_tray_theme_on_pointer(MenuPlatform::Windows, false, || {
                TrayThemeSignal::WindowsSystemUsesLightTheme(system_theme.get())
            });
            assert_eq!(sampled.map(tray_is_light), Some(expected_light));
        }
    }

    #[test]
    fn pointer_keeps_window_and_non_windows_theme_observers() {
        for (platform, main_exists) in [
            (MenuPlatform::Windows, true),
            (MenuPlatform::MacOs, false),
            (MenuPlatform::Linux, false),
        ] {
            assert_eq!(
                sample_tray_theme_on_pointer(platform, main_exists, || {
                    panic!("the existing observer owns theme here")
                }),
                None
            );
        }
    }

    #[test]
    fn tray_icon_follows_the_tray_theme_and_unknown_means_a_dark_tray() {
        use TrayThemeSignal::*;
        assert!(tray_is_light(WindowsSystemUsesLightTheme(Some(1))));
        assert!(!tray_is_light(WindowsSystemUsesLightTheme(Some(0))));
        assert!(!tray_is_light(WindowsSystemUsesLightTheme(None)));
        assert!(tray_is_light(FreedesktopColorScheme(Some(2))));
        assert!(!tray_is_light(FreedesktopColorScheme(Some(1))));
        assert!(!tray_is_light(FreedesktopColorScheme(Some(0))));
        assert!(!tray_is_light(FreedesktopColorScheme(Some(7))));
        assert!(!tray_is_light(FreedesktopColorScheme(None)));
    }
}

/// The tray's own local strings, localized by the web UI. Every field falls back to English.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrayLabels {
    pub title: String,
    pub open: String,
    pub settings: String,
    pub quit: String,
    pub toggle_pet_show: String,
    pub toggle_pet_hide: String,
}

impl Default for TrayLabels {
    fn default() -> Self {
        Self {
            title: "Happier".into(),
            open: "Open Happier".into(),
            settings: "Settings…".into(),
            quit: "Quit Happier".into(),
            toggle_pet_show: "Show desktop pet".into(),
            toggle_pet_hide: "Hide desktop pet".into(),
        }
    }
}

impl TrayLabels {
    /// Replaces every blank label with its English default.
    pub fn with_fallbacks(mut self) -> Self {
        let english = Self::default();
        if self.title.trim().is_empty() { self.title = english.title; }
        if self.open.trim().is_empty() { self.open = english.open; }
        if self.settings.trim().is_empty() { self.settings = english.settings; }
        if self.quit.trim().is_empty() { self.quit = english.quit; }
        if self.toggle_pet_show.trim().is_empty() { self.toggle_pet_show = english.toggle_pet_show; }
        if self.toggle_pet_hide.trim().is_empty() { self.toggle_pet_hide = english.toggle_pet_hide; }
        self
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MenuPlatform {
    MacOs,
    Windows,
    Linux,
}

impl MenuPlatform {
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayMenuModel {
    pub labels: TrayLabels,
    /// Whether the local desktop pet is currently shown; `None` until the web UI reports it.
    pub pet_visible: Option<bool>,
    pub platform: MenuPlatform,
}

impl TrayMenuModel {
    pub fn new(platform: MenuPlatform) -> Self {
        Self {
            labels: TrayLabels::default(),
            pet_visible: None,
            platform,
        }
    }
}

/// A native menu item, described.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MenuEntry {
    Item {
        id: Option<String>,
        text: String,
        enabled: bool,
        accelerator: Option<&'static str>,
    },
    Check {
        id: String,
        text: String,
        checked: bool,
        enabled: bool,
    },
    Separator,
}

fn disabled(text: &str) -> MenuEntry {
    MenuEntry::Item {
        id: None,
        text: text.to_string(),
        enabled: false,
        accelerator: None,
    }
}

fn action(id: &str, text: &str, enabled: bool, accelerator: Option<&'static str>) -> MenuEntry {
    MenuEntry::Item {
        id: Some(id.to_string()),
        text: text.to_string(),
        enabled,
        accelerator,
    }
}

fn accelerator(platform: MenuPlatform, key: &'static str) -> Option<&'static str> {
    // Only macOS shows (and honours) key equivalents in a status-item menu.
    (platform == MenuPlatform::MacOs).then_some(key)
}

/// The whole local tray menu, top to bottom.
pub fn build_menu_entries(model: &TrayMenuModel) -> Vec<MenuEntry> {
    let labels = &model.labels;
    let pet_visible = model.pet_visible == Some(true);
    vec![
        disabled(&labels.title),
        MenuEntry::Separator,
        action(
            SHOW_MAIN_WINDOW_MENU_ID,
            &labels.open,
            true,
            accelerator(model.platform, "CmdOrCtrl+O"),
        ),
        action(
            OPEN_SETTINGS_MENU_ID,
            &labels.settings,
            true,
            accelerator(model.platform, "CmdOrCtrl+,"),
        ),
        MenuEntry::Check {
            id: TOGGLE_DESKTOP_PET_MENU_ID.to_string(),
            text: if pet_visible {
                labels.toggle_pet_hide.clone()
            } else {
                labels.toggle_pet_show.clone()
            },
            checked: pet_visible,
            enabled: true,
        },
        MenuEntry::Separator,
        action(
            QUIT_APP_MENU_ID,
            &labels.quit,
            true,
            accelerator(model.platform, "CmdOrCtrl+Q"),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(entries: &[MenuEntry]) -> Vec<String> {
        entries
            .iter()
            .filter_map(|entry| match entry {
                MenuEntry::Item { id: Some(id), .. } | MenuEntry::Check { id, .. } => Some(id.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_local_menu_only_contains_local_actions() {
        let entries = build_menu_entries(&TrayMenuModel::new(MenuPlatform::MacOs));
        assert_eq!(
            ids(&entries),
            vec![
                SHOW_MAIN_WINDOW_MENU_ID,
                OPEN_SETTINGS_MENU_ID,
                TOGGLE_DESKTOP_PET_MENU_ID,
                QUIT_APP_MENU_ID,
            ]
        );
        assert!(!entries.iter().any(|entry| match entry {
            MenuEntry::Item { text, .. } | MenuEntry::Check { text, .. } => {
                text.contains("background service")
                    || text.contains("Updates")
                    || text.contains("Start at login")
                    || text.contains("relay")
            }
            MenuEntry::Separator => false,
        }));
    }

    #[test]
    fn the_pet_item_reflects_local_visibility_and_has_key_equivalents_on_macos() {
        let mut model = TrayMenuModel::new(MenuPlatform::MacOs);
        model.labels = TrayLabels {
            toggle_pet_show: "Show pet".into(),
            toggle_pet_hide: "Hide pet".into(),
            ..TrayLabels::default()
        };
        let hidden = build_menu_entries(&model);
        assert!(matches!(
            hidden.iter().find(|entry| matches!(entry, MenuEntry::Check { id, .. } if id == TOGGLE_DESKTOP_PET_MENU_ID)),
            Some(MenuEntry::Check { text, checked: false, enabled: true, .. }) if text == "Show pet"
        ));
        model.pet_visible = Some(true);
        let shown = build_menu_entries(&model);
        assert!(matches!(
            shown.iter().find(|entry| matches!(entry, MenuEntry::Check { id, .. } if id == TOGGLE_DESKTOP_PET_MENU_ID)),
            Some(MenuEntry::Check { text, checked: true, enabled: true, .. }) if text == "Hide pet"
        ));
        assert!(shown.iter().any(|entry| matches!(
            entry,
            MenuEntry::Item { id: Some(id), accelerator: Some("CmdOrCtrl+Q"), .. } if id == QUIT_APP_MENU_ID
        )));
    }

    #[test]
    fn windows_and_linux_omit_macos_key_equivalents() {
        for platform in [MenuPlatform::Windows, MenuPlatform::Linux] {
            let entries = build_menu_entries(&TrayMenuModel::new(platform));
            assert!(!entries.iter().any(|entry| matches!(
                entry,
                MenuEntry::Item { accelerator: Some(_), .. }
            )));
        }
    }
}
