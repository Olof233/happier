//! Local desktop menus and the single router for every menu command.
//!
//! The local tray and macOS app menu share these ids; muda delivers every event to one global
//! channel. Only local actions are owned here: show/open, settings, pet visibility and quit.

#[cfg(desktop)]
use tauri::{menu::MenuEvent, AppHandle};

#[cfg(target_os = "macos")]
use tauri::{
    menu::{
        AboutMetadata, Menu, MenuItemBuilder, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
        WINDOW_SUBMENU_ID,
    },
    Runtime,
};

#[cfg(desktop)]
pub mod ids;

#[cfg(target_os = "macos")]
use ids::QUIT_APP_MENU_ID;
#[cfg(desktop)]
use ids::{resolve_desktop_menu_action, DesktopMenuAction};

/// Tells the main webview to navigate to Settings.
#[cfg(desktop)]
pub const OPEN_SETTINGS_REQUESTED_EVENT: &str = "desktop_open_settings_requested";
/// Tells the main webview to toggle the local desktop pet visibility setting.
#[cfg(desktop)]
pub const TOGGLE_DESKTOP_PET_REQUESTED_EVENT: &str = "desktop_toggle_desktop_pet_requested";

#[cfg(desktop)]
pub fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    let Some(action) = resolve_desktop_menu_action(event.id().0.as_str()) else {
        return;
    };
    match action {
        DesktopMenuAction::ShowMainWindow => {
            crate::window_chrome::request_show_main_window(app);
        }
        DesktopMenuAction::OpenSettings => {
            crate::menu_bar::open_main_window_at(app, crate::menu_bar::MainWindowDestination::Settings)
        }
        DesktopMenuAction::ToggleDesktopPet => crate::menu_bar::toggle_desktop_pet(app),
        DesktopMenuAction::QuitApp => crate::menu_bar::quit(app),
    }
}

/// tauri's default menu, with its predefined Quit replaced by one that reaches the handoff.
///
/// The Window and Help submenus keep tauri's own ids because tauri registers those two with NSApp
/// by id (`setWindowsMenu` / `setHelpMenu`); a different id silently loses the macOS window list
/// and the Help search field.
#[cfg(target_os = "macos")]
pub fn build_app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let package_info = app.package_info();
    let config = app.config();
    let about_metadata = AboutMetadata {
        name: Some(package_info.name.clone()),
        version: Some(package_info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let quit_item = MenuItemBuilder::with_id(QUIT_APP_MENU_ID, "Quit Happier")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_menu = Submenu::with_items(
        app,
        package_info.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about_metadata))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[&PredefinedMenuItem::close_window(app, None)?],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[&PredefinedMenuItem::fullscreen(app, None)?],
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    let help_menu = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[])?;

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ],
    )
}
