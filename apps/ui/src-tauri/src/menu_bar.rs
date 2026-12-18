//! Local desktop menu/tray actions.
//!
//! There is no menu-bar-only login start, no native daemon status reader and no background-service
//! handoff any more: every desktop window stays the local workspace, close only hides it, and Quit
//! exits the process after cleaning up only this program's own children.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};

pub use crate::menu::OPEN_SETTINGS_REQUESTED_EVENT;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainWindowDestination {
    Settings,
}

impl MainWindowDestination {
    pub fn pending_payload(&self) -> String {
        match self {
            Self::Settings => "settings".to_string(),
        }
    }

    pub fn event_payload(&self) -> serde_json::Value {
        serde_json::Value::Null
    }
}

#[derive(Default)]
pub struct MenuBarState {
    pending_destination: Mutex<Option<MainWindowDestination>>,
}

impl MenuBarState {
    fn take_pending(&self) -> Option<String> {
        self.pending_destination
            .lock()
            .ok()
            .and_then(|mut pending| pending.take())
            .map(|destination| destination.pending_payload())
    }
}

/// `--menu-bar` was the legacy login-item argument. The local desktop honors it only as a
/// "start quietly in the background" hint: it never probes services, never changes login items
/// and must not steal focus by showing the main window at login.
pub const LEGACY_MENU_BAR_ARG: &str = "--menu-bar";

pub(crate) fn launched_in_background_mode_from<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .skip(1)
        .any(|arg| arg.as_ref() == LEGACY_MENU_BAR_ARG)
}

pub(crate) fn launched_in_background_mode() -> bool {
    launched_in_background_mode_from(std::env::args())
}

pub(crate) fn second_launch_opens_main_window<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    !launched_in_background_mode_from(args)
}

/// A second normal launch while Happier runs opens the local main window. A duplicate legacy
/// login-item `--menu-bar` launch stays quiet and does not steal focus.
pub fn on_second_launch(app: &AppHandle, args: Vec<String>) {
    if !second_launch_opens_main_window(args) {
        return;
    }
    crate::window_chrome::present_main_window_for_lifecycle_event(
        app,
        crate::window_chrome::DesktopMainWindowLifecycleEvent::SecondLaunch,
    );
}

pub fn take_pending_destination(app: &AppHandle) -> Option<String> {
    app.try_state::<MenuBarState>()
        .and_then(|state| state.take_pending())
}

/// Reveals the main window at the requested local screen (Settings). If the window does not exist
/// yet, the fresh web UI asks for the same destination with its first tray push.
pub fn open_main_window_at(app: &AppHandle, destination: MainWindowDestination) {
    if let Some(window) = app.get_webview_window("main") {
        let event = match destination {
            MainWindowDestination::Settings => OPEN_SETTINGS_REQUESTED_EVENT,
        };
        if let Err(error) = window.emit(event, destination.event_payload()) {
            log::warn!("failed to ask the main window to open {destination:?}: {error}");
        }
    } else if let Some(state) = app.try_state::<MenuBarState>() {
        if let Ok(mut pending) = state.pending_destination.lock() {
            *pending = Some(destination);
        }
    }
    crate::window_chrome::request_show_main_window(app);
}

/// Local tray menu action: ask the local web UI to toggle the desktop pet visibility setting.
pub fn toggle_desktop_pet(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.emit(crate::menu::TOGGLE_DESKTOP_PET_REQUESTED_EVENT, ()) {
            log::warn!("failed to ask the main window to toggle the desktop pet: {error}");
        }
    }
}

/// Quit the local desktop process. Closing a window only hides it; Quit exits and releases only
/// this process's own local sidecar/children (handled in `RunEvent::Exit`).
pub fn quit(app: &AppHandle) {
    crate::shutdown::request_quit(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_menu_bar_launch_stays_quiet_without_blocking_normal_launches() {
        assert!(launched_in_background_mode_from([
            "/Applications/Happier.app/Contents/MacOS/Happier",
            "--menu-bar",
        ]));
        assert!(!launched_in_background_mode_from([
            "/Applications/Happier.app/Contents/MacOS/Happier",
            "happier://pair?token=ignored",
        ]));
        assert!(!launched_in_background_mode_from(
            ["/Applications/Happier.app/Contents/MacOS/Happier"]
        ));
        assert!(!second_launch_opens_main_window([
            "/Applications/Happier.app/Contents/MacOS/Happier",
            "--menu-bar",
        ]));
        assert!(second_launch_opens_main_window([
            "/Applications/Happier.app/Contents/MacOS/Happier",
        ]));
    }
}
