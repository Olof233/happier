//! Disposable, fully hidden launch mode for automated desktop checks.
//!
//! `SOURCEPET_DATA_ROOT` selects the temporary automation root. In this mode production
//! presentation intents (show/focus/topmost/lifecycle) are written to an append-only JSONL audit
//! instead of being applied to real OS windows; the only permitted real window state is hidden,
//! unfocused, and at the normal window level. The normal desktop client never reads this mode.

use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

pub(crate) const ROOT_ENV: &str = "SOURCEPET_DATA_ROOT";
pub(crate) const AUDIT_FILE_ENV: &str = "HAPPIER_TAURI_HIDDEN_AUDIT_FILE";
pub(crate) const ISOLATE_FRAME_ENV: &str = "HAPPIER_TAURI_HIDDEN_ISOLATE_FRAME";

static AUDIT_LOCK: Mutex<()> = Mutex::new(());
static DIALOG_PICK_LOCK: Mutex<()> = Mutex::new(());
pub(crate) const DIALOG_PICKS_FILENAME: &str = "hidden-dialog-picks.json";

pub(crate) fn is_enabled() -> bool {
    std::env::var_os(ROOT_ENV).is_some_and(|value| !value.is_empty())
}

/// JS-launched hidden acceptance runs share the real app defaults domain, so their resized
/// frames must not be restored from or autosaved into the user's normal desktop preferences.
/// Native Rust window-frame tests that intentionally exercise autosave do not set this opt-in.
pub(crate) fn isolates_window_frame() -> bool {
    is_enabled()
        && std::env::var_os(ISOLATE_FRAME_ENV)
            .is_some_and(|value| value == "1" || value == "true")
}

fn resolve_audit_file_path() -> Option<PathBuf> {
    if !is_enabled() {
        return None;
    }
    if let Some(path) = std::env::var_os(AUDIT_FILE_ENV) {
        if !path.is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    std::env::var_os(ROOT_ENV)
        .filter(|value| !value.is_empty())
        .map(|root| PathBuf::from(root).join("hidden-tauri-audit.jsonl"))
}

fn append_event(event: &str, action: &str, window: Option<&str>, detail: Option<Value>) {
    let Some(path) = resolve_audit_file_path() else {
        return;
    };
    let timestamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    let mut record = json!({
        "event": event,
        "action": action,
        "timestampMs": timestamp_ms,
    });
    if let Some(window) = window {
        record["window"] = json!(window);
    }
    if let Some(detail) = detail {
        record["detail"] = detail;
    }
    let Ok(line) = serde_json::to_string(&record) else {
        return;
    };
    let bytes = format!("{line}\n");
    let _guard = AUDIT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(bytes.as_bytes());
        let _ = file.flush();
    }
}

/// Record a production presentation request that hidden automation intentionally does not apply.
pub(crate) fn record_intent(action: &str, window: Option<&str>, detail: Option<Value>) {
    append_event("intent", action, window, detail);
}

/// Record a state that must never exist during automated checks.
pub(crate) fn record_violation(action: &str, window: Option<&str>, detail: Option<Value>) {
    append_event("violation", action, window, detail);
}

pub(crate) fn record_lifecycle(action: &str, detail: Option<Value>) {
    append_event("lifecycle", action, None, detail);
}

fn record_window_violations(
    label: &str,
    reason: &str,
    visible: bool,
    focused: bool,
    topmost: bool,
) {
    if visible {
        record_violation(
            "window.visible",
            Some(label),
            Some(json!({ "reason": reason })),
        );
    }
    if focused {
        record_violation(
            "window.focus",
            Some(label),
            Some(json!({ "reason": reason })),
        );
    }
    if topmost {
        record_violation(
            "window.topmost",
            Some(label),
            Some(json!({ "reason": reason })),
        );
    }
}

fn finish_window_inspection(
    label: &str,
    reason: &str,
    observation: Result<(bool, bool, bool), String>,
) -> Value {
    match observation {
        Ok((visible, focused, topmost)) => {
            record_window_violations(label, reason, visible, focused, topmost);
            json!({
                "label": label,
                "visible": visible,
                "focused": focused,
                "topmost": topmost,
                "inspected": true,
            })
        }
        Err(error) => {
            record_violation(
                "window.unobserved",
                Some(label),
                Some(json!({ "reason": reason, "error": error })),
            );
            json!({
                "label": label,
                "inspected": false,
            })
        }
    }
}

fn inspect_window<R: Runtime>(window: &WebviewWindow<R>, reason: &str) -> Value {
    let label = window.label();
    #[cfg(target_os = "macos")]
    let observation = {
        let on_main_thread = objc2_foundation::MainThreadMarker::new().is_some();
        if on_main_thread {
            match window.ns_window() {
                Ok(ptr) if !ptr.is_null() => {
                    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ptr.cast() };
                    Ok((
                        ns_window.isVisible(),
                        ns_window.isKeyWindow(),
                        ns_window.level() > objc2_app_kit::NSNormalWindowLevel,
                    ))
                }
                Ok(_) => Err("null native window handle".to_string()),
                Err(error) => Err(error.to_string()),
            }
        } else {
            match (
                window.is_visible(),
                window.is_focused(),
                window.is_always_on_top(),
            ) {
                (Ok(visible), Ok(focused), Ok(topmost)) => Ok((visible, focused, topmost)),
                (visible, focused, topmost) => Err(format!(
                    "window state query failed: visible={visible:?} focused={focused:?} topmost={topmost:?}"
                )),
            }
        }
    };
    #[cfg(not(target_os = "macos"))]
    let observation = match (
        window.is_visible(),
        window.is_focused(),
        window.is_always_on_top(),
    ) {
        (Ok(visible), Ok(focused), Ok(topmost)) => Ok((visible, focused, topmost)),
        (visible, focused, topmost) => Err(format!(
            "window state query failed: visible={visible:?} focused={focused:?} topmost={topmost:?}"
        )),
    };
    finish_window_inspection(label, reason, observation)
}

pub(crate) fn record_snapshot<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    if !is_enabled() {
        return;
    }
    let windows: Vec<Value> = app
        .webview_windows()
        .values()
        .map(|window| inspect_window(window, reason))
        .collect();
    append_event(
        "snapshot",
        reason,
        None,
        Some(json!({ "windows": windows })),
    );
}

pub(crate) fn record_window_state<R: Runtime>(window: &WebviewWindow<R>, reason: &str) {
    if !is_enabled() {
        return;
    }
    let state = inspect_window(window, reason);
    append_event("window", reason, Some(window.label()), Some(state));
}

pub(crate) fn guard_dialog(command: &str) -> bool {
    if !is_enabled() {
        return false;
    }
    record_intent("dialog.blocked", None, Some(json!({ "command": command })));
    true
}

fn hidden_dialog_picks_path() -> Option<PathBuf> {
    if !is_enabled() {
        return None;
    }
    std::env::var_os(ROOT_ENV)
        .filter(|value| !value.is_empty())
        .map(|root| PathBuf::from(root).join(DIALOG_PICKS_FILENAME))
}

/// Hidden automation substitutes an OS picker from a disposable queue file inside the isolated
/// root. Only absolute existing paths of the requested kind are returned; every call is audited.
fn take_hidden_dialog_pick(key: &str, command: &str, directory: bool) -> Option<String> {
    if !is_enabled() {
        return None;
    }
    let _guard = DIALOG_PICK_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let picks_path = hidden_dialog_picks_path()?;
    let raw = fs::read_to_string(&picks_path).ok()?;
    let mut value: Value = serde_json::from_str(&raw).ok()?;
    let candidates = value.get_mut(key)?.as_array_mut()?;
    let mut selected: Option<String> = None;
    while !candidates.is_empty() {
        let candidate = candidates.remove(0);
        let Some(text) = candidate
            .as_str()
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
        else {
            continue;
        };
        let candidate_path = PathBuf::from(text);
        let expected_kind = if directory {
            candidate_path.is_dir()
        } else {
            candidate_path.is_file()
        };
        if candidate_path.is_absolute() && expected_kind {
            selected = Some(text.to_string());
            break;
        }
    }
    if let Ok(serialized) = serde_json::to_string(&value) {
        let _ = fs::write(&picks_path, serialized);
    }
    if let Some(selected) = selected {
        record_intent(
            "dialog.substituted",
            None,
            Some(json!({ "command": command })),
        );
        return Some(selected);
    }
    None
}

/// Consume one absolute existing directory for the hidden folder picker.
pub(crate) fn take_hidden_directory_pick() -> Option<String> {
    take_hidden_dialog_pick("directories", "desktop_pick_directory", true)
}

/// Consume one absolute existing file for the hidden provider executable picker.
pub(crate) fn take_hidden_executable_pick() -> Option<String> {
    take_hidden_dialog_pick("files", "desktop_pick_executable", false)
}

pub(crate) fn guard_notification(command: &str) -> bool {
    if !is_enabled() {
        return false;
    }
    record_intent(
        "notification.blocked",
        None,
        Some(json!({ "command": command })),
    );
    true
}


/// Injected into the main webview only in hidden automation mode so automated checks can assert
/// that the localized desktop path makes no external network attempts. Reports only API kind,
/// URL origin, and pathname (never query strings, bodies, or credentials).
pub(crate) fn network_audit_initialization_script() -> &'static str {
    r#"
(() => {
  if (window.__HAPPIER_HIDDEN_NETWORK_AUDIT__) return;
  window.__HAPPIER_HIDDEN_NETWORK_AUDIT__ = true;
  const invoke = () => {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
        return window.__TAURI__.core.invoke.bind(window.__TAURI__.core);
      }
      if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
        return window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
      }
    } catch {}
    return null;
  };
  const report = (api, rawUrl) => {
    try {
      const parsed = new URL(String(rawUrl), window.location.href);
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
      const call = invoke();
      if (call) {
        void Promise.resolve(call('desktop_hidden_network_attempt', {
          api: String(api).slice(0, 64),
          origin: parsed.origin.slice(0, 256),
          path: parsed.pathname.slice(0, 512),
        })).catch(() => {});
      }
      // Hidden automation is a controlled offline environment: external protocol attempts are
      // recorded and refused before any socket/DNS work leaves the process.
      return true;
    } catch {
      return false;
    }
  };
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function auditedFetch(input, init) {
      let raw = '';
      try {
        raw = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input));
      } catch {}
      if (report('fetch', raw)) {
        return Promise.reject(new TypeError('Hidden automation blocked a network request'));
      }
      return originalFetch.call(this, input, init);
    };
  }
  const OriginalWebSocket = window.WebSocket;
  if (typeof OriginalWebSocket === 'function') {
    class AuditedWebSocket extends OriginalWebSocket {
      constructor(url, protocols) {
        if (report('websocket', url)) {
          throw new Error('Hidden automation blocked a WebSocket connection');
        }
        if (protocols === undefined) super(url);
        else super(url, protocols);
      }
    }
    window.WebSocket = AuditedWebSocket;
  }
  const OriginalEventSource = window.EventSource;
  if (typeof OriginalEventSource === 'function') {
    class AuditedEventSource extends OriginalEventSource {
      constructor(url, options) {
        if (report('eventsource', url)) {
          throw new Error('Hidden automation blocked an EventSource connection');
        }
        if (options === undefined) super(url);
        else super(url, options);
      }
    }
    window.EventSource = AuditedEventSource;
  }
  const xhrOpen = window.XMLHttpRequest && window.XMLHttpRequest.prototype && window.XMLHttpRequest.prototype.open;
  if (typeof xhrOpen === 'function') {
    window.XMLHttpRequest.prototype.open = function auditedOpen(method, url) {
      if (report('xhr', url)) {
        throw new Error('Hidden automation blocked an XMLHttpRequest');
      }
      return xhrOpen.apply(this, arguments);
    };
  }
  if (navigator && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon = function auditedSendBeacon(url, data) {
      if (report('beacon', url)) return false;
      return false;
    };
  }
})();
"#
}

/// Records one sanitized network attempt observed by the hidden automation init script.
pub(crate) fn record_network_attempt(api: &str, origin: &str, path: &str) -> bool {
    if !is_enabled() {
        return false;
    }
    record_intent(
        "network.attempt",
        None,
        Some(json!({
            "api": api.chars().take(64).collect::<String>(),
            "origin": origin.chars().take(256).collect::<String>(),
            "path": path.chars().take(512).collect::<String>(),
        })),
    );
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::MutexGuard;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn with_hidden_root<T>(run: impl FnOnce(&std::path::Path) -> T) -> T {
        let _guard: MutexGuard<'_, ()> = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().expect("temp root");
        let previous_root = std::env::var_os(ROOT_ENV);
        let previous_audit = std::env::var_os(AUDIT_FILE_ENV);
        std::env::set_var(ROOT_ENV, dir.path());
        std::env::set_var(AUDIT_FILE_ENV, dir.path().join("hidden-tauri-audit.jsonl"));
        let result = run(dir.path());
        match previous_root {
            Some(value) => std::env::set_var(ROOT_ENV, value),
            None => std::env::remove_var(ROOT_ENV),
        }
        match previous_audit {
            Some(value) => std::env::set_var(AUDIT_FILE_ENV, value),
            None => std::env::remove_var(AUDIT_FILE_ENV),
        }
        result
    }

    #[test]
    fn hidden_automation_is_selected_only_by_a_non_empty_data_root() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let previous = std::env::var_os(ROOT_ENV);
        std::env::remove_var(ROOT_ENV);
        assert!(!is_enabled());
        std::env::set_var(ROOT_ENV, "");
        assert!(!is_enabled());
        std::env::set_var(ROOT_ENV, "/synthetic/root");
        assert!(is_enabled());
        match previous {
            Some(value) => std::env::set_var(ROOT_ENV, value),
            None => std::env::remove_var(ROOT_ENV),
        }
    }

    #[test]
    fn window_inspection_requires_real_observation_and_records_unobserved_violations() {
        with_hidden_root(|root| {
            let observed = finish_window_inspection("main", "test", Ok((false, false, false)));
            assert_eq!(observed["inspected"], true);
            assert_eq!(observed["visible"], false);
            let unobserved = finish_window_inspection(
                "main",
                "test",
                Err("query failed".to_string()),
            );
            assert_eq!(unobserved["inspected"], false);
            assert_eq!(unobserved.get("visible"), None);
            let contents = fs::read_to_string(root.join("hidden-tauri-audit.jsonl")).unwrap();
            assert!(contents.contains("window.unobserved"));
            assert!(contents.contains("query failed"));
        });
    }

    #[test]
    fn hidden_dialog_substitute_consumes_only_absolute_directories_and_audits_it() {
        with_hidden_root(|root| {
            let synthetic = root.join("synthetic-pet");
            fs::create_dir_all(&synthetic).unwrap();
            let picks_path = root.join(DIALOG_PICKS_FILENAME);
            fs::write(
                &picks_path,
                serde_json::to_string(&json!({
                    "directories": ["relative/path", "/definitely/not/here", synthetic]
                }))
                .unwrap(),
            )
            .unwrap();
            assert!(guard_dialog("desktop_pick_directory"));
            assert_eq!(
                take_hidden_directory_pick().as_deref(),
                synthetic.to_str()
            );
            assert_eq!(take_hidden_directory_pick(), None);
            let contents = fs::read_to_string(root.join("hidden-tauri-audit.jsonl")).unwrap();
            assert!(contents.contains("dialog.blocked"));
            assert!(contents.contains("dialog.substituted"));
        });
    }

    #[test]
    fn hidden_executable_substitute_consumes_only_absolute_files_and_audits_it() {
        with_hidden_root(|root| {
            let synthetic = root.join("synthetic-claude");
            fs::write(&synthetic, "synthetic executable").unwrap();
            let picks_path = root.join(DIALOG_PICKS_FILENAME);
            fs::write(
                &picks_path,
                serde_json::to_string(&json!({
                    "files": ["relative/claude", "/definitely/not/here", synthetic]
                }))
                .unwrap(),
            )
            .unwrap();
            assert!(guard_dialog("desktop_pick_executable"));
            assert_eq!(
                take_hidden_executable_pick().as_deref(),
                synthetic.to_str()
            );
            assert_eq!(take_hidden_executable_pick(), None);
            let contents = fs::read_to_string(root.join("hidden-tauri-audit.jsonl")).unwrap();
            assert!(contents.contains("desktop_pick_executable"));
            assert!(contents.contains("dialog.substituted"));
        });
    }

    #[test]
    fn audit_records_intents_and_violations_without_sensitive_payloads() {
        with_hidden_root(|root| {
            record_intent("pet_overlay.show", Some("pet_overlay"), None);
            record_violation(
                "window.focus",
                Some("main"),
                Some(json!({"reason": "test"})),
            );
            let contents = fs::read_to_string(root.join("hidden-tauri-audit.jsonl")).unwrap();
            let lines: Vec<Value> = contents
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            assert_eq!(lines.len(), 2);
            assert_eq!(lines[0]["event"], "intent");
            assert_eq!(lines[0]["action"], "pet_overlay.show");
            assert_eq!(lines[1]["event"], "violation");
            assert_eq!(lines[1]["action"], "window.focus");
        });
    }
}
