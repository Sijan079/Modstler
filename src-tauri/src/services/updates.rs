use anyhow::{bail, Context, Result};
use reqwest::header::USER_AGENT;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::OnceLock;
use uuid::Uuid;

use crate::models::instance::Instance;
use crate::models::mod_metadata::{LoaderKind, ModFile, ModSide};
use crate::models::updates::{
    ModrinthProjectDetails, ModrinthProjectSummary, RequirementVersionOption,
    SuggestionVersionOption, UpdateCandidate,
    UpdateFile, UpdateItemType, UpdateMatchConfidence, UpdateRow, UpdateStatus,
};

const MODRINTH_API: &str = "https://api.modrinth.com/v2";
static DOWNLOAD_CLIENT: OnceLock<Client> = OnceLock::new();

fn download_client() -> &'static Client {
    DOWNLOAD_CLIENT.get_or_init(Client::new)
}

pub struct UpdateService {
    client: Client,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchSource {
    SavedMetadata,
    Hash,
    SearchFallback,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchClassification {
    pub confidence: UpdateMatchConfidence,
    pub confirmed: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModrinthVersion {
    pub id: String,
    pub project_id: String,
    pub version_number: String,
    pub date_published: String,
    /// Modrinth release channel: "release", "beta" or "alpha".
    #[serde(default = "default_version_type")]
    pub version_type: String,
    #[serde(default)]
    pub changelog: Option<String>,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
    #[serde(default)]
    pub environment: Option<String>,
    pub files: Vec<ModrinthFile>,
    #[serde(default)]
    pub dependencies: Vec<ModrinthDependency>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModrinthDependency {
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModrinthFile {
    pub url: String,
    pub filename: String,
    pub hashes: ModrinthHashes,
    #[serde(default)]
    pub primary: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModrinthHashes {
    #[serde(default)]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct ModrinthSearchResponse {
    hits: Vec<ModrinthSearchHit>,
}

#[derive(Debug, Clone, Deserialize)]
struct ModrinthSearchHit {
    project_id: String,
    slug: String,
    title: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ModrinthProject {
    id: String,
    #[serde(default)]
    slug: String,
    title: String,
    description: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    icon_url: Option<String>,
    #[serde(default)]
    downloads: Option<u64>,
    #[serde(default)]
    followers: Option<u64>,
    #[serde(default)]
    categories: Vec<String>,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    loaders: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct ModrinthProjectMember {
    user: ModrinthProjectUser,
}

#[derive(Debug, Clone, Deserialize)]
struct ModrinthProjectUser {
    username: String,
    #[serde(default)]
    name: Option<String>,
}

impl Default for UpdateService {
    fn default() -> Self {
        Self {
            client: Client::builder()
                .user_agent("ModpackManager/0.1.0 (local update checker)")
                .build()
                .expect("valid Modrinth HTTP client"),
        }
    }
}

impl UpdateService {
    /// Resolve installed files by exact SHA-512 matches, without filename search.
    pub async fn versions_by_file_hashes(
        &self,
        hashes: &[String],
    ) -> Result<HashMap<String, ModrinthVersion>> {
        let mut matches = HashMap::new();
        for batch in hashes.chunks(100) {
            let found: HashMap<String, ModrinthVersion> = self
                .client
                .post(format!("{MODRINTH_API}/version_files"))
                .json(&serde_json::json!({ "hashes": batch, "algorithm": "sha512" }))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            matches.extend(found);
        }
        Ok(matches)
    }

    /// Project ID and slug for each given ID or slug that Modrinth knows.
    pub async fn project_id_slugs(&self, keys: &[String]) -> Result<Vec<(String, String)>> {
        let mut found = Vec::new();
        for batch in keys.chunks(100) {
            let ids_json = serde_json::to_string(batch)?;
            let projects: Vec<ModrinthProject> = self
                .client
                .get(format!("{MODRINTH_API}/projects"))
                .query(&[("ids", ids_json.as_str())])
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            found.extend(projects.into_iter().map(|project| (project.id, project.slug)));
        }
        Ok(found)
    }

    pub async fn get_projects(
        &self,
        project_ids: &[String],
    ) -> Result<Vec<ModrinthProjectSummary>> {
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }

        let ids_json = serde_json::to_string(project_ids)?;
        let projects: Vec<ModrinthProject> = self
            .client
            .get(format!("{MODRINTH_API}/projects"))
            .query(&[("ids", ids_json.as_str())])
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        Ok(projects
            .into_iter()
            .map(ModrinthProjectSummary::from)
            .collect())
    }

    pub async fn get_project_details(&self, project_id: &str) -> Result<ModrinthProjectDetails> {
        let project: ModrinthProject = self
            .client
            .get(format!("{MODRINTH_API}/project/{project_id}"))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let authors = self.project_authors(project_id).await.unwrap_or_default();

        Ok(ModrinthProjectDetails {
            project: project.into(),
            authors,
        })
    }

    async fn project_authors(&self, project_id: &str) -> Result<Vec<String>> {
        let members: Vec<ModrinthProjectMember> = self
            .client
            .get(format!("{MODRINTH_API}/project/{project_id}/members"))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        Ok(members
            .into_iter()
            .map(|member| member.user.name.unwrap_or(member.user.username))
            .collect())
    }

    pub async fn compatible_versions_for_project(
        &self,
        project_id: &str,
        mc_version: Option<&str>,
        loader: Option<&str>,
    ) -> Result<Vec<SuggestionVersionOption>> {
        let versions = self.project_versions(project_id).await?;
        let loader = loader.map(|value| value.to_ascii_lowercase());
        let mut compatible = versions
            .into_iter()
            .filter(|version| {
                mc_version
                    .map(|mc| version.game_versions.iter().any(|value| value == mc))
                    .unwrap_or(true)
            })
            .filter(|version| {
                loader
                    .as_deref()
                    .filter(|value| *value != "unknown" && !value.is_empty())
                    .map(|loader| {
                        version
                            .loaders
                            .iter()
                            .any(|value| value.eq_ignore_ascii_case(loader))
                    })
                    .unwrap_or(true)
            })
            .filter_map(|version| {
                version.primary_file().map(|file| SuggestionVersionOption {
                    version_id: version.id.clone(),
                    version_number: version.version_number.clone(),
                    download_url: file.url.clone(),
                    file_name: file.filename.clone(),
                    expected_sha256: file.hashes.sha256.clone(),
                    release_date: version.date_published.clone(),
                })
            })
            .collect::<Vec<_>>();
        compatible.sort_by(|a, b| b.release_date.cmp(&a.release_date));
        Ok(compatible)
    }

    /// The Modrinth project for a mod ID another mod requires. Tries the projects the requiring
    /// version lists as dependencies first (matched by slug or title), then the mod ID as a slug.
    pub async fn requirement_project(
        &self,
        mod_id: &str,
        dependent_version_id: Option<&str>,
    ) -> Result<Option<(String, String)>> {
        let wanted = normalize_project_key(mod_id);
        if let Some(version_id) = dependent_version_id {
            let version: ModrinthVersion = self
                .client
                .get(format!("{MODRINTH_API}/version/{version_id}"))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let ids = version
                .dependencies
                .iter()
                .filter_map(|dependency| dependency.project_id.clone())
                .collect::<Vec<_>>();
            let projects: Vec<ModrinthProject> = if ids.is_empty() {
                Vec::new()
            } else {
                self.client
                    .get(format!("{MODRINTH_API}/projects"))
                    .query(&[("ids", serde_json::to_string(&ids)?.as_str())])
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?
            };
            if let Some(project) = projects.into_iter().find(|project| {
                normalize_project_key(&project.slug) == wanted
                    || normalize_project_key(&project.title) == wanted
            }) {
                return Ok(Some((project.id, project.title)));
            }
        }
        // Mod IDs use underscores where Modrinth slugs use hyphens (sodium_extra, sodium-extra).
        let hyphenated = mod_id.replace('_', "-");
        let mut slugs = vec![mod_id.to_string()];
        if hyphenated != mod_id {
            slugs.push(hyphenated);
        }
        for slug in slugs {
            let response = self
                .client
                .get(format!("{MODRINTH_API}/project/{slug}"))
                .send()
                .await?;
            if response.status() == reqwest::StatusCode::NOT_FOUND {
                continue;
            }
            let project: ModrinthProject = response.error_for_status()?.json().await?;
            return Ok(Some((project.id, project.title)));
        }
        Ok(None)
    }

    /// Every version of a project for this game version and loader, all release channels,
    /// newest first.
    pub async fn requirement_versions(
        &self,
        project_id: &str,
        mc_version: Option<&str>,
        loader: Option<&str>,
    ) -> Result<Vec<RequirementVersionOption>> {
        let versions = self.project_versions(project_id).await?;
        let mut options = compatible_versions(&versions, mc_version, loader)
            .into_iter()
            .filter_map(|version| {
                version.primary_file().map(|file| RequirementVersionOption {
                    version_id: version.id.clone(),
                    version_number: version.version_number.clone(),
                    version_type: version.version_type.clone(),
                    download_url: file.url.clone(),
                    file_name: file.filename.clone(),
                    expected_sha256: file.hashes.sha256.clone(),
                    release_date: version.date_published.clone(),
                })
            })
            .collect::<Vec<_>>();
        options.sort_by(|a, b| b.release_date.cmp(&a.release_date));
        Ok(options)
    }

    pub async fn check_instance(&self, instance: &Instance, mods: &[ModFile]) -> Vec<UpdateRow> {
        let mut rows = Vec::new();
        for item in mods {
            rows.push(self.check_mod(instance, item).await);
        }
        rows
    }

    async fn check_mod(&self, instance: &Instance, item: &ModFile) -> UpdateRow {
        let metadata = item.metadata.as_ref();
        let current_version = metadata.map(|meta| meta.version.clone());
        let installed_version_id =
            metadata.and_then(|meta| meta.installed_modrinth_version_id.clone());
        let saved_project = metadata
            .and_then(|meta| meta.modrinth_url.as_deref())
            .and_then(extract_modrinth_project_id);
        let loader = metadata
            .map(|meta| loader_kind_to_modrinth(meta.loader))
            .or_else(|| Some(instance.loader.as_str().to_string()));

        match self
            .resolve_project(
                saved_project,
                item.hash_sha256.as_deref(),
                &item.file_name,
                "mod",
            )
            .await
        {
            Ok(Some((project_id, source, candidates))) => {
                self.row_for_project(
                    item.id.clone(),
                    UpdateItemType::Mod,
                    item.file_name.clone(),
                    item.file_path.clone(),
                    current_version,
                    installed_version_id,
                    project_id,
                    source,
                    candidates,
                    instance.mc_version.as_deref(),
                    loader.as_deref(),
                )
                .await
            }
            Ok(None) => unknown_row(
                item.id.clone(),
                UpdateItemType::Mod,
                item.file_name.clone(),
                item.file_path.clone(),
                current_version,
                Vec::new(),
                "No Modrinth match found.",
            ),
            Err(error) => error_row(
                item.id.clone(),
                UpdateItemType::Mod,
                item.file_name.clone(),
                item.file_path.clone(),
                current_version,
                error.to_string(),
            ),
        }
    }

    async fn resolve_project(
        &self,
        saved_project: Option<String>,
        sha256: Option<&str>,
        query: &str,
        project_type: &str,
    ) -> Result<Option<(String, MatchSource, Vec<UpdateCandidate>)>> {
        if let Some(project_id) = saved_project {
            return Ok(Some((project_id, MatchSource::SavedMetadata, Vec::new())));
        }

        if let Some(hash) = sha256.filter(|value| !value.trim().is_empty()) {
            if let Some(version) = self.version_by_hash(hash).await? {
                return Ok(Some((version.project_id, MatchSource::Hash, Vec::new())));
            }
        }

        let candidates = self.search_projects(query, project_type).await?;
        if candidates.is_empty() {
            Ok(None)
        } else {
            Ok(Some((
                candidates[0].project_id.clone(),
                MatchSource::SearchFallback,
                candidates,
            )))
        }
    }

    async fn row_for_project(
        &self,
        item_id: String,
        item_type: UpdateItemType,
        file_name: String,
        file_path: String,
        current_version: Option<String>,
        installed_version_id: Option<String>,
        project_id: String,
        source: MatchSource,
        candidates: Vec<UpdateCandidate>,
        mc_version: Option<&str>,
        loader: Option<&str>,
    ) -> UpdateRow {
        let classification = classify_match_source(source);
        let project_url = Some(format!("https://modrinth.com/project/{project_id}"));
        let mut base = UpdateRow {
            item_id,
            item_type,
            file_name,
            file_path,
            current_version: current_version.clone(),
            latest_version: None,
            latest_version_id: None,
            source: "Modrinth".to_string(),
            project_id: Some(project_id.clone()),
            project_url,
            release_date: None,
            status: UpdateStatus::Unknown,
            match_confidence: classification.confidence,
            confirmed: classification.confirmed,
            candidates,
            latest_file: None,
            changelog: None,
            message: None,
        };

        match self.project_versions(&project_id).await {
            Ok(versions) => {
                if let Some(latest) =
                    select_latest_compatible_version(&versions, mc_version, loader, installed_version_id.as_deref(), current_version.as_deref())
                {
                    base.latest_version = Some(latest.version_number.clone());
                    base.latest_version_id = Some(latest.id.clone());
                    base.release_date = Some(latest.date_published.clone());
                    base.latest_file = latest.primary_file().map(|file| UpdateFile {
                        file_name: file.filename.clone(),
                        url: file.url.clone(),
                        sha256: file.hashes.sha256.clone(),
                    });
                    base.changelog = latest.changelog.clone();
                    base.status = if is_up_to_date(
                        current_version.as_deref(),
                        installed_version_id.as_deref(),
                        latest,
                    ) {
                        UpdateStatus::UpToDate
                    } else {
                        UpdateStatus::UpdateAvailable
                    };
                } else {
                    base.message = Some("No compatible Modrinth version found.".to_string());
                }
            }
            Err(error) => {
                base.status = UpdateStatus::Error;
                base.message = Some(error.to_string());
            }
        }

        base
    }

    async fn version_by_hash(&self, hash: &str) -> Result<Option<ModrinthVersion>> {
        let url = format!("{MODRINTH_API}/version_file/{hash}");
        let response = self
            .client
            .get(url)
            .query(&[("algorithm", "sha256")])
            .send()
            .await?;
        if response.status().as_u16() == 404 {
            return Ok(None);
        }
        Ok(Some(response.error_for_status()?.json().await?))
    }

    async fn project_versions(&self, project_id: &str) -> Result<Vec<ModrinthVersion>> {
        let url = format!("{MODRINTH_API}/project/{project_id}/version");
        Ok(self
            .client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }

    async fn search_projects(
        &self,
        query: &str,
        project_type: &str,
    ) -> Result<Vec<UpdateCandidate>> {
        let facets = format!("[[\"project_type:{project_type}\"]]");
        let response: ModrinthSearchResponse = self
            .client
            .get(format!("{MODRINTH_API}/search"))
            .query(&[
                ("query", cleaned_search_query(query).as_str()),
                ("limit", "5"),
                ("facets", facets.as_str()),
            ])
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(response
            .hits
            .into_iter()
            .map(|hit| UpdateCandidate {
                project_id: hit.project_id,
                slug: hit.slug.clone(),
                title: hit.title,
                project_url: format!("https://modrinth.com/{project_type}/{}", hit.slug),
                source: "Modrinth".to_string(),
            })
            .collect())
    }
}

impl ModrinthVersion {
    pub fn installation_side(&self) -> Option<ModSide> {
        match self.environment.as_deref()? {
            "client_only" | "client_only_server_optional" => Some(ModSide::Client),
            "server_only" | "server_only_client_optional" | "dedicated_server_only" => {
                Some(ModSide::Server)
            }
            "client_and_server" => Some(ModSide::Both),
            _ => None,
        }
    }

    fn primary_file(&self) -> Option<&ModrinthFile> {
        self.files
            .iter()
            .find(|file| file.primary)
            .or_else(|| self.files.first())
    }
}

impl From<ModrinthProject> for ModrinthProjectSummary {
    fn from(project: ModrinthProject) -> Self {
        Self {
            project_id: project.id,
            title: project.title,
            description: project.description,
            body: project.body,
            icon_url: project.icon_url,
            downloads: project.downloads,
            followers: project.followers,
            categories: project.categories,
            game_versions: project.game_versions,
            loaders: project.loaders,
        }
    }
}

fn default_version_type() -> String {
    "release".to_string()
}

/// 0 = release, 1 = beta, 2 = alpha. Unknown labels count as alpha.
fn channel_rank(version_type: &str) -> u8 {
    match version_type.to_ascii_lowercase().as_str() {
        "release" => 0,
        "beta" => 1,
        _ => 2,
    }
}

/// Channel implied by a version label such as "0.8.14-beta.3" or "2.0-rc1", for installs Modrinth
/// cannot identify.
fn channel_from_label(label: &str) -> u8 {
    let label = label.to_ascii_lowercase();
    if ["alpha", "snapshot", "-a."].iter().any(|marker| label.contains(marker)) {
        2
    } else if ["beta", "-pre", "-rc", ".rc", "-b."].iter().any(|marker| label.contains(marker)) {
        1
    } else {
        0
    }
}

/// Newest version for this game version and loader, never less stable than what is installed and
/// never older than it. A stable install only moves to stable releases; a beta install may take
/// betas or releases, so mods that never leave beta keep updating. When the installed version is
/// unknown, the most stable channel the project publishes for this game version wins.
pub fn select_latest_compatible_version<'a>(
    versions: &'a [ModrinthVersion],
    mc_version: Option<&str>,
    loader: Option<&str>,
    installed_version_id: Option<&str>,
    installed_label: Option<&str>,
) -> Option<&'a ModrinthVersion> {
    let compatible = compatible_versions(versions, mc_version, loader);
    let installed = installed_version_id
        .and_then(|id| versions.iter().find(|version| version.id == id))
        .or_else(|| {
            let label = installed_label?.trim();
            versions
                .iter()
                .find(|version| version.version_number.trim().eq_ignore_ascii_case(label))
        });
    let installed_rank = installed
        .map(|version| channel_rank(&version.version_type))
        .or_else(|| installed_label.map(channel_from_label).filter(|rank| *rank > 0));
    let allowed_rank = installed_rank.unwrap_or_else(|| {
        compatible
            .iter()
            .map(|version| channel_rank(&version.version_type))
            .min()
            .unwrap_or(0)
    });
    let newest = compatible
        .into_iter()
        .filter(|version| channel_rank(&version.version_type) <= allowed_rank)
        .max_by(|a, b| a.date_published.cmp(&b.date_published))?;
    // Never offer something older than what is installed; report the installed version instead.
    match installed {
        Some(current) if newest.date_published < current.date_published => Some(current),
        _ => Some(newest),
    }
}

fn compatible_versions<'a>(
    versions: &'a [ModrinthVersion],
    mc_version: Option<&str>,
    loader: Option<&str>,
) -> Vec<&'a ModrinthVersion> {
    let loader = loader.map(|value| value.to_ascii_lowercase());
    versions
        .iter()
        .filter(|version| {
            mc_version
                .map(|mc| version.game_versions.iter().any(|value| value == mc))
                .unwrap_or(true)
        })
        .filter(|version| {
            loader
                .as_deref()
                .filter(|value| *value != "unknown" && !value.is_empty())
                .map(|loader| {
                    version
                        .loaders
                        .iter()
                        .any(|value| value.eq_ignore_ascii_case(loader))
                })
                .unwrap_or(true)
        })
        .collect()
}

pub fn classify_match_source(source: MatchSource) -> MatchClassification {
    match source {
        MatchSource::SavedMetadata | MatchSource::Hash => MatchClassification {
            confidence: UpdateMatchConfidence::Exact,
            confirmed: true,
        },
        MatchSource::SearchFallback => MatchClassification {
            confidence: UpdateMatchConfidence::Candidate,
            confirmed: false,
        },
    }
}

pub fn is_up_to_date(
    current_version: Option<&str>,
    installed_version_id: Option<&str>,
    latest: &ModrinthVersion,
) -> bool {
    installed_version_id
        .map(|id| id == latest.id)
        .unwrap_or(false)
        || current_version
            .map(|version| version == latest.version_number)
            .unwrap_or(false)
}

pub fn extract_modrinth_project_id(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains("modrinth.com") && !trimmed.contains('/') && !trimmed.contains('.') {
        return Some(trimmed.to_string());
    }

    let normalized = trimmed
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("www.");
    let parts: Vec<&str> = normalized.split('/').collect();
    if parts.first().copied() != Some("modrinth.com") {
        return None;
    }
    match parts.as_slice() {
        [_, "mod" | "resourcepack" | "shader" | "project", slug, ..] if !slug.is_empty() => {
            Some((*slug).to_string())
        }
        _ => None,
    }
}

pub async fn download_bytes(url: &str) -> Result<Vec<u8>> {
    Ok(download_client()
        .get(url)
        .header(USER_AGENT, "ModpackManager/0.1.0 (local update downloader)")
        .send()
        .await
        .with_context(|| format!("Failed to download {url}"))?
        .error_for_status()?
        .bytes()
        .await?
        .to_vec())
}

pub async fn prefetch_update_file(url: &str, expected_sha256: Option<&str>) -> Result<String> {
    let mut response = download_client()
        .get(url)
        .header(USER_AGENT, "ModpackManager/0.1.0 (local update downloader)")
        .send()
        .await
        .with_context(|| format!("Failed to download {url}"))?
        .error_for_status()?;
    let path = std::env::temp_dir().join(format!("modly-update-{}.jar", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let result = async {
        let mut hash = Sha256::new();
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk)?;
            hash.update(&chunk);
        }
        if let Some(expected) = expected_sha256 {
            if !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(expected) {
                bail!("Downloaded JAR does not match expected SHA-256 hash");
            }
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    if let Err(error) = result {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    Ok(path.to_string_lossy().to_string())
}

fn cleaned_search_query(value: &str) -> String {
    value
        .replace(".jar", "")
        .replace(".zip", "")
        .replace(['_', '-'], " ")
        .split_whitespace()
        .take(8)
        .collect::<Vec<_>>()
        .join(" ")
}

/// "Kotlin For Forge", "kotlin-for-forge" and "kotlin_for_forge" all compare equal.
fn normalize_project_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

fn loader_kind_to_modrinth(loader: LoaderKind) -> String {
    match loader {
        LoaderKind::Fabric => "fabric",
        LoaderKind::Forge => "forge",
        LoaderKind::NeoForge => "neoforge",
        LoaderKind::Quilt => "quilt",
        LoaderKind::Unknown => "unknown",
    }
    .to_string()
}

fn unknown_row(
    item_id: String,
    item_type: UpdateItemType,
    file_name: String,
    file_path: String,
    current_version: Option<String>,
    candidates: Vec<UpdateCandidate>,
    message: &str,
) -> UpdateRow {
    UpdateRow {
        item_id,
        item_type,
        file_name,
        file_path,
        current_version,
        latest_version: None,
        latest_version_id: None,
        source: "Unknown".to_string(),
        project_id: None,
        project_url: None,
        release_date: None,
        status: UpdateStatus::Unknown,
        match_confidence: UpdateMatchConfidence::Unknown,
        confirmed: false,
        candidates,
        latest_file: None,
        changelog: None,
        message: Some(message.to_string()),
    }
}

fn error_row(
    item_id: String,
    item_type: UpdateItemType,
    file_name: String,
    file_path: String,
    current_version: Option<String>,
    message: String,
) -> UpdateRow {
    UpdateRow {
        status: UpdateStatus::Error,
        message: Some(message),
        ..unknown_row(
            item_id,
            item_type,
            file_name,
            file_path,
            current_version,
            Vec::new(),
            "",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_clear_modrinth_installation_sides() {
        let mut candidate = version("id", "1.0", "2026-01-01T00:00:00Z", &[], &[]);
        for (environment, expected) in [
            ("client_only", Some(ModSide::Client)),
            ("client_only_server_optional", Some(ModSide::Client)),
            ("server_only", Some(ModSide::Server)),
            ("server_only_client_optional", Some(ModSide::Server)),
            ("dedicated_server_only", Some(ModSide::Server)),
            ("client_and_server", Some(ModSide::Both)),
            ("client_or_server", None),
            ("client_or_server_prefers_both", None),
            ("singleplayer_only", None),
            ("unknown", None),
        ] {
            candidate.environment = Some(environment.to_string());
            assert_eq!(candidate.installation_side(), expected, "{environment}");
        }
    }

    fn version(
        id: &str,
        number: &str,
        published: &str,
        game_versions: &[&str],
        loaders: &[&str],
    ) -> ModrinthVersion {
        ModrinthVersion {
            id: id.to_string(),
            project_id: "sodium".to_string(),
            version_number: number.to_string(),
            date_published: published.to_string(),
            version_type: "release".to_string(),
            changelog: Some(format!("Changes for {number}")),
            game_versions: game_versions
                .iter()
                .map(|value| value.to_string())
                .collect(),
            loaders: loaders.iter().map(|value| value.to_string()).collect(),
            environment: None,
            dependencies: Vec::new(),
            files: vec![ModrinthFile {
                url: "https://cdn.modrinth.com/sodium.jar".to_string(),
                filename: format!("sodium-{number}.jar"),
                hashes: ModrinthHashes {
                    sha256: Some("def".to_string()),
                },
                primary: true,
            }],
        }
    }

    #[test]
    fn selects_newest_strictly_compatible_version() {
        let versions = vec![
            version(
                "old",
                "0.5.8",
                "2024-01-01T00:00:00Z",
                &["1.20.1"],
                &["fabric"],
            ),
            version(
                "wrong-loader",
                "0.6.0",
                "2025-01-01T00:00:00Z",
                &["1.20.1"],
                &["forge"],
            ),
            version(
                "wrong-game",
                "0.6.1",
                "2025-02-01T00:00:00Z",
                &["1.21.1"],
                &["fabric"],
            ),
            version(
                "new",
                "0.5.9",
                "2025-03-01T00:00:00Z",
                &["1.20.1"],
                &["fabric"],
            ),
        ];

        let selected = select_latest_compatible_version(&versions, Some("1.20.1"), Some("fabric"), None, None);

        assert_eq!(selected.map(|version| version.id.as_str()), Some("new"));
    }

    fn channel(mut version: ModrinthVersion, version_type: &str) -> ModrinthVersion {
        version.version_type = version_type.to_string();
        version
    }

    #[test]
    fn stable_install_skips_newer_betas() {
        let versions = vec![
            version("stable", "0.8.13", "2025-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]),
            channel(version("beta", "0.8.14-beta.3", "2025-02-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
        ];
        let selected = select_latest_compatible_version(&versions, Some("1.21.1"), Some("neoforge"), Some("stable"), None);
        assert_eq!(selected.map(|version| version.id.as_str()), Some("stable"));
    }

    #[test]
    fn beta_install_may_take_newer_betas_and_releases() {
        let versions = vec![
            channel(version("beta-1", "1.0-beta.1", "2025-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
            channel(version("beta-2", "1.0-beta.2", "2025-02-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
            channel(version("alpha", "1.1-alpha.1", "2025-03-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "alpha"),
        ];
        let selected = select_latest_compatible_version(&versions, Some("1.21.1"), Some("neoforge"), Some("beta-1"), None);
        assert_eq!(selected.map(|version| version.id.as_str()), Some("beta-2"));
    }

    #[test]
    fn unknown_install_prefers_stable_and_falls_back_to_betas_only_without_one() {
        let mixed = vec![
            version("stable", "1.0", "2025-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]),
            channel(version("beta", "1.1-beta", "2025-02-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
        ];
        let selected = select_latest_compatible_version(&mixed, Some("1.21.1"), Some("neoforge"), None, None);
        assert_eq!(selected.map(|version| version.id.as_str()), Some("stable"));

        let betas_only = vec![channel(version("beta", "1.1-beta", "2025-02-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta")];
        let selected = select_latest_compatible_version(&betas_only, Some("1.21.1"), Some("neoforge"), None, None);
        assert_eq!(selected.map(|version| version.id.as_str()), Some("beta"));
    }

    #[test]
    fn unidentified_beta_install_keeps_getting_betas_instead_of_an_old_stable() {
        let versions = vec![
            version("old-stable", "1.0", "2024-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]),
            channel(version("beta-3", "2.0-beta.3", "2025-02-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
            channel(version("beta-4", "2.0-beta.4", "2025-03-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "beta"),
        ];
        // Matched by its version label, not by ID.
        let selected = select_latest_compatible_version(&versions, Some("1.21.1"), Some("neoforge"), None, Some("2.0-beta.3"));
        assert_eq!(selected.map(|version| version.id.as_str()), Some("beta-4"));
        // Not on Modrinth's list at all: the "beta" in its label still marks it as a beta.
        let selected = select_latest_compatible_version(&versions, Some("1.21.1"), Some("neoforge"), None, Some("2.0-beta.2-custom"));
        assert_eq!(selected.map(|version| version.id.as_str()), Some("beta-4"));
    }

    #[test]
    fn never_offers_a_version_older_than_the_installed_one() {
        let versions = vec![
            version("stable", "1.0", "2024-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]),
            channel(version("alpha", "2.0-alpha", "2025-01-01T00:00:00Z", &["1.21.1"], &["neoforge"]), "alpha"),
        ];
        // An alpha install whose only newer option does not exist: stay on the installed alpha.
        let selected = select_latest_compatible_version(&versions, Some("1.21.1"), Some("neoforge"), Some("alpha"), None);
        assert_eq!(selected.map(|version| version.id.as_str()), Some("alpha"));
    }

    #[test]
    fn classifies_search_fallback_as_candidate_not_exact() {
        let matched = classify_match_source(MatchSource::SearchFallback);

        assert_eq!(matched.confidence, UpdateMatchConfidence::Candidate);
        assert!(!matched.confirmed);
    }

    #[test]
    fn extracts_modrinth_project_slug_from_url() {
        assert_eq!(
            extract_modrinth_project_id("https://modrinth.com/mod/sodium"),
            Some("sodium".to_string())
        );
        assert_eq!(
            extract_modrinth_project_id("modrinth.com/resourcepack/fresh-animations"),
            Some("fresh-animations".to_string())
        );
    }

    #[test]
    fn treats_matching_installed_version_id_as_up_to_date_when_labels_differ() {
        let latest = version(
            "version-id",
            "1.3.2+1.20.4",
            "2025-03-01T00:00:00Z",
            &["1.20.4"],
            &["fabric"],
        );

        assert!(is_up_to_date(Some("1.3.2"), Some("version-id"), &latest));
    }
}
