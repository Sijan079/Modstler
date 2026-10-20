use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::services::scanner::scan_mods_directory;
use crate::state::with_state;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigTreeNode {
    name: String,
    path: String,
    is_dir: bool,
    children: Vec<ConfigTreeNode>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnusedConfigCandidate {
    name: String,
    path: String,
    mod_id: String,
    is_dir: bool,
    file_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigScanResult {
    tree: Vec<ConfigTreeNode>,
    unused: Vec<UnusedConfigCandidate>,
    needs_mod_scan: bool,
}

struct ConfigScanContext {
    path: PathBuf,
    seen_ids: HashSet<String>,
    installed_ids: HashSet<String>,
    needs_mod_scan: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigRemovalResult {
    removed: Vec<String>,
    errors: Vec<String>,
}

static SCAN_JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn scan_jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    SCAN_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigScanProgress {
    job_id: String,
    processed: usize,
    current_file: String,
}

fn build_tree(
    path: &Path,
    progress: Option<(&AppHandle, &str, &AtomicBool, &mut usize)>,
) -> Result<ConfigTreeNode, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    let is_dir = metadata.is_dir();
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string();

    let mut children = Vec::new();
    if is_dir {
        let mut entries = fs::read_dir(path)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        entries.sort_by_key(|entry| {
            let is_file = entry.file_type().map(|kind| kind.is_file()).unwrap_or(true);
            (is_file, entry.file_name().to_string_lossy().to_lowercase())
        });

        let mut progress = progress;
        for entry in entries {
            if let Some((app, job_id, cancelled, processed)) = progress.as_mut() {
                if cancelled.load(Ordering::Relaxed) {
                    return Err("Scan canceled".to_string());
                }
                **processed += 1;
                let _ = app.emit(
                    "modly:config-scan-progress",
                    ConfigScanProgress {
                        job_id: (*job_id).to_string(),
                        processed: **processed,
                        current_file: entry.file_name().to_string_lossy().to_string(),
                    },
                );
            }
            children.push(build_tree(
                &entry.path(),
                progress
                    .as_mut()
                    .map(|(app, job_id, cancelled, processed)| {
                        (*app, *job_id, *cancelled, &mut **processed)
                    }),
            )?);
        }
    }

    Ok(ConfigTreeNode {
        name,
        path: path.to_string_lossy().to_string(),
        is_dir,
        children,
    })
}

/// Scans the resolved config directory and returns a file tree.
#[tauri::command]
pub async fn scan_config_tree(config_path: String) -> Result<Vec<ConfigTreeNode>, String> {
    let config_path: PathBuf = PathBuf::from(&config_path);
    if !config_path.exists() {
        return Ok(Vec::new());
    }

    let root = build_tree(&config_path, None)?;
    Ok(root.children)
}

/// Scans one instance's config folder while reporting progress to the worker UI.
#[tauri::command]
pub async fn scan_config_tree_job(
    instance_id: String,
    job_id: String,
    app: AppHandle,
) -> Result<ConfigScanResult, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    scan_jobs()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(job_id.clone(), cancelled.clone());
    let result = tauri::async_runtime::spawn_blocking({
        let job_id = job_id.clone();
        move || {
            let context = config_scan_context(&instance_id)?;
            if !context.path.exists() {
                return Ok(ConfigScanResult {
                    tree: Vec::new(),
                    unused: Vec::new(),
                    needs_mod_scan: context.needs_mod_scan,
                });
            }
            let mut processed = 0;
            let tree = build_tree(
                &context.path,
                Some((&app, &job_id, &cancelled, &mut processed)),
            )?;
            if cancelled.load(Ordering::Relaxed) {
                return Err("Scan canceled".to_string());
            }
            let unused = if context.needs_mod_scan {
                Vec::new()
            } else {
                unused_config_candidates(&tree.children, &context.seen_ids, &context.installed_ids)
            };
            Ok(ConfigScanResult {
                tree: tree.children,
                unused,
                needs_mod_scan: context.needs_mod_scan,
            })
        }
    })
    .await
    .map_err(|e| e.to_string());
    scan_jobs()
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&job_id);
    result?
}

fn config_scan_context(instance_id: &str) -> Result<ConfigScanContext, String> {
    with_state(|state| {
        let instance = state
            .db
            .get_instance(instance_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Instance not found".to_string())?;
        let mods = state.db.list_mods(instance_id).map_err(|e| e.to_string())?;
        state
            .db
            .remember_config_mod_ids(instance_id, &mods)
            .map_err(|e| e.to_string())?;
        let seen_ids = state
            .db
            .list_config_mod_ids(instance_id)
            .map_err(|e| e.to_string())?;
        let installed_ids = mods
            .iter()
            .filter(|mod_file| Path::new(&mod_file.file_path).exists())
            .filter_map(|mod_file| mod_file.metadata.as_ref())
            .flat_map(|metadata| {
                metadata
                    .mod_id
                    .iter()
                    .chain(metadata.provided_mod_ids.iter())
            })
            .map(|id| id.trim().to_ascii_lowercase())
            .collect();
        let known_paths: HashSet<PathBuf> = mods
            .iter()
            .map(|mod_file| PathBuf::from(&mod_file.file_path))
            .collect();
        let needs_mod_scan = scan_mods_directory(&Path::new(&instance.game_dir).join("mods"))
            .map_err(|error| error.to_string())?
            .iter()
            .any(|path| !known_paths.contains(path));
        Ok(ConfigScanContext {
            path: instance.resolved_config_path(),
            seen_ids,
            installed_ids,
            needs_mod_scan,
        })
    })
}

fn config_owner_keys(name: &str, is_dir: bool) -> Vec<String> {
    let stem = if is_dir {
        name
    } else {
        let Some(extension) = Path::new(name).extension().and_then(|part| part.to_str()) else {
            return Vec::new();
        };
        let extension = extension.to_ascii_lowercase();
        if !matches!(
            extension.as_str(),
            "toml" | "json" | "json5" | "cfg" | "conf" | "properties" | "yaml" | "yml"
        ) {
            return Vec::new();
        }
        let Some(stem) = Path::new(name).file_stem().and_then(|part| part.to_str()) else {
            return Vec::new();
        };
        stem
    };
    let stem = stem.to_ascii_lowercase();
    if stem.is_empty() {
        return Vec::new();
    }
    let mut keys = vec![stem.clone()];
    if is_dir {
        return keys;
    }
    if let Some(owner) = [
        "-client", "-common", "-server", "_client", "_common", "_server", ".client", ".common",
        ".server",
    ]
    .iter()
    .find_map(|suffix| stem.strip_suffix(suffix))
    {
        if !owner.is_empty() {
            keys.push(owner.to_string());
        }
    }
    keys
}

fn unused_config_candidates(
    nodes: &[ConfigTreeNode],
    seen_ids: &HashSet<String>,
    installed_ids: &HashSet<String>,
) -> Vec<UnusedConfigCandidate> {
    nodes
        .iter()
        .filter_map(|node| {
            let keys = config_owner_keys(&node.name, node.is_dir);
            if keys.iter().any(|id| installed_ids.contains(id)) {
                return None;
            }
            let mod_id = keys.into_iter().find(|id| seen_ids.contains(id))?;
            Some(UnusedConfigCandidate {
                name: node.name.clone(),
                path: node.path.clone(),
                mod_id,
                is_dir: node.is_dir,
                file_count: count_config_files(node),
            })
        })
        .collect()
}

fn count_config_files(node: &ConfigTreeNode) -> usize {
    if node.is_dir {
        node.children.iter().map(count_config_files).sum()
    } else {
        1
    }
}

/// Removes only reviewed root entries still linked to a no-longer-installed mod ID.
#[tauri::command]
pub async fn remove_unused_config_items(
    instance_id: String,
    paths: Vec<String>,
) -> Result<ConfigRemovalResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        remove_unused_config_items_inner(&instance_id, paths)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn remove_unused_config_items_inner(
    instance_id: &str,
    paths: Vec<String>,
) -> Result<ConfigRemovalResult, String> {
    let context = config_scan_context(instance_id)?;
    if context.needs_mod_scan {
        return Err("Scan Mods before removing leftover configs".to_string());
    }
    let root = build_tree(&context.path, None)?;
    let candidates =
        unused_config_candidates(&root.children, &context.seen_ids, &context.installed_ids);
    let allowed: HashSet<String> = candidates
        .into_iter()
        .map(|candidate| candidate.path)
        .collect();
    let mut result = ConfigRemovalResult {
        removed: Vec::new(),
        errors: Vec::new(),
    };
    for path in paths {
        if !allowed.contains(&path) {
            result
                .errors
                .push(format!("{path}: no longer eligible for removal"));
            continue;
        }
        let target = Path::new(&path);
        let removal = fs::symlink_metadata(target).and_then(|metadata| {
            if metadata.file_type().is_symlink() {
                return Err(std::io::Error::other(
                    "Symbolic links cannot be removed here",
                ));
            }
            if metadata.is_dir() {
                fs::remove_dir_all(target)
            } else {
                fs::remove_file(target)
            }
        });
        match removal {
            Ok(()) => {
                append_config_log("Removed unused config", &path);
                result.removed.push(path);
            }
            Err(error) => result
                .errors
                .push(format!("{}: {error}", config_item_name(&path))),
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn cancel_config_scan(job_id: String) -> Result<(), String> {
    if let Some(cancelled) = scan_jobs().lock().map_err(|e| e.to_string())?.get(&job_id) {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Reads the contents of a configuration file.
#[tauri::command]
pub async fn read_config_file(path: String) -> Result<String, String> {
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(content)
}

/// Writes the given content to a configuration file, overwriting it if it exists.
#[tauri::command]
pub async fn write_config_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| e.to_string())?;
    append_config_log("Saved config file", &path);
    Ok(())
}

/// Creates a new empty configuration file at the specified path.
#[tauri::command]
pub async fn create_config_file(path: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, "").map_err(|e| e.to_string())?;
    append_config_log("Created config file", &path);
    Ok(())
}

/// Creates a new configuration folder at the specified path.
#[tauri::command]
pub async fn create_config_folder(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    append_config_log("Created config folder", &path);
    Ok(())
}

/// Renames or moves a configuration file or folder.
#[tauri::command]
pub async fn rename_config_item(old_path: String, new_path: String) -> Result<(), String> {
    fs::rename(&old_path, &new_path).map_err(|e| e.to_string())?;
    with_state(|state| {
        state
            .db
            .append_log(
                "info",
                &format!(
                    "Renamed config item: {} to {}",
                    config_item_name(&old_path),
                    config_item_name(&new_path)
                ),
                None,
            )
            .map_err(|error| error.to_string())
    })
    .ok();
    Ok(())
}

/// Deletes a configuration file or folder.
#[tauri::command]
pub async fn delete_config_item(path: String) -> Result<(), String> {
    let metadata = fs::metadata(&path).map_err(|e| e.to_string())?;
    if metadata.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
        append_config_log("Deleted config folder", &path);
    } else {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
        append_config_log("Deleted config file", &path);
    }
    Ok(())
}

fn append_config_log(action: &str, path: &str) {
    with_state(|state| {
        state
            .db
            .append_log(
                "info",
                &format!("{action}: {}", config_item_name(path)),
                None,
            )
            .map_err(|error| error.to_string())
    })
    .ok();
}

fn config_item_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(path)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggests_only_recorded_removed_mod_configs() {
        let node = |name: &str, is_dir: bool| ConfigTreeNode {
            name: name.to_string(),
            path: format!("/config/{name}"),
            is_dir,
            children: Vec::new(),
        };
        let nodes = vec![
            node("oldmod-client.toml", false),
            node("oldmod", true),
            node("active.json", false),
            node("untracked.cfg", false),
            node("oldmod-notes.txt", false),
        ];
        let seen = HashSet::from(["oldmod".to_string(), "active".to_string()]);
        let installed = HashSet::from(["active".to_string()]);

        let candidates = unused_config_candidates(&nodes, &seen, &installed);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].name, "oldmod-client.toml");
        assert_eq!(candidates[1].name, "oldmod");
    }

    #[test]
    fn matches_common_config_suffixes_without_guessing_prefixes() {
        assert_eq!(
            config_owner_keys("ExampleMod.common.json5", false),
            vec!["examplemod.common", "examplemod"]
        );
        assert_eq!(
            config_owner_keys("examplemod_server.cfg", false),
            vec!["examplemod_server", "examplemod"]
        );
        assert_eq!(
            config_owner_keys("examplemod-addon.toml", false),
            vec!["examplemod-addon"]
        );
        assert!(config_owner_keys("examplemod.log", false).is_empty());
    }

    #[test]
    fn installed_exact_id_takes_priority_over_removed_prefix() {
        let nodes = vec![ConfigTreeNode {
            name: "foo-client.toml".to_string(),
            path: "/config/foo-client.toml".to_string(),
            is_dir: false,
            children: Vec::new(),
        }];
        let seen = HashSet::from(["foo".to_string(), "foo-client".to_string()]);
        let installed = HashSet::from(["foo-client".to_string()]);
        assert!(unused_config_candidates(&nodes, &seen, &installed).is_empty());
    }
}
