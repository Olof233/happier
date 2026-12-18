//! The local tray: the Happier mark in the menu bar / notification area and its local menu.
//!
//! Desktop builds are fully local. The tray renders only open, settings, desktop pet show/hide
//! and quit; it never reads relay/service status, cached relay names, login-start settings or
//! update availability. Old `tray-state.json` files are neither read nor deleted.

#[cfg(desktop)]
pub(crate) mod model;

#[cfg(desktop)]
use std::sync::Mutex;

#[cfg(desktop)]
use serde::Deserialize;
#[cfg(desktop)]
use tauri::{
    image::Image,
    menu::{
        CheckMenuItemBuilder, IconMenuItemBuilder, IsMenuItem, Menu, MenuItemBuilder, MenuItemKind,
        PredefinedMenuItem, Submenu,
    },
    tray::TrayIconBuilder,
    App, AppHandle, Manager,
};

#[cfg(desktop)]
use model::{
    build_menu_entries, MenuEntry, MenuPlatform, TrayLabels, TrayMenuModel,
};

#[cfg(desktop)]
const TRAY_ICON_ID: &str = "main";
#[cfg(target_os = "macos")]
const TRAY_ICON: Image<'static> = tauri::include_image!("./icons/tray/tray-template.png");
#[cfg(all(desktop, not(target_os = "macos")))]
const TRAY_ICON_FOR_LIGHT_TRAY: Image<'static> = tauri::include_image!("./icons/tray/tray.png");
#[cfg(all(desktop, not(target_os = "macos")))]
const TRAY_ICON_FOR_DARK_TRAY: Image<'static> = tauri::include_image!("./icons/tray/tray-dark.png");
#[cfg(desktop)]
const TRAY_TOOLTIP: &str = "Happier";

#[cfg(desktop)]
fn is_desktop_tray_enabled_for_build() -> bool {
    true
}

/// The one local tray model.
#[cfg(desktop)]
pub struct TrayState(Mutex<TrayMenuModel>);

#[cfg(desktop)]
impl TrayState {
    fn load() -> Self {
        Self(Mutex::new(TrayMenuModel::new(MenuPlatform::current())))
    }
}

/// Updates the one model and re-renders the menu.
#[cfg(desktop)]
pub(crate) fn update_model(app: &AppHandle, change: impl FnOnce(&mut TrayMenuModel)) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    let model = {
        let Ok(mut inner) = state.0.lock() else {
            return;
        };
        change(&mut inner);
        inner.clone()
    };
    if let Err(error) = rebuild_menu(app, &model) {
        log::warn!("failed to rebuild the tray menu: {error}");
    }
}

#[cfg(desktop)]
pub fn register(app: &mut App) -> tauri::Result<()> {
    if !is_desktop_tray_enabled_for_build() {
        return Ok(());
    }

    let state = TrayState::load();
    let initial_model = state
        .0
        .lock()
        .map(|inner| inner.clone())
        .unwrap_or_else(|_| TrayMenuModel::new(MenuPlatform::current()));
    app.manage(state);

    #[cfg(target_os = "macos")]
    let icon = TRAY_ICON;
    #[cfg(target_os = "windows")]
    let icon = tray_icon_for(windows_tray_theme());
    // The portal answers asynchronously; until it does the theme is unknown.
    #[cfg(target_os = "linux")]
    let icon = tray_icon_for(TrayThemeSignal::FreedesktopColorScheme(None));

    TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(icon)
        .icon_as_template(true)
        .tooltip(TRAY_TOOLTIP)
        .menu(&build_native_menu(app.handle(), &initial_model)?)
        .show_menu_on_left_click(true)
        .on_tray_icon_event(|tray, event| {
            #[cfg(target_os = "windows")]
            {
                let pointer = matches!(event, tauri::tray::TrayIconEvent::Enter { .. })
                    || matches!(
                        event,
                        tauri::tray::TrayIconEvent::Click {
                            button_state: tauri::tray::MouseButtonState::Down,
                            ..
                        }
                    );
                if pointer {
                    let app = tray.app_handle();
                    let main_exists = app.get_webview_window("main").is_some();
                    refresh_tray_theme_on_pointer(app, main_exists);
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = (tray, event);
            }
        })
        .build(app)?;

    #[cfg(target_os = "linux")]
    follow_tray_theme(app);

    Ok(())
}

#[cfg(all(desktop, not(target_os = "macos")))]
use model::{tray_is_light, TrayThemeSignal};

#[cfg(all(desktop, not(target_os = "macos")))]
fn tray_icon_for(signal: TrayThemeSignal) -> Image<'static> {
    if tray_is_light(signal) {
        TRAY_ICON_FOR_LIGHT_TRAY
    } else {
        TRAY_ICON_FOR_DARK_TRAY
    }
}

#[cfg(all(desktop, not(target_os = "macos")))]
fn set_tray_icon_for(app: &AppHandle, signal: TrayThemeSignal) {
    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return;
    };
    if let Err(error) = tray.set_icon(Some(tray_icon_for(signal))) {
        log::warn!("failed to switch the tray icon to the tray theme: {error}");
    }
}

#[cfg(target_os = "windows")]
fn windows_tray_theme() -> TrayThemeSignal {
    let value = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|key| key.get_u32("SystemUsesLightTheme"))
        .inspect_err(|error| log::info!("tray theme unknown, using the dark-tray icon: {error}"))
        .ok();
    TrayThemeSignal::WindowsSystemUsesLightTheme(value)
}

#[cfg(target_os = "windows")]
pub(crate) fn refresh_tray_theme_on_pointer(app: &AppHandle, main_webview_exists: bool) {
    if let Some(signal) = model::sample_tray_theme_on_pointer(
        MenuPlatform::current(),
        main_webview_exists,
        windows_tray_theme,
    ) {
        set_tray_icon_for(app, signal);
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn follow_tray_theme_from_window(app: &AppHandle, window: &tauri::WebviewWindow) {
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::ThemeChanged(_)) {
            set_tray_icon_for(&handle, windows_tray_theme());
        }
    });
}

#[cfg(target_os = "linux")]
fn follow_tray_theme(app: &mut App) {
    use gtk::{gio, glib, glib::ToVariant};

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    const APPEARANCE: &str = "org.freedesktop.appearance";
    const COLOR_SCHEME: &str = "color-scheme";

    fn color_scheme(mut value: glib::Variant) -> Option<u32> {
        while value.type_() == glib::VariantTy::VARIANT {
            value = value.as_variant()?;
        }
        value.get::<u32>()
    }

    let handle = app.handle().clone();
    gio::bus_get(gio::BusType::Session, gio::Cancellable::NONE, move |bus| {
        let bus = match bus {
            Ok(bus) => bus,
            Err(error) => {
                log::info!("tray theme unknown (no session bus): {error}");
                return;
            }
        };

        let on_change = handle.clone();
        let kept_bus = bus.clone();
        bus.signal_subscribe(
            Some(PORTAL),
            Some(SETTINGS),
            Some("SettingChanged"),
            Some(PORTAL_PATH),
            Some(APPEARANCE),
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, _, parameters| {
                let _keep_alive = &kept_bus;
                if let Some((_, key, value)) = parameters.get::<(String, String, glib::Variant)>() {
                    if key == COLOR_SCHEME {
                        let signal = TrayThemeSignal::FreedesktopColorScheme(color_scheme(value));
                        set_tray_icon_for(&on_change, signal);
                    }
                }
            },
        );

        bus.call(
            Some(PORTAL),
            PORTAL_PATH,
            SETTINGS,
            "Read",
            Some(&(APPEARANCE, COLOR_SCHEME).to_variant()),
            glib::VariantTy::new("(v)").ok(),
            gio::DBusCallFlags::NONE,
            -1,
            gio::Cancellable::NONE,
            move |reply| {
                let value = match reply {
                    Ok(reply) => color_scheme(reply.child_value(0)),
                    Err(error) => {
                        log::info!("tray theme unknown (no settings portal): {error}");
                        None
                    }
                };
                set_tray_icon_for(&handle, TrayThemeSignal::FreedesktopColorScheme(value));
            },
        );
    });
}

/// The local web UI's tray push. Legacy service/relay/update/login fields are ignored and never
/// persisted or displayed.
#[cfg(desktop)]
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopTrayStatePayload {
    #[serde(default)]
    pub labels: Option<TrayLabels>,
    #[serde(default)]
    pub pet_visible: Option<bool>,
}

#[cfg(desktop)]
#[tauri::command]
pub fn desktop_set_tray_state(
    app: AppHandle,
    state: DesktopTrayStatePayload,
) -> Result<Option<String>, String> {
    if !is_desktop_tray_enabled_for_build() {
        return Ok(None);
    }
    apply_web_state(&app, state);
    Ok(crate::menu_bar::take_pending_destination(&app))
}

#[cfg(desktop)]
fn apply_web_state(app: &AppHandle, payload: DesktopTrayStatePayload) {
    let labels = payload.labels.map(TrayLabels::with_fallbacks);
    update_model(app, |model| {
        if let Some(labels) = labels {
            model.labels = labels;
        }
        if let Some(pet_visible) = payload.pet_visible {
            model.pet_visible = Some(pet_visible);
        }
    });
}

#[cfg(desktop)]
fn rebuild_menu(app: &AppHandle, model: &TrayMenuModel) -> tauri::Result<()> {
    let tray = app
        .tray_by_id(TRAY_ICON_ID)
        .ok_or_else(|| tauri::Error::AssetNotFound("tray icon".into()))?;
    tray.set_menu(Some(build_native_menu(app, model)?))?;
    Ok(())
}

#[cfg(desktop)]
fn build_native_menu(app: &AppHandle, model: &TrayMenuModel) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for entry in build_menu_entries(model) {
        let item = match entry {
            MenuEntry::Separator => {
                MenuItemKind::Predefined(PredefinedMenuItem::separator(app)?)
            }
            MenuEntry::Check { id, text, checked, enabled } => MenuItemKind::Check(
                CheckMenuItemBuilder::with_id(id, text)
                    .checked(checked)
                    .enabled(enabled)
                    .build(app)?,
            ),
            MenuEntry::Item { id, text, enabled, accelerator } => match id {
                Some(id) => {
                    let mut builder = MenuItemBuilder::with_id(id, text).enabled(enabled);
                    if let Some(accelerator) = accelerator {
                        builder = builder.accelerator(accelerator);
                    }
                    MenuItemKind::MenuItem(builder.build(app)?)
                }
                None => {
                    let mut builder = MenuItemBuilder::new(text).enabled(enabled);
                    if let Some(accelerator) = accelerator {
                        builder = builder.accelerator(accelerator);
                    }
                    MenuItemKind::MenuItem(builder.build(app)?)
                }
            },
        };
        menu.append(&item)?;
    }
    Ok(menu)
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn local_tray_payload_ignores_legacy_service_relay_and_update_fields() {
        let pushed: DesktopTrayStatePayload = serde_json::from_str(
            r#"{
                "label": "Connected · Online",
                "detail": "2/2",
                "labels": { "quit": "Happier beenden", "togglePetShow": "Pet zeigen" },
                "services": { "status": "listed", "complete": true, "rows": [{"relayUrl":"https://old.example.com","name":"Old relay","state":"connected","appManaged":true}] },
                "serviceAutostart": "at-login",
                "updatesLabel": "Update available",
                "taskParams": {"target":{"kind":"local"}},
                "petVisible": true
            }"#,
        )
        .expect("payload parses while legacy fields are ignored");
        let labels = pushed.labels.unwrap().with_fallbacks();
        assert_eq!(labels.quit, "Happier beenden");
        assert_eq!(labels.toggle_pet_show, "Pet zeigen");
        assert_eq!(labels.open, "Open Happier");
        assert_eq!(pushed.pet_visible, Some(true));
    }

    #[test]
    fn local_tray_labels_fall_back_per_field_and_nothing_is_persisted() {
        let state = TrayState::load();
        let model = state.0.lock().unwrap().clone();
        assert_eq!(model.labels.open, "Open Happier");
        assert_eq!(model.pet_visible, None);
        let source = include_str!("tray.rs");
        assert!(!source.contains(concat!("PERSISTED_", "TRAY_STATE_FILE")));
        assert!(!source.contains(concat!("std::fs::", "read(")));
        assert!(!source.contains(concat!("daemon.", "service")));
        assert!(!source.contains(concat!("auto", "start")));
    }
}
