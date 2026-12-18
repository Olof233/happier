//! Local desktop notification delivery and click routing.
//!
//! Production notifications are delivered through the platform's local notification API
//! (UserNotifications on macOS, WinRT toasts on Windows) so an OS click callback returns to this
//! running process without registering a URL scheme, protocol handler, file handler, shell or
//! third-party application. Only bounded, sanitized local routing metadata is retained in memory;
//! notification presentation text is generic and never contains prompts, message bodies, paths,
//! permissions, secrets or generated titles. Hidden automation replaces the OS boundary with the
//! same ledger and click handler so tests exercise production routing without touching OS APIs.

#[cfg(desktop)]
pub const DESKTOP_NOTIFICATION_CLICKED_EVENT: &str = "desktop-notification-clicked";

#[cfg(desktop)]
pub const NOTIFICATION_PRESENTATION_TITLE: &str = "Happier";

/// A notification route expires after one day; the ledger is also capped so it stays bounded even
/// if the OS never reports dismissal.
#[cfg(desktop)]
const NOTIFICATION_TARGET_TTL_MS: u64 = 24 * 60 * 60 * 1000;
#[cfg(desktop)]
const MAX_TRACKED_NOTIFICATIONS: usize = 64;

#[cfg(desktop)]
#[derive(Clone, Debug)]
struct SanitizedNotificationTarget {
    /// The exact minimal click data consumed by the existing local notification router.
    data: serde_json::Map<String, serde_json::Value>,
    /// Generic presentation body derived from the bounded notice kind.
    body: &'static str,
}

#[cfg(desktop)]
#[derive(Clone, Debug)]
struct NotificationEntry {
    target: SanitizedNotificationTarget,
    expires_at_ms: u64,
    sequence: u64,
}

#[cfg(desktop)]
#[derive(Default)]
struct NotificationRuntimeState {
    pending: Option<serde_json::Map<String, serde_json::Value>>,
    entries: std::collections::HashMap<String, NotificationEntry>,
    next_sequence: u64,
    hidden_last_id: Option<String>,
    hidden_last_target: Option<serde_json::Map<String, serde_json::Value>>,
}

#[cfg(desktop)]
impl NotificationRuntimeState {
    fn prune_expired(&mut self, now_ms: u64) {
        self.entries.retain(|_, entry| entry.expires_at_ms > now_ms);
    }

    fn store(&mut self, target: SanitizedNotificationTarget, now_ms: u64) -> String {
        self.prune_expired(now_ms);
        while self.entries.len() >= MAX_TRACKED_NOTIFICATIONS {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.sequence)
                .map(|(id, _)| id.clone());
            match oldest {
                Some(id) => {
                    self.entries.remove(&id);
                }
                None => break,
            }
        }
        let sequence = self.next_sequence.saturating_add(1);
        self.next_sequence = sequence;
        let id = format!("{}-{:x}", process_notification_token(), sequence);
        self.entries.insert(
            id.clone(),
            NotificationEntry {
                target,
                expires_at_ms: now_ms.saturating_add(NOTIFICATION_TARGET_TTL_MS),
                sequence,
            },
        );
        id
    }

    fn record_click(&mut self, id: &str, now_ms: u64) -> bool {
        self.prune_expired(now_ms);
        let Some(entry) = self.entries.remove(id) else {
            return false;
        };
        if entry.expires_at_ms <= now_ms {
            return false;
        }
        self.pending = Some(entry.target.data);
        true
    }

    fn forget(&mut self, id: &str) {
        self.entries.remove(id);
    }

    fn take_pending(&mut self) -> Option<serde_json::Map<String, serde_json::Value>> {
        self.pending.take()
    }
}

#[cfg(desktop)]
fn process_notification_token() -> &'static str {
    static TOKEN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    TOKEN.get_or_init(|| {
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or_default();
        format!("{:x}-{:x}", std::process::id(), millis)
    })
}

#[cfg(desktop)]
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

/// The data of the last clicked notification that the UI has not yet taken. The local desktop
/// shell preserves this slot for controlled click routing; it never stores notification bodies.
#[cfg(desktop)]
#[derive(Default)]
pub struct PendingNotificationData(std::sync::Mutex<NotificationRuntimeState>);

#[cfg(desktop)]
impl PendingNotificationData {
    fn record_hidden_target(
        &self,
        data: Option<serde_json::Map<String, serde_json::Value>>,
    ) -> Option<String> {
        let target = sanitize_click_data(data)?;
        let sanitized_data = target.data.clone();
        let mut state = self.0.lock().ok()?;
        let id = state.store(target, now_ms());
        state.hidden_last_id = Some(id.clone());
        state.hidden_last_target = Some(sanitized_data);
        Some(id)
    }
}

#[cfg(desktop)]
fn read_bounded_string(
    value: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    max_chars: usize,
) -> Option<String> {
    let raw = value.get(key)?.as_str()?.trim();
    if raw.is_empty() || raw.chars().count() > max_chars {
        return None;
    }
    Some(raw.to_string())
}

#[cfg(desktop)]
fn read_optional_bounded_string(
    value: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    max_chars: usize,
) -> Result<Option<String>, ()> {
    let Some(raw) = value.get(key) else {
        return Ok(None);
    };
    let Some(raw) = raw.as_str() else {
        return Err(());
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > max_chars {
        return Err(());
    }
    Ok(Some(trimmed.to_string()))
}

#[cfg(desktop)]
fn read_positive_safe_integer(
    value: &serde_json::Map<String, serde_json::Value>,
    key: &str,
) -> Option<u64> {
    let number = value.get(key)?.as_u64()?;
    if number == 0 || number > 9_007_199_254_740_991 {
        return None;
    }
    Some(number)
}

#[cfg(desktop)]
fn notification_body_for_kind(kind: &str) -> Option<&'static str> {
    match kind {
        "completed" => Some("Task completed"),
        "failed" => Some("Task failed"),
        "cancelled" => Some("Task cancelled"),
        "waiting" => Some("Waiting for your action"),
        "unconfirmed" => Some("Status needs confirmation"),
        _ => None,
    }
}

/// Accepts only a bounded local desktop external-source notice target. It drops everything else,
/// including arbitrary URLs, files, shell commands, account/server routing and any extra field.
#[cfg(desktop)]
fn sanitize_click_data(
    data: Option<serde_json::Map<String, serde_json::Value>>,
) -> Option<SanitizedNotificationTarget> {
    let outer = data?;
    let notice = outer.get("externalSourceNotice")?.as_object()?;
    if notice.get("desktopLocal").and_then(serde_json::Value::as_bool) != Some(true) {
        return None;
    }
    let key = read_bounded_string(notice, "key", 1024)?;
    let machine_id = read_bounded_string(notice, "machineId", 256)?;
    let server_id = read_bounded_string(notice, "serverId", 256)?;
    let source_id = read_bounded_string(notice, "sourceId", 256)?;
    let source_adapter = read_bounded_string(notice, "sourceAdapter", 128)?;
    let session_id = read_bounded_string(notice, "sessionId", 512)?;
    let session_key = read_bounded_string(notice, "sessionKey", 512)?;
    let run_id = read_bounded_string(notice, "runId", 512)?;
    let kind = read_bounded_string(notice, "kind", 32)?;
    let body = notification_body_for_kind(&kind)?;
    let sequence = read_positive_safe_integer(notice, "sequence")?;
    let local_chat_session_id = match read_optional_bounded_string(notice, "localChatSessionId", 256) {
        Ok(value) => value,
        Err(()) => return None,
    };
    let local_chat_run_sequence = match notice.get("localChatRunSequence") {
        Some(_) => Some(read_positive_safe_integer(notice, "localChatRunSequence")?),
        None => None,
    };
    if local_chat_run_sequence.is_some() && local_chat_session_id.is_none() {
        return None;
    }

    let mut sanitized_notice = serde_json::Map::new();
    sanitized_notice.insert("key".into(), serde_json::Value::String(key));
    sanitized_notice.insert(
        "machineId".into(),
        serde_json::Value::String(machine_id),
    );
    sanitized_notice.insert("serverId".into(), serde_json::Value::String(server_id));
    sanitized_notice.insert("sourceId".into(), serde_json::Value::String(source_id));
    sanitized_notice.insert(
        "sourceAdapter".into(),
        serde_json::Value::String(source_adapter),
    );
    sanitized_notice.insert("sessionId".into(), serde_json::Value::String(session_id));
    sanitized_notice.insert("sessionKey".into(), serde_json::Value::String(session_key));
    sanitized_notice.insert("runId".into(), serde_json::Value::String(run_id));
    sanitized_notice.insert("kind".into(), serde_json::Value::String(kind));
    sanitized_notice.insert("sequence".into(), serde_json::Value::Number(sequence.into()));
    sanitized_notice.insert("desktopLocal".into(), serde_json::Value::Bool(true));
    if let Some(local_chat_session_id) = local_chat_session_id {
        sanitized_notice.insert(
            "localChatSessionId".into(),
            serde_json::Value::String(local_chat_session_id),
        );
    }
    if let Some(local_chat_run_sequence) = local_chat_run_sequence {
        sanitized_notice.insert(
            "localChatRunSequence".into(),
            serde_json::Value::Number(local_chat_run_sequence.into()),
        );
    }
    let mut sanitized_outer = serde_json::Map::new();
    sanitized_outer.insert(
        "externalSourceNotice".into(),
        serde_json::Value::Object(sanitized_notice),
    );
    Some(SanitizedNotificationTarget {
        data: sanitized_outer,
        body,
    })
}

#[cfg(desktop)]
#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_int, CStr, CString};

    unsafe extern "C" {
        fn happier_macos_notifications_supported() -> c_int;
        fn happier_macos_notifications_init(
            callback: Option<extern "C" fn(*const c_char, c_int)>,
        );
        fn happier_macos_notifications_status() -> c_int;
        fn happier_macos_notifications_request_authorization() -> c_int;
        fn happier_macos_notifications_show(
            identifier: *const c_char,
            title: *const c_char,
            body: *const c_char,
        ) -> c_int;
    }

    pub fn supported() -> bool {
        unsafe { happier_macos_notifications_supported() == 1 }
    }

    pub fn init(callback: extern "C" fn(*const c_char, c_int)) {
        unsafe { happier_macos_notifications_init(Some(callback)) }
    }

    /// 2 granted, 1 denied, 0 undetermined, -1 unsupported/timed out.
    pub fn authorization_status() -> i32 {
        unsafe { happier_macos_notifications_status() }
    }

    pub fn request_authorization() -> bool {
        unsafe { happier_macos_notifications_request_authorization() == 0 }
    }

    pub fn show(identifier: &str, title: &str, body: &str) -> Result<(), String> {
        let identifier = CString::new(identifier).map_err(|error| error.to_string())?;
        let title = CString::new(title).map_err(|error| error.to_string())?;
        let body = CString::new(body).map_err(|error| error.to_string())?;
        let result = unsafe {
            happier_macos_notifications_show(
                identifier.as_ptr(),
                title.as_ptr(),
                body.as_ptr(),
            )
        };
        if result == 0 {
            Ok(())
        } else {
            Err("macOS local notification request was rejected".to_string())
        }
    }

    pub fn identifier_from_raw(identifier: *const c_char) -> Option<String> {
        if identifier.is_null() {
            return None;
        }
        let value = unsafe { CStr::from_ptr(identifier) };
        let value = value.to_str().ok()?.trim();
        if value.is_empty() || value.chars().count() > 128 {
            return None;
        }
        Some(value.to_string())
    }
}

#[cfg(desktop)]
#[cfg(target_os = "macos")]
static MACOS_APP_HANDLE: std::sync::Mutex<Option<tauri::AppHandle>> =
    std::sync::Mutex::new(None);

#[cfg(desktop)]
#[cfg(target_os = "macos")]
extern "C" fn macos_notification_callback(identifier: *const std::ffi::c_char, kind: i32) {
    let Some(identifier) = macos::identifier_from_raw(identifier) else {
        return;
    };
    let app = MACOS_APP_HANDLE
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    if let Some(app) = app {
        schedule_platform_notification_event(&app, identifier, kind);
    }
}

/// Installs the macOS local notification click delegate. It never requests authorization, never
/// shows a notification and never touches OS notification state during setup.
#[cfg(desktop)]
pub fn register(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut guard) = MACOS_APP_HANDLE.lock() {
            *guard = Some(app.clone());
        }
        if macos::supported() {
            macos::init(macos_notification_callback);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(desktop)]
enum PlatformDeliveryOutcome {
    Scheduled,
    /// The platform is supported but delivery is deliberately skipped (for example, the user has
    /// not authorized notifications yet). No OS prompt is triggered from a background event.
    Skipped,
    /// No native clickable channel on this platform; the caller may use the local plugin fallback.
    Unsupported,
}

#[cfg(desktop)]
fn show_platform_notification(
    app: &tauri::AppHandle,
    identifier: &str,
    title: &str,
    body: &str,
) -> Result<PlatformDeliveryOutcome, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if !macos::supported() {
            return Ok(PlatformDeliveryOutcome::Unsupported);
        }
        let status = macos::authorization_status();
        if status != 2 {
            // Never prompt or register a notification without explicit user authorization.
            return Ok(PlatformDeliveryOutcome::Skipped);
        }
        macos::show(identifier, title, body)?;
        Ok(PlatformDeliveryOutcome::Scheduled)
    }

    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        use tauri_winrt_notification::{Duration, Sound, Toast};

        let executable = std::env::current_exe().ok();
        let executable_dir = executable
            .as_ref()
            .and_then(|path| path.parent())
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let is_dev_binary = executable_dir.ends_with("/target/debug")
            || executable_dir.ends_with("/target/release");
        let app_id = if is_dev_binary {
            Toast::POWERSHELL_APP_ID.to_string()
        } else {
            app.config().identifier.clone()
        };
        let callback_app = app.clone();
        let callback_id = identifier.to_string();
        let toast = Toast::new(&app_id)
            .title(title)
            .text1(body)
            .duration(Duration::Short)
            .sound(Some(Sound::Default))
            .on_activated(move |_action| {
                schedule_platform_notification_event(
                    &callback_app,
                    callback_id.clone(),
                    0,
                );
                Ok(())
            });
        toast.show().map_err(|error| error.to_string())?;
        Ok(PlatformDeliveryOutcome::Scheduled)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, identifier, title, body);
        Ok(PlatformDeliveryOutcome::Unsupported)
    }
}

#[cfg(desktop)]
fn schedule_platform_notification_event(app: &tauri::AppHandle, identifier: String, kind: i32) {
    use tauri::Manager;
    let app_for_main_thread = app.clone();
    let result = app.run_on_main_thread(move || match kind {
        0 => {
            let _ = handle_platform_notification_click_now(&app_for_main_thread, &identifier);
        }
        1 | 2 => {
            if let Some(state) = app_for_main_thread.try_state::<PendingNotificationData>() {
                if let Ok(mut guard) = state.0.lock() {
                    guard.forget(&identifier);
                }
            }
        }
        _ => {}
    });
    if let Err(error) = result {
        log::warn!("failed to schedule local notification callback: {error}");
    }
}

/// The single production click handler shared by OS callbacks and the hidden delivery boundary.
/// Valid, unexpired clicks fill the pending slot, restore/reveal the real main window and wake the
/// existing UI router. Expired, dismissed or unknown identifiers never overwrite a pending route
/// and never clear any read/unread state; the main window is still restored safely.
#[cfg(desktop)]
fn handle_platform_notification_click_now(app: &tauri::AppHandle, identifier: &str) -> bool {
    use tauri::{Emitter, Manager};

    let matched = app
        .try_state::<PendingNotificationData>()
        .map(|state| {
            state
                .0
                .lock()
                .map(|mut guard| guard.record_click(identifier, now_ms()))
                .unwrap_or(false)
        })
        .unwrap_or(false);
    let _ = crate::window_chrome::show_main_window(app);
    if matched {
        let _ = app.emit(DESKTOP_NOTIFICATION_CLICKED_EVENT, ());
    }
    matched
}

#[cfg(desktop)]
#[tauri::command]
pub fn desktop_take_pending_notification_data(
    state: tauri::State<'_, PendingNotificationData>,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    state.0.lock().ok().and_then(|mut pending| pending.take_pending())
}

/// Reports whether this process is running in isolated hidden automation mode.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_hidden_automation_state() -> bool {
    crate::hidden_automation::is_enabled()
}

/// Records the UI's blocked local-notification delivery without touching OS permission or UI.
/// Only bounded, sanitized click-routing data (never title/body) is retained by the hidden
/// last-notification stand-in.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_hidden_block_notification(
    data: Option<serde_json::Map<String, serde_json::Value>>,
    state: tauri::State<'_, PendingNotificationData>,
) -> bool {
    let blocked = crate::hidden_automation::guard_notification("sendTauriLocalNotification");
    if blocked {
        if let Some(data) = data {
            let _ = state.record_hidden_target(Some(data));
        }
    }
    blocked
}

/// Hidden automation only: returns the last blocked notification's sanitized click-routing data.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_hidden_last_notification(
    state: tauri::State<'_, PendingNotificationData>,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    if !crate::hidden_automation::is_enabled() {
        return None;
    }
    state
        .0
        .lock()
        .ok()
        .and_then(|guard| guard.hidden_last_target.clone())
}

/// Hidden automation only: simulates an OS click on the last substituted notification by calling
/// the exact production callback handler (ledger lookup, pending slot, main-window restore and
/// router wake) rather than manually emitting a final UI event.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_hidden_click_last_notification(
    app: tauri::AppHandle,
    state: tauri::State<'_, PendingNotificationData>,
) -> bool {
    if !crate::hidden_automation::is_enabled() {
        return false;
    }
    let identifier = state.0.lock().ok().and_then(|guard| guard.hidden_last_id.clone());
    let Some(identifier) = identifier else {
        return false;
    };
    handle_platform_notification_click_now(&app, &identifier)
}

/// Records a network API attempt made by the hidden automated webview.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_hidden_network_attempt(api: String, origin: String, path: String) -> bool {
    crate::hidden_automation::record_network_attempt(&api, &origin, &path)
}

/// Returns the current local desktop notification authorization as `granted`, `denied`,
/// `undetermined` or `unsupported`. It never prompts.
#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_notification_permission_state() -> Result<String, String> {
    if crate::hidden_automation::is_enabled() {
        return Ok("denied".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        return tauri::async_runtime::spawn_blocking(|| {
            if !macos::supported() {
                return "unsupported".to_string();
            }
            match macos::authorization_status() {
                2 => "granted".to_string(),
                1 => "denied".to_string(),
                0 => "undetermined".to_string(),
                _ => "unsupported".to_string(),
            }
        })
        .await
        .map_err(|error| error.to_string());
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok("granted".to_string())
    }
}

/// Requests notification permission only from an explicit user action.
#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_request_notification_permission() -> Result<String, String> {
    if crate::hidden_automation::is_enabled() {
        crate::hidden_automation::guard_notification("desktop_request_notification_permission");
        return Ok("denied".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        return tauri::async_runtime::spawn_blocking(|| {
            if !macos::supported() {
                return "unsupported".to_string();
            }
            if macos::request_authorization() {
                "granted".to_string()
            } else {
                "denied".to_string()
            }
        })
        .await
        .map_err(|error| error.to_string());
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok("granted".to_string())
    }
}

/// Shows a local clickable notification when the user has enabled and authorized local desktop
/// notifications. Hidden automation consumes delivery with an audited intent and never touches
/// OS permission or UI. Returns `true` when the request was handled; `false` asks the UI to use
/// the generic local fallback on platforms without a native clickable channel.
#[cfg(desktop)]
#[tauri::command]
pub fn desktop_show_clickable_notification(
    app: tauri::AppHandle,
    _title: String,
    _body: String,
    data: Option<serde_json::Map<String, serde_json::Value>>,
) -> Result<bool, String> {
    use tauri::Manager;

    if crate::hidden_automation::guard_notification("desktop_show_clickable_notification") {
        if let Some(state) = app.try_state::<PendingNotificationData>() {
            let _ = state.record_hidden_target(data);
        }
        return Ok(true);
    }
    let Some(target) = sanitize_click_data(data) else {
        // No bounded local target: never pass unconstrained content to an OS notification.
        return Ok(false);
    };
    let state = app
        .try_state::<PendingNotificationData>()
        .ok_or_else(|| "local notification state unavailable".to_string())?;
    let body = target.body;
    let identifier = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "local notification state unavailable".to_string())?;
        guard.store(target, now_ms())
    };
    match show_platform_notification(&app, &identifier, NOTIFICATION_PRESENTATION_TITLE, body) {
        Ok(PlatformDeliveryOutcome::Scheduled) => Ok(true),
        Ok(PlatformDeliveryOutcome::Skipped) => {
            if let Ok(mut guard) = state.0.lock() {
                guard.forget(&identifier);
            }
            Ok(true)
        }
        Ok(PlatformDeliveryOutcome::Unsupported) => {
            if let Ok(mut guard) = state.0.lock() {
                guard.forget(&identifier);
            }
            Ok(false)
        }
        Err(error) => {
            if let Ok(mut guard) = state.0.lock() {
                guard.forget(&identifier);
            }
            Err(error)
        }
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    fn local_notice_data() -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_value(serde_json::json!({
            "sessionId": "top-level-session-not-allowed",
            "serverUrl": "https://old-account.example.test",
            "externalSourceNotice": {
                "key": "[\"codex\",\"codex-thread-1\",\"turn-1\",\"completed\"]",
                "machineId": "desktop-local",
                "serverId": "desktop-local",
                "sourceId": "codex",
                "sourceAdapter": "codex",
                "sessionId": "codex-thread-1",
                "sessionKey": "lchat_1",
                "runId": "turn-1",
                "kind": "completed",
                "sequence": 3,
                "desktopLocal": true,
                "localChatSessionId": "lchat_1",
                "localChatRunSequence": 2,
                "title": "Prompt generated title must be dropped",
                "sourceName": "Source title must be dropped",
                "path": "/private/workspace",
                "prompt": "secret prompt"
            }
        }))
        .expect("valid JSON object")
    }

    #[test]
    fn sanitization_keeps_only_bounded_local_routing_metadata() {
        let target = sanitize_click_data(Some(local_notice_data())).expect("valid local target");
        let value = serde_json::Value::Object(target.data.clone());
        assert_eq!(target.body, "Task completed");
        assert_eq!(value["externalSourceNotice"]["localChatSessionId"], "lchat_1");
        assert_eq!(value["externalSourceNotice"]["localChatRunSequence"], 2);
        assert_eq!(value["externalSourceNotice"]["desktopLocal"], true);
        assert!(value.get("sessionId").is_none());
        assert!(value.get("serverUrl").is_none());
        let serialized = value.to_string();
        for forbidden in [
            "top-level-session-not-allowed",
            "old-account.example.test",
            "Prompt generated title",
            "Source title",
            "/private/workspace",
            "secret prompt",
        ] {
            assert!(!serialized.contains(forbidden), "{forbidden}");
        }
    }

    #[test]
    fn sanitization_rejects_remote_account_and_unbounded_targets() {
        let mut remote = local_notice_data();
        remote["externalSourceNotice"]["desktopLocal"] = serde_json::Value::Bool(false);
        assert!(sanitize_click_data(Some(remote)).is_none());

        let mut too_long = local_notice_data();
        let huge = "x".repeat(1025);
        too_long["externalSourceNotice"]["key"] = serde_json::Value::String(huge);
        assert!(sanitize_click_data(Some(too_long)).is_none());

        let mut bad_kind = local_notice_data();
        bad_kind["externalSourceNotice"]["kind"] = serde_json::Value::String("unknown".into());
        assert!(sanitize_click_data(Some(bad_kind)).is_none());

        let generic = serde_json::from_value(serde_json::json!({
            "sessionId": "session-1",
            "serverUrl": "https://home.example.test"
        }))
        .unwrap();
        assert!(sanitize_click_data(Some(generic)).is_none());
    }

    #[test]
    fn pending_notification_data_is_taken_once_without_storing_presentation() {
        let pending = PendingNotificationData::default();
        {
            let mut state = pending.0.lock().unwrap();
            let target = sanitize_click_data(Some(local_notice_data())).unwrap();
            state.pending = Some(target.data);
        }
        assert!(pending.0.lock().unwrap().take_pending().is_some());
        assert!(pending.0.lock().unwrap().take_pending().is_none());
    }

    #[test]
    fn ledger_clicks_once_and_expired_or_dismissed_clicks_never_overwrite_pending() {
        let mut state = NotificationRuntimeState::default();
        let target = sanitize_click_data(Some(local_notice_data())).unwrap();
        let first = state.store(target.clone(), 1_000);
        let second = state.store(target, 1_000);
        assert!(state.record_click(&first, 1_000));
        assert!(!state.record_click(&first, 1_000));
        assert!(state.pending.is_some());
        let pending_before = state.pending.clone();

        // Expired identifier must not replace the pending click or clear any other route.
        state.entries.insert(
            "expired".into(),
            NotificationEntry {
                target: sanitize_click_data(Some(local_notice_data())).unwrap(),
                expires_at_ms: 500,
                sequence: 99,
            },
        );
        assert!(!state.record_click("expired", 1_000));
        assert_eq!(state.pending, pending_before);

        // Dismissing another notification must not replace a pending click either.
        state.forget(&second);
        assert!(!state.record_click(&second, 1_000));
        assert_eq!(state.pending, pending_before);
    }

    #[test]
    fn ledger_is_bounded_and_drops_oldest_entries() {
        let mut state = NotificationRuntimeState::default();
        let target = sanitize_click_data(Some(local_notice_data())).unwrap();
        let mut ids = Vec::new();
        for _ in 0..(MAX_TRACKED_NOTIFICATIONS + 5) {
            ids.push(state.store(target.clone(), 10_000));
        }
        assert_eq!(state.entries.len(), MAX_TRACKED_NOTIFICATIONS);
        for old in ids.iter().take(5) {
            assert!(!state.entries.contains_key(old));
        }
        assert!(state.entries.contains_key(ids.last().unwrap()));
        let expired_id = state.store(target.clone(), 20_000);
        assert!(state.record_click(&expired_id, 20_000 + NOTIFICATION_TARGET_TTL_MS - 1));
        let expired_id = state.store(target, 20_000);
        assert!(!state.record_click(&expired_id, 20_000 + NOTIFICATION_TARGET_TTL_MS));
        assert!(state.entries.is_empty());
    }

    #[test]
    fn ledger_click_records_metadata_once_and_ignores_second_click() {
        let mut state = NotificationRuntimeState::default();
        let target = sanitize_click_data(Some(local_notice_data())).unwrap();
        assert_eq!(target.body, "Task completed");
        let id = state.store(target, 1_000);
        assert!(state.record_click(&id, 2_000));
        let pending = state.take_pending().expect("click should fill pending slot");
        assert_eq!(pending["externalSourceNotice"]["localChatSessionId"], "lchat_1");
        assert_eq!(pending["externalSourceNotice"]["localChatRunSequence"], 2);
        assert!(!state.record_click(&id, 2_000));
        assert!(state.take_pending().is_none());
    }
}
