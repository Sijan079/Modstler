use std::path::Path;

use tauri::command;

use crate::models::crash::CrashAnalysis;
use crate::models::mod_metadata::LoaderKind;
use crate::services::change_plan::list_change_history;
use crate::services::crash::{
    analyze, fingerprint, latest_crash_report, read_report, snapshot_current,
};
use crate::services::pack_truth::scan_pack_truth;
use crate::state::with_state;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportFile {
    pub path: String,
    pub modified_at: String,
}

/// The newest crash report in the instance's `crash-reports` folder, if any.
#[command]
pub async fn find_latest_crash_report(instance_id: String) -> Result<Option<CrashReportFile>, String> {
    let instance = with_state(|state| {
        state
            .db
            .get_instance(&instance_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Instance not found".to_string())
    })?;
    let found = latest_crash_report(Path::new(&instance.game_dir)).map_err(|error| error.to_string())?;
    Ok(found.map(|(path, modified)| CrashReportFile {
        path: path.to_string_lossy().into_owned(),
        modified_at: chrono::DateTime::<chrono::Utc>::from(modified).to_rfc3339(),
    }))
}

#[command]
pub async fn analyze_crash_report(
    instance_id: String,
    source_path: String,
) -> Result<CrashAnalysis, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            let instance = state
                .db
                .get_instance(&instance_id)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| "Instance not found".to_string())?;
            let report = read_report(Path::new(&source_path)).map_err(|error| error.to_string())?;
            let backups =
                list_change_history(state, &instance_id).map_err(|error| error.to_string())?;
            let saved_mods = state
                .db
                .list_mods(&instance_id)
                .map_err(|error| error.to_string())?;
            let truth = scan_pack_truth(
                &instance_id,
                &Path::new(&instance.game_dir).join("mods"),
                &saved_mods,
                LoaderKind::from_str(instance.loader.as_str()),
            )
            .map_err(|error| error.to_string())?;
            let key = fingerprint(&report, &source_path, &instance, &backups, &truth)
                .map_err(|error| error.to_string())?;
            if let Some(saved) = state
                .db
                .get_crash_analysis(&instance_id, &key)
                .map_err(|error| error.to_string())?
            {
                return Ok(saved);
            }
            let result = analyze(&report, &instance, &source_path, key, &truth, &backups);
            state
                .db
                .save_crash_analysis(&result)
                .map_err(|error| error.to_string())?;
            Ok(result)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn get_latest_crash_analysis(
    instance_id: String,
) -> Result<Option<CrashAnalysis>, String> {
    with_state(|state| {
        state
            .db
            .get_latest_crash_analysis(&instance_id)
            .map_err(|error| error.to_string())
    })
}

#[command]
pub async fn validate_crash_analysis(
    instance_id: String,
    fingerprint_key: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            snapshot_current(state, &instance_id, &fingerprint_key)
                .map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}
