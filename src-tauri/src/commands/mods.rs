use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::SystemTime;

use serde::Deserialize;
use tauri::{command, Emitter};
use uuid::Uuid;
use zip::ZipArchive;

use crate::models::mod_metadata::{
    BulkUpdateModMetadataInput, LoaderKind, ModFile, ModMetadata, ModIntegrityAudit, ModIntegrityAuditStatus,
    ModIntegrityReport, ModIntegrityStatus, ModRelationshipGraph, ModRelationshipsForMod, ModSide,
    ModSuggestion, UpdateModMetadataInput, UpdateModRelationshipInput, UpsertModSuggestionInput,
};
use crate::models::pack_truth::{SavedHealthyState, SavedPackHealthCheck};
use crate::models::updates::UpdateMatchConfidence;
use crate::services::change_plan::refresh_pack_truth_snapshot;
use crate::services::hash_service::{hash_file, hash_file_sha512};
use crate::services::suggestion_reconcile::{match_installed, modrinth_project_key, InstalledSuggestion};
use crate::services::mod_parser::{
    fallback_metadata, mod_homepage, parse_mod_jar, parse_mod_jar_for_loader,
    parse_mod_jar_observed_for_loader,
};
use crate::services::pack_truth::{scan_pack_integrity, scan_pack_truth};
use crate::services::scanner::scan_mods_directory;
use crate::services::updates::{extract_modrinth_project_id, UpdateService};
use crate::state::with_state;

static SCAN_JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
static AUDIT_JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn scan_jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    SCAN_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn audit_jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    AUDIT_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct ScanJobGuard(Option<String>);

impl Drop for ScanJobGuard {
    fn drop(&mut self) {
        if let Some(id) = &self.0 {
            if let Ok(mut jobs) = scan_jobs().lock() {
                jobs.remove(id);
            }
        }
    }
}

struct AuditJobGuard(Option<String>);

impl Drop for AuditJobGuard {
    fn drop(&mut self) {
        if let Some(id) = &self.0 {
            if let Ok(mut jobs) = audit_jobs().lock() {
                jobs.remove(id);
            }
        }
    }
}

fn scan_progress(
    app: &tauri::AppHandle,
    job_id: Option<&str>,
    phase: &str,
    processed: usize,
    total: usize,
    current_mod: &str,
) {
    if let Some(id) = job_id {
        let _ = app.emit("modly:mod-scan-progress", serde_json::json!({
            "jobId": id, "phase": phase, "processed": processed, "total": total, "currentMod": current_mod,
        }));
    }
}

#[command]
pub fn cancel_mod_scan(job_id: String) -> Result<(), String> {
    scan_jobs()
        .lock()
        .map_err(|_| "Scan jobs unavailable")?
        .entry(job_id)
        .or_insert_with(|| Arc::new(AtomicBool::new(true)))
        .store(true, Ordering::Relaxed);
    Ok(())
}

#[command]
pub fn cancel_mod_integrity_audit(job_id: String) -> Result<(), String> {
    audit_jobs()
        .lock()
        .map_err(|_| "Audit jobs unavailable")?
        .entry(job_id)
        .or_insert_with(|| Arc::new(AtomicBool::new(true)))
        .store(true, Ordering::Relaxed);
    Ok(())
}

#[command]
pub async fn list_mods(instance_id: String) -> Result<Vec<ModFile>, String> {
    with_state(|state| state.db.list_mods(&instance_id).map_err(|e| e.to_string()))
}

#[command]
pub async fn get_pack_truth(
    instance_id: String,
) -> Result<crate::models::pack_truth::PackTruth, String> {
    with_state(|state| {
        let instance = state
            .db
            .get_instance(&instance_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let saved_mods = state
            .db
            .list_mods(&instance_id)
            .map_err(|error| error.to_string())?;
        scan_pack_truth(
            &instance_id,
            &Path::new(&instance.game_dir).join("mods"),
            &saved_mods,
            LoaderKind::from_str(instance.loader.as_str()),
        )
        .map_err(|error| error.to_string())
    })
}

#[command]
pub async fn get_pack_health_integrity(
    instance_id: String,
) -> Result<Vec<crate::models::pack_truth::PackArchiveIssue>, String> {
    with_state(|state| {
        let instance = state
            .db
            .get_instance(&instance_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mut issues = scan_pack_integrity(&Path::new(&instance.game_dir).join("mods"))
            .map_err(|error| error.to_string())?;
        for saved in state.db.list_mods(&instance_id).map_err(|error| error.to_string())? {
            if !Path::new(&saved.file_path).exists() {
                issues.push(crate::models::pack_truth::PackArchiveIssue {
                    file_path: saved.file_path,
                    message: "File is missing from disk.".to_string(),
                    kind: "missingRecordedJar".to_string(),
                });
            }
        }
        Ok(issues)
    })
}

#[command]
pub async fn get_latest_pack_health_check(instance_id: String) -> Result<Option<SavedPackHealthCheck>, String> {
    with_state(|state| state.db.get_pack_health_check(&instance_id).map_err(|error| error.to_string()))
}

#[command]
pub async fn save_healthy_state(instance_id: String, mods: serde_json::Value) -> Result<SavedHealthyState, String> {
    with_state(|state| state.db.save_healthy_state(&instance_id, &mods).map_err(|error| error.to_string()))
}

#[command]
pub async fn get_healthy_state(instance_id: String) -> Result<Option<SavedHealthyState>, String> {
    with_state(|state| state.db.get_healthy_state(&instance_id).map_err(|error| error.to_string()))
}

#[command]
pub async fn save_pack_health_check(instance_id: String, result: serde_json::Value) -> Result<SavedPackHealthCheck, String> {
    with_state(|state| state.db.save_pack_health_check(&instance_id, &result).map_err(|error| error.to_string()))
}

#[command]
pub async fn get_mod_truth_relationships(
    instance_id: String,
    file_path: String,
) -> Result<crate::models::pack_truth::ModTruthRelationships, String> {
    with_state(|state| {
        let cached = state
            .db
            .get_pack_truth_snapshot(&instance_id)
            .map_err(|error| error.to_string())?
            .and_then(|(json, _, _)| serde_json::from_str::<crate::models::pack_truth::PackTruth>(&json).ok());
        let truth = match cached {
            Some(truth) if truth.mods.iter().any(|item| item.file_path == file_path) => truth,
            _ => {
                refresh_pack_truth_snapshot(state, &instance_id).map_err(|error| error.to_string())?;
                let (json, _, _) = state
                    .db
                    .get_pack_truth_snapshot(&instance_id)
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| "Pack snapshot unavailable".to_string())?;
                serde_json::from_str(&json).map_err(|error| error.to_string())?
            }
        };
        if !truth.mods.iter().any(|item| item.file_path == file_path) {
            return Err("Mod not found in local pack".to_string());
        }
        Ok(truth.relationships_for(&file_path))
    })
}

#[command]
pub async fn scan_instance_mods(
    instance_id: String,
    job_id: Option<String>,
    app: tauri::AppHandle,
) -> Result<Vec<ModFile>, String> {
    let flag = if let Some(id) = job_id.as_ref() {
        scan_jobs()
            .lock()
            .map_err(|_| "Scan jobs unavailable")?
            .entry(id.clone())
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone()
    } else {
        Arc::new(AtomicBool::new(false))
    };
    let _guard = ScanJobGuard(job_id.clone());
    let scan_instance_id = instance_id.clone();
    let scan_job_id = job_id.clone();
    let scan_app = app.clone();
    let scan_flag = flag.clone();
    let mut results = tauri::async_runtime::spawn_blocking(move || {
        let instance_id = scan_instance_id;
        with_state(|state| {
            let instance = state
                .db
                .get_instance(&instance_id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Instance not found".to_string())?;

            let mods_dir = Path::new(&instance.game_dir).join("mods");
            let jar_paths = scan_mods_directory(&mods_dir).map_err(|e| e.to_string())?;
            let scanned_paths: HashSet<String> = jar_paths
                .iter()
                .map(|path| path.to_string_lossy().to_string())
                .collect();
            let mut results = Vec::new();

            let total = jar_paths.len();
            for (index, jar_path) in jar_paths.into_iter().enumerate() {
                if scan_flag.load(Ordering::Relaxed) {
                    return Err("Scan canceled".to_string());
                }
                let file_name = jar_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                scan_progress(
                    &scan_app,
                    scan_job_id.as_deref(),
                    "scanning",
                    index,
                    total,
                    &file_name,
                );
                let file_path = jar_path.to_string_lossy().to_string();
                let enabled = !file_name.ends_with(".disabled");

                let existing = state
                    .db
                    .get_mod_by_path(&instance_id, &file_path)
                    .map_err(|e| e.to_string())?;
                let hash_sha256 = hash_file(&jar_path).ok();

                let mut metadata = if existing
                    .as_ref()
                    .and_then(|m| m.metadata.as_ref())
                    .map(|m| m.customized)
                    .unwrap_or(false)
                {
                    existing.as_ref().and_then(|m| m.metadata.clone())
                } else {
                    // A malformed embedded manifest should not leave the row without metadata.
                    // The filename fallback is marked for exact Modrinth hash enrichment below.
                    let parsed = Some(
                        parse_mod_jar_for_loader(
                            &jar_path,
                            LoaderKind::from_str(instance.loader.as_str()),
                        )
                        .unwrap_or_else(|_| fallback_metadata(&jar_path)),
                    );
                    match (&parsed, existing.as_ref().and_then(|m| m.metadata.as_ref())) {
                        // Keep a previous exact Modrinth enrichment rather than looking it up on
                        // every scan when the JAR itself still lacks a display name.
                        (Some(parsed), Some(saved))
                            if parsed.name_is_fallback
                                && !saved.name_is_fallback
                                && hash_sha256.is_some()
                                && existing.as_ref().and_then(|m| m.hash_sha256.as_ref())
                                    == hash_sha256.as_ref()
                                && saved
                                    .modrinth_url
                                    .as_deref()
                                    .is_some_and(|url| url.contains("modrinth.com")) =>
                        {
                            Some(saved.clone())
                        }
                        (Some(parsed), saved) => Some(carry_saved_modrinth_link(
                            parsed.clone(),
                            saved,
                            hash_sha256.is_some()
                                && existing.as_ref().and_then(|m| m.hash_sha256.as_ref())
                                    == hash_sha256.as_ref(),
                        )),
                        _ => parsed,
                    }
                };
                let source_url = existing
                    .as_ref()
                    .and_then(|mod_file| mod_file.source_url.clone())
                    .or_else(|| {
                        mod_homepage(&jar_path, LoaderKind::from_str(instance.loader.as_str()))
                            .ok()
                            .flatten()
                    });
                if let (Some(metadata), Some(url)) = (metadata.as_mut(), source_url.as_ref()) {
                    if !metadata.customized
                        && metadata.modrinth_url.is_none()
                        && extract_modrinth_project_id(url).is_some()
                    {
                        metadata.modrinth_url = Some(url.clone());
                    }
                }
                if hash_sha256.is_some()
                    && existing
                        .as_ref()
                        .and_then(|mod_file| mod_file.hash_sha256.as_ref())
                        == hash_sha256.as_ref()
                {
                    if let (Some(parsed), Some(saved)) = (
                        metadata.as_mut(),
                        existing
                            .as_ref()
                            .and_then(|mod_file| mod_file.metadata.as_ref()),
                    ) {
                        if !parsed.customized {
                            if matches!(parsed.side, ModSide::Unknown | ModSide::Both)
                                && matches!(saved.side, ModSide::Client | ModSide::Server)
                            {
                                parsed.side = saved.side;
                            }
                            parsed.modrinth_url = parsed
                                .modrinth_url
                                .take()
                                .or_else(|| saved.modrinth_url.clone());
                            parsed.installed_modrinth_version_id = parsed
                                .installed_modrinth_version_id
                                .take()
                                .or_else(|| saved.installed_modrinth_version_id.clone());
                        }
                    }
                }

                let mod_file = ModFile {
                    id: existing
                        .as_ref()
                        .map(|m| m.id.clone())
                        .unwrap_or_else(|| Uuid::new_v4().to_string()),
                    instance_id: instance_id.clone(),
                    file_name,
                    file_path: file_path.clone(),
                    installed_at: file_installed_at(&jar_path)
                        .or_else(|| existing.as_ref().map(|m| m.installed_at.clone()))
                        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
                    enabled,
                    to_be_deleted: existing.as_ref().is_some_and(|m| m.to_be_deleted),
                    hash_sha256,
                    source_url,
                    metadata,
                    categories: existing
                        .as_ref()
                        .map(|m| m.categories.clone())
                        .unwrap_or_default(),
                    related_mods: existing
                        .as_ref()
                        .map(|m| m.related_mods.clone())
                        .unwrap_or_default(),
                };

                state.db.upsert_mod_because(&mod_file, "a mod scan").map_err(|e| e.to_string())?;
                let saved = state
                    .db
                    .get_mod_by_path(&instance_id, &file_path)
                    .map_err(|e| e.to_string())?
                    .unwrap_or(mod_file);
                scan_progress(
                    &scan_app,
                    scan_job_id.as_deref(),
                    "scanning",
                    index + 1,
                    total,
                    &saved.file_name,
                );
                results.push(saved);
            }

            if scan_flag.load(Ordering::Relaxed) {
                return Err("Scan canceled".to_string());
            }

            state
                .db
                .remove_unscanned_mods(&instance_id, &scanned_paths)
                .map_err(|e| e.to_string())?;
            state
                .db
                .remember_config_mod_ids(&instance_id, &results)
                .map_err(|e| e.to_string())?;

            Ok(results)
        })
    })
    .await
    .map_err(|error| error.to_string())??;

    if flag.load(Ordering::Relaxed) {
        return Err("Scan canceled".to_string());
    }
    scan_progress(
        &app,
        job_id.as_deref(),
        "links",
        results.len(),
        results.len(),
        "",
    );

    let saved_check = with_state(|state| {
        state
            .db
            .get_update_check(&instance_id)
            .map_err(|error| error.to_string())
    })?;
    if let Some(saved_check) = saved_check {
        for mod_file in &mut results {
            if flag.load(Ordering::Relaxed) {
                return Err("Scan canceled".to_string());
            }
            let Some(metadata) = mod_file.metadata.as_mut() else {
                continue;
            };
            if metadata.customized || metadata.modrinth_url.is_some() {
                continue;
            }
            let Some(row) = saved_check.rows.iter().find(|row| {
                row.item_id == mod_file.id
                    && row.file_path == mod_file.file_path
                    && row.file_name == mod_file.file_name
                    && row.current_version.as_deref() == Some(metadata.version.as_str())
                    && row.confirmed
                    && row.match_confidence == UpdateMatchConfidence::Exact
            }) else {
                continue;
            };
            let Some(url) = row.project_url.as_ref() else {
                continue;
            };
            metadata.modrinth_url = Some(url.clone());
            let _ = with_state(|state| {
                state
                    .db
                    .upsert_mod_because(mod_file, "a mod scan")
                    .map_err(|error| error.to_string())
            });
        }
    }

    let unresolved = results
        .iter()
        .enumerate()
        .filter_map(|(index, mod_file)| {
            let metadata = mod_file.metadata.as_ref()?;
            if metadata.customized
                || (metadata.modrinth_url.is_some()
                    && !matches!(metadata.side, ModSide::Unknown | ModSide::Both))
            {
                return None;
            }
            hash_file_sha512(Path::new(&mod_file.file_path))
                .ok()
                .map(|hash| (index, hash))
        })
        .collect::<Vec<_>>();
    if flag.load(Ordering::Relaxed) {
        return Err("Scan canceled".to_string());
    }
    if !unresolved.is_empty() {
        let modrinth = UpdateService::default();
        let hashes = unresolved
            .iter()
            .map(|(_, hash)| hash.clone())
            .collect::<Vec<_>>();
        let lookup = modrinth.versions_by_file_hashes(&hashes).await;
        if let Err(error) = &lookup {
            let message = format!("Modrinth lookup failed during mod scan; saved links were kept: {error}");
            let _ = with_state(|state| {
                let instance_name = state.db.get_instance(&instance_id).ok().flatten().map(|instance| instance.name);
                state
                    .db
                    .append_log("warning", &message, instance_name.as_deref())
                    .map_err(|error| error.to_string())
            });
        }
        if let Ok(versions) = lookup {
            if flag.load(Ordering::Relaxed) {
                return Err("Scan canceled".to_string());
            }
            let project_ids = unresolved
                .iter()
                .filter_map(|(index, hash)| {
                    results[*index]
                        .metadata
                        .as_ref()
                        .filter(|metadata| metadata.name_is_fallback)
                        .and_then(|_| versions.get(hash))
                        .map(|version| version.project_id.clone())
                })
                .collect::<HashSet<_>>()
                .into_iter()
                .collect::<Vec<_>>();
            let mut project_names = std::collections::HashMap::new();
            for batch in project_ids.chunks(100) {
                if flag.load(Ordering::Relaxed) {
                    return Err("Scan canceled".to_string());
                }
                if let Ok(projects) = modrinth.get_projects(batch).await {
                    for project in projects {
                        project_names.insert(project.project_id, project.title);
                    }
                }
            }
            for (index, hash) in unresolved {
                if flag.load(Ordering::Relaxed) {
                    return Err("Scan canceled".to_string());
                }
                let Some(version) = versions.get(&hash) else {
                    continue;
                };
                let mod_file = &mut results[index];
                let Some(metadata) = mod_file.metadata.as_mut() else {
                    continue;
                };
                if metadata.modrinth_url.is_none() {
                    metadata.modrinth_url = Some(format!(
                        "https://modrinth.com/project/{}",
                        version.project_id
                    ));
                }
                metadata.installed_modrinth_version_id = Some(version.id.clone());
                if matches!(metadata.side, ModSide::Unknown | ModSide::Both) {
                    if let Some(side) = version.installation_side() {
                        metadata.side = side;
                    }
                }
                if metadata.name_is_fallback {
                    if let Some(title) = project_names.get(&version.project_id) {
                        metadata.name = title.clone();
                        metadata.name_is_fallback = false;
                    }
                }
                if metadata.version.trim().is_empty() || metadata.version == "?" {
                    metadata.version = version.version_number.clone();
                }
                let _ = with_state(|state| {
                    state
                        .db
                        .upsert_mod_because(mod_file, "a mod scan")
                        .map_err(|error| error.to_string())
                });
            }
        }
    }

    if flag.load(Ordering::Relaxed) {
        return Err("Scan canceled".to_string());
    }
    scan_progress(
        &app,
        job_id.as_deref(),
        "snapshot",
        results.len(),
        results.len(),
        "",
    );
    let scanned_count = results.len();
    let snapshot_instance_id = instance_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_state(|state| {
            let instance = state
                .db
                .get_instance(&snapshot_instance_id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Instance not found".to_string())?;
            if let Err(error) = refresh_pack_truth_snapshot(state, &snapshot_instance_id) {
                let _ = state.db.append_log(
                    "warn",
                    &format!("Could not save removal review snapshot: {error}"),
                    Some(&instance.name),
                );
            }
            state
                .db
                .append_log(
                    "info",
                    &format!(
                        "Scanned mods: {} mod{} found",
                        scanned_count,
                        if scanned_count == 1 { "" } else { "s" }
                    ),
                    Some(&instance.name),
                )
                .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())??;
    if flag.load(Ordering::Relaxed) {
        return Err("Scan canceled".to_string());
    }
    Ok(results)
}

#[command]
pub async fn parse_mod_metadata(
    file_path: String,
) -> Result<crate::models::mod_metadata::ModMetadata, String> {
    parse_mod_jar(Path::new(&file_path)).map_err(|e| e.to_string())
}

#[command]
pub async fn check_mod_integrity(
    instance_id: String,
    job_id: Option<String>,
    app: tauri::AppHandle,
) -> Result<ModIntegrityAudit, String> {
    let flag = if let Some(id) = job_id.as_ref() {
        audit_jobs()
            .lock()
            .map_err(|_| "Audit jobs unavailable")?
            .entry(id.clone())
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone()
    } else {
        Arc::new(AtomicBool::new(false))
    };
    let _guard = AuditJobGuard(job_id.clone());
    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let instance = state
            .db
            .get_instance(&instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mods = state
            .db
            .list_mods(&instance_id)
            .map_err(|e| e.to_string())?;
        let mut reports = Vec::with_capacity(mods.len());
        for (index, mod_file) in mods.iter().enumerate() {
            if flag.load(Ordering::Relaxed) {
                return Err("Audit canceled".to_string());
            }
            if let Some(id) = job_id.as_ref() {
                let _ = app.emit("modly:mod-audit-progress", serde_json::json!({
                    "jobId": id, "processed": index, "total": mods.len(), "currentMod": mod_file.file_name,
                }));
            }
            reports.push(check_mod_file_integrity(mod_file));
        }
        if flag.load(Ordering::Relaxed) {
            return Err("Audit canceled".to_string());
        }
        let healthy_mods = reports.iter().filter(|report| report.healthy).count();
        let corrupted_mods = reports.len().saturating_sub(healthy_mods);
        let audit = ModIntegrityAudit {
            instance_id: instance_id.clone(),
            audited_at: chrono::Utc::now().to_rfc3339(),
            total_mods: reports.len(),
            healthy_mods,
            corrupted_mods,
            status: if corrupted_mods == 0 {
                ModIntegrityAuditStatus::Clean
            } else {
                ModIntegrityAuditStatus::IssuesFound
            },
            reports,
        };

        state
            .db
            .save_mod_integrity_audit(&audit)
            .map_err(|e| e.to_string())?;

        let level = if audit.corrupted_mods == 0 {
            "info"
        } else {
            "warn"
        };
        let message = format!(
            "Security audit completed: {} mods checked, {} issue{} found",
            audit.total_mods,
            audit.corrupted_mods,
            if audit.corrupted_mods == 1 { "" } else { "s" }
        );
        state
            .db
            .append_log(level, &message, Some(&instance.name))
            .map_err(|e| e.to_string())?;

        Ok(audit)
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn get_latest_mod_integrity_audit(
    instance_id: String,
) -> Result<Option<ModIntegrityAudit>, String> {
    with_state(|state| {
        state
            .db
            .get_mod_integrity_audit(&instance_id)
            .map_err(|e| e.to_string())
    })
}

fn check_mod_file_integrity(mod_file: &ModFile) -> ModIntegrityReport {
    let path = Path::new(&mod_file.file_path);

    if !path.exists() {
        return integrity_report(
            mod_file,
            false,
            ModIntegrityStatus::Missing,
            "File is missing from disk.",
        );
    }

    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return integrity_report(
                mod_file,
                false,
                ModIntegrityStatus::Unreadable,
                &format!("Could not open file: {error}"),
            );
        }
    };

    let mut archive = match ZipArchive::new(file) {
        Ok(archive) => archive,
        Err(error) => {
            return integrity_report(
                mod_file,
                false,
                ModIntegrityStatus::InvalidArchive,
                &format!("Invalid jar/zip archive: {error}"),
            );
        }
    };

    if archive.is_empty() {
        return integrity_report(
            mod_file,
            false,
            ModIntegrityStatus::EmptyArchive,
            "Archive has no entries.",
        );
    }

    let mut buffer = Vec::new();
    for index in 0..archive.len() {
        let mut entry = match archive.by_index(index) {
            Ok(entry) => entry,
            Err(error) => {
                return integrity_report(
                    mod_file,
                    false,
                    ModIntegrityStatus::CorruptEntry,
                    &format!("Could not read archive entry #{index}: {error}"),
                );
            }
        };

        if entry.is_dir() {
            continue;
        }

        buffer.clear();
        if let Err(error) = entry.read_to_end(&mut buffer) {
            return integrity_report(
                mod_file,
                false,
                ModIntegrityStatus::CorruptEntry,
                &format!("Corrupt archive entry '{}': {error}", entry.name()),
            );
        }
    }

    integrity_report(
        mod_file,
        true,
        ModIntegrityStatus::Ok,
        "Archive opened and all entries were readable.",
    )
}

fn integrity_report(
    mod_file: &ModFile,
    healthy: bool,
    status: ModIntegrityStatus,
    message: &str,
) -> ModIntegrityReport {
    ModIntegrityReport {
        mod_id: mod_file.id.clone(),
        file_name: mod_file.file_name.clone(),
        file_path: mod_file.file_path.clone(),
        healthy,
        status,
        message: message.to_string(),
    }
}

#[command]
pub async fn set_mod_enabled(mod_id: String, enabled: bool) -> Result<(), String> {
    with_state(|state| {
        state
            .db
            .set_mod_enabled(&mod_id, enabled)
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn set_mod_deletion_mark(
    instance_id: String,
    mod_ids: Vec<String>,
    marked: bool,
) -> Result<(), String> {
    with_state(|state| {
        state
            .db
            .set_mod_deletion_mark(&instance_id, &mod_ids, marked)
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn toggle_mod_enabled(
    instance_id: String,
    mod_id: String,
    enabled: bool,
) -> Result<(), String> {
    with_state(|state| {
        let mod_list = state
            .db
            .list_mods(&instance_id)
            .map_err(|e| e.to_string())?;
        let mod_file = mod_list
            .into_iter()
            .find(|m| m.id == mod_id)
            .ok_or_else(|| "Mod not found".to_string())?;

        let path = Path::new(&mod_file.file_path);
        let disabled_path = path.with_extension("jar.disabled");
        let mut new_path = mod_file.file_path.clone();

        if enabled {
            if path.extension().map(|e| e == "disabled").unwrap_or(false) {
                let enabled_path = path.with_file_name(
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .trim_end_matches(".disabled"),
                );
                if path.exists() {
                    std::fs::rename(&path, &enabled_path).map_err(|e| e.to_string())?;
                    new_path = enabled_path.to_string_lossy().to_string();
                }
            } else if disabled_path.exists() {
                std::fs::rename(&disabled_path, path).map_err(|e| e.to_string())?;
            }
        } else {
            let target = format!("{}.disabled", mod_file.file_path);
            if path.exists() && !mod_file.file_path.ends_with(".disabled") {
                std::fs::rename(path, &target).map_err(|e| e.to_string())?;
                new_path = target;
            }
        }

        state
            .db
            .set_mod_file_state(&mod_id, &new_path, enabled)
            .map_err(|e| e.to_string())?;
        let instance_name = state
            .db
            .get_instance(&mod_file.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        state
            .db
            .append_log(
                "info",
                &format!(
                    "{} mod: {}",
                    if enabled { "Enabled" } else { "Disabled" },
                    mod_display_name(&mod_file)
                ),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn update_mod_metadata(input: UpdateModMetadataInput) -> Result<ModFile, String> {
    with_state(|state| {
        let updated = state
            .db
            .update_mod_metadata(&input)
            .map_err(|e| e.to_string())?;
        let instance_name = state
            .db
            .get_instance(&updated.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        let relationship_detail = if input.related_mods.is_empty() {
            ""
        } else {
            " and relationships"
        };
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Updated mod metadata{}: {}",
                    relationship_detail,
                    mod_display_name(&updated)
                ),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok(updated)
    })
}

#[command]
pub async fn bulk_update_mod_metadata(
    input: BulkUpdateModMetadataInput,
) -> Result<Vec<ModFile>, String> {
    with_state(|state| {
        let updated = state
            .db
            .bulk_update_mod_metadata(&input)
            .map_err(|e| e.to_string())?;
        let instance_name = state
            .db
            .get_instance(&input.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Bulk updated metadata for {} mod{}",
                    updated.len(),
                    if updated.len() == 1 { "" } else { "s" }
                ),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok(updated)
    })
}

#[command]
pub async fn list_mod_relationships(mod_id: String) -> Result<ModRelationshipsForMod, String> {
    with_state(|state| {
        state
            .db
            .get_mod_relationships(&mod_id)
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn set_mod_relationships(
    mod_id: String,
    related_mods: Vec<UpdateModRelationshipInput>,
) -> Result<ModFile, String> {
    with_state(|state| {
        state.db.replace_mod_relationships(&mod_id, &related_mods)
            .map_err(|e| e.to_string())?;
        state.db.get_mod_by_id(&mod_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Mod not found".to_string())
    })
}

#[command]
pub async fn set_mod_relationship_excluded(
    source_mod_id: String,
    target_mod_id: String,
    excluded: bool,
) -> Result<(), String> {
    with_state(|state| {
        state
            .db
            .set_mod_relationship_excluded(&source_mod_id, &target_mod_id, excluded)
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn list_instance_relationship_graph(
    instance_id: String,
) -> Result<ModRelationshipGraph, String> {
    with_state(|state| {
        state
            .db
            .get_instance_relationship_graph(&instance_id)
            .map_err(|e| e.to_string())
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipRescanResult {
    graph: ModRelationshipGraph,
    scanned: usize,
    skipped: usize,
}

#[command]
pub async fn rescan_instance_relationships(
    instance_id: String,
    job_id: String,
    app: tauri::AppHandle,
) -> Result<RelationshipRescanResult, String> {
    let flag = scan_jobs()
        .lock()
        .map_err(|_| "Scan jobs unavailable")?
        .entry(job_id.clone())
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone();
    let _guard = ScanJobGuard(Some(job_id.clone()));

    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let instance = state
            .db
            .get_instance(&instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mods = state.db.list_mods(&instance_id).map_err(|e| e.to_string())?;
        let total = mods.len();
        let mut scanned = 0;
        let mut skipped = 0;

        for (index, mod_file) in mods.iter().enumerate() {
            if flag.load(Ordering::Relaxed) {
                return Err("Scan canceled".to_string());
            }
            let _ = app.emit("modly:relationship-rescan-progress", serde_json::json!({
                "jobId": job_id, "processed": index, "total": total, "currentMod": mod_file.file_name,
            }));

            match parse_mod_jar_observed_for_loader(
                Path::new(&mod_file.file_path),
                LoaderKind::from_str(instance.loader.as_str()),
            ) {
                Ok(Some((parsed, _))) => {
                    if flag.load(Ordering::Relaxed) {
                        return Err("Scan canceled".to_string());
                    }
                    let mut metadata = mod_file.metadata.clone().unwrap_or_else(|| parsed.clone());
                    metadata.dependencies = parsed.dependencies;
                    metadata.provided_mod_ids = parsed.provided_mod_ids;
                    if (!metadata.customized || metadata.mod_id.is_none()) && parsed.mod_id.is_some() {
                        metadata.mod_id = parsed.mod_id;
                    }
                    state.db.update_mod_relationship_metadata(&mod_file.id, &metadata)
                        .map_err(|e| e.to_string())?;
                    scanned += 1;
                }
                Ok(None) => skipped += 1,
                Err(error) => {
                    skipped += 1;
                    let _ = state.db.append_log(
                        "warn",
                        &format!("Relationship scan skipped {}: {error}", mod_file.file_name),
                        Some(&instance.name),
                    );
                }
            }
            let _ = app.emit("modly:relationship-rescan-progress", serde_json::json!({
                "jobId": job_id, "processed": index + 1, "total": total, "currentMod": mod_file.file_name,
            }));
        }

        if flag.load(Ordering::Relaxed) {
            return Err("Scan canceled".to_string());
        }
        let graph = state.db.get_instance_relationship_graph(&instance_id)
            .map_err(|e| e.to_string())?;
        Ok(RelationshipRescanResult { graph, scanned, skipped })
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn reset_mod_metadata(mod_id: String) -> Result<ModFile, String> {
    with_state(|state| {
        let existing = state
            .db
            .get_mod_by_id(&mod_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Mod not found".to_string())?;

        let path = Path::new(&existing.file_path);
        let mut metadata = parse_mod_jar(path).ok();
        if let Some(ref mut m) = metadata {
            m.customized = false;
        }
        let updated = ModFile {
            metadata,
            ..existing
        };
        state.db.upsert_mod_because(&updated, "a metadata reset").map_err(|e| e.to_string())?;
        let saved = state
            .db
            .get_mod_by_id(&mod_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Mod not found after reset".to_string())?;
        let instance_name = state
            .db
            .get_instance(&saved.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        state
            .db
            .append_log(
                "info",
                &format!("Reset mod metadata: {}", mod_display_name(&saved)),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok(saved)
    })
}

fn file_installed_at(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    let system_time = metadata
        .created()
        .ok()
        .or_else(|| metadata.modified().ok())
        .unwrap_or(SystemTime::now());
    Some(chrono::DateTime::<chrono::Utc>::from(system_time).to_rfc3339())
}

#[command]
pub async fn list_mod_suggestions(instance_id: String) -> Result<Vec<ModSuggestion>, String> {
    with_state(|state| {
        let suggestions = state.db.list_mod_suggestions(&instance_id).map_err(|e| e.to_string())?;
        let mods = state.db.list_mods(&instance_id).map_err(|e| e.to_string())?;
        let installed = crate::commands::scout::installed_suggestion_ids(&suggestions, &mods);
        if installed.is_empty() {
            return Ok(suggestions);
        }
        for id in &installed {
            state.db.delete_mod_suggestion(id).map_err(|e| e.to_string())?;
        }
        Ok(suggestions.into_iter().filter(|suggestion| !installed.contains(&suggestion.id)).collect())
    })
}

/// Saved suggestions that are already installed, matched by Modrinth project (from links or
/// file hashes), mod ID or exact name. Nothing is removed here; the user confirms first.
#[command]
pub async fn reconcile_mod_suggestions(instance_id: String) -> Result<Vec<InstalledSuggestion>, String> {
    let (suggestions, mods) = with_state(|state| {
        Ok::<_, String>((
            state.db.list_mod_suggestions(&instance_id).map_err(|e| e.to_string())?,
            state.db.list_mods(&instance_id).map_err(|e| e.to_string())?,
        ))
    })?;
    let mut mod_projects: HashMap<String, HashSet<String>> = HashMap::new();
    let mut suggestion_projects: HashMap<String, HashSet<String>> = HashMap::new();
    for mod_file in &mods {
        let url = mod_file.metadata.as_ref().and_then(|m| m.modrinth_url.clone()).or_else(|| mod_file.source_url.clone());
        if let Some(key) = url.as_deref().and_then(modrinth_project_key) {
            mod_projects.entry(mod_file.id.clone()).or_default().insert(key);
        }
    }
    for suggestion in &suggestions {
        let url = suggestion.source_url.clone().or_else(|| suggestion.metadata.as_ref().and_then(|m| m.modrinth_url.clone()));
        if let Some(key) = url.as_deref().and_then(modrinth_project_key) {
            suggestion_projects.entry(suggestion.id.clone()).or_default().insert(key);
        }
    }

    // Online evidence is best effort: without it, matching falls back to mod ID and name.
    let service = UpdateService::default();
    let paths: Vec<(String, PathBuf)> = mods.iter().map(|m| (m.id.clone(), PathBuf::from(&m.file_path))).collect();
    let hashes = tauri::async_runtime::spawn_blocking(move || {
        paths.into_iter().filter_map(|(id, path)| hash_file_sha512(&path).ok().map(|hash| (hash, id))).collect::<HashMap<_, _>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    let hash_list: Vec<String> = hashes.keys().cloned().collect();
    if let Ok(found) = service.versions_by_file_hashes(&hash_list).await {
        for (hash, version) in found {
            if let Some(id) = hashes.get(&hash) {
                mod_projects.entry(id.clone()).or_default().insert(version.project_id.to_ascii_lowercase());
            }
        }
    }
    // Links may hold a slug on one side and an ID on the other; add both forms everywhere.
    let keys: Vec<String> = mod_projects.values().chain(suggestion_projects.values()).flatten().cloned().collect::<HashSet<_>>().into_iter().collect();
    if let Ok(pairs) = service.project_id_slugs(&keys).await {
        let aliases: Vec<HashSet<String>> = pairs.into_iter().map(|(id, slug)| HashSet::from([id.to_ascii_lowercase(), slug.to_ascii_lowercase()])).collect();
        for set in mod_projects.values_mut().chain(suggestion_projects.values_mut()) {
            for alias in &aliases {
                if !set.is_disjoint(alias) {
                    set.extend(alias.iter().cloned());
                }
            }
        }
    }
    Ok(match_installed(&suggestions, &mods, &mod_projects, &suggestion_projects))
}

#[command]
pub async fn upsert_mod_suggestion(
    input: UpsertModSuggestionInput,
) -> Result<ModSuggestion, String> {
    with_state(|state| {
        if input.instance_id.trim().is_empty() {
            return Err("Instance is required".to_string());
        }
        if input.name.trim().is_empty() && input.file_name.trim().is_empty() {
            return Err("Mod name is required".to_string());
        }
        let suggestion = state
            .db
            .upsert_mod_suggestion(&input)
            .map_err(|e| e.to_string())?;
        let instance_name = state
            .db
            .get_instance(&suggestion.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Saved mod suggestion: {}",
                    suggestion
                        .metadata
                        .as_ref()
                        .map(|metadata| metadata.name.as_str())
                        .unwrap_or(&suggestion.file_name)
                ),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok(suggestion)
    })
}

#[command]
pub async fn delete_mod_suggestion(id: String) -> Result<(), String> {
    with_state(|state| {
        let suggestion = state
            .db
            .get_mod_suggestion_by_id(&id)
            .map_err(|e| e.to_string())?;
        state
            .db
            .delete_mod_suggestion(&id)
            .map_err(|e| e.to_string())?;
        if let Some(suggestion) = suggestion {
            let instance_name = state
                .db
                .get_instance(&suggestion.instance_id)
                .map_err(|e| e.to_string())?
                .map(|instance| instance.name);
            let name = suggestion
                .metadata
                .as_ref()
                .map(|metadata| metadata.name.as_str())
                .unwrap_or(&suggestion.file_name);
            state
                .db
                .append_log(
                    "info",
                    &format!("Deleted mod suggestion: {name}"),
                    instance_name.as_deref(),
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportModListInput {
    pub instance_name: String,
    pub applied_search: String,
    pub status_filter: String,
    pub loader_filter: String,
    pub side_filter: String,
    pub category_filter: Option<String>,
    pub total_count: usize,
    pub mods: Vec<ModFile>,
    pub output_path: String,
}

#[command]
pub async fn export_mod_list_html(input: ExportModListInput) -> Result<(), String> {
    let output_path = PathBuf::from(&input.output_path);
    let css_path = output_path.with_extension("css");

    let html = build_mod_list_html(&input, &css_path);
    let css = build_mod_list_css();

    std::fs::write(&output_path, html).map_err(|e| e.to_string())?;
    std::fs::write(&css_path, css).map_err(|e| e.to_string())?;

    Ok(())
}

fn build_mod_list_html(input: &ExportModListInput, css_path: &Path) -> String {
    let generated_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let css_name = css_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("modlist.css");
    let enabled_mods: Vec<&ModFile> = input
        .mods
        .iter()
        .filter(|mod_file| mod_file.enabled)
        .collect();
    let mut grouped_mods: Vec<(String, Vec<&ModFile>)> = Vec::new();

    for mod_file in &enabled_mods {
        let category_names: Vec<String> = if mod_file.categories.is_empty() {
            vec!["Uncategorized".to_string()]
        } else {
            mod_file
                .categories
                .iter()
                .map(|category| category.name.clone())
                .collect()
        };

        for category_name in category_names {
            if let Some((_, mods)) = grouped_mods
                .iter_mut()
                .find(|(existing, _)| existing == &category_name)
            {
                mods.push(*mod_file);
            } else {
                grouped_mods.push((category_name, vec![*mod_file]));
            }
        }
    }

    grouped_mods.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));

    let mut sections = String::new();
    for (category_name, mods) in grouped_mods {
        let mut items = String::new();
        let mut sorted_mods = mods;
        sorted_mods.sort_by_key(|mod_file| mod_display_name(mod_file).to_lowercase());

        for mod_file in sorted_mods {
            let name = mod_display_name(mod_file);
            let version = mod_file
                .metadata
                .as_ref()
                .map(|meta| meta.version.as_str())
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("N/A");
            let loader = mod_file
                .metadata
                .as_ref()
                .map(|meta| format_loader_label(meta.loader))
                .unwrap_or("Unknown");
            let side = mod_file
                .metadata
                .as_ref()
                .map(|meta| format_side_label(meta.side))
                .unwrap_or("Both");
            let authors = mod_file
                .metadata
                .as_ref()
                .map(|meta| join_or_fallback(&meta.authors, "Unknown"))
                .unwrap_or_else(|| "Unknown".to_string());
            let href = mod_file
                .source_url
                .clone()
                .or_else(|| {
                    mod_file
                        .metadata
                        .as_ref()
                        .and_then(|meta| meta.modrinth_url.clone())
                })
                .unwrap_or_else(|| modrinth_search_url(&name));

            let _ = write!(
                items,
                "<li>\
                    <a href=\"{}\" target=\"_blank\" rel=\"noreferrer\">{}</a>\
                    <div class=\"meta\">{} Ã‚Â· {} Ã‚Â· {} Ã‚Â· {}</div>\
                </li>",
                escape_html(&href),
                escape_html(&name),
                escape_html(version),
                escape_html(loader),
                escape_html(side),
                escape_html(&authors)
            );
        }

        let _ = write!(
            sections,
            "<section class=\"category-section\">\
                <h2>{}</h2>\
                <ul>{}</ul>\
            </section>",
            escape_html(&category_name),
            items
        );
    }

    format!(
        "<!DOCTYPE html>\
<html lang=\"en\">\
<head>\
  <meta charset=\"utf-8\" />\
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\
  <title>{instance} Mod List</title>\
  <link rel=\"stylesheet\" href=\"{css}\" />\
</head>\
<body>\
  <main class=\"page\">\
    <h1>{instance} Mod List</h1>\
    <div class=\"summary\">\
      <h3>Enabled Mods Exported: {shown}</h3>\
      <p>From {total} total mods Ã‚Â· Generated {generated}</p>\
      <p>Search: {search} Ã‚Â· Status: {status} Ã‚Â· Loader: {loader} Ã‚Â· Side: {side} Ã‚Â· Category: {category}</p>\
    </div>\
    {sections}\
  </main>\
</body>\
</html>",
        instance = escape_html(&input.instance_name),
        css = escape_html(css_name),
        shown = enabled_mods.len(),
        total = input.total_count,
        generated = escape_html(&generated_at),
        search = escape_html(if input.applied_search.trim().is_empty() {
            "None"
        } else {
            input.applied_search.as_str()
        }),
        status = escape_html(&input.status_filter),
        loader = escape_html(&input.loader_filter),
        side = escape_html(&input.side_filter),
        category = escape_html(input.category_filter.as_deref().unwrap_or("All categories")),
        sections = sections
    )
}

fn build_mod_list_css() -> &'static str {
    r#":root {
  color-scheme: dark;
  --bg: #1e1e2e;
  --panel: #313244;
  --panel-hover: #45475a;
  --border: #313244;
  --text: #cdd6f4;
  --title: #89b4fa;
  --section: #f38ba8;
  --link: #89dceb;
  --link-hover: #f9e2af;
  --meta: #a6adc8;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  background-color: var(--bg);
  color: var(--text);
  line-height: 1.6;
  padding: 20px;
  max-width: 1000px;
  margin: 0 auto;
  font-family: "Segoe UI", Tahoma, Geneva, Verdana, sans-serif;
}

.page {
  width: 100%;
}

h1 {
  margin: 0;
  color: var(--title);
  border-bottom: 2px solid var(--border);
  padding-bottom: 10px;
}

.summary {
  margin: 18px 0 24px;
}

.summary h3 {
  color: #a6e3a1;
  margin: 0 0 8px;
}

.summary p {
  margin: 4px 0;
  color: var(--meta);
}

.category-section + .category-section {
  margin-top: 30px;
}

h2 {
  color: var(--section);
  margin-top: 30px;
  margin-bottom: 12px;
}

ul {
  list-style-type: none;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 10px;
}

li {
  background-color: var(--panel);
  border-radius: 6px;
  padding: 10px;
  transition: transform 0.2s ease, background-color 0.2s ease;
}

a {
  color: var(--link);
  text-decoration: none;
  display: block;
  font-weight: bold;
}

a:hover {
  color: var(--link-hover);
}

li:hover {
  transform: translateY(-3px);
  background-color: var(--panel-hover);
}

.meta {
  margin-top: 6px;
  color: var(--meta);
  font-size: 12px;
}

@media (max-width: 640px) {
  body {
    padding: 14px;
  }

  ul {
    grid-template-columns: 1fr;
  }
}"#
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn join_or_fallback(values: &[String], fallback: &str) -> String {
    if values.is_empty() {
        fallback.to_string()
    } else {
        values.join(", ")
    }
}

fn format_loader_label(loader: crate::models::mod_metadata::LoaderKind) -> &'static str {
    match loader {
        crate::models::mod_metadata::LoaderKind::Fabric => "Fabric",
        crate::models::mod_metadata::LoaderKind::Forge => "Forge",
        crate::models::mod_metadata::LoaderKind::NeoForge => "NeoForge",
        crate::models::mod_metadata::LoaderKind::Quilt => "Quilt",
        crate::models::mod_metadata::LoaderKind::Unknown => "Unknown",
    }
}

fn format_side_label(side: crate::models::mod_metadata::ModSide) -> &'static str {
    match side {
        crate::models::mod_metadata::ModSide::Unknown => "",
        crate::models::mod_metadata::ModSide::Client => "Client",
        crate::models::mod_metadata::ModSide::Server => "Server",
        crate::models::mod_metadata::ModSide::Both => "Both",
    }
}

fn mod_display_name(mod_file: &ModFile) -> String {
    mod_file
        .metadata
        .as_ref()
        .map(|meta| meta.name.clone())
        .unwrap_or_else(|| mod_file.file_name.clone())
}

fn modrinth_search_url(name: &str) -> String {
    let encoded = name
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace('&', "%26")
        .replace('+', "%2B")
        .replace('\'', "%27")
        .replace(':', "%3A")
        .replace('/', "%2F")
        .replace('?', "%3F")
        .replace('=', "%3D");
    format!("https://modrinth.com/discover/mods?q={encoded}")
}

/// A rescan re-reads metadata from the JAR, which never contains the Modrinth link. Keep the link,
/// installed version and side found by an earlier hash lookup while the file is unchanged, so a
/// failed lookup on this scan cannot erase them.
fn carry_saved_modrinth_link(
    mut parsed: ModMetadata,
    saved: Option<&ModMetadata>,
    same_file: bool,
) -> ModMetadata {
    let Some(saved) = saved.filter(|_| same_file) else {
        return parsed;
    };
    if parsed.modrinth_url.is_none() {
        parsed.modrinth_url = saved.modrinth_url.clone();
    }
    if parsed.installed_modrinth_version_id.is_none() {
        parsed.installed_modrinth_version_id = saved.installed_modrinth_version_id.clone();
    }
    if matches!(parsed.side, ModSide::Unknown) {
        parsed.side = saved.side.clone();
    }
    parsed
}

#[cfg(test)]
mod carry_saved_modrinth_link_tests {
    use super::*;

    fn metadata(url: Option<&str>, side: ModSide) -> ModMetadata {
        ModMetadata {
            name: "Sodium".into(),
            version: "1.0".into(),
            authors: Vec::new(),
            modrinth_url: url.map(str::to_string),
            dependencies: Vec::new(),
            loader: LoaderKind::Fabric,
            side,
            mod_id: Some("sodium".into()),
            provided_mod_ids: Vec::new(),
            installed_modrinth_version_id: url.map(|_| "v1".to_string()),
            customized: false,
            name_is_fallback: false,
        }
    }

    #[test]
    fn keeps_saved_link_when_file_is_unchanged() {
        let saved = metadata(Some("https://modrinth.com/project/AANobbMI"), ModSide::Client);
        let kept = carry_saved_modrinth_link(metadata(None, ModSide::Unknown), Some(&saved), true);
        assert_eq!(kept.modrinth_url.as_deref(), Some("https://modrinth.com/project/AANobbMI"));
        assert_eq!(kept.installed_modrinth_version_id.as_deref(), Some("v1"));
        assert!(matches!(kept.side, ModSide::Client));
    }

    #[test]
    fn drops_saved_link_when_file_changed() {
        let saved = metadata(Some("https://modrinth.com/project/AANobbMI"), ModSide::Client);
        let fresh = carry_saved_modrinth_link(metadata(None, ModSide::Unknown), Some(&saved), false);
        assert!(fresh.modrinth_url.is_none());
        assert!(fresh.installed_modrinth_version_id.is_none());
    }
}
