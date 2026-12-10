#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod authentication_diagnostics;
mod build_metadata;
mod commands;
mod config_backup;
mod connection;
mod desktop_notifications;
mod diagnostics;
mod downloads;
mod external_links;
mod i18n;
mod menu;
mod native_shortcuts;
mod navigation;
mod notification_bridge;
mod notification_center;
mod notification_presentation;
mod notification_sound;
mod performance;
mod platform;
mod popups;
mod problem_report;
mod project;
mod provider_read;
mod providers;
mod resource_diagnostics;
mod service_layout;
mod services;
mod shell;
mod sidebar;
mod single_instance;
mod slack;
mod spotify_controls;
mod spotify_handoff;
mod spotify_sign_in;
mod spotify_track;
#[cfg(windows)]
mod startup_guard;
mod state;
mod tiktok;
mod tray;
mod unread;
mod updates;
mod validation_fixture;
#[cfg(test)]
mod version_format;
mod window;
#[cfg(windows)]
mod windows_resume;
use tauri::Manager;

#[cfg(feature = "notification-diagnostics")]
fn start_notification_capture(app: &tauri::AppHandle) -> Result<(), &'static str> {
    // Swiph3l: The opt-in QA executable owns its log directory; no machine path
    // or provider profile is embedded in source or selected by remote content.
    let executable = std::env::current_exe().map_err(|_| "capture_executable_unavailable")?;
    let directory = executable
        .parent()
        .ok_or("capture_directory_unavailable")?
        .join("notification-logs");
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = directory.join(format!(
        "notifications-{timestamp}-{}.jsonl",
        std::process::id()
    ));
    diagnostics::start_notification_capture(app, &path)
}

fn main() {
    let resource_clock = resource_diagnostics::StartupClock::new();
    let context = tauri::generate_context!();
    #[cfg(windows)]
    let startup_guard = match startup_guard::acquire(&context.config().identifier) {
        Ok(guard) => guard,
        Err(message) => {
            eprintln!("[single-instance] {message}");
            std::process::exit(1);
        }
    };
    // Swiph3l: Reqwest with rustls-no-provider needs one global crypto backend before any client is built.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let builder = tauri::Builder::default()
        .manage(resource_clock)
        .manage(single_instance::Activation::default())
        .manage(popups::Service::default())
        // Swiph3l: ChatPlus Desktop must run as a single instance.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            single_instance::activate(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build());
    // Windows provider WebViews need the browser Notification API for the native
    // bridge; the plugin replaces it with a shell-only Tauri IPC polyfill.
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    // WKWebView's Wry delegate grants new media-origin requests unless a
    // callback explicitly selects the browser's prompt behavior.
    #[cfg(target_os = "macos")]
    let builder = builder.on_permission_request(|_, _| tauri::webview::PermissionResponse::Default);
    let app = builder
        .plugin(tauri_plugin_store::Builder::default().build())
        // The plugin's global click handler cancels _blank before the browser
        // can dispatch NewWindowRequested, then calls IPC forbidden to provider
        // pages. Rust callers retain their explicit, authorized opener actions.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name(state::autostart_entry_name(&context.config().identifier))
                .build(),
        )
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .skip_initial_state("main")
                .with_state_flags(window::geometry_flags())
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::sync_service_viewport,
            commands::get_connection_state,
            commands::get_service_connections,
            commands::network_restored,
            commands::reload_active_service,
            commands::get_unread_state,
            commands::activate_service,
            commands::reorder_services,
            commands::save_sidebar,
            commands::open_settings,
            commands::show_service_context_menu,
            commands::take_service_settings_target,
            commands::remove_service,
            commands::close_settings,
            commands::get_providers,
            commands::open_spotify_web_player,
            commands::open_spotify_track,
            commands::spotify_sign_in_page,
            commands::spotify_app_available,
            commands::open_spotify_app,
            commands::get_spotify_playback,
            commands::control_spotify_playback,
            commands::get_validation_fixture_service_ids,
            commands::get_notification_permission,
            commands::get_notification_center,
            commands::update_local_notice,
            commands::dismiss_local_notices,
            commands::open_local_notice,
            commands::change_notification_policy,
            commands::toggle_do_not_disturb,
            commands::open_notification_settings,
            commands::send_test_notification,
            commands::get_notification_sound,
            commands::set_notification_sound,
            commands::get_external_link_prompt,
            commands::external_link_prompt_ready,
            commands::respond_external_link_prompt,
            commands::request_notification_permission,
            commands::get_status,
            commands::save_settings,
            commands::export_configuration,
            commands::preview_configuration,
            commands::import_configuration,
            commands::complete_onboarding,
            commands::get_about_info,
            commands::sample_resources,
            commands::get_performance_state,
            commands::get_reduced_motion,
            commands::get_report_environment,
            commands::export_problem_report,
            commands::copy_problem_report,
            commands::copy_diagnostics,
            commands::show_about,
            commands::show_license,
            commands::open_project_link,
            commands::check_for_updates,
            commands::get_current_version,
            commands::get_latest_version,
            commands::get_update_state,
            commands::download_update,
            commands::cancel_update,
            commands::install_update,
            commands::download_and_install,
            commands::dismiss_update,
            commands::open_release_page,
            commands::get_shell_theme,
            #[cfg(debug_assertions)]
            commands::developer_action
        ])
        .setup(|app| {
            validation_fixture::initialize(&app.config().identifier);
            let settings = state::load(app.handle())?;
            app.manage(state::AppState(std::sync::Mutex::new(settings)));
            app.manage(state::Status::default());
            app.manage(connection::ConnectionState::default());
            #[cfg(windows)]
            app.manage(platform::RecoverySessions::default());
            app.manage(updates::Service::default());
            app.manage(unread::Service::default());
            app.manage(diagnostics::NotificationHistory::default());
            app.manage(notification_center::Center::default());
            app.manage(authentication_diagnostics::History::default());
            app.manage(services::Lifecycle::default());
            app.manage(performance::Engine::default());
            app.manage(spotify_controls::Monitor::default());
            app.manage(service_layout::Layout::with_rail(
                state::current(app.handle()).sidebar.initial_width(),
            ));
            app.manage(external_links::Service::default());
            app.manage(desktop_notifications::Service::default());
            #[cfg(target_os = "linux")]
            desktop_notifications::register_activation(app.handle())?;
            #[cfg(feature = "notification-diagnostics")]
            {
                start_notification_capture(app.handle()).map_err(std::io::Error::other)?;
                desktop_notifications::capture_notification_status(app.handle());
            }
            desktop_notifications::icons(app.handle());
            menu::create(app.handle())?;
            tray::create(app.handle())?;
            spotify_controls::settings_changed(app.handle());
            // Configured Windows startup always owns Main, even when Settings is requested.
            // Only a fresh profile keeps the provider picker until Skip/Continue.
            // A later EXE launch restores that existing Main without creating views.
            let settings_requested = std::env::args().any(|arg| arg == "--settings");
            if cfg!(windows) || !settings_requested {
                let start_in_tray =
                    !settings_requested && std::env::args().any(|arg| arg == "--start-in-tray");
                window::open_initial(app.handle(), start_in_tray).map_err(std::io::Error::other)?;
            }
            if settings_requested {
                shell::settings(app.handle())?;
            }
            updates::start(app.handle());
            single_instance::ready(app.handle());
            Ok(())
        })
        .build(context)
        .expect("Could not start Chat+ Desktop");
    // The plugin IPC window is now registered; later processes can enter the
    // official forwarding/exit path without racing its mutex/window creation.
    #[cfg(windows)]
    drop(startup_guard);
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if matches!(event, tauri::RunEvent::Reopen { .. }) {
            // Adapted from turbogizzmo's macOS fork, b53e860.
            single_instance::activate(app);
        }
        #[cfg(feature = "notification-diagnostics")]
        if matches!(event, tauri::RunEvent::Exit) {
            let _ = diagnostics::stop_notification_capture(app);
        }
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { code: Some(_), .. } | tauri::RunEvent::Exit
        ) {
            services::shutdown(app);
        }
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            // Swiph3l: ChatPlus Desktop must run as a single instance.
            // Allow secondary single-instance launches to exit when no window exists.
            if !app.windows().is_empty() {
                api.prevent_exit();
            }
        }
    });
}
