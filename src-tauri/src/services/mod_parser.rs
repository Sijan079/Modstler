use std::collections::BTreeSet;
use std::io::{Cursor, Read};
use std::path::Path;

use anyhow::{Context, Result};
use serde::Deserialize;
use zip::ZipArchive;

use crate::models::mod_metadata::{LoaderKind, ModDependency, ModMetadata, ModSide};

pub fn parse_mod_jar(path: &Path) -> Result<ModMetadata> {
    Ok(parse_mod_jar_observed(path)?
        .map(|(metadata, _)| metadata)
        .unwrap_or_else(|| fallback_metadata(path)))
}

pub fn parse_mod_jar_for_loader(path: &Path, loader: LoaderKind) -> Result<ModMetadata> {
    Ok(parse_mod_jar_observed_for_loader(path, loader)?
        .map(|(metadata, _)| metadata)
        .unwrap_or_else(|| fallback_metadata(path)))
}

/// Returns only facts found in a supported manifest. Missing manifests stay unknown.
pub fn parse_mod_jar_observed(path: &Path) -> Result<Option<(ModMetadata, &'static str)>> {
    parse_mod_jar_observed_for_loader(path, LoaderKind::Unknown)
}

pub fn parse_mod_jar_observed_for_loader(
    path: &Path,
    loader: LoaderKind,
) -> Result<Option<(ModMetadata, &'static str)>> {
    let file = std::fs::File::open(path)
        .with_context(|| format!("Failed to open mod jar: {}", path.display()))?;
    let mut archive = ZipArchive::new(file)?;

    for manifest in manifest_order(loader) {
        if !archive.file_names().any(|name| name == manifest) {
            continue;
        }
        let metadata = match manifest {
            "fabric.mod.json" => try_parse_fabric(&mut archive)?,
            "META-INF/neoforge.mods.toml" | "META-INF/mods.toml" => {
                try_parse_neoforge_forge(&mut archive)?
            }
            _ => try_parse_legacy_mcmod(&mut archive)?,
        };
        let mut metadata = metadata
            .with_context(|| format!("Could not read manifest {manifest} in {}", path.display()))?;
        let mut embedded_paths = archive
            .file_names()
            .filter(|name| name.starts_with("META-INF/jarjar/") && name.ends_with(".jar"))
            .map(str::to_string)
            .collect::<BTreeSet<_>>();
        for dependency in &metadata.dependencies {
            if dependency.kind == "embedded" {
                embedded_paths.insert(dependency.mod_id.clone());
            }
        }
        let mut jarjar_metadata = String::new();
        if read_zip_entry(
            &mut archive,
            "META-INF/jarjar/metadata.json",
            &mut jarjar_metadata,
        )
        .is_ok()
        {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&jarjar_metadata) {
                if let Some(jars) = value.get("jars").and_then(|jars| jars.as_array()) {
                    for jar in jars {
                        if let Some(path) = jar.get("path").and_then(|path| path.as_str()) {
                            if path.ends_with(".jar") {
                                embedded_paths.insert(path.to_string());
                            }
                        }
                    }
                }
            }
        }
        metadata.dependencies.retain(|dependency| dependency.kind != "embedded");
        let mut embedded_ids = BTreeSet::new();
        for embedded in embedded_paths {
            embedded_ids.extend(embedded_mod_ids(&mut archive, &embedded, metadata.loader));
        }
        for embedded_id in embedded_ids {
            metadata.dependencies.push(ModDependency {
                mod_id: embedded_id,
                version_range: None,
                kind: "embedded".to_string(),
                side: None,
            });
        }
        metadata
            .dependencies
            .sort_by(|left, right| (&left.kind, &left.mod_id).cmp(&(&right.kind, &right.mod_id)));
        return Ok(Some((finalize_metadata(metadata, path), manifest)));
    }
    Ok(wrapper_jar_metadata(&mut archive, loader).map(|(metadata, manifest)| (finalize_metadata(metadata, path), manifest)))
}

/// Some mods ship as a wrapper with no manifest of their own (e.g. Kotlin for Forge): the mod and
/// its libraries are bundled under META-INF/jarjar. Use the first bundled jar that has a Forge or
/// NeoForge manifest as the mod, and record any other bundled mods as provided IDs.
fn wrapper_jar_metadata(
    archive: &mut ZipArchive<std::fs::File>,
    loader: LoaderKind,
) -> Option<(ModMetadata, &'static str)> {
    let nested_paths = archive
        .file_names()
        .filter(|name| name.starts_with("META-INF/jarjar/") && name.ends_with(".jar"))
        .map(str::to_string)
        .collect::<BTreeSet<_>>();
    let manifests: [(&'static str, LoaderKind); 2] = match loader {
        LoaderKind::Forge => [
            ("META-INF/mods.toml", LoaderKind::Forge),
            ("META-INF/neoforge.mods.toml", LoaderKind::NeoForge),
        ],
        _ => [
            ("META-INF/neoforge.mods.toml", LoaderKind::NeoForge),
            ("META-INF/mods.toml", LoaderKind::Forge),
        ],
    };
    let mut found: Option<(ModMetadata, &'static str)> = None;
    for nested_path in nested_paths {
        let mut bytes = Vec::new();
        let Ok(mut entry) = archive.by_name(&nested_path) else {
            continue;
        };
        if entry.read_to_end(&mut bytes).is_err() {
            continue;
        }
        drop(entry);
        let Ok(mut nested) = ZipArchive::new(Cursor::new(bytes)) else {
            continue;
        };
        for (manifest, default_loader) in manifests {
            let mut content = String::new();
            let Ok(mut file) = nested.by_name(manifest) else {
                continue;
            };
            if file.read_to_string(&mut content).is_err() {
                continue;
            }
            let metadata =
                parse_mods_toml(&content, detect_toml_loader(&content).unwrap_or(default_loader));
            match &mut found {
                None if metadata.mod_id.is_some() => found = Some((metadata, manifest)),
                Some((primary, _)) => primary
                    .provided_mod_ids
                    .extend(metadata.mod_id.into_iter().chain(metadata.provided_mod_ids)),
                None => {}
            }
            break;
        }
    }
    if let Some((primary, _)) = &mut found {
        let own_id = primary.mod_id.clone();
        primary.provided_mod_ids.retain(|id| Some(id) != own_id.as_ref());
        primary.provided_mod_ids.sort();
        primary.provided_mod_ids.dedup();
    }
    found
}

fn embedded_mod_ids(
    archive: &mut ZipArchive<std::fs::File>,
    path: &str,
    loader: LoaderKind,
) -> Vec<String> {
    let mut bytes = Vec::new();
    let Some(mut entry) = archive.by_name(path).ok() else {
        return vec![];
    };
    if entry.read_to_end(&mut bytes).is_err() {
        return vec![];
    }
    let Ok(mut nested) = ZipArchive::new(Cursor::new(bytes)) else {
        return vec![];
    };
    let manifests = match loader {
        LoaderKind::NeoForge => vec![("META-INF/neoforge.mods.toml", LoaderKind::NeoForge)],
        LoaderKind::Forge => vec![("META-INF/mods.toml", LoaderKind::Forge)],
        LoaderKind::Fabric | LoaderKind::Quilt => vec![("fabric.mod.json", LoaderKind::Fabric)],
        LoaderKind::Unknown => vec![
            ("META-INF/neoforge.mods.toml", LoaderKind::NeoForge),
            ("META-INF/mods.toml", LoaderKind::Forge),
            ("fabric.mod.json", LoaderKind::Fabric),
        ],
    };
    for (manifest, manifest_loader) in manifests {
        if let Ok(mut file) = nested.by_name(manifest) {
            let mut content = String::new();
            if file.read_to_string(&mut content).is_err() {
                return vec![];
            }
            let ids = if manifest_loader == LoaderKind::Fabric {
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&content) else {
                    return vec![];
                };
                let mut ids = value
                    .get("id")
                    .and_then(|id| id.as_str())
                    .map(str::to_string)
                    .into_iter()
                    .collect::<Vec<_>>();
                if let Some(provided) = value.get("provides").and_then(|value| value.as_array()) {
                    ids.extend(
                        provided
                            .iter()
                            .filter_map(|id| id.as_str().map(str::to_string)),
                    );
                }
                ids
            } else {
                let metadata = parse_mods_toml(&content, manifest_loader);
                metadata
                    .mod_id
                    .into_iter()
                    .chain(metadata.provided_mod_ids)
                    .collect()
            };
            return ids
                .into_iter()
                .filter(|id: &String| !id.trim().is_empty())
                .collect();
        }
    }
    vec![]
}

fn manifest_order(loader: LoaderKind) -> [&'static str; 4] {
    match loader {
        LoaderKind::NeoForge => [
            "META-INF/neoforge.mods.toml",
            "META-INF/mods.toml",
            "fabric.mod.json",
            "mcmod.info",
        ],
        LoaderKind::Forge => [
            "META-INF/mods.toml",
            "META-INF/neoforge.mods.toml",
            "fabric.mod.json",
            "mcmod.info",
        ],
        _ => [
            "fabric.mod.json",
            "META-INF/neoforge.mods.toml",
            "META-INF/mods.toml",
            "mcmod.info",
        ],
    }
}

pub fn mod_homepage(path: &Path, loader: LoaderKind) -> Result<Option<String>> {
    let mut archive = ZipArchive::new(std::fs::File::open(path)?)?;
    for manifest in manifest_order(loader) {
        let mut content = String::new();
        if read_zip_entry(&mut archive, manifest, &mut content).is_err() {
            continue;
        }
        let url = if manifest == "fabric.mod.json" {
            serde_json::from_str::<serde_json::Value>(&content)
                .ok()
                .and_then(|value| {
                    value
                        .get("contact")
                        .and_then(|contact| {
                            contact.get("homepage").or_else(|| contact.get("sources"))
                        })
                        .and_then(|value| value.as_str())
                        .map(str::to_string)
                })
        } else if manifest.ends_with("mods.toml") {
            let mut in_mods = false;
            content.lines().find_map(|line| {
                let line = line.trim();
                if line.starts_with("[[") {
                    in_mods = line
                        .split('#')
                        .next()
                        .is_some_and(|header| header.trim() == "[[mods]]");
                }
                if !in_mods {
                    return None;
                }
                let (key, value) = line.split_once('=')?;
                matches!(key.trim(), "displayURL" | "modURL")
                    .then(|| toml_value(value).to_string())
                    .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
            })
        } else {
            None
        };
        if let Some(url) =
            url.filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        {
            return Ok(Some(url));
        }
    }
    Ok(None)
}

fn finalize_metadata(mut meta: ModMetadata, path: &Path) -> ModMetadata {
    if is_placeholder_name(&meta.name) {
        meta.name_is_fallback = true;
        meta.name = meta
            .mod_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .map(|id| humanize_mod_name(id.rsplit(':').next().unwrap_or(id)))
            .unwrap_or_else(|| {
                path.file_stem()
                    .and_then(|stem| stem.to_str())
                    .map(|stem| split_name_and_version(stem).0)
                    .unwrap_or_else(|| "Unknown Mod".to_string())
            });
    }
    meta
}

fn is_placeholder_name(value: &str) -> bool {
    value.trim().is_empty() || value.trim().eq_ignore_ascii_case("unknown mod")
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FabricPerson {
    Name(String),
    Details { name: Option<String> },
}

impl FabricPerson {
    fn into_name(self) -> Option<String> {
        match self {
            FabricPerson::Name(name) => Some(name),
            FabricPerson::Details { name } => name,
        }
        .filter(|name| !name.trim().is_empty())
    }
}

fn try_parse_fabric(archive: &mut ZipArchive<std::fs::File>) -> Result<Option<ModMetadata>> {
    let mut fabric_json = String::new();
    if read_zip_entry(archive, "fabric.mod.json", &mut fabric_json).is_err() {
        return Ok(None);
    }

    #[derive(Deserialize)]
    struct FabricMod {
        id: Option<String>,
        provides: Option<Vec<String>>,
        name: Option<String>,
        version: Option<String>,
        authors: Option<Vec<FabricPerson>>,
        depends: Option<serde_json::Value>,
        recommends: Option<serde_json::Value>,
        suggests: Option<serde_json::Value>,
        breaks: Option<serde_json::Value>,
        conflicts: Option<serde_json::Value>,
        environment: Option<String>,
        jars: Option<Vec<FabricEmbeddedJar>>,
    }

    #[derive(Deserialize)]
    struct FabricEmbeddedJar {
        file: String,
    }

    let parsed: FabricMod = serde_json::from_str(&fabric_json)?;
    let authors: Vec<String> = parsed
        .authors
        .unwrap_or_default()
        .into_iter()
        .filter_map(FabricPerson::into_name)
        .collect();

    let mut dependencies = extract_fabric_deps(parsed.depends, "required");
    dependencies.extend(extract_fabric_deps(parsed.recommends, "recommended"));
    dependencies.extend(extract_fabric_deps(parsed.suggests, "suggested"));
    dependencies.extend(extract_fabric_deps(parsed.breaks, "incompatible"));
    dependencies.extend(extract_fabric_deps(parsed.conflicts, "conflicting"));
    dependencies.extend(
        parsed
            .jars
            .unwrap_or_default()
            .into_iter()
            .map(|jar| ModDependency {
                mod_id: jar.file,
                version_range: None,
                kind: "embedded".to_string(),
                side: None,
            }),
    );
    dependencies
        .sort_by(|left, right| (&left.kind, &left.mod_id).cmp(&(&right.kind, &right.mod_id)));

    Ok(Some(ModMetadata {
        name: parsed.name.unwrap_or_else(|| "Unknown Mod".to_string()),
        version: parsed.version.unwrap_or_else(|| "?".to_string()),
        authors,
        modrinth_url: None,
        dependencies,
        loader: LoaderKind::Fabric,
        side: match parsed.environment.as_deref() {
            Some("client") => ModSide::Client,
            Some("server") => ModSide::Server,
            None | Some("*") => ModSide::Both,
            _ => ModSide::Unknown,
        },
        mod_id: parsed.id,
        provided_mod_ids: parsed.provides.unwrap_or_default(),
        installed_modrinth_version_id: None,
        customized: false,
        name_is_fallback: false,
    }))
}

fn extract_fabric_deps(value: Option<serde_json::Value>, kind: &str) -> Vec<ModDependency> {
    let Some(serde_json::Value::Object(map)) = value else {
        return vec![];
    };
    map.into_iter()
        .map(|(mod_id, version)| ModDependency {
            mod_id,
            version_range: match version {
                serde_json::Value::String(s) => Some(s),
                serde_json::Value::Array(ranges) => Some(
                    ranges
                        .into_iter()
                        .filter_map(|value| value.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                        .join(" || "),
                ),
                other => Some(other.to_string()),
            },
            kind: kind.to_string(),
            side: None,
        })
        .collect()
}

fn try_parse_neoforge_forge(
    archive: &mut ZipArchive<std::fs::File>,
) -> Result<Option<ModMetadata>> {
    // NeoForge-specific manifest first so we don't label NeoForge mods as Forge.
    let candidates = [
        ("META-INF/neoforge.mods.toml", LoaderKind::NeoForge),
        ("META-INF/mods.toml", LoaderKind::Forge),
    ];

    for (entry, default_loader) in candidates {
        let mut toml_content = String::new();
        if read_zip_entry(archive, entry, &mut toml_content).is_err() {
            continue;
        }
        let loader = detect_toml_loader(&toml_content).unwrap_or(default_loader);
        return Ok(Some(parse_mods_toml(&toml_content, loader)));
    }
    Ok(None)
}

fn detect_toml_loader(content: &str) -> Option<LoaderKind> {
    let lower = content.to_lowercase();
    if lower.contains("modloader=\"neoforge\"")
        || lower.contains("modloader = \"neoforge\"")
        || lower.contains("neoforge")
            && (lower.contains("modloader") || lower.contains("loaderversion"))
    {
        return Some(LoaderKind::NeoForge);
    }
    if lower.contains("modloader=\"forge\"") || lower.contains("modloader = \"forge\"") {
        return Some(LoaderKind::Forge);
    }
    None
}

fn toml_value(value: &str) -> &str {
    let value = value.trim();
    match value.chars().next() {
        Some('"') => value[1..].split('"').next().unwrap_or(value),
        Some('\'') => value[1..].split('\'').next().unwrap_or(value),
        _ => value.split('#').next().unwrap_or(value).trim(),
    }
}

fn parse_mods_toml(content: &str, loader: LoaderKind) -> ModMetadata {
    let mut name = "Unknown Mod".to_string();
    let mut version = "?".to_string();
    let mut mod_id = None;
    let mut provided_mod_ids = Vec::new();
    let mut authors = Vec::new();
    let mut dependency_records = Vec::<(String, ModDependency)>::new();
    let mut in_mods_block = false;
    let mut primary_mod_block = false;
    let mut dependency_owner = None::<String>;
    let mut current_dependency = None::<ModDependency>;

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("[[") {
            let header = trimmed.split('#').next().unwrap_or(trimmed).trim();
            if let (Some(owner), Some(dependency)) =
                (dependency_owner.take(), current_dependency.take())
            {
                dependency_records.push((owner, dependency));
            }
            if header == "[[mods]]" {
                in_mods_block = true;
                primary_mod_block = mod_id.is_none();
            } else {
                in_mods_block = false;
                primary_mod_block = false;
                dependency_owner = header
                    .strip_prefix("[[dependencies.")
                    .and_then(|value| value.strip_suffix("]]"))
                    .map(|owner| owner.trim().to_string());
                if dependency_owner.is_some() {
                    current_dependency = Some(ModDependency {
                        mod_id: String::new(),
                        version_range: None,
                        kind: "required".to_string(),
                        side: None,
                    });
                }
            }
            continue;
        }
        let Some((key, value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = toml_value(value);
        if in_mods_block {
            match key {
                "modId" if primary_mod_block => mod_id = Some(value.to_string()),
                "modId" => provided_mod_ids.push(value.to_string()),
                "displayName" if primary_mod_block => name = value.to_string(),
                "version" if primary_mod_block => version = value.to_string(),
                "authors" if primary_mod_block => {
                    authors = value
                        .trim_matches(|character| character == '"' || character == '\'')
                        .split(',')
                        .map(|author| author.trim().to_string())
                        .filter(|author| !author.is_empty())
                        .collect();
                }
                _ => {}
            }
        } else if let Some(dependency) = current_dependency.as_mut() {
            match key {
                "modId" => dependency.mod_id = value.to_string(),
                "type" => dependency.kind = value.to_ascii_lowercase(),
                "mandatory" => {
                    dependency.kind = if value.eq_ignore_ascii_case("false") {
                        "optional"
                    } else {
                        "required"
                    }
                    .to_string()
                }
                "versionRange" => dependency.version_range = Some(value.to_string()),
                "side" => {
                    dependency.side = match value.to_ascii_lowercase().as_str() {
                        "client" => Some(ModSide::Client),
                        "server" => Some(ModSide::Server),
                        "both" => Some(ModSide::Both),
                        _ => None,
                    }
                }
                _ => {}
            }
        }
    }

    if let (Some(owner), Some(dependency)) = (dependency_owner, current_dependency) {
        dependency_records.push((owner, dependency));
    }
    provided_mod_ids.retain(|provided| {
        !provided.trim().is_empty() && Some(provided.as_str()) != mod_id.as_deref()
    });
    provided_mod_ids.sort();
    provided_mod_ids.dedup();
    let mut dependencies = dependency_records
        .into_iter()
        .filter(|(owner, dependency)| {
            !dependency.mod_id.trim().is_empty()
                && (Some(owner.as_str()) == mod_id.as_deref()
                    || provided_mod_ids.iter().any(|provided| provided == owner))
        })
        .map(|(_, dependency)| dependency)
        .collect::<Vec<_>>();
    dependencies
        .sort_by(|left, right| (&left.kind, &left.mod_id).cmp(&(&right.kind, &right.mod_id)));

    ModMetadata {
        name,
        version,
        authors,
        modrinth_url: None,
        dependencies,
        loader: detect_toml_loader(content).unwrap_or(loader),
        side: ModSide::Unknown,
        mod_id,
        provided_mod_ids,
        installed_modrinth_version_id: None,
        customized: false,
        name_is_fallback: false,
    }
}

fn try_parse_legacy_mcmod(archive: &mut ZipArchive<std::fs::File>) -> Result<Option<ModMetadata>> {
    let mut content = String::new();
    if read_zip_entry(archive, "mcmod.info", &mut content).is_err() {
        return Ok(None);
    }

    #[derive(Deserialize)]
    struct McModInfo {
        modid: Option<String>,
        name: Option<String>,
        version: Option<String>,
        author: Option<String>,
    }

    let parsed: Vec<McModInfo> = serde_json::from_str(&content)?;
    let first = parsed.into_iter().next();
    Ok(first.map(|m| ModMetadata {
        name: m.name.unwrap_or_else(|| "Unknown Mod".to_string()),
        version: m.version.unwrap_or_else(|| "?".to_string()),
        authors: m.author.map(|a| vec![a]).unwrap_or_default(),
        modrinth_url: None,
        dependencies: vec![],
        loader: LoaderKind::Forge,
        side: ModSide::Unknown,
        mod_id: m.modid,
        provided_mod_ids: vec![],
        installed_modrinth_version_id: None,
        customized: false,
        name_is_fallback: false,
    }))
}

fn read_zip_entry(
    archive: &mut ZipArchive<std::fs::File>,
    name: &str,
    out: &mut String,
) -> Result<()> {
    let mut file = archive.by_name(name)?;
    out.clear();
    file.read_to_string(out)?;
    Ok(())
}

/// Builds usable metadata from a file name when a JAR is unreadable or its embedded
/// metadata is malformed. Callers can then still enrich it through an exact hash match.
pub fn fallback_metadata(path: &Path) -> ModMetadata {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Mod");
    let (name, version) = split_name_and_version(stem);
    let loader = if stem.to_lowercase().contains("neoforge") {
        LoaderKind::NeoForge
    } else if stem.to_lowercase().contains("fabric") {
        LoaderKind::Fabric
    } else if stem.to_lowercase().contains("quilt") {
        LoaderKind::Quilt
    } else {
        LoaderKind::Unknown
    };
    ModMetadata {
        name,
        version,
        authors: vec![],
        modrinth_url: None,
        dependencies: vec![],
        loader,
        side: ModSide::Unknown,
        mod_id: None,
        provided_mod_ids: vec![],
        installed_modrinth_version_id: None,
        customized: false,
        name_is_fallback: true,
    }
}

/// Split `modname-1.2.3` or `modname_1.20.1-2.0.0` into display name + version.
pub fn split_name_and_version(stem: &str) -> (String, String) {
    let parts: Vec<&str> = stem
        .split(&['-', '_'][..])
        .filter(|part| !part.trim().is_empty())
        .collect();
    if parts.len() < 2 {
        return (humanize_mod_name(stem), "?".to_string());
    }

    if let Some(version_index) = choose_version_index(&parts) {
        let name_parts = parts[..version_index]
            .iter()
            .copied()
            .filter(|part| !is_metadata_token(part))
            .collect::<Vec<_>>();
        let name = if name_parts.is_empty() {
            humanize_mod_name(stem)
        } else {
            humanize_mod_name(&name_parts.join("-"))
        };
        return (name, parts[version_index].to_string());
    }

    let name = parts
        .iter()
        .copied()
        .filter(|part| !is_metadata_token(part))
        .collect::<Vec<_>>();
    let name = if name.is_empty() {
        stem.to_string()
    } else {
        name.join("-")
    };
    (humanize_mod_name(&name), "?".to_string())
}

fn choose_version_index(parts: &[&str]) -> Option<usize> {
    for (index, part) in parts.iter().enumerate().rev() {
        if !looks_like_version(part) || is_minecraft_version_token(part) {
            continue;
        }
        return Some(index);
    }
    parts
        .iter()
        .enumerate()
        .rev()
        .find_map(|(index, part)| looks_like_version(part).then_some(index))
}

fn looks_like_version(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    let s = s.trim_start_matches(['v', 'V']);
    s.chars()
        .next()
        .map(|c| c.is_ascii_digit())
        .unwrap_or(false)
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '+' || c == '-' || c == '_')
}

fn is_metadata_token(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "fabric" | "forge" | "neoforge" | "quilt" | "common" | "client" | "server"
    ) || is_minecraft_version_token(value.trim_matches(['[', ']', '(', ')']))
}

fn is_minecraft_version_token(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let stripped = lower.strip_prefix("mc").unwrap_or(&lower);
    let parts: Vec<&str> = stripped.split('.').collect();
    parts.len() >= 2
        && parts.len() <= 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
        && parts.first() == Some(&"1")
}

fn humanize_mod_name(s: &str) -> String {
    let s = s.replace(['-', '_'], " ");
    if s.is_empty() {
        return "Unknown Mod".to_string();
    }
    s.split_whitespace()
        .map(split_camel_case)
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                None => String::new(),
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn split_camel_case(word: &str) -> String {
    let characters = word.chars().collect::<Vec<_>>();
    let mut result = String::with_capacity(word.len());

    for (index, character) in characters.iter().enumerate() {
        let previous = index.checked_sub(1).and_then(|i| characters.get(i));
        let next = characters.get(index + 1);
        let starts_new_word = character.is_uppercase()
            && previous
                .is_some_and(|previous| previous.is_lowercase() || previous.is_ascii_digit())
            || character.is_uppercase()
                && previous.is_some_and(|previous| previous.is_uppercase())
                && next.is_some_and(|next| next.is_lowercase());
        if starts_new_word {
            result.push(' ');
        }
        result.push(*character);
    }

    result
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::Write;
    use std::path::Path;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    use super::{
        finalize_metadata, mod_homepage, parse_mod_jar_observed_for_loader, parse_mods_toml,
        split_name_and_version, FabricPerson,
    };
    use crate::models::mod_metadata::{LoaderKind, ModMetadata, ModSide};

    #[test]
    fn replaces_unknown_display_names_with_the_mod_id() {
        let metadata = finalize_metadata(
            ModMetadata {
                name: "Unknown Mod".to_string(),
                version: "1.0.0".to_string(),
                authors: vec![],
                modrinth_url: None,
                dependencies: vec![],
                loader: LoaderKind::Fabric,
                side: ModSide::Unknown,
                mod_id: Some("example_mod".to_string()),
                provided_mod_ids: vec![],
                installed_modrinth_version_id: None,
                customized: false,
                name_is_fallback: false,
            },
            Path::new("example-mod-1.0.0.jar"),
        );

        assert_eq!(metadata.name, "Example Mod");
    }

    #[test]
    fn accepts_fabric_authors_as_strings_or_objects() {
        let authors: Vec<FabricPerson> =
            serde_json::from_str(r#"["Harvey_Husky", {"name": "Example Author"}, {"name": ""}]"#)
                .expect("both Fabric author formats should parse");

        let names = authors
            .into_iter()
            .filter_map(FabricPerson::into_name)
            .collect::<Vec<_>>();

        assert_eq!(names, vec!["Harvey_Husky", "Example Author"]);
    }

    #[test]
    fn defaults_omitted_fabric_environment_to_both() {
        let path = std::env::temp_dir().join(format!(
            "modly-fabric-side-{}.jar",
            uuid::Uuid::new_v4()
        ));
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.start_file("fabric.mod.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(br#"{"id":"example","version":"1.0"}"#)
            .unwrap();
        zip.finish().unwrap();

        let metadata = parse_mod_jar_observed_for_loader(&path, LoaderKind::Fabric)
            .unwrap()
            .unwrap()
            .0;
        std::fs::remove_file(&path).unwrap();
        assert_eq!(metadata.side, ModSide::Both);
    }

    #[test]
    fn detects_all_mod_ids_at_the_path_declared_by_jarjar_metadata() {
        let path = std::env::temp_dir().join(format!(
            "modly-jarjar-ids-{}.jar",
            uuid::Uuid::new_v4()
        ));
        let mut nested_bytes = std::io::Cursor::new(Vec::new());
        let mut nested = ZipWriter::new(&mut nested_bytes);
        nested
            .start_file("META-INF/neoforge.mods.toml", SimpleFileOptions::default())
            .unwrap();
        nested
            .write_all(b"[[mods]]\nmodId = \"nested_core\"\nversion = \"2.0\"\n[[mods]]\nmodId = \"nested_api\"\nversion = \"2.0\"\n")
            .unwrap();
        nested.finish().unwrap();

        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.start_file("META-INF/neoforge.mods.toml", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"[[mods]]\nmodId = \"outer_mod\"\nversion = \"2.0\"\n[[dependencies.outer_mod]]\nmodId = \"nested_core\"\ntype = \"required\"\n[[dependencies.outer_mod]]\nmodId = \"nested_api\"\ntype = \"required\"\n")
            .unwrap();
        zip.start_file("META-INF/jarjar/metadata.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(br#"{"jars":[{"path":"bundled/components.jar"}]}"#)
            .unwrap();
        zip.start_file("bundled/components.jar", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(nested_bytes.get_ref()).unwrap();
        zip.finish().unwrap();

        let metadata = parse_mod_jar_observed_for_loader(&path, LoaderKind::NeoForge)
            .unwrap()
            .unwrap()
            .0;
        std::fs::remove_file(&path).unwrap();
        let embedded = metadata
            .dependencies
            .iter()
            .filter(|dependency| dependency.kind == "embedded")
            .map(|dependency| dependency.mod_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(embedded, vec!["nested_api", "nested_core"]);
    }

    #[test]
    fn wrapper_jar_without_own_manifest_uses_the_nested_mod() {
        // Kotlin for Forge ships as a wrapper: no manifest at the top level, the mod and its
        // libraries bundled under META-INF/jarjar.
        let path = std::env::temp_dir().join(format!(
            "modly-wrapper-{}.jar",
            uuid::Uuid::new_v4()
        ));
        let mut library_bytes = std::io::Cursor::new(Vec::new());
        let mut library = ZipWriter::new(&mut library_bytes);
        library.start_file("kotlin/Unit.class", SimpleFileOptions::default()).unwrap();
        library.write_all(b"class").unwrap();
        library.finish().unwrap();
        let mut mod_bytes = std::io::Cursor::new(Vec::new());
        let mut nested = ZipWriter::new(&mut mod_bytes);
        nested
            .start_file("META-INF/neoforge.mods.toml", SimpleFileOptions::default())
            .unwrap();
        nested
            .write_all(b"[[mods]]
modId = \"kotlinforforge\"
version = \"5.12.0\"
displayName = \"Kotlin for Forge\"
")
            .unwrap();
        nested.finish().unwrap();

        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.start_file("META-INF/jarjar/kotlin-stdlib-2.4.0.jar", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(library_bytes.get_ref()).unwrap();
        zip.start_file("META-INF/jarjar/thedarkcolour.kffmod-5.12.0.jar", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(mod_bytes.get_ref()).unwrap();
        zip.finish().unwrap();

        let observed = parse_mod_jar_observed_for_loader(&path, LoaderKind::NeoForge).unwrap();
        std::fs::remove_file(&path).unwrap();
        let (metadata, _) = observed.expect("wrapper jar should use the nested mod manifest");
        assert_eq!(metadata.mod_id.as_deref(), Some("kotlinforforge"));
        assert_eq!(metadata.name, "Kotlin for Forge");
        assert_eq!(metadata.version, "5.12.0");
        assert!(matches!(metadata.loader, LoaderKind::NeoForge));
    }

    #[test]
    fn fabric_embedded_jars_use_the_nested_manifest_id() {
        let path = std::env::temp_dir().join(format!(
            "modly-fabric-nested-{}.jar",
            uuid::Uuid::new_v4()
        ));
        let mut nested_bytes = std::io::Cursor::new(Vec::new());
        let mut nested = ZipWriter::new(&mut nested_bytes);
        nested
            .start_file("fabric.mod.json", SimpleFileOptions::default())
            .unwrap();
        nested
            .write_all(br#"{"id":"nested_mod","provides":["nested_alias"],"version":"1.0"}"#)
            .unwrap();
        nested.finish().unwrap();

        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.start_file("fabric.mod.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(br#"{"id":"outer_mod","version":"1.0","depends":{"nested_alias":"*"},"jars":[{"file":"libs/nested.jar"},{"file":"libs/missing.jar"}]}"#)
            .unwrap();
        zip.start_file("libs/nested.jar", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(nested_bytes.get_ref()).unwrap();
        zip.finish().unwrap();

        let metadata = parse_mod_jar_observed_for_loader(&path, LoaderKind::Fabric)
            .unwrap()
            .unwrap()
            .0;
        std::fs::remove_file(&path).unwrap();
        let embedded = metadata
            .dependencies
            .iter()
            .filter(|dependency| dependency.kind == "embedded")
            .map(|dependency| dependency.mod_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(embedded, vec!["nested_alias", "nested_mod"]);
        assert!(!embedded.contains(&"libs/nested.jar"));
        assert!(!embedded.contains(&"libs/missing.jar"));
    }

    #[test]
    fn extracts_mod_version_from_loader_and_minecraft_tokens() {
        assert_eq!(
            split_name_and_version("sodium-fabric-0.5.11+mc1.20.1"),
            ("Sodium".to_string(), "0.5.11+mc1.20.1".to_string())
        );
        assert_eq!(
            split_name_and_version("ImmediatelyFast-Fabric-1.3.2+1.20.4"),
            ("Immediately Fast".to_string(), "1.3.2+1.20.4".to_string())
        );
    }

    #[test]
    fn extracts_simple_mod_version() {
        assert_eq!(
            split_name_and_version("modmenu-7.2.2"),
            ("Modmenu".to_string(), "7.2.2".to_string())
        );
    }

    #[test]
    fn normalizes_camel_case_filename_fallbacks() {
        assert_eq!(
            split_name_and_version("HopoBetterRuinedPortals-[1.21.1-1.21.3]-1.4.4b"),
            (
                "Hopo Better Ruined Portals".to_string(),
                "1.4.4b".to_string()
            )
        );
        assert_eq!(
            split_name_and_version("better-trees-1.9.3"),
            ("Better Trees".to_string(), "1.9.3".to_string())
        );
    }

    #[test]
    fn prefers_mod_version_over_minecraft_version() {
        assert_eq!(
            split_name_and_version("journeymap-1.20.1-5.10.3-forge"),
            ("Journeymap".to_string(), "5.10.3".to_string())
        );
    }

    #[test]
    fn extracts_neoforge_dependencies_from_mods_toml() {
        let metadata = parse_mods_toml(
            r#"
modLoader = "neoforge"
loaderVersion = "[20,)"

[[mods]]
modId = "examplemod"
displayName = "Example Mod"
version = "1.0.0"
authors = "Alice, Bob"

[[dependencies.examplemod]]
modId = "minecraft"
type = "required"
versionRange = "[1.20.1]"

[[dependencies.examplemod]]
modId = "librarymod"
type = "required"
versionRange = "[2.0,)"
"#,
            LoaderKind::NeoForge,
        );

        assert_eq!(metadata.mod_id.as_deref(), Some("examplemod"));
        assert_eq!(metadata.loader, LoaderKind::NeoForge);
        assert_eq!(metadata.dependencies.len(), 2);
        assert!(metadata
            .dependencies
            .iter()
            .any(|dependency| dependency.mod_id == "librarymod"
                && dependency.kind == "required"
                && dependency.version_range.as_deref() == Some("[2.0,)")));
    }

    #[test]
    fn parses_mods_header_with_inline_comment() {
        let metadata = parse_mods_toml(
            "[[mods]] #mandatory\nmodId = \"modernfix\" #mandatory\nversion = \"5.27.26\"\n[[dependencies.modernfix]] #optional\nmodId = \"minecraft\"\ntype = \"required\"",
            LoaderKind::NeoForge,
        );
        assert_eq!(metadata.mod_id.as_deref(), Some("modernfix"));
        assert!(metadata
            .dependencies
            .iter()
            .any(|dependency| dependency.mod_id == "minecraft"));
    }

    #[test]
    fn chooses_manifest_for_instance_loader() {
        let path =
            std::env::temp_dir().join(format!("modly-dual-manifest-{}.jar", uuid::Uuid::new_v4()));
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.start_file("fabric.mod.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(br#"{"id":"dualmod","name":"Dual Mod","version":"1.0","contact":{"homepage":"https://fabric.example/mod"}}"#)
            .unwrap();
        zip.start_file("META-INF/neoforge.mods.toml", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"[[mods]]\nmodId = \"dualmod\"\nversion = \"1.0\"\ndisplayURL = \"https://neoforge.example/mod\"\n")
            .unwrap();
        zip.finish().unwrap();

        let fabric = parse_mod_jar_observed_for_loader(&path, LoaderKind::Fabric)
            .unwrap()
            .unwrap();
        let neo = parse_mod_jar_observed_for_loader(&path, LoaderKind::NeoForge)
            .unwrap()
            .unwrap();
        assert_eq!(fabric.0.loader, LoaderKind::Fabric);
        assert_eq!(neo.0.loader, LoaderKind::NeoForge);
        assert_eq!(neo.0.mod_id.as_deref(), Some("dualmod"));
        assert_eq!(
            mod_homepage(&path, LoaderKind::Fabric).unwrap().as_deref(),
            Some("https://fabric.example/mod")
        );
        assert_eq!(
            mod_homepage(&path, LoaderKind::NeoForge)
                .unwrap()
                .as_deref(),
            Some("https://neoforge.example/mod")
        );
        std::fs::remove_file(path).unwrap();
    }
}
