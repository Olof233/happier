//! Local desktop quit.
//!
//! Closing the main window only hides it; the local workspace and its sidecar keep running.
//! Explicit Quit exits this process and releases only this program's own children in
//! `RunEvent::Exit` (the local sidecar). It never stops another service, never changes login
//! items and never asks the webview to manage background daemons.

use tauri::AppHandle;

#[derive(Default)]
pub struct DesktopShutdownState;

pub fn request_quit(app: &AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn desktop_finish_shutdown(app: AppHandle, _outcome: Option<String>) -> Result<(), String> {
    app.exit(0);
    Ok(())
}

/// Kept for the RunEvent hook: local exits proceed directly.
pub fn handle_exit_requested(_app: &AppHandle, _code: Option<i32>) -> bool {
    false
}
