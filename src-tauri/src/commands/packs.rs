use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io;
use std::path::{Path, PathBuf};

use tauri::command;
use uuid::Uuid;

use crate::models::pack_item::{PackItem, PackItemMetadata, PackType, UpdatePackItemMetadataInput};
use crate::services::database::Database;
use crate::services::hash_service::hash_file_sha512;
use crate::services::updates::UpdateService;
use crate::state::with_state;

#[command]
pub async fn scan_pack_items(
    instance_id: String,
    pack_type: String,
) -> Result<Vec<PackItem>, String> {
    let (instance_name, folder) = with_state(|state| {
        let instance = state
            .db
            .get_instance(&instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        Ok((instance.name.clone(), instance.resolved_pack_path(PackType::from_str(&pack_type))))
    })?;
    let kind = PackType::from_str(&pack_type);
    let id = instance_id.clone();
    let scan_folder = folder.clone();
    let found = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<(PackItem, Option<String>)>, String> {
        if !scan_folder.exists() { return Ok(Vec::new()); }
        let mut found = Vec::new();
        for entry in std::fs::read_dir(&scan_folder).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let file_type = entry.file_type().map_err(|e| e.to_string())?;
            if file_type.is_symlink() { continue; }
            let file_path = entry.path().to_string_lossy().to_string();
            let file_name = entry.file_name().to_string_lossy().to_string();
            let is_dir = file_type.is_dir();
            let item = PackItem {
                id: Uuid::new_v4().to_string(),
                instance_id: id.clone(),
                pack_type: kind,
                file_name,
                file_path,
                installed_at: chrono::Utc::now().to_rfc3339(),
                is_dir,
                enabled: true,
                metadata: None,
            };
            let hash = if !is_dir && matches!(entry.path().extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("zip" | "jar")) {
                hash_file_sha512(&entry.path()).ok()
            } else { None };
            found.push((item, hash));
        }
        Ok(found)
    }).await.map_err(|e| e.to_string())??;
    let hashes = found.iter().filter_map(|(_, hash)| hash.clone()).collect::<Vec<_>>();
    let matches = if hashes.is_empty() { Some(Default::default()) } else {
        UpdateService::default().versions_by_file_hashes(&hashes).await.ok()
    };
    with_state(|state| {
        let scanned_paths = found.iter().map(|(item, _)| item.file_path.clone()).collect::<HashSet<_>>();
        for (mut item, hash) in found {
            if let Some(version) = hash.as_ref().and_then(|hash| matches.as_ref()?.get(hash)) {
                item.metadata = Some(PackItemMetadata {
                    display_name: String::new(),
                    author: String::new(),
                    website_url: Some(format!("https://modrinth.com/project/{}", version.project_id)),
                    notes: String::new(),
                    customized: false,
                });
            } else if matches.is_none() {
                item.metadata = state.db.get_pack_item_by_path(&item.instance_id, kind, &item.file_path)
                    .map_err(|e| e.to_string())?.and_then(|existing| existing.metadata);
            }
            state.db.upsert_pack_item(&item).map_err(|e| e.to_string())?;
        }
        let removed = remove_stale_pack_items(&state.db, &instance_id, kind, &folder, &scanned_paths)?;
        let items = state
            .db
            .list_pack_items(&instance_id, kind)
            .map_err(|e| e.to_string())?;
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Scanned {} {} item{}; removed {} stale record{}",
                    items.len(),
                    pack_type_label(kind),
                    if items.len() == 1 { "" } else { "s" },
                    removed,
                    if removed == 1 { "" } else { "s" }
                ),
                Some(&instance_name),
            )
            .map_err(|e| e.to_string())?;
        Ok(items)
    })
}

fn remove_stale_pack_items(
    db: &Database,
    instance_id: &str,
    kind: PackType,
    folder: &Path,
    scanned_paths: &HashSet<String>,
) -> Result<usize, String> {
    let disabled_folder = disabled_pack_folder(folder, kind)?;
    let mut removed = 0;
    for item in db.list_pack_items(instance_id, kind).map_err(|e| e.to_string())? {
        let path = Path::new(&item.file_path);
        let in_configured_folder = path.parent() == Some(folder);
        let in_disabled_folder = path.parent() == Some(disabled_folder.as_path());
        let keep = if item.enabled {
            in_configured_folder && scanned_paths.contains(&item.file_path) && path.exists()
        } else {
            in_disabled_folder && path.exists()
        };
        if !keep {
            db.delete_pack_item_by_path(instance_id, kind, &item.file_path)
                .map_err(|e| e.to_string())?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[command]
pub async fn set_pack_item_enabled(instance_id: String, pack_type: String, file_path: String, enabled: bool) -> Result<(), String> {
    let (instance_name, kind, source, destination, existing) = with_state(|state| {
        let instance = state.db.get_instance(&instance_id).map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let kind = PackType::from_str(&pack_type);
        let active = instance.resolved_pack_path(kind);
        let disabled = disabled_pack_folder(&active, kind)?;
        let source = if enabled {
            validated_pack_path(&disabled, &file_path)?
        } else {
            validated_pack_path(&active, &file_path)?
        };
        let existing = state.db.get_pack_item_by_path(&instance_id, kind, &file_path).map_err(|e| e.to_string())?;
        if enabled && existing.is_none() { return Err("Disabled pack record not found".to_string()); }
        let file_name = existing.as_ref().map(|item| item.file_name.clone())
            .or_else(|| source.file_name().map(|name| name.to_string_lossy().to_string()))
            .ok_or_else(|| "Pack has no file name".to_string())?;
        let destination = if enabled { active.join(file_name) } else { disabled.join(file_name) };
        Ok((instance.name, kind, source, destination, existing))
    })?;
    let source_after = source.clone();
    let destination_after = destination.clone();
    tauri::async_runtime::spawn_blocking(move || {
        move_pack_path(&source, &destination)
    }).await.map_err(|e| e.to_string())??;
    let save_result = with_state(|state| {
        if let Some(existing) = existing {
            state.db.set_pack_item_file_state(&existing.id, &destination_after.to_string_lossy(), enabled).map_err(|e| e.to_string())?;
        } else {
            state.db.upsert_pack_item(&PackItem {
                id: Uuid::new_v4().to_string(), instance_id: instance_id.clone(), pack_type: kind,
                file_name: source_after.file_name().unwrap_or_default().to_string_lossy().to_string(),
                file_path: destination_after.to_string_lossy().to_string(), is_dir: destination_after.is_dir(),
                installed_at: chrono::Utc::now().to_rfc3339(), enabled, metadata: None,
            }).map_err(|e| e.to_string())?;
        }
        Ok(())
    });
    if save_result.is_err() { let _ = std::fs::rename(&destination_after, &source_after); }
    save_result?;
    let _ = with_state(|state| state.db.append_log("info", &format!("{} {}: {}", if enabled { "Enabled" } else { "Disabled" }, pack_type_label(kind), destination_after.file_name().unwrap_or_default().to_string_lossy()), Some(&instance_name)).map_err(|e| e.to_string()));
    Ok(())
}

#[command]
pub async fn delete_pack_item(instance_id: String, pack_type: String, file_path: String) -> Result<(), String> {
    let (instance_name, kind, path) = with_state(|state| {
        let instance = state.db.get_instance(&instance_id).map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let kind = PackType::from_str(&pack_type);
        let path = validated_pack_path_in_instance(&instance.resolved_pack_path(kind), kind, &file_path)?;
        Ok((instance.name, kind, path))
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        delete_pack_path(&path)
    }).await.map_err(|e| e.to_string())??;
    with_state(|state| {
        state.db.delete_pack_item_by_path(&instance_id, kind, &file_path).map_err(|e| e.to_string())?;
        state.db.append_log("info", &format!("Deleted {}: {}", pack_type_label(kind), Path::new(&file_path).file_name().unwrap_or_default().to_string_lossy()), Some(&instance_name)).map_err(|e| e.to_string())
    })
}

#[command]
pub async fn copy_pack_item(instance_id: String, pack_type: String, file_path: String, destination_instance_id: String) -> Result<(), String> {
    if instance_id == destination_instance_id { return Err("Choose another instance".to_string()); }
    let (kind, source, destination, metadata, destination_name) = with_state(|state| {
        let source_instance = state.db.get_instance(&instance_id).map_err(|e| e.to_string())?
            .ok_or_else(|| "Source instance not found".to_string())?;
        let destination_instance = state.db.get_instance(&destination_instance_id).map_err(|e| e.to_string())?
            .ok_or_else(|| "Destination instance not found".to_string())?;
        let kind = PackType::from_str(&pack_type);
        let source = validated_pack_path_in_instance(&source_instance.resolved_pack_path(kind), kind, &file_path)?;
        let name = source.file_name().ok_or_else(|| "Pack has no file name".to_string())?;
        let destination_active = destination_instance.resolved_pack_path(kind);
        if disabled_pack_folder(&destination_active, kind)?.join(name).exists() {
            return Err("A pack with this name already exists in the destination".to_string());
        }
        let destination = destination_active.join(name);
        let metadata = state.db.get_pack_item_by_path(&instance_id, kind, &file_path)
            .map_err(|e| e.to_string())?.and_then(|item| item.metadata);
        Ok((kind, source, destination, metadata, destination_instance.name))
    })?;
    let copied_path = tauri::async_runtime::spawn_blocking(move || {
        copy_pack_path(&source, &destination)?;
        Ok::<_, String>(destination)
    }).await.map_err(|e| e.to_string())??;
    with_state(|state| {
        let file_name = copied_path.file_name().ok_or_else(|| "Pack has no file name".to_string())?
            .to_string_lossy().to_string();
        state.db.upsert_pack_item(&PackItem {
            id: Uuid::new_v4().to_string(), instance_id: destination_instance_id.clone(),
            pack_type: kind, file_name: file_name.clone(), file_path: copied_path.to_string_lossy().to_string(),
            installed_at: chrono::Utc::now().to_rfc3339(), is_dir: copied_path.is_dir(), enabled: true, metadata,
        }).map_err(|e| e.to_string())?;
        let item = state.db.get_pack_item_by_path(&destination_instance_id, kind, &copied_path.to_string_lossy())
            .map_err(|e| e.to_string())?.ok_or_else(|| "Copied pack record not found".to_string())?;
        state.db.set_pack_item_enabled(&item.id, true).map_err(|e| e.to_string())?;
        state.db.append_log("info", &format!("Copied {}: {}", pack_type_label(kind), file_name), Some(&destination_name)).map_err(|e| e.to_string())
    })
}

fn validated_pack_path(folder: &Path, file_path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(file_path);
    let parent = path.parent().ok_or_else(|| "Invalid pack path".to_string())?;
    let folder = folder.canonicalize().map_err(|e| e.to_string())?;
    if parent.canonicalize().map_err(|e| e.to_string())? != folder {
        return Err("Pack is outside its configured folder".to_string());
    }
    let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() { return Err("Pack links are not supported".to_string()); }
    Ok(path)
}

fn disabled_pack_folder(active: &Path, kind: PackType) -> Result<PathBuf, String> {
    let parent = active.parent().ok_or_else(|| "Invalid pack folder".to_string())?;
    Ok(parent.join(".modly-disabled-packs").join(kind.folder_name()))
}

fn validated_pack_path_in_instance(active: &Path, kind: PackType, file_path: &str) -> Result<PathBuf, String> {
    validated_pack_path(active, file_path).or_else(|_| validated_pack_path(&disabled_pack_folder(active, kind)?, file_path))
}

fn copy_pack_path(source: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination.parent().ok_or_else(|| "Invalid destination path".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if destination.exists() { return Err("A pack with this name already exists in the destination".to_string()); }
    if source.is_dir() && parent.canonicalize().map_err(|e| e.to_string())?.starts_with(source.canonicalize().map_err(|e| e.to_string())?) {
        return Err("Destination is inside the source pack".to_string());
    }
    if source.is_file() {
        let mut input = std::fs::File::open(source).map_err(|e| e.to_string())?;
        let mut output = OpenOptions::new().write(true).create_new(true).open(destination).map_err(|e| e.to_string())?;
        if let Err(error) = io::copy(&mut input, &mut output) {
            drop(output);
            let _ = std::fs::remove_file(destination);
            return Err(error.to_string());
        }
        return Ok(());
    }
    std::fs::create_dir(destination).map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        for entry in walkdir::WalkDir::new(source).min_depth(1) {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_type().is_symlink() { return Err("Pack links are not supported".to_string()); }
            let relative = entry.path().strip_prefix(source).map_err(|e| e.to_string())?;
            let target = destination.join(relative);
            if entry.file_type().is_dir() {
                std::fs::create_dir(&target).map_err(|e| e.to_string())?;
            } else {
                let mut input = std::fs::File::open(entry.path()).map_err(|e| e.to_string())?;
                let mut output = OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| e.to_string())?;
                io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_dir_all(destination); }
    result
}

fn delete_pack_path(path: &Path) -> Result<(), String> {
    if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) }
        .map_err(|e| e.to_string())
}

fn move_pack_path(source: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination.parent().ok_or_else(|| "Invalid destination path".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if destination.exists() { return Err("A pack with this name already exists".to_string()); }
    std::fs::rename(source, destination).map_err(|e| e.to_string())
}

#[command]
pub async fn import_pack_files(instance_id: String, pack_type: String, source_paths: Vec<String>) -> Result<(), String> {
    let folder = with_state(|state| {
        let instance = state.db.get_instance(&instance_id).map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        Ok(instance.resolved_pack_path(PackType::from_str(&pack_type)))
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let mut planned = Vec::new();
        let mut names = std::collections::HashSet::new();
        for source in source_paths {
            let source = PathBuf::from(source);
            if !source.is_file() { return Err(format!("Not a file: {}", source.display())); }
            let extension = source.extension().and_then(|ext| ext.to_str()).unwrap_or("");
            if !extension.eq_ignore_ascii_case("zip") && !extension.eq_ignore_ascii_case("jar") {
                return Err(format!("Pack must be a ZIP or JAR file: {}", source.display()));
            }
            let name = source.file_name().ok_or_else(|| "Pack has no file name".to_string())?;
            let destination = folder.join(name);
            if !names.insert(name.to_ascii_lowercase()) || destination.exists() {
                return Err(format!("Pack already exists: {}", Path::new(name).display()));
            }
            planned.push((source, destination));
        }
        for (source, destination) in planned {
            let name = source.file_name().ok_or_else(|| "Pack has no file name".to_string())?;
            let mut input = std::fs::File::open(&source).map_err(|e| e.to_string())?;
            let mut output = OpenOptions::new().write(true).create_new(true).open(&destination)
                .map_err(|e| format!("Could not add {}: {e}", Path::new(name).display()))?;
            if let Err(error) = io::copy(&mut input, &mut output) {
                drop(output);
                let _ = std::fs::remove_file(&destination);
                return Err(format!("Could not copy {}: {error}", Path::new(name).display()));
            }
        }
        Ok::<(), String>(())
    }).await.map_err(|e| e.to_string())?
}

#[command]
pub async fn list_pack_items(
    instance_id: String,
    pack_type: String,
) -> Result<Vec<PackItem>, String> {
    with_state(|state| {
        state
            .db
            .list_pack_items(&instance_id, PackType::from_str(&pack_type))
            .map_err(|e| e.to_string())
    })
}

#[command]
pub async fn toggle_pack_item_enabled(item_id: String, enabled: bool) -> Result<(), String> {
    let item = with_state(|state| state.db.get_pack_item_by_id(&item_id)
        .map_err(|e| e.to_string())?.ok_or_else(|| "Pack item not found".to_string()))?;
    if item.enabled == enabled { return Ok(()); }
    set_pack_item_enabled(item.instance_id, item.pack_type.as_str().to_string(), item.file_path, enabled).await
}

#[command]
pub async fn update_pack_item_metadata(
    input: UpdatePackItemMetadataInput,
) -> Result<PackItem, String> {
    with_state(|state| {
        let updated = state
            .db
            .update_pack_item_metadata(&input)
            .map_err(|e| e.to_string())?;
        let instance_name = state
            .db
            .get_instance(&updated.instance_id)
            .map_err(|e| e.to_string())?
            .map(|instance| instance.name);
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Updated {} metadata: {}",
                    pack_type_label(updated.pack_type),
                    updated.file_name
                ),
                instance_name.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok(updated)
    })
}

fn pack_type_label(pack_type: PackType) -> &'static str {
    match pack_type {
        PackType::ResourcePack => "resource pack",
        PackType::ShaderPack => "shader pack",
        PackType::Datapack => "datapack",
    }
}

#[cfg(test)]
mod tests {
    use super::{copy_pack_path, delete_pack_path, disabled_pack_folder, move_pack_path, remove_stale_pack_items, validated_pack_path};
    use crate::models::instance::{CreateInstanceInput, LoaderType};
    use crate::models::pack_item::{PackItem, PackType};
    use crate::services::database::Database;
    use std::collections::HashSet;
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn scan_reconciles_only_the_configured_folder_and_keeps_existing_disabled_packs() {
        let root = std::env::temp_dir().join(format!("modly-pack-reconcile-{}", Uuid::new_v4()));
        let configured = root.join("configured-resourcepacks");
        let old_folder = root.join("old-resourcepacks");
        let disabled = disabled_pack_folder(&configured, PackType::ResourcePack).unwrap();
        fs::create_dir_all(&configured).unwrap();
        fs::create_dir_all(&old_folder).unwrap();
        fs::create_dir_all(&disabled).unwrap();
        let current = configured.join("current.zip");
        let old = old_folder.join("old.zip");
        let missing = configured.join("missing.zip");
        let disabled_pack = disabled.join("disabled.zip");
        for path in [&current, &old, &disabled_pack] { fs::write(path, b"pack").unwrap(); }

        let db = Database::new(root.join("db")).unwrap();
        let instance = db.create_instance(CreateInstanceInput {
            name: "Pack paths".into(), game_dir: root.to_string_lossy().to_string(),
            loader: LoaderType::Fabric, mc_version: None,
        }).unwrap();
        for (path, enabled) in [(&current, true), (&old, true), (&missing, true), (&disabled_pack, false)] {
            db.upsert_pack_item(&PackItem {
                id: Uuid::new_v4().to_string(), instance_id: instance.id.clone(),
                pack_type: PackType::ResourcePack,
                file_name: path.file_name().unwrap().to_string_lossy().to_string(),
                file_path: path.to_string_lossy().to_string(),
                installed_at: chrono::Utc::now().to_rfc3339(),
                is_dir: false, enabled, metadata: None,
            }).unwrap();
        }

        let scanned = HashSet::from([current.to_string_lossy().to_string()]);
        assert_eq!(remove_stale_pack_items(&db, &instance.id, PackType::ResourcePack, &configured, &scanned).unwrap(), 2);
        let remaining = db.list_pack_items(&instance.id, PackType::ResourcePack).unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().any(|item| item.file_path == current.to_string_lossy().as_ref()));
        assert!(remaining.iter().any(|item| item.file_path == disabled_pack.to_string_lossy().as_ref() && !item.enabled));
        assert!(old.exists());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copy_pack_keeps_source_and_rejects_existing_destination() {
        let root = std::env::temp_dir().join(format!("modly-pack-copy-{}", Uuid::new_v4()));
        let source_root = root.join("source");
        let target_root = root.join("target");
        let source = source_root.join("my-pack");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("pack.mcmeta"), b"metadata").unwrap();
        fs::create_dir_all(&target_root).unwrap();
        let destination = target_root.join("my-pack");

        assert_eq!(validated_pack_path(&source_root, &source.to_string_lossy()).unwrap(), source);
        assert!(validated_pack_path(&target_root, &source.to_string_lossy()).is_err());
        copy_pack_path(&source, &destination).unwrap();
        assert_eq!(fs::read(source.join("pack.mcmeta")).unwrap(), b"metadata");
        assert_eq!(fs::read(destination.join("pack.mcmeta")).unwrap(), b"metadata");
        assert!(copy_pack_path(&source, &destination).is_err());
        delete_pack_path(&destination).unwrap();
        assert!(!destination.exists());
        assert!(source.join("pack.mcmeta").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn disable_and_enable_moves_pack_directory_out_of_active_folder() {
        let root = std::env::temp_dir().join(format!("modly-pack-toggle-{}", Uuid::new_v4()));
        let active = root.join("datapacks");
        let source = active.join("my-pack");
        let disabled_root = root.join(".modly-disabled-packs/datapacks");
        let disabled = disabled_root.join("my-pack");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("pack.mcmeta"), b"metadata").unwrap();

        move_pack_path(&source, &disabled).unwrap();
        assert!(!source.exists());
        assert!(disabled.join("pack.mcmeta").exists());
        assert!(validated_pack_path(&active, &disabled.to_string_lossy()).is_err());
        move_pack_path(&disabled, &source).unwrap();
        assert!(source.join("pack.mcmeta").exists());
        assert!(!disabled.exists());
        let archive = active.join("archive.zip");
        let held_archive = disabled_root.join("archive.zip");
        fs::write(&archive, b"zip").unwrap();
        move_pack_path(&archive, &held_archive).unwrap();
        assert!(!archive.exists());
        assert_eq!(fs::read(&held_archive).unwrap(), b"zip");
        assert!(move_pack_path(&source, &disabled).is_ok());
        assert!(move_pack_path(&held_archive, &archive).is_ok());
        assert_eq!(fs::read(&archive).unwrap(), b"zip");
        fs::remove_dir_all(root).unwrap();
    }
}
