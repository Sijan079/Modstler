mod commands;
mod configs;
mod models;
mod services;
mod state;

use tauri::Manager;

use commands::categories::{
    create_category, delete_category, list_categories, update_category_color,
};
use commands::change_plan::{
    apply_bulk_mod_removals, apply_mod_change, cancel_bulk_mod_removals, pause_bulk_mod_removals, resume_bulk_mod_removals, discard_mod_change_plan,
    discard_prefetched_mod_update, list_mod_change_backups, prefetch_mod_update,
    preview_bulk_mod_removals, preview_mod_change, restore_mod_change,
};
use commands::community::search_crash_community;
use commands::crash::{
    analyze_crash_report, find_latest_crash_report, get_latest_crash_analysis,
    validate_crash_analysis,
};
use commands::files::{
    append_log, copy_file, delete_file, get_app_data_dir, get_default_browser, hash_file_sha256, list_directory,
    list_logs, move_file, open_in_explorer,
};
use commands::instances::{
    backup_instance, create_instance, delete_instance, duplicate_instance, export_instance_zip,
    export_mods_zip, get_instance, import_instance_zip, list_instances, update_instance,
};
use commands::mods::{
    bulk_update_mod_metadata, cancel_mod_integrity_audit, cancel_mod_scan, check_mod_integrity,
    delete_mod_suggestion, export_mod_list_html, get_latest_mod_integrity_audit,
    get_latest_pack_health_check, get_mod_truth_relationships, get_pack_health_integrity, get_pack_truth,
    list_instance_relationship_graph, list_mod_relationships, list_mod_suggestions, list_mods,
    reconcile_mod_suggestions,
    parse_mod_metadata, rescan_instance_relationships, reset_mod_metadata, save_pack_health_check, scan_instance_mods, set_mod_deletion_mark,
    get_healthy_state, save_healthy_state,
    set_mod_enabled, set_mod_relationship_excluded, set_mod_relationships, toggle_mod_enabled, update_mod_metadata, upsert_mod_suggestion,
};
use commands::packs::{
    copy_pack_item, delete_pack_item, import_pack_files, list_pack_items, scan_pack_items,
    set_pack_item_enabled, toggle_pack_item_enabled, update_pack_item_metadata,
};
use commands::scan::{get_default_minecraft_path, scan_default_minecraft, scan_minecraft_path};
use commands::scout::{
    analyze_scout_target, create_scout_instance_target, create_scout_target,
    cancel_scout_recommendations, discover_scout_candidates, get_latest_scout_analysis, get_scout_pack_profile, get_scout_recommendations,
    list_scout_recommendation_decisions, list_scout_targets, search_scout_candidates,
    pause_scout_recommendations, resume_scout_recommendations, set_scout_recommendation_decision, save_scout_pack_profile, generate_scout_pack_profile, scout_profile_generation_available,
};
use commands::settings::{get_settings, save_settings};
use commands::updates::{
    append_update_log, check_update_target, check_updates, confirm_update_match,
    get_latest_update_check, get_modrinth_project_details, get_modrinth_projects,
    find_requirement_versions, list_suggestion_modrinth_versions, list_update_targets,
    save_update_check,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            state::init_state(app.handle())?;
            let launch_window_mode = state::with_state(|s| {
                s.db.get_settings()
                    .map(|settings| settings.launch_window_mode)
                    .map_err(|e| e.to_string())
            })?;
            if let Some(window) = app.get_webview_window("main") {
                match launch_window_mode.as_str() {
                    "fullscreen" => {
                        let _ = window.set_fullscreen(true);
                    }
                    "windowed" => {
                        let _ = window.set_fullscreen(false);
                        let _ = window.unmaximize();
                    }
                    _ => {
                        let _ = window.set_fullscreen(false);
                        let _ = window.maximize();
                    }
                }
            }
            state::with_state(|s| {
                s.db.append_log("info", "Modstler started", None)
                    .map_err(|e| e.to_string())
            })?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            analyze_crash_report,
            find_latest_crash_report,
            get_latest_crash_analysis,
            validate_crash_analysis,
            search_crash_community,
            preview_mod_change,
            preview_bulk_mod_removals,
            apply_mod_change,
            apply_bulk_mod_removals,
            cancel_bulk_mod_removals,
            pause_bulk_mod_removals,
            resume_bulk_mod_removals,
            discard_mod_change_plan,
            prefetch_mod_update,
            discard_prefetched_mod_update,
            list_mod_change_backups,
            restore_mod_change,
            get_default_minecraft_path,
            scan_default_minecraft,
            scan_minecraft_path,
            list_scout_targets,
            list_scout_recommendation_decisions,
            set_scout_recommendation_decision,
            create_scout_target,
            create_scout_instance_target,
            analyze_scout_target,
            get_latest_scout_analysis,
            get_scout_pack_profile,
            save_scout_pack_profile,
            generate_scout_pack_profile,
            scout_profile_generation_available,
            commands::ai::get_ai_key_status,
            commands::ai::save_gemini_api_key,
            commands::ai::clear_gemini_api_key,
            commands::categorize::suggest_categories_from_history,
            commands::categorize::suggest_mod_categories,
            commands::categorize::propose_new_categories,
            commands::categorize::apply_mod_categories,
            commands::categorize::list_categorize_attempted,
            get_scout_recommendations,
            discover_scout_candidates,
            cancel_scout_recommendations,
            pause_scout_recommendations,
            resume_scout_recommendations,
            search_scout_candidates,
            list_instances,
            get_instance,
            create_instance,
            update_instance,
            delete_instance,
            duplicate_instance,
            export_instance_zip,
            export_mods_zip,
            import_instance_zip,
            backup_instance,
            list_categories,
            create_category,
            update_category_color,
            delete_category,
            list_mods,
            list_mod_suggestions,
            reconcile_mod_suggestions,
            scan_instance_mods,
            cancel_mod_scan,
            cancel_mod_integrity_audit,
            set_mod_deletion_mark,
            get_pack_truth,
            get_pack_health_integrity,
            get_latest_pack_health_check,
            save_pack_health_check,
            save_healthy_state,
            get_healthy_state,
            get_mod_truth_relationships,
            check_mod_integrity,
            get_latest_mod_integrity_audit,
            parse_mod_metadata,
            set_mod_enabled,
            toggle_mod_enabled,
            delete_mod_suggestion,
            update_mod_metadata,
            bulk_update_mod_metadata,
            list_instance_relationship_graph,
            rescan_instance_relationships,
            list_mod_relationships,
            set_mod_relationships,
            set_mod_relationship_excluded,
            upsert_mod_suggestion,
            reset_mod_metadata,
            export_mod_list_html,
            list_pack_items,
            scan_pack_items,
            import_pack_files,
            copy_pack_item,
            delete_pack_item,
            set_pack_item_enabled,
            toggle_pack_item_enabled,
            update_pack_item_metadata,
            open_in_explorer,
            hash_file_sha256,
            move_file,
            copy_file,
            delete_file,
            get_app_data_dir,
            get_default_browser,
            list_directory,
            append_log,
            list_logs,
            // Config commands added with module prefix
            configs::scan_config_tree,
            configs::scan_config_tree_job,
            configs::remove_unused_config_items,
            configs::cancel_config_scan,
            configs::read_config_file,
            configs::write_config_file,
            configs::create_config_file,
            configs::create_config_folder,
            configs::rename_config_item,
            configs::delete_config_item,
            get_settings,
            save_settings,
            check_updates,
            get_latest_update_check,
            save_update_check,
            list_update_targets,
            check_update_target,
            confirm_update_match,
            get_modrinth_projects,
            get_modrinth_project_details,
            list_suggestion_modrinth_versions,
            find_requirement_versions,
            append_update_log,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
