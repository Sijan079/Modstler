use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::Instant;
use tauri::{command, Emitter};

use crate::models::change_plan::{
    ChangeApplyResult, ChangeBackup, ChangePlan, ChangeRequest, ChangeRestoreResult,
};
use crate::services::change_plan::{
    apply_bulk_removals, apply_change, discard_plan, discard_prefetched_update, list_backups,
    preview_bulk_removals, preview_change, restore_backup,
};
use crate::services::updates::{download_bytes, prefetch_update_file};
use crate::state::with_state;

struct BulkRemovalControl {
    cancelled: AtomicBool,
    paused: AtomicBool,
}

static BULK_REMOVALS: OnceLock<Mutex<HashMap<String, Arc<BulkRemovalControl>>>> = OnceLock::new();

fn bulk_removals() -> &'static Mutex<HashMap<String, Arc<BulkRemovalControl>>> {
    BULK_REMOVALS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn wait_for_bulk_removal(control: &BulkRemovalControl, on_pause: impl FnOnce()) -> bool {
    if control.paused.load(Ordering::Relaxed) && !control.cancelled.load(Ordering::Relaxed) {
        on_pause();
    }
    while control.paused.load(Ordering::Relaxed) && !control.cancelled.load(Ordering::Relaxed) {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    control.cancelled.load(Ordering::Relaxed)
}

#[command]
pub async fn preview_bulk_mod_removals(
    requests: Vec<ChangeRequest>,
) -> Result<crate::services::change_plan::BulkRemovalReview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            preview_bulk_removals(state, requests).map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn apply_bulk_mod_removals(
    app: tauri::AppHandle,
    batch_id: String,
    requests: Vec<ChangeRequest>,
    reviewed_fingerprint: String,
) -> Result<(usize, bool), String> {
    let flag = {
        let mut active = bulk_removals()
            .lock()
            .map_err(|_| "Bulk removal unavailable")?;
        active
            .entry(batch_id.clone())
            .or_insert_with(|| Arc::new(BulkRemovalControl { cancelled: AtomicBool::new(false), paused: AtomicBool::new(false) }))
            .clone()
    };
    let id = batch_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            apply_bulk_removals(
                state,
                requests,
                &reviewed_fingerprint,
                |completed, current_mod| {
                    let _ = app.emit(
                        "modly:bulk-remove-progress",
                        serde_json::json!({
                            "batchId": id, "completed": completed, "currentMod": current_mod,
                        }),
                    );
                },
                || wait_for_bulk_removal(&flag, || {
                    let _ = app.emit("modly:bulk-remove-paused", serde_json::json!({ "batchId": id }));
                }),
            )
            .map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?;
    bulk_removals()
        .lock()
        .map_err(|_| "Bulk removal unavailable")?
        .remove(&batch_id);
    result
}

#[command]
pub fn cancel_bulk_mod_removals(batch_id: String) -> Result<(), String> {
    let control = bulk_removals()
        .lock()
        .map_err(|_| "Bulk removal unavailable")?
        .entry(batch_id)
        .or_insert_with(|| Arc::new(BulkRemovalControl { cancelled: AtomicBool::new(true), paused: AtomicBool::new(false) }))
        .clone();
    control.cancelled.store(true, Ordering::Relaxed);
    control.paused.store(false, Ordering::Relaxed);
    Ok(())
}

#[command]
pub fn pause_bulk_mod_removals(batch_id: String) -> Result<(), String> {
    let control = bulk_removals().lock().map_err(|_| "Bulk removal unavailable")?
        .entry(batch_id)
        .or_insert_with(|| Arc::new(BulkRemovalControl { cancelled: AtomicBool::new(false), paused: AtomicBool::new(true) }))
        .clone();
    control.paused.store(true, Ordering::Relaxed);
    Ok(())
}

#[command]
pub fn resume_bulk_mod_removals(batch_id: String) -> Result<(), String> {
    let control = bulk_removals().lock().map_err(|_| "Bulk removal unavailable")?
        .get(&batch_id).cloned().ok_or_else(|| "Bulk removal not running".to_string())?;
    control.paused.store(false, Ordering::Relaxed);
    Ok(())
}

#[command]
pub async fn preview_mod_change(request: ChangeRequest) -> Result<ChangePlan, String> {
    if request.source_path.is_some() == request.download_url.is_some()
        && request.kind != crate::models::change_plan::ChangeKind::Remove
    {
        return Err("Specify exactly one local file or download URL".to_string());
    }
    if request.kind == crate::models::change_plan::ChangeKind::Remove
        && (request.source_path.is_some() || request.download_url.is_some())
    {
        return Err("Remove cannot have a source JAR".to_string());
    }
    let downloaded = if let Some(url) = &request.download_url {
        Some(
            download_bytes(url)
                .await
                .map_err(|error| error.to_string())?,
        )
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            preview_change(state, request, downloaded).map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn apply_mod_change(plan_id: String) -> Result<ChangeApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| apply_change(state, &plan_id).map_err(|error| error.to_string()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn discard_mod_change_plan(plan_id: String) -> Result<(), String> {
    discard_plan(&plan_id).map_err(|error| error.to_string())
}

#[command]
pub async fn prefetch_mod_update(
    url: String,
    expected_sha256: Option<String>,
    batch_id: String,
    mod_name: String,
    position: usize,
    attempt: usize,
) -> Result<String, String> {
    let mod_name = mod_name.replace(['\r', '\n'], " ");
    let label = format!("Update download {batch_id} #{position} attempt {attempt} ({mod_name})");
    let _ = with_state(|state| {
        state
            .db
            .append_log("info", &format!("{label}: started"), None)
            .map_err(|error| error.to_string())
    });
    let started = Instant::now();
    let result = prefetch_update_file(&url, expected_sha256.as_deref()).await;
    let outcome = if result.is_ok() {
        "completed"
    } else {
        "failed"
    };
    let _ = with_state(|state| {
        state
            .db
            .append_log(
                "info",
                &format!("{label}: {outcome} in {} ms", started.elapsed().as_millis()),
                None,
            )
            .map_err(|error| error.to_string())
    });
    result.map_err(|error| error.to_string())
}

#[command]
pub async fn discard_prefetched_mod_update(path: String) -> Result<(), String> {
    discard_prefetched_update(&path).map_err(|error| error.to_string())
}

#[command]
pub async fn list_mod_change_backups(instance_id: String) -> Result<Vec<ChangeBackup>, String> {
    with_state(|state| list_backups(state, &instance_id).map_err(|error| error.to_string()))
}

#[command]
pub async fn restore_mod_change(
    instance_id: String,
    backup_id: String,
) -> Result<ChangeRestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            restore_backup(state, &instance_id, &backup_id).map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod worker_control_tests {
    use super::{bulk_removals, cancel_bulk_mod_removals, pause_bulk_mod_removals, resume_bulk_mod_removals, wait_for_bulk_removal, BulkRemovalControl};
    use std::sync::{atomic::{AtomicBool, Ordering}, Arc};

    #[test]
    fn bulk_removal_waits_for_resume_and_stop_releases_a_pause() {
        let id = uuid::Uuid::new_v4().to_string();
        let control = Arc::new(BulkRemovalControl { cancelled: AtomicBool::new(false), paused: AtomicBool::new(false) });
        bulk_removals().lock().unwrap().insert(id.clone(), control.clone());
        pause_bulk_mod_removals(id.clone()).unwrap();
        let entered = Arc::new(AtomicBool::new(false));
        let worker = {
            let control = control.clone();
            let entered = entered.clone();
            std::thread::spawn(move || wait_for_bulk_removal(&control, || entered.store(true, Ordering::Relaxed)))
        };
        while !entered.load(Ordering::Relaxed) { std::thread::yield_now(); }
        assert!(!worker.is_finished());
        resume_bulk_mod_removals(id.clone()).unwrap();
        assert!(!worker.join().unwrap());

        pause_bulk_mod_removals(id.clone()).unwrap();
        let worker = {
            let control = control.clone();
            std::thread::spawn(move || wait_for_bulk_removal(&control, || {}))
        };
        cancel_bulk_mod_removals(id.clone()).unwrap();
        assert!(worker.join().unwrap());
        bulk_removals().lock().unwrap().remove(&id);
    }
}
