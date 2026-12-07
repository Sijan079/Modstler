use tauri::{command, AppHandle, Emitter};

use crate::models::instance::{
    CreateInstanceInput, ExportInstanceZipInput, ExportModsZipInput, Instance, LoaderType,
    UpdateInstanceInput,
};
use crate::models::pack_item::PackType;
use crate::services::scanner::infer_instance_metadata;
use crate::services::zip_service::{
    create_instance_export_zip, create_mods_only_export_zip, filter_mods_for_export,
    import_modpack_zip, read_imported_instance_metadata, ModExportFilter,
};
use crate::state::with_state;

#[command]
pub async fn list_instances() -> Result<Vec<Instance>, String> {
    with_state(|state| state.db.list_instances().map_err(|e| e.to_string()))
}

#[command]
pub async fn get_instance(id: String) -> Result<Option<Instance>, String> {
    with_state(|state| state.db.get_instance(&id).map_err(|e| e.to_string()))
}

#[command]
pub async fn create_instance(input: CreateInstanceInput) -> Result<Instance, String> {
    with_state(|state| {
        std::fs::create_dir_all(&input.game_dir).map_err(|e| e.to_string())?;
        for folder in [
            "mods",
            "resourcepacks",
            "shaderpacks",
            "datapacks",
            "config",
        ] {
            std::fs::create_dir_all(std::path::Path::new(&input.game_dir).join(folder))
                .map_err(|e| e.to_string())?;
        }
        let fallback_name = std::path::Path::new(&input.game_dir)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.trim().is_empty())
            .unwrap_or("Minecraft Instance")
            .to_string();
        let created = state
            .db
            .create_instance(CreateInstanceInput {
                name: if input.name.trim().is_empty() {
                    fallback_name
                } else {
                    input.name
                },
                game_dir: input.game_dir.clone(),
                loader: input.loader,
                mc_version: input.mc_version,
            })
            .map_err(|e| e.to_string())?;
        let guess = infer_instance_metadata(std::path::Path::new(&input.game_dir));

        let saved = state
            .db
            .update_instance(UpdateInstanceInput {
                id: created.id,
                name: Some(guess.name),
                game_dir: None,
                loader: Some(guess.loader),
                mc_version: guess.mc_version,
                resource_packs_path: None,
                shader_packs_path: None,
                data_packs_path: None,
                config_path: None,
            })
            .map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!("Created instance: {}", saved.name),
                Some(&saved.name),
            )
            .map_err(|e| e.to_string())?;
        Ok(saved)
    })
}

#[command]
pub async fn update_instance(input: UpdateInstanceInput) -> Result<Instance, String> {
    with_state(|state| {
        let instance = state.db.update_instance(input).map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!("Updated instance: {}", instance.name),
                Some(&instance.name),
            )
            .map_err(|e| e.to_string())?;
        Ok(instance)
    })
}

fn emit_file_progress(app: &AppHandle, job_id: &str, processed: u64, total: u64, current_file: &str) {
    let _ = app.emit("modly:instance-file-progress", serde_json::json!({
        "jobId": job_id,
        "processed": processed,
        "total": total,
        "currentFile": current_file,
    }));
}

/// Emits file progress at most every 100 ms, plus the first and last update.
fn throttled_file_progress(app: AppHandle, job_id: String) -> impl FnMut(u64, u64, &str) + Send + 'static {
    let mut last_emit = std::time::Instant::now();
    move |processed, total, file| {
        if processed == 0 || processed == total || last_emit.elapsed() >= std::time::Duration::from_millis(100) {
            emit_file_progress(&app, &job_id, processed, total, file);
            last_emit = std::time::Instant::now();
        }
    }
}

fn remove_instance_directory(
    root: &std::path::Path,
    mut progress: impl FnMut(u64, u64, &str),
) -> Result<(), String> {
    let mut total = 0;
    for entry in walkdir::WalkDir::new(root) {
        entry.map_err(|error| error.to_string())?;
        total += 1;
    }
    progress(0, total, "");
    for (index, entry) in walkdir::WalkDir::new(root).contents_first(true).into_iter().enumerate() {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.file_type().is_dir() || (entry.file_type().is_symlink() && entry.path().is_dir()) {
            std::fs::remove_dir(entry.path()).map_err(|error| error.to_string())?;
        } else {
            std::fs::remove_file(entry.path()).map_err(|error| error.to_string())?;
        }
        progress(index as u64 + 1, total, &name);
    }
    Ok(())
}

#[cfg(test)]
mod progress_tests {
    use super::remove_instance_directory;

    #[test]
    fn deletion_reports_each_removed_entry() {
        let root = std::env::temp_dir().join(format!("modly-delete-progress-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("mods")).unwrap();
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::write(root.join("mods/example.jar"), b"mod").unwrap();
        let mut progress = Vec::new();

        remove_instance_directory(&root, |processed, total, _| progress.push((processed, total))).unwrap();

        assert_eq!(progress.first(), Some(&(0, 4)));
        assert_eq!(progress.last(), Some(&(4, 4)));
        assert!(!root.exists());
    }
}

#[command]
pub async fn delete_instance(id: String, delete_files: bool, job_id: String, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let instance = state
            .db
            .get_instance(&id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        if delete_files {
            if std::path::Path::new(&instance.game_dir).exists() {
                let mut last_emit = std::time::Instant::now();
                remove_instance_directory(std::path::Path::new(&instance.game_dir), |processed, total, file| {
                    if processed == 0 || processed == total || last_emit.elapsed() >= std::time::Duration::from_millis(100) {
                        emit_file_progress(&app, &job_id, processed, total, file);
                        last_emit = std::time::Instant::now();
                    }
                })?;
            }
        } else {
            emit_file_progress(&app, &job_id, 0, 1, "");
        }
        state.db.delete_instance(&id).map_err(|e| e.to_string())?;
        if !delete_files {
            emit_file_progress(&app, &job_id, 1, 1, "");
        }
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Deleted instance{}: {}",
                    if delete_files { " and files" } else { "" },
                    instance.name
                ),
                None,
            )
            .map_err(|e| e.to_string())
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn duplicate_instance(
    id: String,
    new_name: String,
    new_game_dir: String,
    job_id: String,
    app: AppHandle,
) -> Result<Instance, String> {
    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let mut last_emit = std::time::Instant::now();
        let instance = state
            .db
            .duplicate_instance(&id, &new_name, &new_game_dir, |processed, total, file| {
                if processed == 0 || processed == total || last_emit.elapsed() >= std::time::Duration::from_millis(100) {
                    emit_file_progress(&app, &job_id, processed, total, file);
                    last_emit = std::time::Instant::now();
                }
            })
            .map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!("Duplicated instance: {}", instance.name),
                Some(&instance.name),
            )
            .map_err(|e| e.to_string())?;
        Ok(instance)
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn export_instance_zip(input: ExportInstanceZipInput, job_id: String, app: AppHandle) -> Result<(), String> {
    write_instance_export(input, throttled_file_progress(app, job_id)).await
}

async fn write_instance_export(
    input: ExportInstanceZipInput,
    mut report: impl FnMut(u64, u64, &str) + Send + 'static,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let instance = state
            .db
            .get_instance(&input.instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mods = state
            .db
            .list_mods(&input.instance_id)
            .map_err(|e| e.to_string())?;
        let filtered_mod_paths = filter_mods_for_export(
            &mods,
            &ModExportFilter {
                mod_audience: input.mod_audience,
                mod_category_id: input.mod_category_id.clone(),
                mod_state: input.mod_state,
            },
        )
        .into_iter()
        .map(|mod_file| std::path::PathBuf::from(&mod_file.file_path))
        .collect::<Vec<_>>();

        let export_options = crate::services::zip_service::InstanceExportOptions {
            include_mods: input.include_mods,
            include_configs: input.include_configs,
            include_resource_packs: input.include_resource_packs,
            include_shader_packs: input.include_shader_packs,
            include_datapacks: input.include_datapacks,
            include_manifest: input.include_manifest,
        };

        let manifest = crate::services::zip_service::InstanceExportManifest {
            format_version: 1,
            instance_name: instance.name.clone(),
            loader: instance.loader.as_str().to_string(),
            minecraft_version: instance.mc_version.clone(),
            sections: export_options.clone(),
            resolved_source_paths: crate::services::zip_service::InstanceExportResolvedPaths {
                mods: std::path::Path::new(&instance.game_dir)
                    .join("mods")
                    .to_string_lossy()
                    .to_string(),
                config: instance
                    .resolved_config_path()
                    .to_string_lossy()
                    .to_string(),
                resourcepacks: instance
                    .resolved_pack_path(PackType::ResourcePack)
                    .to_string_lossy()
                    .to_string(),
                shaderpacks: instance
                    .resolved_pack_path(PackType::ShaderPack)
                    .to_string_lossy()
                    .to_string(),
                datapacks: instance
                    .resolved_pack_path(PackType::Datapack)
                    .to_string_lossy()
                    .to_string(),
            },
            configured_overrides: crate::services::zip_service::InstanceExportOverrides {
                resource_packs_path: instance.resource_packs_path.clone(),
                shader_packs_path: instance.shader_packs_path.clone(),
                data_packs_path: instance.data_packs_path.clone(),
                config_path: instance.config_path.clone(),
            },
        };

        create_instance_export_zip(
            &instance,
            std::path::Path::new(&input.output_path),
            &filtered_mod_paths,
            &export_options,
            &manifest,
            &mut report,
        )
        .map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!("Exported instance ZIP: {}", instance.name),
                Some(&instance.name),
            )
            .map_err(|e| e.to_string())
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn export_mods_zip(input: ExportModsZipInput, job_id: String, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || with_state(|state| {
        let instance = state
            .db
            .get_instance(&input.instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mods = state
            .db
            .list_mods(&input.instance_id)
            .map_err(|e| e.to_string())?;
        let filtered_mod_paths = filter_mods_for_export(
            &mods,
            &ModExportFilter {
                mod_audience: input.mod_audience,
                mod_category_id: input.mod_category_id.clone(),
                mod_state: input.mod_state,
            },
        )
        .into_iter()
        .map(|mod_file| std::path::PathBuf::from(&mod_file.file_path))
        .collect::<Vec<_>>();

        create_mods_only_export_zip(
            std::path::Path::new(&input.output_path),
            &std::path::Path::new(&instance.game_dir).join("mods"),
            &filtered_mod_paths,
            &mut throttled_file_progress(app, job_id),
        )
        .map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!("Exported mods ZIP: {}", instance.name),
                Some(&instance.name),
            )
            .map_err(|e| e.to_string())
    }))
    .await
    .map_err(|error| error.to_string())?
}

#[command]
pub async fn import_instance_zip(
    name: String,
    archive_path: String,
    dest_parent: String,
) -> Result<Instance, String> {
    with_state(|state| {
        let dest_dir = format!(
            "{}/{}",
            dest_parent.trim_end_matches(['/', '\\']),
            name.replace(' ', "_")
        );
        import_modpack_zip(
            std::path::Path::new(&archive_path),
            std::path::Path::new(&dest_dir),
        )
        .map_err(|e| e.to_string())?;

        let imported_metadata = read_imported_instance_metadata(std::path::Path::new(&dest_dir))
            .map_err(|e| e.to_string())?;

        let created = state
            .db
            .create_instance(CreateInstanceInput {
                name: imported_metadata
                    .as_ref()
                    .map(|metadata| metadata.name.clone())
                    .unwrap_or(name),
                game_dir: dest_dir.clone(),
                loader: imported_metadata
                    .as_ref()
                    .map(|metadata| LoaderType::from_str(&metadata.loader))
                    .unwrap_or(LoaderType::Unknown),
                mc_version: imported_metadata
                    .as_ref()
                    .and_then(|metadata| metadata.minecraft_version.clone()),
            })
            .map_err(|e| e.to_string())?;

        if let Some(metadata) = imported_metadata {
            return state
                .db
                .update_instance(UpdateInstanceInput {
                    id: created.id,
                    name: None,
                    game_dir: None,
                    loader: None,
                    mc_version: metadata.minecraft_version,
                    resource_packs_path: Some(metadata.resource_packs_path),
                    shader_packs_path: Some(metadata.shader_packs_path),
                    data_packs_path: Some(metadata.data_packs_path),
                    config_path: Some(metadata.config_path),
                })
                .map_err(|e| e.to_string());
        }

        Ok(created)
    })
}

#[command]
pub async fn backup_instance(instance_id: String, output_path: String) -> Result<(), String> {
    write_instance_export(ExportInstanceZipInput {
        instance_id,
        output_path,
        include_mods: true,
        include_configs: true,
        include_resource_packs: true,
        include_shader_packs: true,
        include_datapacks: true,
        include_manifest: true,
        mod_audience: crate::models::instance::ExportModAudience::Any,
        mod_category_id: None,
        mod_state: crate::models::instance::ExportModState::Enabled,
    }, |_, _, _| {})
    .await
}
