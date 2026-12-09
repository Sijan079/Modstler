use std::path::Path;

use tauri::command;

use crate::models::crash::CrashAnalysis;
use crate::services::crash::{analyze_saved, latest_crash_report, snapshot_current};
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
            analyze_saved(state, &instance_id, &source_path).map_err(|error| error.to_string())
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
