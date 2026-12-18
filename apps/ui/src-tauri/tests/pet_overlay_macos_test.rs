// Native AppKit verification for the desktop pet overlay window. All automated phases run in a
// disposable hidden automation root with isolated macOS data directories; real presentation
// requests are recorded as intents and never shown, focused, or raised above the normal level.
#![allow(dead_code, unused_imports)]

#[path = "support/hidden_native_env.rs"]
mod hidden_native_env;

#[cfg(target_os = "macos")]
#[path = "../src/macos_window_frame.rs"]
mod macos_window_frame;

#[cfg(target_os = "macos")]
include!("../src/lib.rs");

#[cfg(target_os = "macos")]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--hidden-child") {
        let env = hidden_native_env::create("happier-pet-overlay-macos-");
        let mut child = std::process::Command::new(&args[0]);
        child.arg("--hidden-child");
        env.configure_command(&mut child);
        let status = child.status().expect("run hidden native pet overlay child");
        assert!(status.success(), "hidden native pet overlay child failed");

        let summary = env.validate_audit(true);
        assert!(
            summary.snapshots.len() >= 2,
            "expected hidden window snapshots during native pet overlay test"
        );
        assert!(
            summary.intents.iter().any(|intent| {
                intent.get("action").and_then(serde_json::Value::as_str) == Some("pet_overlay.show")
            }),
            "show request should be recorded as an intent: {:?}",
            summary.intents
        );
        assert!(
            summary.intents.iter().any(|intent| {
                intent.get("action").and_then(serde_json::Value::as_str)
                    == Some("pet_overlay.level")
                    && intent
                        .pointer("/detail/alwaysOnTop")
                        .and_then(serde_json::Value::as_bool)
                        == Some(true)
            }),
            "production topmost preference should be recorded as an intent: {:?}",
            summary.intents
        );
        assert!(
            summary.intents.iter().any(|intent| {
                intent.get("action").and_then(serde_json::Value::as_str) == Some("main_window.show")
            }),
            "main-window return request should be recorded as an intent: {:?}",
            summary.intents
        );
        println!(
            "pet overlay native checks passed under hidden automation ({} audit events)",
            summary.events.len()
        );
        return;
    }

    run_hidden_child();
}

#[cfg(target_os = "macos")]
fn run_hidden_child() {
    use objc2_app_kit::{
        NSApplication, NSApplicationActivationPolicy, NSNormalWindowLevel, NSWindow,
        NSWindowCollectionBehavior,
    };
    use objc2_foundation::MainThreadMarker;
    use tauri::Manager;

    let mtm = MainThreadMarker::new().expect("AppKit calls require the main thread");
    assert!(
        MainThreadMarker::new().is_some(),
        "AppKit hidden native checks must run on the main thread"
    );
    let ns_app = NSApplication::sharedApplication(mtm);
    assert!(
        ns_app.setActivationPolicy(NSApplicationActivationPolicy::Accessory),
        "hidden automation must switch the macOS app to accessory activation policy"
    );
    assert_eq!(
        ns_app.activationPolicy(),
        NSApplicationActivationPolicy::Accessory,
        "hidden automation must not show a Dock entry"
    );
    hidden_automation::record_lifecycle(
        "started",
        Some(serde_json::json!({ "harness": "pet_overlay_macos_test" })),
    );

    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    *context.config_mut() = serde_json::from_str(include_str!("../tauri.conf.json"))
        .expect("production desktop configuration");
    context.config_mut().identifier = "dev.happier.pet-overlay-test".to_string();
    context.config_mut().app.windows[0].url =
        tauri::WebviewUrl::External("about:blank".parse().expect("blank URL"));

    tauri::Builder::default()
        .manage(pet_overlay::DesktopPetOverlayState::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            window_chrome::register(app)?;
            hidden_automation::record_snapshot(app.handle(), "after_main_register");

            let window =
                pet_overlay::window_lifecycle::ensure_pet_overlay_window(app.handle(), true)
                    .expect("create pet overlay window");
            let ns_window_ptr = window.ns_window().expect("pet overlay ns window");
            let ns_window: &NSWindow = unsafe { &*ns_window_ptr.cast() };

            assert!(
                !ns_window.isVisible(),
                "automatic pet overlay creation must remain hidden"
            );
            assert!(
                !ns_window.isKeyWindow(),
                "creating the pet overlay must not steal key-window focus"
            );
            assert!(
                !ns_window.hasShadow(),
                "the transparent pet overlay must not draw a window shadow"
            );
            assert!(
                ns_window.acceptsMouseMovedEvents(),
                "the pet overlay must receive hover/mouse movement events"
            );
            assert_eq!(
                ns_window.level(),
                NSNormalWindowLevel,
                "hidden automation must keep the real overlay at the normal level"
            );
            let behavior = ns_window.collectionBehavior();
            assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
            assert!(behavior.contains(NSWindowCollectionBehavior::Stationary));
            assert!(behavior.contains(NSWindowCollectionBehavior::FullScreenAuxiliary));
            assert!(!behavior.contains(NSWindowCollectionBehavior::Managed));
            assert!(!behavior.contains(NSWindowCollectionBehavior::Transient));
            assert!(!behavior.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
            assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenPrimary));
            assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenNone));

            // Reusing an existing overlay must re-assert the same residency/appearance settings.
            ns_window.setHasShadow(true);
            ns_window.setCollectionBehavior(NSWindowCollectionBehavior::Default);
            let reused =
                pet_overlay::window_lifecycle::ensure_pet_overlay_window(app.handle(), true)
                    .expect("reuse pet overlay window");
            let reused_ptr = reused.ns_window().expect("reused ns window");
            let reused_ns: &NSWindow = unsafe { &*reused_ptr.cast() };
            assert!(!reused_ns.hasShadow());
            let reused_behavior = reused_ns.collectionBehavior();
            assert!(reused_behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
            assert!(reused_behavior.contains(NSWindowCollectionBehavior::Stationary));
            assert!(reused_behavior.contains(NSWindowCollectionBehavior::FullScreenAuxiliary));

            // Production show requests are intercepted as intents; the actual window stays hidden.
            pet_overlay::window_lifecycle::show_pet_overlay_window_if_hidden(&window)
                .expect("record hidden show-if-needed intent");
            pet_overlay::window_lifecycle::show_pet_overlay_window(&window)
                .expect("record hidden show intent");
            assert!(!reused_ns.isVisible());
            assert!(!reused_ns.isKeyWindow());
            hidden_automation::record_snapshot(app.handle(), "after_overlay_show_intents");

            let worker = handle.clone();
            std::thread::spawn(move || {
                if window_chrome::show_main_window(&worker).is_err() {
                    eprintln!("hidden main window show intent failed");
                    std::process::exit(1);
                }
                let Some(main) = worker.get_webview_window("main") else {
                    eprintln!("main window missing");
                    std::process::exit(1);
                };
                if main.is_visible().unwrap_or(true) {
                    eprintln!("main window became visible in hidden automation");
                    std::process::exit(1);
                }
                if main.close().is_err() {
                    eprintln!("main window close command failed");
                    std::process::exit(1);
                }
                std::thread::sleep(std::time::Duration::from_millis(300));
                let Some(main) = worker.get_webview_window("main") else {
                    eprintln!("main window was destroyed instead of hidden");
                    std::process::exit(1);
                };
                if main.is_visible().unwrap_or(true) {
                    eprintln!("main window remained visible after close request");
                    std::process::exit(1);
                }
                let Some(overlay) = worker.get_webview_window("pet_overlay") else {
                    eprintln!("pet overlay window disappeared after main window close");
                    std::process::exit(1);
                };
                if overlay.is_visible().unwrap_or(true) {
                    eprintln!("pet overlay became visible in hidden automation");
                    std::process::exit(1);
                }
                hidden_automation::record_snapshot(&worker, "before_exit");
                worker.exit(0);
            });

            Ok(())
        })
        .build(context)
        .expect("build isolated pet overlay test")
        .run(|_, _| {});
}

#[cfg(not(target_os = "macos"))]
fn main() {
    println!("macOS pet overlay native test requires AppKit; skipped on this platform");
}
