mod commands;
mod mcp_broker;
mod state;
pub mod logger;
mod background;
mod scheduler;
mod secrets;
mod shell;
mod window_frame;

use state::AppState;
use tauri::Manager;

/// `FilePilot mcp`: the MCP server for AI agents, on stdin/stdout. Returns
/// the exit code.
/// The folder for the app's data: Tauri's, unless `FILEPILOT_DATA_DIR` names
/// another (the tests do), as for `FilePilot mcp` (filepilot_core::paths), so
/// the window and the agent server always use the same database.
pub fn data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    if std::env::var_os("FILEPILOT_DATA_DIR").is_some_and(|d| !d.is_empty()) {
        return Ok(filepilot_core::paths::app_data_dir());
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

pub fn run_mcp() -> i32 {
    // Logs go to stderr: stdout carries the protocol.
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("FILEPILOT_LOG")
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .init();
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(r) => r,
        Err(e) => {
            eprintln!("error: {}", e);
            return 1;
        }
    };
    match runtime.block_on(filepilot_core::mcp::serve()) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("error: {:#}", e);
            1
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // A second FilePilot started with a link hands it to this one and quits.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        use tauri::Emitter;
        if let Some(link) = commands::links::link_in(argv) {
            let _ = app.emit("server-link", link);
        }
        // Also from the tray, where it may be hidden.
        background::show_main_window(app);
    }));
    // Started at sign-in when the user asked for it: in the tray (see background).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec![background::BACKGROUND_ARG]),
    ));
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::new())
        .manage(commands::dragout::DragOut::default())
        .manage(commands::links::LaunchLink(std::sync::Mutex::new(commands::links::link_in(std::env::args().skip(1)))))
        .invoke_handler(tauri::generate_handler![
            // Connection commands
            commands::connection::connect_to_server,
            commands::connection::test_connection,
            commands::connection::disconnect_from_server,
            commands::connection::get_connection_status,
            commands::connection::log_frontend_msg,
            // File operation commands
            commands::file_ops::list_directory,
            commands::file_ops::list_local_directory,
            commands::file_ops::create_directory,
            commands::file_ops::delete_entry,
            commands::bin::bin_delete,
            commands::bin::bin_list,
            commands::bin::bin_restore,
            commands::bin::bin_erase,
            commands::bin::move_to_recycle_bin,
            commands::bin::measure_paths,
            commands::file_ops::rename_entry,
            commands::file_ops::get_system_drives,
            commands::drives::drive_details,
            commands::file_ops::set_permissions,
            commands::file_ops::read_file_content,
            commands::file_ops::read_file_binary,
            commands::file_ops::write_file_content,
            commands::file_ops::write_file_binary,
            commands::web::web_request,
            commands::file_ops::get_file_metadata,
            commands::file_ops::backup_revert_file,
            commands::file_ops::search_files,
            commands::file_ops::download_url_to_path,
            commands::file_ops::local_file_sha256,
            commands::file_ops::generate_share_link,
            commands::dropped::stage_dropped_chunk,
            commands::dropped::stage_dropped_dir,
            commands::dropped::staged_drop_path,
            // Transfer commands
            commands::transfer::upload_file,
            commands::transfer::download_file,
            commands::transfer::migrate_folders,
            commands::transfer::preview_migration,
            commands::site_import::export_registry_sessions,
            commands::import_secrets::unlock_imported_passwords,
            commands::external_edit::edit_externally,
            commands::external_edit::stop_external_edit,
            commands::external_edit::list_external_edits,
            commands::external_edit::pick_file,
            commands::programs::find_program,
            commands::programs::program_info,
            commands::programs::launch_program,
            commands::programs::local_copy,
            commands::programs::start_background_program,
            commands::programs::background_program_status,
            commands::programs::stop_background_program,
            commands::programs::plugin_data_folder,
            commands::database::db_connect,
            commands::database::db_query,
            commands::database::db_cancel,
            commands::database::db_close,
            commands::database::db_close_owner,
            commands::database::db_export,
            commands::database::db_dump,
            commands::database::db_import,
            commands::database::db_save_back,
            commands::database::db_pick_file,
            commands::database::db_snapshot,
            commands::database::db_snapshots,
            commands::database::db_restore_snapshot,
            commands::database::db_copy,
            commands::database::db_pick_text_file,
            commands::net::net_connect,
            commands::net::net_read,
            commands::net::net_write,
            commands::net::net_close,
            commands::net::net_close_owner,
            commands::mongo::mongo_connect,
            commands::mongo::mongo_databases,
            commands::mongo::mongo_collections,
            commands::mongo::mongo_find,
            commands::mongo::mongo_count,
            commands::mongo::mongo_aggregate,
            commands::mongo::mongo_write,
            commands::mongo::mongo_command,
            commands::mongo::mongo_cancel,
            commands::mongo::mongo_close,
            commands::mongo::mongo_close_owner,
            commands::mongo::files::mongo_export,
            commands::mongo::files::mongo_import,
            commands::mongo::files::mongo_backup,
            commands::mongo::files::mongo_restore,
            commands::mongo::files::mongo_copy,
            commands::mongo::files::mongo_snapshot,
            commands::mongo::files::mongo_snapshots,
            commands::mongo::files::mongo_restore_snapshot,
            commands::connection::reconnect_connection,
            commands::git::run_git,
            commands::git::run_git_remote,
            commands::git::git_command_kind,
            commands::git::find_upward,
            commands::routes::set_plugin_route,
            commands::routes::list_routes,
            commands::routes::probe_local_socks,
            commands::editors::detect_editors,
            commands::mcp::mcp_server_command,
            commands::mcp::mcp_activity,
            commands::mcp::mcp_clear_activity,
            commands::mcp::mcp_agent_apps,
            commands::mcp::mcp_add_to_app,
            commands::mcp::mcp_remove_from_app,
            commands::mcp::mcp_pick_folder,
            commands::mcp::mcp_answer,
            commands::mcp::mcp_workflow_reply,
            commands::mcp::mcp_undo,
            commands::ssh_keys::list_ssh_keys,
            commands::ssh_keys::create_ssh_key,
            commands::ssh_keys::install_ssh_key,
            commands::profiles::forget_profile_password,
            commands::transfer::pause_transfer,
            commands::transfer::resume_transfer,
            commands::transfer::cancel_transfer,
            commands::transfer::set_transfer_speed_limit,
            commands::transfer::set_global_speed_limit,
            commands::transfer::get_global_speed_limit,
            commands::transfer::reload_bandwidth_settings,
            commands::transfer::export_transfer_audit_log,
            // Profile commands
            commands::profiles::save_profile,
            commands::profiles::list_profiles,
            commands::profiles::delete_profile,
            commands::profiles::update_profile,
            commands::profiles::duplicate_profile,
            // Security commands
            commands::security::is_master_password_set,
            commands::security::setup_master_password,
            commands::security::unlock_credentials,
            commands::security::lock_credentials,
            commands::security::is_credentials_unlocked,
            commands::security::forget_host_key,
            commands::security::list_known_hosts,
            // Cloud drive sign-in
            commands::oauth::oauth_sign_in,
            commands::oauth::oauth_cancel_sign_in,
            commands::oauth::get_oauth_clients,
            commands::oauth::save_oauth_client,
            // Settings commands
            commands::settings::get_app_info,
            commands::settings::save_setting,
            commands::settings::test_webhook_notification,
            commands::settings::get_setting,
            commands::settings::fetch_vault_profiles,
            commands::settings::test_vault_connection,
            commands::settings::toggle_devtools,
            // Queue XML commands
            commands::queue::export_queue_to_xml,
            commands::queue::import_queue_from_xml,
            // Scheduler commands
            commands::scheduler::list_sync_jobs,
            commands::scheduler::create_sync_job,
            commands::scheduler::delete_sync_job,
            commands::scheduler::toggle_sync_job,
            commands::scheduler::update_sync_job,
            commands::scheduler::run_sync_job_now,
            commands::scheduler::run_sync_once,
            commands::scheduler::cancel_sync_job,
            commands::scheduler::running_sync_jobs,
            commands::scheduler::preview_schedule,
            // Security sync commands
            commands::security_sync::export_encrypted_profiles,
            commands::security_sync::import_encrypted_profiles,
            commands::ssh::execute_ssh_command,
            commands::sudo::sudo_run,
            commands::sudo::sudo_temp_dir,
            commands::server::id_names,
            commands::server::create_symlink, commands::server::copy_within, commands::clipboard::clipboard_files, commands::clipboard::clipboard_sequence,
            commands::server::find_changed,
            commands::server::pack_remote,
            commands::server::cleanup_pack,
            commands::server::unpack_packed,
            commands::links::take_launch_link,
            commands::dragout::drag_out_port,
            commands::dragout::drag_out_register,
            commands::links::link_handler_status,
            commands::links::set_link_handler,
            commands::ssh::execute_ssh_terminal_command,
            commands::ssh::get_ssh_history,
            commands::ssh::clear_ssh_history,
            commands::ssh_pty::start_ssh_pty_session,
            commands::ssh_pty::write_ssh_input,
            commands::ssh_pty::resize_ssh_pty,
            commands::ssh_pty::close_ssh_pty,
            commands::git::get_git_status,
            commands::crypto::encrypt_file,
            commands::crypto::decrypt_file,
            commands::sync::compare_directories,
            commands::sync::record_synced_files,
            commands::sync::get_unresolved_conflicts,
            commands::sync::resolve_conflict,
            commands::archive::compress_local,
            commands::archive::decompress_local,
            commands::archive::compress_remote,
            commands::archive::decompress_remote,
            commands::file_ops::search_file_contents,
            // Plugin commands
            commands::plugin::list_plugins,
            commands::plugin::load_plugin_script,
            commands::plugin::install_plugin,
            commands::plugin::delete_plugin,
            commands::plugin_secrets::get_plugin_secret,
            commands::plugin_secrets::set_plugin_secret,
            commands::plugin_store::plugin_store_get,
            commands::plugin_store::plugin_store_set,
            commands::plugin_store::plugin_store_keys,
            commands::plugin_store::plugin_pick_path,
            commands::plugin::toggle_plugin,
            commands::plugin::respond_plugin_request,
            commands::plugin::plugin_push_chunk,
            commands::plugin::plugin_close_stream,
            commands::plugin::select_and_install_plugin,
            commands::plugin::pick_plugin_folder,
            commands::plugin::inspect_plugin_folder,
            commands::plugin::read_dev_plugin,
            commands::plugin::fetch_plugin_registry,
            commands::plugin::install_plugin_from_url,
            commands::plugin::plugin_page,
            commands::plugin::preview_catalog_plugin,
            window_frame::close_splashscreen,
            window_frame::get_splash_status,
            window_frame::window_frame,
            // Diagnostics, backup
            commands::diagnostics::get_diagnostics,
            commands::diagnostics::open_log_folder,
            commands::diagnostics::app_info,
            commands::permissions::chmod_tree,
            commands::diagnostics::open_data_folder,
            background::set_tray,
            background::hide_to_tray,
            background::quit_app,
            background::started_hidden,
            background::autostart_enabled,
            background::set_autostart,
            commands::backup::export_app_settings,
            commands::backup::import_app_settings,
        ])
        .setup(|app| {
            // Logs to the console and to daily files in the app's log folder.
            commands::diagnostics::init_logging(app.path().app_log_dir().ok());
            tracing::info!("FilePilot {} starting", app.package_info().version);
            // The app draws its own title bar (native on macOS).
            window_frame::start_splash(app.handle());
            if let Some(main) = app.get_webview_window("main") {
                window_frame::setup(&main, true);
            }
            if let Some(splash) = app.get_webview_window("splashscreen") {
                if background::started_in_background() {
                    // Started at sign-in: straight to the tray, no splash.
                    let _ = splash.close();
                } else {
                    window_frame::setup(&splash, false);
                }
            }
            // Local copies of files edited in an external editor last time.
            commands::external_edit::clean_old_copies();
            commands::programs::clean_old_files();
            // Link for AI agents: "ask me" approvals and protected passwords.
            mcp_broker::start(app.handle().clone());
            // Agents run a copy of FilePilot on Windows: bring it up to date.
            #[cfg(windows)]
            std::thread::spawn(commands::mcp::server_copy::refresh);

            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;

            let app_handle = app.handle().clone();

            // Set up Plugin Bridge
            let bridge = std::sync::Arc::new(commands::plugin::TauriPluginBridge::new(app_handle.clone()));
            filepilot_core::provider::plugin::set_plugin_bridge(bridge);

            // Remove files staged for OS drops by earlier runs.
            std::thread::spawn(|| commands::dropped::cleanup_stale(std::time::Duration::from_secs(24 * 3600)));

            // Persist refresh tokens that cloud drives rotate.
            commands::oauth::install_rotation_hook(app_handle.clone());

            // Initialize database in background
            tauri::async_runtime::spawn(async move {
                window_frame::splash_status(&app_handle, 10, "Starting up…");

                let app_dir = match data_dir(&app_handle) {
                    Ok(dir) => dir,
                    Err(e) => {
                        tracing::error!("No app data folder: {}", e);
                        window_frame::splash_status(&app_handle, 100, "Could not find the app data folder");
                        window_frame::splash_done(false);
                        return;
                    }
                };
                let db_path = app_dir.join("filepilot.db");

                window_frame::splash_status(&app_handle, 30, "Opening your connections…");
                match filepilot_core::db::init_db(&db_path).await {
                    Ok(pool) => {
                        window_frame::splash_status(&app_handle, 60, "Loading settings…");
                        let state = app_handle.state::<AppState>();
                        state.set_db(pool).await;
                        tracing::info!("Database initialized at {:?}", db_path);
                        crate::commands::transfer::load_bandwidth_settings(&state).await;
                        
                        window_frame::splash_status(&app_handle, 80, "Starting scheduled tasks…");
                        let state_clone = state.inner().clone();
                        let handle_clone = app_handle.clone();
                        crate::scheduler::start_scheduler(state_clone, handle_clone);

                        window_frame::splash_status(&app_handle, 100, "Ready");
                        window_frame::splash_done(true);
                    }
                    Err(e) => {
                        tracing::error!("Failed to initialize database: {}", e);
                        window_frame::splash_status(&app_handle, 100, "Could not open the FilePilot database");
                        window_frame::splash_done(false);
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                mcp_broker::stop();
                // Programs plugins keep running (Tor) end with FilePilot.
                commands::programs::stop_all_background();
            }
        });
}
