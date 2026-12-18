use super::measured_layout::DesktopPetOverlayMeasuredLayoutPayload;
use super::{PET_OVERLAY_WINDOW_LABEL, PET_OVERLAY_WINDOW_ROUTE};
use crate::pet_overlay::placement::{
    resolve_pet_overlay_parking_position, DesktopPetOverlayMonitorRect, DesktopPetOverlayPosition,
    Rect,
};
use tauri::utils::config::Color;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DesktopPetOverlayMacMouseSettings {
    pub(crate) accept_first_mouse: bool,
    pub(crate) accepts_mouse_moved_events: bool,
}

pub(crate) fn resolve_pet_overlay_macos_mouse_settings(
    is_macos: bool,
) -> Option<DesktopPetOverlayMacMouseSettings> {
    if !is_macos {
        return None;
    }

    Some(DesktopPetOverlayMacMouseSettings {
        accept_first_mouse: true,
        accepts_mouse_moved_events: true,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayWindowSpec {
    pub label: &'static str,
    pub route: &'static str,
    pub title: &'static str,
    pub transparent: bool,
    pub visible: bool,
    pub decorations: bool,
    pub resizable: bool,
    pub skip_taskbar: bool,
    pub always_on_top: bool,
    pub has_shadow: bool,
    pub background_color: Option<Color>,
}

pub(crate) fn build_pet_overlay_window_spec(always_on_top: bool) -> DesktopPetOverlayWindowSpec {
    DesktopPetOverlayWindowSpec {
        label: PET_OVERLAY_WINDOW_LABEL,
        route: PET_OVERLAY_WINDOW_ROUTE,
        title: "Happier Pet Overlay",
        transparent: true,
        visible: false,
        decorations: false,
        resizable: false,
        skip_taskbar: true,
        always_on_top,
        has_shadow: false,
        background_color: Some(Color(0, 0, 0, 0)),
    }
}

pub(crate) fn build_pet_overlay_window_navigation_url(
    current_url: &tauri::Url,
) -> Result<tauri::Url, String> {
    let preserved_query_pairs: Vec<(String, String)> = current_url
        .query_pairs()
        .filter(|(key, _)| key != "desktopPetOverlayWindow")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    let mut next = current_url.clone();
    next.set_path("/desktop/pet-overlay");
    next.set_query(None);
    {
        let mut query = next.query_pairs_mut();
        query.append_pair("desktopPetOverlayWindow", "1");
        for (key, value) in preserved_query_pairs {
            query.append_pair(&key, &value);
        }
    }
    Ok(next)
}

pub(crate) fn resolve_pet_overlay_ignore_cursor_events(input_locked: bool) -> bool {
    input_locked
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DesktopPetOverlayPointerTarget {
    Interactive,
    Transparent,
    OutsideWindow,
    Unknown,
}

fn point_inside_overlay_rect(
    rect: &super::measured_layout::DesktopPetOverlayRelativeRectPayload,
    x: f64,
    y: f64,
) -> bool {
    x.is_finite()
        && y.is_finite()
        && rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.width > 0.0
        && rect.height > 0.0
        && x >= rect.x
        && x <= rect.x + rect.width
        && y >= rect.y
        && y <= rect.y + rect.height
}

pub(crate) fn resolve_pet_overlay_pointer_target(
    layout: Option<&DesktopPetOverlayMeasuredLayoutPayload>,
    inside_window: bool,
    x: f64,
    y: f64,
) -> DesktopPetOverlayPointerTarget {
    if !inside_window {
        return DesktopPetOverlayPointerTarget::OutsideWindow;
    }
    let Some(layout) = layout else {
        return DesktopPetOverlayPointerTarget::Unknown;
    };
    let over_mascot = point_inside_overlay_rect(&layout.mascot, x, y);
    let over_tray = layout
        .tray
        .as_ref()
        .is_some_and(|rect| point_inside_overlay_rect(rect, x, y));
    let over_controls = layout
        .controls
        .as_ref()
        .is_some_and(|rect| point_inside_overlay_rect(rect, x, y));
    if over_mascot || over_tray || over_controls {
        DesktopPetOverlayPointerTarget::Interactive
    } else {
        DesktopPetOverlayPointerTarget::Transparent
    }
}

pub(crate) fn resolve_pet_overlay_ignore_cursor_events_for_pointer(
    input_locked: bool,
    visible: bool,
    dragging: bool,
    target: Option<DesktopPetOverlayPointerTarget>,
) -> bool {
    if !visible || resolve_pet_overlay_ignore_cursor_events(input_locked) {
        return true;
    }
    if dragging {
        return false;
    }
    matches!(
        target,
        Some(DesktopPetOverlayPointerTarget::Transparent)
            | Some(DesktopPetOverlayPointerTarget::OutsideWindow)
    )
}

pub(crate) fn should_recover_pet_overlay_placement_for_window_event(
    event: &tauri::WindowEvent,
) -> bool {
    matches!(
        event,
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
    )
}

pub(crate) fn monitor_to_logical_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> Rect {
    let scale_factor = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.000_1 {
        monitor.scale_factor()
    } else {
        fallback_scale_factor.max(0.000_1)
    };
    Rect {
        x: monitor.position().x as f64 / scale_factor,
        y: monitor.position().y as f64 / scale_factor,
        width: monitor.size().width as f64 / scale_factor,
        height: monitor.size().height as f64 / scale_factor,
    }
}

fn resolve_pet_overlay_monitor_id(monitor: &tauri::Monitor) -> String {
    let name = monitor
        .name()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("display");
    format!(
        "{}@{},{}:{}x{}:{:.4}",
        name,
        monitor.position().x,
        monitor.position().y,
        monitor.size().width,
        monitor.size().height,
        monitor.scale_factor(),
    )
}

fn monitor_to_overlay_monitor_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> DesktopPetOverlayMonitorRect {
    DesktopPetOverlayMonitorRect {
        id: resolve_pet_overlay_monitor_id(monitor),
        rect: monitor_to_logical_rect(monitor, fallback_scale_factor),
    }
}

pub(crate) fn resolve_pet_overlay_available_monitor_rects<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Vec<DesktopPetOverlayMonitorRect> {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let monitors = overlay_window
        .available_monitors()
        .or_else(|_| app.available_monitors())
        .unwrap_or_default();

    monitors
        .into_iter()
        .map(|monitor| monitor_to_overlay_monitor_rect(&monitor, overlay_scale_factor))
        .collect()
}

pub(crate) fn resolve_pet_overlay_monitor_rect_with_id<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
    preferred_monitor_id: Option<&str>,
) -> DesktopPetOverlayMonitorRect {
    let available = resolve_pet_overlay_available_monitor_rects(app, overlay_window);
    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = available
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return monitor.clone();
        }
    }

    DesktopPetOverlayMonitorRect {
        id: "current".to_string(),
        rect: resolve_pet_overlay_monitor_rect(app, overlay_window),
    }
}

pub(crate) fn resolve_pet_overlay_monitor_rect<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Rect {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let from_overlay_current = overlay_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));
    let from_overlay_primary = overlay_window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));

    let from_main = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.current_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });
    let from_main_primary = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });

    from_overlay_current
        .or(from_main)
        .or(from_overlay_primary)
        .or(from_main_primary)
        .unwrap_or(Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        })
}

pub(crate) fn ensure_pet_overlay_window<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
) -> Result<WebviewWindow<R>, String> {
    let hidden = crate::hidden_automation::is_enabled();
    crate::hidden_automation::record_intent(
        "pet_overlay.level",
        Some(PET_OVERLAY_WINDOW_LABEL),
        Some(serde_json::json!({ "alwaysOnTop": always_on_top })),
    );
    if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
        if !hidden {
            let _ = window.set_always_on_top(always_on_top);
        }
        let _ = window.set_visible_on_all_workspaces(true);
        let _ = window.set_shadow(false);
        apply_pet_overlay_macos_mouse_settings(&window)?;
        navigate_pet_overlay_window_to_route(&window)?;
        super::register_pet_overlay_window_recovery_listener(app, &window, false);
        crate::hidden_automation::record_window_state(&window, "pet_overlay.reused");
        return Ok(window);
    }

    let spec = build_pet_overlay_window_spec(always_on_top);
    let mut builder =
        WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.route.into()))
            .on_navigation(|url| {
                crate::window_chrome::allow_local_desktop_navigation(
                    crate::window_chrome::LocalDesktopWindowRole::PetOverlay,
                    url,
                )
            })
            .on_new_window(|url, _features| {
                if crate::window_chrome::allow_local_desktop_new_window(&url) {
                    tauri::webview::NewWindowResponse::Allow
                } else {
                    tauri::webview::NewWindowResponse::Deny
                }
            })
            .title(spec.title)
            .decorations(spec.decorations)
            .resizable(spec.resizable)
            .always_on_top(if hidden { false } else { spec.always_on_top })
            .visible_on_all_workspaces(true)
            .transparent(spec.transparent)
            .visible(spec.visible)
            .shadow(spec.has_shadow)
            .skip_taskbar(spec.skip_taskbar);
    if hidden {
        builder = builder.focused(false);
    }

    #[cfg(target_os = "macos")]
    let builder = if let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) {
        builder.accept_first_mouse(settings.accept_first_mouse)
    } else {
        builder
    };

    let window = builder.build().map_err(|error| error.to_string())?;

    window
        .set_background_color(spec.background_color)
        .map_err(|error| error.to_string())?;
    apply_pet_overlay_macos_mouse_settings(&window)?;
    navigate_pet_overlay_window_to_route(&window)?;
    super::register_pet_overlay_window_recovery_listener(app, &window, true);
    if hidden {
        let window_for_events = window.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::Focused(true) = event {
                crate::hidden_automation::record_violation(
                    "window.focus",
                    Some(window_for_events.label()),
                    Some(serde_json::json!({ "reason": "pet_overlay_focused_event" })),
                );
            }
        });
    }
    crate::hidden_automation::record_window_state(&window, "pet_overlay.created");
    Ok(window)
}

#[cfg(target_os = "macos")]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) else {
        return Ok(());
    };
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
    ns_window.setAcceptsMouseMovedEvents(settings.accepts_mouse_moved_events);
    ns_window.setHasShadow(false);
    let mut collection_behavior = ns_window.collectionBehavior();
    collection_behavior &= !objc2_app_kit::NSWindowCollectionBehavior::Managed;
    collection_behavior &= !objc2_app_kit::NSWindowCollectionBehavior::Transient;
    collection_behavior &= !objc2_app_kit::NSWindowCollectionBehavior::MoveToActiveSpace;
    collection_behavior &= !objc2_app_kit::NSWindowCollectionBehavior::FullScreenPrimary;
    collection_behavior &= !objc2_app_kit::NSWindowCollectionBehavior::FullScreenNone;
    collection_behavior |= objc2_app_kit::NSWindowCollectionBehavior::CanJoinAllSpaces;
    collection_behavior |= objc2_app_kit::NSWindowCollectionBehavior::Stationary;
    collection_behavior |= objc2_app_kit::NSWindowCollectionBehavior::FullScreenAuxiliary;
    ns_window.setCollectionBehavior(collection_behavior);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    _window: &WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn park_pet_overlay_window_offscreen<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let parking =
        resolve_pet_overlay_parking_position(resolve_pet_overlay_monitor_rect(app, window));
    set_pet_overlay_window_frame(
        window,
        DesktopPetOverlayPosition {
            x: parking.x,
            y: parking.y,
        },
        1.0,
        1.0,
    )?;
    show_pet_overlay_window_if_hidden(window)
}

pub(crate) fn show_pet_overlay_window_if_hidden<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    if crate::hidden_automation::is_enabled() {
        return show_pet_overlay_window(window);
    }
    let is_visible = window.is_visible().map_err(|error| error.to_string())?;
    if should_show_pet_overlay_window(is_visible) {
        show_pet_overlay_window(window)?;
    }
    Ok(())
}

pub(crate) fn show_pet_overlay_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    if crate::hidden_automation::is_enabled() {
        crate::hidden_automation::record_intent("pet_overlay.show", Some(window.label()), None);
        crate::hidden_automation::record_window_state(window, "pet_overlay.show_requested");
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
        let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
        // `window.show()` maps to `makeKeyAndOrderFront:`, which steals key focus from the
        // main window. The pet overlay must appear without becoming key or activating the app.
        ns_window.orderFrontRegardless();
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.show().map_err(|error| error.to_string())
    }
}

fn should_show_pet_overlay_window(is_visible: bool) -> bool {
    !is_visible
}

pub(crate) fn set_pet_overlay_window_frame<R: Runtime>(
    window: &WebviewWindow<R>,
    position: DesktopPetOverlayPosition,
    width: f64,
    height: f64,
) -> Result<(), String> {
    window
        .set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|error| error.to_string())?;
    window
        .set_position(LogicalPosition::new(position.x, position.y))
        .map_err(|error| error.to_string())
}

pub(crate) fn navigate_pet_overlay_window_to_route<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let current_url = window.url().map_err(|error| error.to_string())?;
    let target_url = build_pet_overlay_window_navigation_url(&current_url)?;
    if current_url.as_str() == target_url.as_str() {
        return Ok(());
    }

    window
        .navigate(target_url)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    #[test]
    fn pet_overlay_window_spec_is_hidden_transparent_and_taskbarless() {
        let spec = build_pet_overlay_window_spec(true);

        assert_eq!(spec.label, "pet_overlay");
        assert_eq!(spec.route, "/desktop/pet-overlay?desktopPetOverlayWindow=1",);
        assert!(spec.transparent);
        assert!(!spec.visible);
        assert!(!spec.decorations);
        assert!(!spec.resizable);
        assert!(spec.skip_taskbar);
        assert!(spec.always_on_top);
        assert!(!spec.has_shadow);
        assert_eq!(spec.background_color, Some(Color(0, 0, 0, 0)));
    }

    #[test]
    fn pet_overlay_window_joins_all_macos_spaces_when_visible() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("source should contain production code before tests");

        assert!(
            production_source.contains(".visible_on_all_workspaces(true)"),
            "new pet overlay windows should join all macOS Spaces",
        );
        assert!(
            production_source.contains("set_visible_on_all_workspaces(true)"),
            "reused pet overlay windows should re-assert all-Spaces visibility",
        );
    }

    #[test]
    fn pet_overlay_navigation_url_preserves_existing_query_and_targets_overlay_route() {
        let current_url =
            tauri::Url::parse("http://localhost:8081/sessions?serverId=srv-1").expect("valid URL");

        let target_url = build_pet_overlay_window_navigation_url(&current_url)
            .expect("navigation URL should build");

        assert_eq!(target_url.path(), "/desktop/pet-overlay");
        assert_eq!(
            target_url.query(),
            Some("desktopPetOverlayWindow=1&serverId=srv-1"),
        );
    }

    #[test]
    fn input_locked_overlay_ignores_cursor_events_for_click_through() {
        assert!(resolve_pet_overlay_ignore_cursor_events(true));
        assert!(!resolve_pet_overlay_ignore_cursor_events(false));
    }

    fn expanded_layout_payload() -> DesktopPetOverlayMeasuredLayoutPayload {
        use super::super::measured_layout::{
            DesktopPetOverlayMeasuredLayoutPlacement, DesktopPetOverlayRelativeRectPayload,
        };

        DesktopPetOverlayMeasuredLayoutPayload {
            window: DesktopPetOverlayRelativeRectPayload {
                x: 474.0,
                y: 330.0,
                width: 314.0,
                height: 258.0,
            },
            mascot: DesktopPetOverlayRelativeRectPayload {
                x: 198.0,
                y: 134.0,
                width: 116.0,
                height: 124.0,
            },
            tray: Some(DesktopPetOverlayRelativeRectPayload {
                x: 0.0,
                y: 0.0,
                width: 276.0,
                height: 132.0,
            }),
            controls: Some(DesktopPetOverlayRelativeRectPayload {
                x: 262.0,
                y: 106.0,
                width: 30.0,
                height: 30.0,
            }),
            placement: DesktopPetOverlayMeasuredLayoutPlacement::TopEnd,
        }
    }

    #[test]
    fn pointer_target_distinguishes_interactive_pet_tray_controls_and_transparent_blank_regions() {
        let layout = expanded_layout_payload();

        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, 250.0, 180.0),
            DesktopPetOverlayPointerTarget::Interactive,
            "mascot rect should receive clicks",
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, 40.0, 40.0),
            DesktopPetOverlayPointerTarget::Interactive,
            "capsule/tray rect should receive clicks",
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, 270.0, 115.0),
            DesktopPetOverlayPointerTarget::Interactive,
            "context/menu controls should receive clicks",
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, 20.0, 240.0),
            DesktopPetOverlayPointerTarget::Transparent,
            "transparent expanded-window blanks should pass clicks through",
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), false, 0.0, 0.0),
            DesktopPetOverlayPointerTarget::OutsideWindow,
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(None, true, 20.0, 20.0),
            DesktopPetOverlayPointerTarget::Unknown,
            "before metrics arrive, keep the window interactive instead of guessing",
        );
    }

    #[test]
    fn collapsed_layout_only_treats_mascot_and_controls_as_interactive() {
        use super::super::measured_layout::{
            DesktopPetOverlayMeasuredLayoutPlacement, DesktopPetOverlayRelativeRectPayload,
        };
        let layout = DesktopPetOverlayMeasuredLayoutPayload {
            window: DesktopPetOverlayRelativeRectPayload {
                x: 700.0,
                y: 500.0,
                width: 100.0,
                height: 100.0,
            },
            mascot: DesktopPetOverlayRelativeRectPayload {
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 100.0,
            },
            tray: None,
            controls: None,
            placement: DesktopPetOverlayMeasuredLayoutPlacement::Compact,
        };

        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, 10.0, 10.0),
            DesktopPetOverlayPointerTarget::Interactive,
        );
        assert_eq!(
            resolve_pet_overlay_pointer_target(Some(&layout), true, -1.0, 10.0),
            DesktopPetOverlayPointerTarget::Transparent,
        );
    }

    #[test]
    fn pointer_target_uses_the_actual_pixel_width_mascot_bounds_at_the_maximum_width() {
        use super::super::measured_layout::{
            DesktopPetOverlayMeasuredLayoutPlacement, DesktopPetOverlayRelativeRectPayload,
        };
        let mascot_height = 224.0 * (208.0 / 192.0);
        let layout = DesktopPetOverlayMeasuredLayoutPayload {
            window: DesktopPetOverlayRelativeRectPayload {
                x: 600.0,
                y: 400.0,
                width: 248.0,
                height: 267.0,
            },
            mascot: DesktopPetOverlayRelativeRectPayload {
                x: 24.0,
                y: 267.0 - mascot_height,
                width: 224.0,
                height: mascot_height,
            },
            tray: None,
            controls: None,
            placement: DesktopPetOverlayMeasuredLayoutPlacement::Compact,
        };

        for (x, y) in [(24.0, 267.0 - mascot_height), (248.0, 267.0), (135.0, 140.0)] {
            assert_eq!(
                resolve_pet_overlay_pointer_target(Some(&layout), true, x, y),
                DesktopPetOverlayPointerTarget::Interactive,
                "inside 224px mascot bounds must stay interactive at ({x}, {y})",
            );
        }
        for (x, y) in [(23.0, 140.0), (135.0, 20.0), (249.0, 140.0)] {
            assert_eq!(
                resolve_pet_overlay_pointer_target(Some(&layout), true, x, y),
                DesktopPetOverlayPointerTarget::Transparent,
                "outside 224px mascot bounds must pass clicks through at ({x}, {y})",
            );
        }
    }

    #[test]
    fn pointer_policy_keeps_explicit_input_lock_drag_sessions_and_interactive_regions_clickable() {
        use DesktopPetOverlayPointerTarget::*;

        assert!(resolve_pet_overlay_ignore_cursor_events_for_pointer(
            true,
            true,
            false,
            Some(Interactive),
        ));
        assert!(resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            false,
            false,
            Some(Interactive),
        ));
        assert!(!resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            false,
            Some(Interactive),
        ));
        assert!(!resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            false,
            Some(Unknown),
        ));
        assert!(resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            false,
            Some(Transparent),
        ));
        assert!(resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            false,
            Some(OutsideWindow),
        ));
        assert!(!resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            true,
            Some(Transparent),
        ));
        assert!(!resolve_pet_overlay_ignore_cursor_events_for_pointer(
            false,
            true,
            true,
            Some(OutsideWindow),
        ));
    }

    #[test]
    fn display_recovery_trigger_reacts_to_window_move_events_only() {
        use tauri::{PhysicalPosition, WindowEvent};

        assert!(should_recover_pet_overlay_placement_for_window_event(
            &WindowEvent::Moved(PhysicalPosition::new(10, 20)),
        ));
        assert!(!should_recover_pet_overlay_placement_for_window_event(
            &WindowEvent::Focused(false),
        ));
    }

    #[test]
    fn visible_pet_overlay_does_not_need_a_second_show_call() {
        assert!(should_show_pet_overlay_window(false));
        assert!(!should_show_pet_overlay_window(true));
    }

    #[test]
    fn macos_pet_overlay_accepts_first_mouse_and_mouse_moved_events() {
        assert_eq!(
            resolve_pet_overlay_macos_mouse_settings(true),
            Some(DesktopPetOverlayMacMouseSettings {
                accept_first_mouse: true,
                accepts_mouse_moved_events: true,
            }),
        );
        assert_eq!(resolve_pet_overlay_macos_mouse_settings(false), None);
    }

    #[test]
    fn monitor_resolution_prefers_current_monitor_before_primary_monitor_fallback() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let overlay_current = source
            .find("overlay_window\n        .current_monitor()")
            .expect("overlay current monitor lookup should exist");
        let main_current = source
            .find("main.current_monitor()")
            .expect("main current monitor lookup should exist");
        let overlay_primary = source
            .find("overlay_window.primary_monitor()")
            .expect("overlay primary monitor fallback should exist");
        let main_primary = source
            .find("main.primary_monitor()")
            .expect("main primary monitor fallback should exist");

        assert!(
            overlay_current < overlay_primary,
            "overlay current monitor should be consulted before overlay primary monitor fallback",
        );
        assert!(
            main_current < main_primary,
            "main current monitor should be consulted before main primary monitor fallback",
        );
        assert!(
            overlay_current < main_primary,
            "overlay current monitor should be part of the first resolution tier before primary fallback",
        );
    }
}
