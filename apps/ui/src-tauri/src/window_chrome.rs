#[cfg(desktop)]
use serde::Serialize;

#[cfg(desktop)]
#[path = "window_chrome_preferences.rs"]
mod preferences;

#[cfg(desktop)]
struct DesktopWindowChromeState(std::sync::Mutex<preferences::WindowChromePreferences>);

#[cfg(desktop)]
use tauri::{App, Emitter, Manager, Runtime, TitleBarStyle, WebviewWindow, Window, WindowEvent};

#[cfg(target_os = "macos")]
#[path = "macos_window_frame.rs"]
mod macos_window_frame;

#[cfg(all(desktop, not(target_os = "macos")))]
#[path = "window_frame.rs"]
mod window_frame;

#[cfg(desktop)]
const MAIN_WINDOW_LABEL: &str = "main";

/// Which local desktop window owns a top-level navigation request.
#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LocalDesktopWindowRole {
    Main,
    PetOverlay,
}

/// Native top-level navigation guard for every local desktop webview.
///
/// Subresources (asset/data/blob/ipc) are deliberately NOT admitted as top-level documents: only
/// the exact bundled app entry for each window (and `about:blank` for trusted initial creation)
/// is accepted. In debug builds only, the local dev server entry on port 8081 is also accepted.
/// Remote URLs, deep-link callbacks, account relay origins and arbitrary `tauri://` hosts are
/// refused by the shell itself rather than relying on UI visibility or a dev proxy.
#[cfg(desktop)]
pub(crate) fn allow_local_desktop_navigation(
    role: LocalDesktopWindowRole,
    url: &url::Url,
) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }

    let local_app_entry = match url.scheme() {
        "tauri" => {
            url.host_str() == Some("localhost") && url.port().is_none()
        }
        "http" => match url.host_str() {
            // Windows WebView2 serves Tauri app assets from http://tauri.localhost.
            Some("tauri.localhost") => url.port().is_none(),
            // Debug-only local frontend dev server.
            Some("localhost") | Some("127.0.0.1") if cfg!(debug_assertions) => {
                url.port() == Some(8081)
            }
            _ => false,
        },
        "https" => {
            url.host_str() == Some("tauri.localhost") && url.port().is_none()
        }
        _ => false,
    };
    if !local_app_entry {
        return false;
    }

    match role {
        LocalDesktopWindowRole::Main => {
            (url.path().is_empty() || url.path() == "/" || url.path() == "/index.html")
                && url.query().is_none()
                && url.fragment().is_none()
        }
        LocalDesktopWindowRole::PetOverlay => {
            if url.path() != "/desktop/pet-overlay" {
                return false;
            }
            let mut query = url.query_pairs();
            matches!(
                (query.next(), query.next()),
                (Some((key, value)), None) if key == "desktopPetOverlayWindow" && value == "1"
            )
        }
    }
}

/// Local desktop windows never create popup/new webviews (`window.open`). External links are
/// intentionally inert on the local desktop, so every new-window request is denied natively.
#[cfg(desktop)]
pub(crate) fn allow_local_desktop_new_window(_url: &url::Url) -> bool {
    false
}

#[cfg(desktop)]
const DESKTOP_WINDOW_STATE_EVENT: &str = "desktopWindow://state";

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DesktopWindowChromeStrategy {
    None,
    NativeMacosTrafficLights,
    NativeWindowsFrame,
    CustomControls,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DesktopWindowPlatform {
    MacOs,
    Windows,
    Linux,
    Unknown,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DesktopWindowChromeRuntimePolicy {
    strategy: DesktopWindowChromeStrategy,
    use_window_decorations: bool,
    title_bar_style: Option<TitleBarStyle>,
    hide_native_title: bool,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowChromePolicyPayload {
    pub strategy: DesktopWindowChromeStrategy,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_set_native_title_bar: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub native_title_bar_persistence_error: bool,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowStatePayload {
    pub is_maximized: bool,
    /// Native main-window visibility/focus/minimize facts used to gate read acknowledgements.
    pub is_visible: bool,
    pub is_focused: bool,
    pub is_minimized: bool,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug)]
pub(crate) struct NativeWindowPresentation {
    pub minimized: bool,
    pub maximized: bool,
    pub fullscreen: bool,
}

/// Reads the native presentation state before deciding whether geometry is a normal frame.
#[cfg(desktop)]
pub(crate) fn read_native_window_presentation<R: Runtime>(
    window: &Window<R>,
) -> Result<NativeWindowPresentation, String> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;

        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let retained = window.clone();
        window
            .run_on_main_thread(move || {
                let presentation = retained
                    .gtk_window()
                    .map_err(|error| error.to_string())
                    .map(|window| {
                        // New geometry can arrive before GTK and Tao refresh their cached flags.
                        // Read GDK's current state so a maximized rect cannot become normal.
                        let state = window
                            .window()
                            .map(|window| window.state())
                            .unwrap_or_else(gtk::gdk::WindowState::empty);
                        NativeWindowPresentation {
                            minimized: state.contains(gtk::gdk::WindowState::ICONIFIED),
                            maximized: state.contains(gtk::gdk::WindowState::MAXIMIZED),
                            fullscreen: state.contains(gtk::gdk::WindowState::FULLSCREEN),
                        }
                    });
                let _ = send.send(presentation);
            })
            .map_err(|error| error.to_string())?;
        receive.recv().map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(NativeWindowPresentation {
            minimized: window.is_minimized().map_err(|error| error.to_string())?,
            maximized: window.is_maximized().map_err(|error| error.to_string())?,
            fullscreen: window.is_fullscreen().map_err(|error| error.to_string())?,
        })
    }
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DesktopWindowCloseStrategy {
    Hide,
    Close,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DesktopMainWindowLifecycleEvent {
    AppReady,
    MacOsReopen {
        has_visible_windows: bool,
    },
    /// Happier was launched again while it runs (single instance).
    SecondLaunch,
}

#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DesktopMainWindowPresentationIntent {
    /// Show the main window, creating it when menu-bar mode released it.
    Show,
    /// Show the main window only if it exists: a login start in menu-bar mode has none, and app
    /// start must not create one for it (R16 b).
    ShowExisting,
}

#[cfg(desktop)]
fn resolve_current_desktop_window_platform() -> DesktopWindowPlatform {
    if cfg!(target_os = "macos") {
        return DesktopWindowPlatform::MacOs;
    }
    if cfg!(target_os = "windows") {
        return DesktopWindowPlatform::Windows;
    }
    if cfg!(target_os = "linux") {
        return DesktopWindowPlatform::Linux;
    }
    DesktopWindowPlatform::Unknown
}

#[cfg(desktop)]
fn resolve_desktop_window_chrome_runtime_policy(
    window_label: &str,
    platform: DesktopWindowPlatform,
    use_native_title_bar: bool,
) -> DesktopWindowChromeRuntimePolicy {
    if window_label != MAIN_WINDOW_LABEL {
        return DesktopWindowChromeRuntimePolicy {
            strategy: DesktopWindowChromeStrategy::None,
            use_window_decorations: true,
            title_bar_style: None,
            hide_native_title: false,
        };
    }

    match platform {
        DesktopWindowPlatform::Windows if use_native_title_bar => {
            DesktopWindowChromeRuntimePolicy {
                strategy: DesktopWindowChromeStrategy::NativeWindowsFrame,
                use_window_decorations: true,
                title_bar_style: None,
                hide_native_title: false,
            }
        }
        DesktopWindowPlatform::MacOs => DesktopWindowChromeRuntimePolicy {
            strategy: DesktopWindowChromeStrategy::NativeMacosTrafficLights,
            use_window_decorations: true,
            title_bar_style: Some(TitleBarStyle::Overlay),
            hide_native_title: true,
        },
        DesktopWindowPlatform::Windows
        | DesktopWindowPlatform::Linux
        | DesktopWindowPlatform::Unknown => DesktopWindowChromeRuntimePolicy {
            strategy: DesktopWindowChromeStrategy::CustomControls,
            use_window_decorations: false,
            title_bar_style: None,
            hide_native_title: false,
        },
    }
}

#[cfg(desktop)]
fn desktop_window_chrome_policy_supports_controls(
    policy: DesktopWindowChromeRuntimePolicy,
) -> bool {
    policy.strategy != DesktopWindowChromeStrategy::None
}

#[cfg(desktop)]
fn desktop_window_chrome_policy_tracks_maximized_state(
    policy: DesktopWindowChromeRuntimePolicy,
) -> bool {
    policy.strategy == DesktopWindowChromeStrategy::CustomControls
}

#[cfg(desktop)]
fn resolve_desktop_window_close_strategy(window_label: &str) -> DesktopWindowCloseStrategy {
    if window_label == MAIN_WINDOW_LABEL {
        return DesktopWindowCloseStrategy::Hide;
    }

    DesktopWindowCloseStrategy::Close
}

#[cfg(desktop)]
pub(crate) fn resolve_desktop_main_window_presentation_intent(
    event: DesktopMainWindowLifecycleEvent,
) -> DesktopMainWindowPresentationIntent {
    match event {
        DesktopMainWindowLifecycleEvent::AppReady => {
            DesktopMainWindowPresentationIntent::ShowExisting
        }
        DesktopMainWindowLifecycleEvent::MacOsReopen { .. }
        | DesktopMainWindowLifecycleEvent::SecondLaunch => {
            DesktopMainWindowPresentationIntent::Show
        }
    }
}

#[cfg(desktop)]
fn build_desktop_window_chrome_policy_payload(
    policy: DesktopWindowChromeRuntimePolicy,
) -> DesktopWindowChromePolicyPayload {
    DesktopWindowChromePolicyPayload {
        strategy: policy.strategy,
        can_set_native_title_bar: false,
        native_title_bar_persistence_error: false,
    }
}

#[cfg(desktop)]
fn resolve_window_chrome_policy<R: Runtime>(
    app: &tauri::AppHandle<R>,
    label: &str,
) -> DesktopWindowChromeRuntimePolicy {
    let state = app.state::<DesktopWindowChromeState>();
    let preferences = state
        .0
        .lock()
        .expect("window chrome preference lock poisoned");
    resolve_desktop_window_chrome_runtime_policy(
        label,
        resolve_current_desktop_window_platform(),
        preferences.use_native_title_bar,
    )
}

#[cfg(desktop)]
fn window_chrome_policy_payload(
    label: &str,
    preferences: &preferences::WindowChromePreferences,
) -> DesktopWindowChromePolicyPayload {
    let platform = resolve_current_desktop_window_platform();
    let mut payload =
        build_desktop_window_chrome_policy_payload(resolve_desktop_window_chrome_runtime_policy(
            label,
            platform,
            preferences.use_native_title_bar,
        ));
    payload.can_set_native_title_bar =
        label == MAIN_WINDOW_LABEL && platform == DesktopWindowPlatform::Windows;
    payload.native_title_bar_persistence_error =
        payload.can_set_native_title_bar && preferences.persistence_error;
    payload
}

#[cfg(desktop)]
fn build_desktop_window_state_payload(
    is_maximized: bool,
    is_visible: bool,
    is_focused: bool,
    is_minimized: bool,
) -> DesktopWindowStatePayload {
    DesktopWindowStatePayload {
        is_maximized,
        is_visible,
        is_focused,
        is_minimized,
    }
}

#[cfg(desktop)]
fn resolve_desktop_window_state_payload_for_policy(
    policy: DesktopWindowChromeRuntimePolicy,
    is_maximized: bool,
    is_visible: bool,
    is_focused: bool,
    is_minimized: bool,
) -> DesktopWindowStatePayload {
    if !desktop_window_chrome_policy_supports_controls(policy) {
        return build_desktop_window_state_payload(false, is_visible, is_focused, is_minimized);
    }

    build_desktop_window_state_payload(
        desktop_window_chrome_policy_tracks_maximized_state(policy) && is_maximized,
        is_visible,
        is_focused,
        is_minimized,
    )
}

#[cfg(desktop)]
fn resolve_desktop_window_state_payload_for_window<R: Runtime>(
    window: &Window<R>,
) -> Result<DesktopWindowStatePayload, String> {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    let presentation = read_native_window_presentation(window)?;
    let is_visible = window.is_visible().map_err(|error| error.to_string())?;
    let is_focused = window.is_focused().map_err(|error| error.to_string())?;
    Ok(resolve_desktop_window_state_payload_for_policy(
        policy,
        if desktop_window_chrome_policy_tracks_maximized_state(policy) {
            presentation.maximized
        } else {
            false
        },
        is_visible,
        is_focused,
        presentation.minimized,
    ))
}

#[cfg(desktop)]
fn apply_desktop_window_chrome_runtime_policy<R: Runtime>(
    window: &WebviewWindow<R>,
    policy: DesktopWindowChromeRuntimePolicy,
) -> Result<(), String> {
    if policy.hide_native_title {
        window.set_title("").map_err(|error| error.to_string())?;
    }

    window
        .set_decorations(policy.use_window_decorations)
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "macos")]
    if let Some(style) = policy.title_bar_style {
        window
            .set_title_bar_style(style)
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

#[cfg(desktop)]
fn emit_desktop_window_state<R: Runtime>(window: &WebviewWindow<R>) {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    let native_window = window.as_ref().window();
    let presentation = match read_native_window_presentation(&native_window) {
        Ok(presentation) => presentation,
        Err(error) => {
            log::warn!("could not read native window presentation for state event: {error}");
            return;
        }
    };
    let is_visible = native_window.is_visible().unwrap_or(false);
    let is_focused = native_window.is_focused().unwrap_or(false);
    let _ = window.emit(
        DESKTOP_WINDOW_STATE_EVENT,
        resolve_desktop_window_state_payload_for_policy(
            policy,
            desktop_window_chrome_policy_tracks_maximized_state(policy) && presentation.maximized,
            is_visible,
            is_focused,
            presentation.minimized,
        ),
    );
}

/// Reveals the main window. In menu-bar mode there is none: it is created again from the app
/// config (a fresh web UI). A successful rebuild leaves menu-bar mode and restores the Dock icon;
/// a failed rebuild keeps the tray active so Open can be retried.
#[cfg(desktop)]
pub(crate) fn show_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let hidden = crate::hidden_automation::is_enabled();
    let existed = app.get_webview_window(MAIN_WINDOW_LABEL).is_some();
    let window = match app.get_webview_window(MAIN_WINDOW_LABEL) {
        Some(window) => window,
        None => create_main_window(app)?,
    };
    if hidden {
        crate::hidden_automation::record_intent(
            "main_window.show",
            Some(MAIN_WINDOW_LABEL),
            Some(serde_json::json!({ "created": !existed, "focus": true })),
        );
        crate::hidden_automation::record_window_state(&window, "main_window.show_requested");
        return Ok(());
    }
    window.unminimize()?;
    window.show()?;
    window.set_focus()?;
    emit_desktop_window_state(&window);
    Ok(())
}

/// WebView2 creation deadlocks in synchronous event handlers (Tauri 2.8.2's builder contract).
/// Menu, reopen and second-instance events all schedule the existing presentation owner here.
#[cfg(desktop)]
pub(crate) fn request_show_main_window(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = show_main_window(&app) {
            log::warn!("failed to show the main window: {error}");
        }
    });
}

#[cfg(desktop)]
fn show_existing_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if crate::hidden_automation::is_enabled() {
            crate::hidden_automation::record_intent(
                "main_window.show",
                Some(MAIN_WINDOW_LABEL),
                Some(serde_json::json!({ "created": false, "focus": true })),
            );
            crate::hidden_automation::record_window_state(&window, "main_window.show_existing_requested");
            return Ok(());
        }
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        emit_desktop_window_state(&window);
    }
    Ok(())
}

#[cfg(desktop)]
pub(crate) fn present_main_window_for_lifecycle_event(
    app: &tauri::AppHandle,
    event: DesktopMainWindowLifecycleEvent,
) {
    let result = match resolve_desktop_main_window_presentation_intent(event) {
        DesktopMainWindowPresentationIntent::Show => {
            request_show_main_window(app);
            Ok(())
        }
        DesktopMainWindowPresentationIntent::ShowExisting => show_existing_main_window(app),
    };
    if let Err(error) = result {
        log::warn!("failed to show main window for lifecycle event {event:?}: {error}");
    }
}

/// Writes a pending window frame to disk; the app exit path calls this so a move or resize made
/// just before quitting is kept.
#[cfg(all(desktop, not(target_os = "macos")))]
pub(crate) fn flush_main_window_frame(app: &tauri::AppHandle) {
    if let Some(tracker) = app.try_state::<window_frame::FrameTracker>() {
        tracker.flush();
    }
}

/// The main window, built from its `tauri.conf.json` entry (`"create": false`: the app creates it
/// here, so a login start in menu-bar mode never loads a web UI).
#[cfg(desktop)]
pub(crate) fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW_LABEL)
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    let policy = resolve_window_chrome_policy(app, MAIN_WINDOW_LABEL);
    let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .decorations(policy.use_window_decorations)
        .on_navigation(|url| {
            allow_local_desktop_navigation(LocalDesktopWindowRole::Main, url)
        })
        .on_new_window(|url, _features| {
            if allow_local_desktop_new_window(&url) {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        });
    let builder = if crate::hidden_automation::is_enabled() {
        builder
            .visible(false)
            .focused(false)
            .always_on_top(false)
            .initialization_script(crate::hidden_automation::network_audit_initialization_script())
    } else {
        builder
    };
    let window = builder.build()?;
    // macOS autosaves its own frame in `configure_main_window`; elsewhere restore it while the
    // window is still hidden so it never flashes at the default size first.
    #[cfg(not(target_os = "macos"))]
    if let Some(tracker) = app.try_state::<window_frame::FrameTracker>() {
        tracker.track(&window);
    }
    configure_main_window(app, &window);
    crate::app_icon::apply_to_window(app, &window);
    crate::hidden_automation::record_window_state(&window, "main_window.created");
    Ok(window)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_get_window_chrome_policy(
    window: Window,
) -> Result<DesktopWindowChromePolicyPayload, String> {
    let state = window.state::<DesktopWindowChromeState>();
    let preferences = state.0.lock().map_err(|error| error.to_string())?;
    Ok(window_chrome_policy_payload(window.label(), &preferences))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_set_native_title_bar(
    window: WebviewWindow,
    use_native_title_bar: bool,
) -> Result<DesktopWindowChromePolicyPayload, String> {
    if window.label() != MAIN_WINDOW_LABEL
        || resolve_current_desktop_window_platform() != DesktopWindowPlatform::Windows
    {
        return Err(
            "native title bar preference is only available for the Windows main window".into(),
        );
    }
    let state = window.state::<DesktopWindowChromeState>();
    let policy = resolve_desktop_window_chrome_runtime_policy(
        window.label(),
        DesktopWindowPlatform::Windows,
        use_native_title_bar,
    );
    // Applying decorations may synchronously deliver resize events, whose state
    // projection reads the preferences too. Never hold that lock across the OS call.
    apply_desktop_window_chrome_runtime_policy(&window, policy)?;
    let mut preferences = state.0.lock().map_err(|error| error.to_string())?;
    preferences.save_applied(use_native_title_bar);
    Ok(window_chrome_policy_payload(window.label(), &preferences))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_get_window_state(window: Window) -> Result<DesktopWindowStatePayload, String> {
    resolve_desktop_window_state_payload_for_window(&window)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_minimize_window(window: Window) -> Result<bool, String> {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    if !desktop_window_chrome_policy_supports_controls(policy) {
        return Ok(false);
    }
    if crate::hidden_automation::is_enabled() {
        crate::hidden_automation::record_intent("main_window.minimize", Some(window.label()), None);
        return Ok(true);
    }

    window.minimize().map_err(|error| error.to_string())?;
    let _ = window.emit(
        DESKTOP_WINDOW_STATE_EVENT,
        resolve_desktop_window_state_payload_for_window(&window)?,
    );
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_toggle_window_maximize(window: Window) -> Result<bool, String> {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    if !desktop_window_chrome_policy_supports_controls(policy) {
        return Ok(false);
    }
    if crate::hidden_automation::is_enabled() {
        crate::hidden_automation::record_intent(
            "main_window.toggle_maximize",
            Some(window.label()),
            None,
        );
        return Ok(true);
    }

    if read_native_window_presentation(&window)?.maximized {
        window.unmaximize().map_err(|error| error.to_string())?;
    } else {
        window.maximize().map_err(|error| error.to_string())?;
    }
    let _ = window.emit(
        DESKTOP_WINDOW_STATE_EVENT,
        resolve_desktop_window_state_payload_for_window(&window)?,
    );
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_close_window(window: Window) -> Result<bool, String> {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    if !desktop_window_chrome_policy_supports_controls(policy) {
        return Ok(false);
    }

    let label = window.label().to_string();
    match resolve_desktop_window_close_strategy(&label) {
        DesktopWindowCloseStrategy::Hide => {
            window.hide().map_err(|error| error.to_string())?;
        }
        DesktopWindowCloseStrategy::Close => {
            window.close().map_err(|error| error.to_string())?;
        }
    }
    if let Some(webview) = window.app_handle().get_webview_window(&label) {
        emit_desktop_window_state(&webview);
    }
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_show_main_window(app: tauri::AppHandle) -> Result<bool, String> {
    let has_main_window = app.get_webview_window(MAIN_WINDOW_LABEL).is_some();
    show_main_window(&app).map_err(|error| error.to_string())?;
    Ok(has_main_window)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_start_window_dragging(window: Window) -> Result<bool, String> {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());
    if !desktop_window_chrome_policy_supports_controls(policy) {
        return Ok(false);
    }
    if crate::hidden_automation::is_enabled() {
        crate::hidden_automation::record_intent(
            "main_window.start_dragging",
            Some(window.label()),
            None,
        );
        return Ok(true);
    }

    window.start_dragging().map_err(|error| error.to_string())?;
    Ok(true)
}

/// Creates the main window at app start — unless the app was started at login in menu-bar mode,
/// which has no window until the tray's Open asks for one.
#[cfg(desktop)]
pub fn register(app: &mut App) -> tauri::Result<()> {
    let preferences = if resolve_current_desktop_window_platform() == DesktopWindowPlatform::Windows
    {
        preferences::WindowChromePreferences::load(
            app.path()
                .app_config_dir()?
                .join("window-state/main-window-chrome.json"),
        )
    } else {
        preferences::WindowChromePreferences::default()
    };
    app.manage(DesktopWindowChromeState(std::sync::Mutex::new(preferences)));
    #[cfg(not(target_os = "macos"))]
    match app.path().app_config_dir() {
        Ok(dir) => {
            app.manage(window_frame::FrameTracker::new(
                dir.join("window-state/main-window-frame.json"),
            ));
        }
        Err(error) => log::warn!("could not initialize main-window frame persistence: {error}"),
    }
    create_main_window(app.handle())?;
    Ok(())
}

#[cfg(desktop)]
fn configure_main_window(app: &tauri::AppHandle, window: &WebviewWindow) {
    let policy = resolve_window_chrome_policy(window.app_handle(), window.label());

    if let Err(error) = apply_desktop_window_chrome_runtime_policy(window, policy) {
        log::warn!("failed to apply main-window chrome policy: {error}");
    }

    // JS-launched hidden acceptance runs stay on the configured frame and never read or write the
    // shared macOS autosave domain, so a resized hidden run cannot leak geometry into the next
    // launch or into the user's normal desktop session.
    #[cfg(target_os = "macos")]
    if !crate::hidden_automation::isolates_window_frame() {
        if let Err(error) = window.with_webview(|webview| {
            // Tauri runs this callback on the main thread and keeps the NSWindow alive for it.
            let native_window = unsafe { &*webview.ns_window().cast::<objc2_app_kit::NSWindow>() };
            if !macos_window_frame::restore_and_track_frame(native_window, MAIN_WINDOW_LABEL) {
                eprintln!("failed to enable main-window frame autosave: name already in use");
            }
        }) {
            eprintln!("failed to configure main-window frame autosave: {error}");
        }
    }

    // Emit presentation changes for every main-window chrome strategy: native visibility and
    // focus gate desktop-local read acknowledgements as well as custom window controls.
    emit_desktop_window_state(window);

    let window_for_events = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::Focused(_)
        ) {
            emit_desktop_window_state(&window_for_events);
        }
    });

    let close_strategy = resolve_desktop_window_close_strategy(window.label());
    if close_strategy == DesktopWindowCloseStrategy::Hide {
        let window_for_close = window.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window_for_close.hide();
                emit_desktop_window_state(&window_for_close);
            }
        });
    }

    if crate::hidden_automation::is_enabled() {
        window.on_window_event(move |event| {
            if let WindowEvent::Focused(true) = event {
                crate::hidden_automation::record_violation(
                    "window.focus",
                    Some(MAIN_WINDOW_LABEL),
                    Some(serde_json::json!({ "reason": "main_window_focused_event" })),
                );
            }
        });
    }

    #[cfg(target_os = "windows")]
    crate::tray::follow_tray_theme_from_window(app, window);
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_prefers_native_traffic_lights_on_macos() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            MAIN_WINDOW_LABEL,
            DesktopWindowPlatform::MacOs,
            false,
        );

        assert_eq!(
            policy.strategy,
            DesktopWindowChromeStrategy::NativeMacosTrafficLights
        );
        assert!(policy.use_window_decorations);
        assert_eq!(policy.title_bar_style, Some(TitleBarStyle::Overlay));
        assert!(policy.hide_native_title);
    }

    #[test]
    fn main_window_prefers_custom_controls_on_non_macos_desktop() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            MAIN_WINDOW_LABEL,
            DesktopWindowPlatform::Windows,
            false,
        );

        assert_eq!(policy.strategy, DesktopWindowChromeStrategy::CustomControls);
        assert!(!policy.use_window_decorations);
        assert_eq!(policy.title_bar_style, None);
        assert!(!policy.hide_native_title);
    }

    #[test]
    fn windows_native_title_bar_restores_decorations_without_disabling_actions() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            MAIN_WINDOW_LABEL,
            DesktopWindowPlatform::Windows,
            true,
        );
        assert!(policy.use_window_decorations);
        assert!(desktop_window_chrome_policy_supports_controls(policy));
        assert!(!desktop_window_chrome_policy_tracks_maximized_state(policy));
        for platform in [DesktopWindowPlatform::MacOs, DesktopWindowPlatform::Linux] {
            assert_eq!(
                resolve_desktop_window_chrome_runtime_policy(MAIN_WINDOW_LABEL, platform, true),
                resolve_desktop_window_chrome_runtime_policy(MAIN_WINDOW_LABEL, platform, false),
            );
        }
    }

    #[test]
    fn non_main_windows_do_not_receive_main_window_chrome_policy() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            "pet_overlay",
            DesktopWindowPlatform::MacOs,
            false,
        );

        assert_eq!(policy.strategy, DesktopWindowChromeStrategy::None);
        assert!(policy.use_window_decorations);
        assert_eq!(policy.title_bar_style, None);
        assert!(!policy.hide_native_title);
    }

    #[test]
    fn local_navigation_guard_admits_only_the_exact_window_entry_and_refuses_subresources_or_remote_schemes() {
        let main = LocalDesktopWindowRole::Main;
        for allowed in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
            "about:blank",
        ] {
            assert!(
                allow_local_desktop_navigation(main, &url::Url::parse(allowed).unwrap()),
                "{allowed}"
            );
        }
        for denied in [
            "asset://localhost/pet.png",
            "asset://localhost/index.html",
            "http://asset.localhost/pet.png",
            "http://ipc.localhost/",
            "ipc://localhost/",
            "data:text/html,hello",
            "blob:tauri://localhost/abc",
            "tauri://evil.example/",
            "tauri://localhost/desktop/pet-overlay?desktopPetOverlayWindow=1",
            "tauri://localhost//evil",
            "tauri://localhost/?q=1",
            "tauri://localhost/index.html#frag",
            "http://tauri.localhost:9999/",
            "https://github.com/happier-dev/happier",
            "http://localhost:9999/",
            "https://localhost:8081/",
            "happier://notification-action/?payload=null",
            "happier://pair?token=x",
            "https://tauri.localhost.evil.example/",
            "file:///etc/passwd",
            "about:blank?x=1",
        ] {
            assert!(
                !allow_local_desktop_navigation(main, &url::Url::parse(denied).unwrap()),
                "{denied}"
            );
        }
        assert_eq!(
            allow_local_desktop_navigation(main, &url::Url::parse("http://localhost:8081/").unwrap()),
            cfg!(debug_assertions)
        );

        let overlay = LocalDesktopWindowRole::PetOverlay;
        for allowed in [
            "tauri://localhost/desktop/pet-overlay?desktopPetOverlayWindow=1",
            "http://tauri.localhost/desktop/pet-overlay?desktopPetOverlayWindow=1",
            "about:blank",
        ] {
            assert!(
                allow_local_desktop_navigation(overlay, &url::Url::parse(allowed).unwrap()),
                "{allowed}"
            );
        }
        for denied in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "tauri://localhost/desktop/pet-overlay",
            "tauri://localhost/desktop/pet-overlay?desktopPetOverlayWindow=0",
            "tauri://localhost/desktop/pet-overlay?desktopPetOverlayWindow=1&extra=1",
            "tauri://localhost/other",
            "asset://localhost/index.html",
            "data:text/html,hello",
            "https://example.com/desktop/pet-overlay?desktopPetOverlayWindow=1",
        ] {
            assert!(
                !allow_local_desktop_navigation(overlay, &url::Url::parse(denied).unwrap()),
                "{denied}"
            );
        }
        for denied in [
            "https://example.com/",
            "tauri://localhost/",
            "http://localhost:8081/",
        ] {
            assert!(
                !allow_local_desktop_new_window(&url::Url::parse(denied).unwrap()),
                "{denied}"
            );
        }
    }

    #[test]
    fn main_window_hides_instead_of_closing() {
        assert_eq!(
            resolve_desktop_window_close_strategy(MAIN_WINDOW_LABEL),
            DesktopWindowCloseStrategy::Hide
        );
    }

    #[test]
    fn app_ready_shows_the_main_window_it_created_but_never_creates_one() {
        // A login start in menu-bar mode has no window at app ready, and must not get one.
        assert_eq!(
            resolve_desktop_main_window_presentation_intent(
                DesktopMainWindowLifecycleEvent::AppReady
            ),
            DesktopMainWindowPresentationIntent::ShowExisting
        );
    }

    #[test]
    fn macos_reopen_presents_the_main_window_even_when_auxiliary_windows_are_visible() {
        assert_eq!(
            resolve_desktop_main_window_presentation_intent(
                DesktopMainWindowLifecycleEvent::MacOsReopen {
                    has_visible_windows: false,
                }
            ),
            DesktopMainWindowPresentationIntent::Show
        );
        assert_eq!(
            resolve_desktop_main_window_presentation_intent(
                DesktopMainWindowLifecycleEvent::MacOsReopen {
                    has_visible_windows: true,
                }
            ),
            DesktopMainWindowPresentationIntent::Show
        );
    }

    #[test]
    fn a_second_launch_opens_the_main_window_through_the_same_path_as_reopen() {
        assert_eq!(
            resolve_desktop_main_window_presentation_intent(
                DesktopMainWindowLifecycleEvent::SecondLaunch
            ),
            DesktopMainWindowPresentationIntent::Show
        );
    }

    #[test]
    fn non_main_windows_still_close_normally() {
        assert_eq!(
            resolve_desktop_window_close_strategy("pet_overlay"),
            DesktopWindowCloseStrategy::Close
        );
    }

    #[test]
    fn custom_control_policy_payload_serializes_to_the_frontend_contract() {
        let payload = build_desktop_window_chrome_policy_payload(
            resolve_desktop_window_chrome_runtime_policy(
                MAIN_WINDOW_LABEL,
                DesktopWindowPlatform::Windows,
                false,
            ),
        );

        assert_eq!(
            serde_json::to_value(payload).expect("payload should serialize"),
            serde_json::json!({
                "strategy": "custom-controls",
            })
        );
    }

    #[test]
    fn state_payload_serializes_to_the_frontend_contract() {
        assert_eq!(
            serde_json::to_value(build_desktop_window_state_payload(true, true, true, false))
                .expect("payload should serialize"),
            serde_json::json!({
                "isMaximized": true,
                "isVisible": true,
                "isFocused": true,
                "isMinimized": false,
            })
        );
    }

    #[test]
    fn non_main_window_policy_disables_control_operations() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            "pet_overlay",
            DesktopWindowPlatform::Windows,
            false,
        );

        assert!(!desktop_window_chrome_policy_supports_controls(policy));
    }

    #[test]
    fn native_macos_traffic_lights_do_not_report_maximized_state() {
        let payload = resolve_desktop_window_state_payload_for_policy(
            resolve_desktop_window_chrome_runtime_policy(
                MAIN_WINDOW_LABEL,
                DesktopWindowPlatform::MacOs,
                false,
            ),
            true,
            true,
            false,
            false,
        );

        assert_eq!(payload, build_desktop_window_state_payload(false, true, false, false));
    }

    #[test]
    fn custom_controls_preserve_maximized_state() {
        let payload = resolve_desktop_window_state_payload_for_policy(
            resolve_desktop_window_chrome_runtime_policy(
                MAIN_WINDOW_LABEL,
                DesktopWindowPlatform::Windows,
                false,
            ),
            true,
            true,
            true,
            false,
        );

        assert_eq!(payload, build_desktop_window_state_payload(true, true, true, false));
    }

    #[test]
    fn native_macos_traffic_lights_do_not_track_maximized_state() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            MAIN_WINDOW_LABEL,
            DesktopWindowPlatform::MacOs,
            false,
        );

        assert!(!desktop_window_chrome_policy_tracks_maximized_state(policy));
    }

    #[test]
    fn custom_controls_track_maximized_state() {
        let policy = resolve_desktop_window_chrome_runtime_policy(
            MAIN_WINDOW_LABEL,
            DesktopWindowPlatform::Windows,
            false,
        );

        assert!(desktop_window_chrome_policy_tracks_maximized_state(policy));
    }
}
