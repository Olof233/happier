#[cfg(desktop)]
mod background_command;

#[cfg(desktop)]
mod app_icon;

#[cfg(desktop)]
mod menu;

#[cfg(desktop)]
mod menu_bar;

#[cfg(desktop)]
mod tray;

#[cfg(desktop)]
mod pet_overlay;

#[cfg(desktop)]
mod desktop_notification;

#[cfg(desktop)]
mod sourcepet_local;

#[cfg(desktop)]
mod window_chrome;

#[cfg(desktop)]
mod startup;

#[cfg(desktop)]
mod hidden_automation;

#[cfg(desktop)]
mod shutdown;

#[cfg(target_os = "linux")]
mod linux_webkit_env;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
// The main-thread native test harness reuses these modules with its own isolated setup.
// Embed the product Info.plist only in the product entrypoint, not in that test executable.
#[cfg(not(test))]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(desktop)]
    let hidden_automation_enabled = hidden_automation::is_enabled();
    #[cfg(desktop)]
    if hidden_automation_enabled {
        hidden_automation::record_lifecycle("started", None);
    }
    #[cfg(target_os = "linux")]
    linux_webkit_env::apply_before_gtk_init();

    #[cfg(desktop)]
    let launched_in_background_mode = menu_bar::launched_in_background_mode();
    #[cfg(not(desktop))]
    let launched_in_background_mode = false;

    let mut builder = tauri::Builder::default();

    // First, as the plugin requires: a second launch hands its arguments to this process and exits
    // before it creates anything. Local desktop never forwards deep-link/account URLs.
    #[cfg(desktop)]
    {
        if !hidden_automation_enabled {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
                menu_bar::on_second_launch(app, args);
            }));
        } else {
            hidden_automation::record_lifecycle("single_instance_and_deep_link.skipped", None);
        }
    }

    // Hidden automation must never expose the notification/dialog plugin commands: direct
    // plugin invocations would otherwise request OS permission or open native UI before the
    // app's own guards run. The substitute commands in hidden_automation/desktop_dialog still
    // answer the app's own calls deterministically and audit them.
    #[cfg(desktop)]
    if !hidden_automation_enabled {
        builder = builder
            .plugin(tauri_plugin_notification::init())
            .plugin(tauri_plugin_dialog::init());
    } else {
        hidden_automation::record_lifecycle("notification_and_dialog_plugins.skipped", None);
    }

    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(tauri_plugin_mcp_bridge::init());
    }

    #[cfg(desktop)]
    {
        // One global router for every menu command; muda delivers the tray menu and the macOS app
        // menu through the same channel.
        builder = builder.on_menu_event(menu::handle_menu_event);

        // tauri's default macOS menu quits through the predefined item's native `terminate:`, which
        // never reaches our router. Use our explicit Quit item.
        #[cfg(target_os = "macos")]
        {
            if !hidden_automation_enabled {
                builder = builder.menu(menu::build_app_menu);
            } else {
                hidden_automation::record_lifecycle("app_menu.skipped", None);
            }
        }

        builder = builder
            .manage(pet_overlay::DesktopPetOverlayState::default())
            .manage(shutdown::DesktopShutdownState)
            .manage(desktop_notification::PendingNotificationData::default())
            .manage(sourcepet_local::DesktopLocalSourcePetState::default())
            .manage(menu_bar::MenuBarState::default())
            .invoke_handler(tauri::generate_handler![
                desktop_dialog::desktop_pick_directory,
                desktop_dialog::desktop_pick_executable,
                tray::desktop_set_tray_state,
                pet_overlay::sync_desktop_pet_overlay_state,
                pet_overlay::desktop_pet_overlay_read_window_state,
                pet_overlay::desktop_pet_overlay_set_input_locked,
                pet_overlay::desktop_pet_overlay_sync_element_metrics,
                pet_overlay::desktop_pet_overlay_start_drag_session,
                pet_overlay::desktop_pet_overlay_apply_drag_delta,
                pet_overlay::desktop_pet_overlay_release_drag_velocity,
                pet_overlay::desktop_pet_overlay_apply_momentum_delta,
                pet_overlay::desktop_pet_overlay_end_drag_session,
                pet_overlay::desktop_pet_overlay_reset_position,
                pet_overlay::desktop_pet_overlay_set_position_offset,
                pet_overlay::emit_desktop_pet_overlay_interaction_result,
                pet_overlay::desktop_pet_overlay_show_main_window,
                pet_overlay::desktop_pet_overlay_request_tray_action,
                pet_overlay::desktop_pet_overlay_request_hide,
                pet_overlay::desktop_pet_overlay_request_quit,
                window_chrome::desktop_get_window_chrome_policy,
                window_chrome::desktop_set_native_title_bar,
                window_chrome::desktop_get_window_state,
                window_chrome::desktop_minimize_window,
                window_chrome::desktop_toggle_window_maximize,
                window_chrome::desktop_close_window,
                desktop_notification::desktop_show_clickable_notification,
                desktop_notification::desktop_notification_permission_state,
                desktop_notification::desktop_request_notification_permission,
                desktop_notification::desktop_hidden_automation_state,
                desktop_notification::desktop_hidden_block_notification,
                desktop_notification::desktop_hidden_network_attempt,
                desktop_notification::desktop_hidden_last_notification,
                desktop_notification::desktop_hidden_click_last_notification,
                desktop_notification::desktop_take_pending_notification_data,
                sourcepet_local::desktop_sourcepet_local_request,
                window_chrome::desktop_show_main_window,
                window_chrome::desktop_start_window_dragging,
                shutdown::desktop_finish_shutdown,
                app_icon::desktop_get_app_icon,
                app_icon::desktop_set_app_icon
            ]);
    }

    builder
        .setup(|app| {
            #[cfg(desktop)]
            {
                let hidden = hidden_automation::is_enabled();
                if hidden {
                    hidden_automation::record_lifecycle("setup", None);
                    #[cfg(target_os = "macos")]
                    {
                        if let Err(error) = app
                            .handle()
                            .set_activation_policy(tauri::ActivationPolicy::Accessory)
                        {
                            hidden_automation::record_violation(
                                "dock.activation_policy",
                                None,
                                Some(serde_json::json!({ "error": error.to_string() })),
                            );
                        } else {
                            hidden_automation::record_lifecycle(
                                "macos_activation_policy_accessory",
                                None,
                            );
                        }
                    }
                }
                // The saved icon first: the main window takes it as it is built.
                app_icon::register(app);
                if !hidden {
                    // Installs the native notification click router without requesting permission
                    // or showing anything. Hidden automation never touches OS notification APIs.
                    desktop_notification::register(app.handle());
                }
                window_chrome::register(app)?;
                if hidden {
                    hidden_automation::record_lifecycle("tray.skipped", None);
                } else {
                    tray::register(app)?;
                }
                pet_overlay::register(app)?;
                if hidden {
                    hidden_automation::record_lifecycle("menu_bar.skipped", None);
                    hidden_automation::record_snapshot(app.handle(), "setup");
                }
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(move |app_handle, event| {
            #[cfg(desktop)]
            match event {
                tauri::RunEvent::ExitRequested { code, ref api, .. } => {
                    if hidden_automation::is_enabled() {
                        hidden_automation::record_snapshot(app_handle, "exit_requested");
                    }
                    if shutdown::handle_exit_requested(app_handle, code) {
                        api.prevent_exit();
                    }
                }
                tauri::RunEvent::Exit => {
                    // Release only this program's own local sidecar/children.
                    sourcepet_local::shutdown(app_handle);
                    if hidden_automation::is_enabled() {
                        hidden_automation::record_snapshot(app_handle, "exit");
                    }
                    #[cfg(not(target_os = "macos"))]
                    window_chrome::flush_main_window_frame(app_handle);
                }
                tauri::RunEvent::Ready => {
                    startup::emit_ready(app_handle);
                    if !launched_in_background_mode {
                        window_chrome::present_main_window_for_lifecycle_event(
                            app_handle,
                            window_chrome::DesktopMainWindowLifecycleEvent::AppReady,
                        );
                    }
                }
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen {
                    has_visible_windows,
                    ..
                } => {
                    window_chrome::present_main_window_for_lifecycle_event(
                        app_handle,
                        window_chrome::DesktopMainWindowLifecycleEvent::MacOsReopen {
                            has_visible_windows,
                        },
                    );
                }
                _ => {}
            }
        });
}

#[cfg(desktop)]
mod desktop_dialog {
    use tauri::AppHandle;
    use tauri_plugin_dialog::DialogExt;
    use tokio::sync::oneshot;

    #[tauri::command]
    pub async fn desktop_pick_directory(app: AppHandle) -> Result<Option<String>, String> {
        if crate::hidden_automation::guard_dialog("desktop_pick_directory") {
            return Ok(crate::hidden_automation::take_hidden_directory_pick());
        }
        let (tx, rx) = oneshot::channel::<Option<String>>();

        app.dialog().file().pick_folder(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });

        rx.await
            .map_err(|_| "Failed to receive dialog selection".to_string())
    }

    #[tauri::command]
    pub async fn desktop_pick_executable(app: AppHandle) -> Result<Option<String>, String> {
        if crate::hidden_automation::guard_dialog("desktop_pick_executable") {
            return Ok(crate::hidden_automation::take_hidden_executable_pick());
        }
        let (tx, rx) = oneshot::channel::<Option<String>>();

        app.dialog().file().pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });

        rx.await
            .map_err(|_| "Failed to receive dialog selection".to_string())
    }
}
