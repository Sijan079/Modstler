//! Finds saved suggestions that are already installed, so they can be cleared from the list.
//! Matching is by Modrinth project (from links or file hashes), then mod ID, then exact name.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::models::mod_metadata::{ModFile, ModSuggestion};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSuggestion {
    pub suggestion_id: String,
    pub suggestion_name: String,
    pub mod_file_name: String,
    /// "Modrinth project", "Mod ID" or "Name".
    pub matched_by: String,
}

/// The project slug or ID in a Modrinth URL such as `https://modrinth.com/mod/sodium`.
pub fn modrinth_project_key(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !parsed.host_str()?.trim_start_matches("www.").eq_ignore_ascii_case("modrinth.com") {
        return None;
    }
    let mut segments = parsed.path_segments()?;
    let kind = segments.next()?;
    if !["mod", "project", "datapack", "resourcepack", "shader", "plugin"].contains(&kind) {
        return None;
    }
    segments.next().filter(|key| !key.is_empty()).map(|key| key.to_ascii_lowercase())
}

/// Lowercase letters and digits only: "Sodium Extra", "sodium_extra" and "sodium-extra" compare equal.
fn normalize(value: &str) -> String {
    value.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

fn display_name(metadata_name: Option<&str>, file_name: &str) -> String {
    metadata_name.filter(|name| !name.trim().is_empty()).unwrap_or(file_name).to_string()
}

/// `mod_projects` and `suggestion_projects` hold every known key (project ID and slug,
/// lowercased) per mod file ID and per suggestion ID.
pub fn match_installed(
    suggestions: &[ModSuggestion],
    mods: &[ModFile],
    mod_projects: &HashMap<String, HashSet<String>>,
    suggestion_projects: &HashMap<String, HashSet<String>>,
) -> Vec<InstalledSuggestion> {
    let mut matches = Vec::new();
    for suggestion in suggestions {
        let name = display_name(suggestion.metadata.as_ref().map(|m| m.name.as_str()), &suggestion.file_name);
        let keys = suggestion_projects.get(&suggestion.id);
        let mod_id = suggestion.metadata.as_ref().and_then(|m| m.mod_id.as_deref()).map(normalize).filter(|id| !id.is_empty());
        let by_project = keys.and_then(|keys| {
            mods.iter().find(|m| mod_projects.get(&m.id).is_some_and(|projects| !projects.is_disjoint(keys)))
        });
        let by_mod_id = || {
            mod_id.as_ref().and_then(|id| {
                mods.iter().find(|m| m.metadata.as_ref().and_then(|meta| meta.mod_id.as_deref()).map(normalize).as_ref() == Some(id))
            })
        };
        let by_name = || {
            let wanted = normalize(&name);
            (!wanted.is_empty()).then(|| {
                mods.iter().find(|m| m.metadata.as_ref().is_some_and(|meta| !meta.name_is_fallback && normalize(&meta.name) == wanted))
            }).flatten()
        };
        let found = by_project
            .map(|m| (m, "Modrinth project"))
            .or_else(|| by_mod_id().map(|m| (m, "Mod ID")))
            .or_else(|| by_name().map(|m| (m, "Name")));
        if let Some((installed, matched_by)) = found {
            matches.push(InstalledSuggestion {
                suggestion_id: suggestion.id.clone(),
                suggestion_name: name,
                mod_file_name: installed.file_name.clone(),
                matched_by: matched_by.to_string(),
            });
        }
    }
    matches
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::mod_metadata::{LoaderKind, ModMetadata, ModSide};

    fn metadata(name: &str, mod_id: Option<&str>) -> ModMetadata {
        ModMetadata {
            name: name.into(),
            version: "1".into(),
            authors: vec![],
            modrinth_url: None,
            dependencies: vec![],
            loader: LoaderKind::NeoForge,
            side: ModSide::Both,
            mod_id: mod_id.map(Into::into),
            provided_mod_ids: vec![],
            installed_modrinth_version_id: None,
            customized: false,
            name_is_fallback: false,
        }
    }

    fn installed(id: &str, file: &str, meta: ModMetadata) -> ModFile {
        ModFile {
            id: id.into(),
            instance_id: "pack".into(),
            file_name: file.into(),
            file_path: format!("mods/{file}"),
            installed_at: String::new(),
            enabled: true,
            hash_sha256: None,
            source_url: None,
            metadata: Some(meta),
            to_be_deleted: false,
            categories: vec![],
            related_mods: vec![],
        }
    }

    fn suggestion(id: &str, name: &str, mod_id: Option<&str>) -> ModSuggestion {
        ModSuggestion {
            id: id.into(),
            instance_id: "pack".into(),
            file_name: name.into(),
            file_path: String::new(),
            enabled: true,
            hash_sha256: None,
            source_url: None,
            metadata: Some(metadata(name, mod_id)),
            categories: vec![],
            related_mods: vec![],
        }
    }

    #[test]
    fn reads_project_keys_from_modrinth_urls_only() {
        assert_eq!(modrinth_project_key("https://modrinth.com/mod/Sodium-Extra/versions"), Some("sodium-extra".into()));
        assert_eq!(modrinth_project_key("https://modrinth.com/project/AANobbMI"), Some("aanobbmi".into()));
        assert_eq!(modrinth_project_key("https://www.curseforge.com/minecraft/mc-mods/jei"), None);
    }

    #[test]
    fn matches_by_project_then_mod_id_then_name() {
        let mods = vec![
            installed("m1", "sodium.jar", metadata("Sodium", Some("sodium"))),
            installed("m2", "jei.jar", metadata("Just Enough Items", Some("jei"))),
            installed("m3", "farm.jar", metadata("[Let's Do] Farm & Charm", Some("farm_and_charm"))),
        ];
        let suggestions = vec![
            suggestion("s1", "Sodium", None),
            suggestion("s2", "JEI", Some("jei")),
            suggestion("s3", "[Let's Do] Farm & Charm", None),
            suggestion("s4", "Iris", Some("iris")),
        ];
        let mod_projects = HashMap::from([("m1".to_string(), HashSet::from(["aanobbmi".to_string(), "sodium".to_string()]))]);
        let suggestion_projects = HashMap::from([("s1".to_string(), HashSet::from(["sodium".to_string()]))]);

        let found = match_installed(&suggestions, &mods, &mod_projects, &suggestion_projects);

        let summary: Vec<_> = found.iter().map(|m| (m.suggestion_id.as_str(), m.mod_file_name.as_str(), m.matched_by.as_str())).collect();
        assert_eq!(summary, vec![
            ("s1", "sodium.jar", "Modrinth project"),
            ("s2", "jei.jar", "Mod ID"),
            ("s3", "farm.jar", "Name"),
        ]);
    }
}
