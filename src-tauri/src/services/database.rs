use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;

use anyhow::{Context, Result};
use rusqlite::{params, Connection};
use serde_json::Value;
use uuid::Uuid;

use crate::models::category::{
    CreateCategoryInput, DeleteCategoryInput, DeleteCategoryMode, InstanceCategory,
};
use crate::models::change_plan::{ChangeBackup, ManualEdgeBackup};
use crate::models::community::{CommunityIssue, IssueSource};
use crate::models::crash::CrashAnalysis;
use crate::models::instance::{CreateInstanceInput, Instance, LoaderType, UpdateInstanceInput};
use crate::models::mod_metadata::{
    BulkUpdateModMetadataInput, ModFile, ModIntegrityAudit, ModIntegrityAuditStatus,
    ModIntegrityReport, ModMetadata, ModRelationshipEdge, ModRelationshipGraph,
    ModRelationshipGraphNode, ModRelationshipType, ModRelationshipsForMod, ModSuggestion,
    UpdateModMetadataInput, UpdateModRelationshipInput, UpsertModSuggestionInput,
};
use crate::models::pack_item::{PackItem, PackItemMetadata, PackType, UpdatePackItemMetadataInput};
use crate::models::pack_truth::{SavedHealthyState, SavedPackHealthCheck};
use crate::models::scout::{ScoutAnalysis, ScoutPackProfile, ScoutRecommendationDecision, ScoutTarget};
use crate::models::settings::AppSettings;
use crate::models::updates::{SavedUpdateCheck, UpdateRow};

mod diagnostics;
#[cfg(test)]
use diagnostics::{COMMUNITY_CACHE_DAYS, CRASH_ANALYSES_KEPT_PER_INSTANCE};

pub struct Database {
    conn: Mutex<Connection>,
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS instances (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    game_dir TEXT NOT NULL UNIQUE,
    loader TEXT NOT NULL DEFAULT 'unknown',
    mc_version TEXT,
    icon TEXT,
    resource_packs_path TEXT,
    shader_packs_path TEXT,
    data_packs_path TEXT,
    config_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mods (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    installed_at TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    to_be_deleted INTEGER NOT NULL DEFAULT 0,
    hash_sha256 TEXT,
    source_url TEXT,
    metadata_json TEXT,
    UNIQUE(instance_id, file_path)
);

CREATE TABLE IF NOT EXISTS mod_suggestions (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    hash_sha256 TEXT,
    source_url TEXT,
    metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    context TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instance_categories (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,
    UNIQUE(instance_id, name)
);

CREATE TABLE IF NOT EXISTS mod_category_tags (
    mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL REFERENCES instance_categories(id) ON DELETE CASCADE,
    PRIMARY KEY (mod_id, category_id)
);

-- Mods Gemini has already been asked to categorize, so later scans don't ask again.
CREATE TABLE IF NOT EXISTS mod_categorize_attempts (
    mod_id TEXT PRIMARY KEY NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    attempted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mod_suggestion_category_tags (
    suggestion_id TEXT NOT NULL REFERENCES mod_suggestions(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL REFERENCES instance_categories(id) ON DELETE CASCADE,
    PRIMARY KEY (suggestion_id, category_id)
);

CREATE TABLE IF NOT EXISTS mod_relationships (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    source_mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    target_mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    relationship_type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(source_mod_id, target_mod_id)
);

CREATE TABLE IF NOT EXISTS mod_relationship_exclusions (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    source_mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    target_mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
    PRIMARY KEY (source_mod_id, target_mod_id)
);

CREATE TABLE IF NOT EXISTS pack_items (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    pack_type TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    installed_at TEXT NOT NULL DEFAULT '',
    is_dir INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    hash_sha256 TEXT,
    metadata_json TEXT,
    UNIQUE(instance_id, pack_type, file_path)
);

CREATE TABLE IF NOT EXISTS mod_integrity_audits (
    instance_id TEXT PRIMARY KEY NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    audited_at TEXT NOT NULL,
    total_mods INTEGER NOT NULL,
    healthy_mods INTEGER NOT NULL,
    corrupted_mods INTEGER NOT NULL,
    status TEXT NOT NULL,
    reports_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS update_checks (
    instance_id TEXT PRIMARY KEY NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    checked_at TEXT NOT NULL,
    rows_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pack_health_checks (
    instance_id TEXT PRIMARY KEY NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    checked_at TEXT NOT NULL,
    result_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pack_healthy_states (
    instance_id TEXT PRIMARY KEY NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    saved_at TEXT NOT NULL,
    mods_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS config_mod_ids (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    mod_id TEXT NOT NULL,
    PRIMARY KEY (instance_id, mod_id)
);

CREATE TABLE IF NOT EXISTS pack_truth_snapshots (
    instance_id TEXT PRIMARY KEY NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    truth_json TEXT NOT NULL,
    files_fingerprint TEXT NOT NULL,
    records_fingerprint TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_targets (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    mods_path TEXT NOT NULL UNIQUE,
    instance_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_analyses (
    id TEXT PRIMARY KEY NOT NULL,
    target_id TEXT NOT NULL REFERENCES scout_targets(id) ON DELETE CASCADE,
    scanned_at TEXT NOT NULL,
    analysis_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_pack_profiles (
    target_id TEXT PRIMARY KEY NOT NULL REFERENCES scout_targets(id) ON DELETE CASCADE,
    profile_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_provider_cache (
    cache_key TEXT PRIMARY KEY NOT NULL,
    response_json TEXT NOT NULL,
    fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_recommendation_decisions (
    target_id TEXT NOT NULL REFERENCES scout_targets(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision = 'rejected'),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (target_id, project_id)
);

CREATE TABLE IF NOT EXISTS scout_recommendation_feedback (
    target_id TEXT NOT NULL REFERENCES scout_targets(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('liked', 'installed', 'disliked', 'seen')),
    title TEXT NOT NULL DEFAULT '',
    categories_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (target_id, project_id)
);

CREATE TABLE IF NOT EXISTS crash_analyses (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    analyzed_at TEXT NOT NULL,
    analysis_json TEXT NOT NULL,
    PRIMARY KEY (instance_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS issue_sources (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    project_id TEXT,
    issue_url TEXT,
    source_url TEXT,
    repository TEXT,
    provider TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY (instance_id, file_path)
);

CREATE TABLE IF NOT EXISTS community_issue_cache (
    cache_key TEXT PRIMARY KEY NOT NULL,
    fetched_at TEXT NOT NULL,
    issues_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mods_instance ON mods(instance_id);
CREATE INDEX IF NOT EXISTS idx_mod_suggestions_instance ON mod_suggestions(instance_id);
CREATE INDEX IF NOT EXISTS idx_mod_suggestion_categories ON mod_suggestion_category_tags(suggestion_id);
CREATE INDEX IF NOT EXISTS idx_mod_relationships_source ON mod_relationships(source_mod_id);
CREATE INDEX IF NOT EXISTS idx_mod_relationships_target ON mod_relationships(target_mod_id);
CREATE INDEX IF NOT EXISTS idx_pack_items_instance ON pack_items(instance_id, pack_type);
CREATE INDEX IF NOT EXISTS idx_categories_instance ON instance_categories(instance_id);
CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scout_analyses_target ON scout_analyses(target_id, scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_crash_analyses_instance ON crash_analyses(instance_id, analyzed_at DESC);
"#;

fn remove_legacy_launcher_data(conn: &mut Connection) -> Result<()> {
    let transaction = conn.transaction()?;
    transaction.execute_batch(
        "DROP TABLE IF EXISTS launch_configs;
         DELETE FROM settings WHERE key IN ('default_java_path', 'default_max_memory_mb');",
    )?;
    transaction.commit()?;
    Ok(())
}

/// Earlier versions hid every skipped recommendation for good. They now count as "seen", which only
/// moves them down the list. Runs once, so later changes to that feedback are never undone.
fn migrate_scout_rejections(conn: &mut Connection) -> Result<()> {
    let transaction = conn.transaction()?;
    let migrated: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key = 'scout_feedback_v1')",
        [],
        |row| row.get(0),
    )?;
    if !migrated {
        transaction.execute(
            "INSERT OR IGNORE INTO scout_recommendation_feedback (target_id, project_id, decision, updated_at)
             SELECT target_id, project_id, 'seen', updated_at FROM scout_recommendation_decisions",
            [],
        )?;
        transaction.execute("INSERT INTO settings (key, value) VALUES ('scout_feedback_v1', 'true')", [])?;
    }
    transaction.commit()?;
    Ok(())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, definition: &str) -> Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for existing in columns {
        if existing? == column {
            return Ok(());
        }
    }
    conn.execute(
        &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
        [],
    )?;
    Ok(())
}

fn backfill_config_mod_ids(conn: &Connection) -> Result<()> {
    let mut stmt = conn
        .prepare("SELECT instance_id, metadata_json FROM mods WHERE metadata_json IS NOT NULL")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (instance_id, json) in rows {
        if let Ok(metadata) = serde_json::from_str::<ModMetadata>(&json) {
            for id in metadata
                .mod_id
                .iter()
                .chain(metadata.provided_mod_ids.iter())
            {
                let id = id.trim().to_ascii_lowercase();
                if !id.is_empty() {
                    conn.execute("INSERT OR IGNORE INTO config_mod_ids (instance_id, mod_id) VALUES (?1, ?2)", params![instance_id, id])?;
                }
            }
        }
    }
    Ok(())
}

fn valid_category_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn reset_legacy_mod_side_defaults(conn: &Connection) -> Result<()> {
    let already_reset: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key = 'reset_mod_side_defaults_v1')",
        [],
        |row| row.get(0),
    )?;
    if already_reset {
        return Ok(());
    }

    let mut stmt =
        conn.prepare("SELECT id, metadata_json FROM mods WHERE metadata_json IS NOT NULL")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    for row in rows {
        let (id, metadata_json) = row?;
        let Ok(mut value) = serde_json::from_str::<Value>(&metadata_json) else {
            continue;
        };
        let Some(side) = value.get("side").and_then(|entry| entry.as_str()) else {
            continue;
        };
        if side != "both" {
            continue;
        }
        if let Some(object) = value.as_object_mut() {
            object.insert("side".to_string(), Value::String("unknown".to_string()));
            conn.execute(
                "UPDATE mods SET metadata_json = ?1 WHERE id = ?2",
                params![serde_json::to_string(&value)?, id],
            )?;
        }
    }

    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('reset_mod_side_defaults_v1', 'true')",
        [],
    )?;
    Ok(())
}

impl Database {
    pub fn new(app_data_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&app_data_dir)?;
        let db_path = app_data_dir.join("modpack_manager.db");
        let mut conn = Connection::open(&db_path)
            .with_context(|| format!("Failed to open database at {}", db_path.display()))?;
        conn.execute("PRAGMA foreign_keys = ON", [])?;
        conn.execute_batch(SCHEMA)?;
        backfill_config_mod_ids(&conn)?;
        remove_legacy_launcher_data(&mut conn)?;
        migrate_scout_rejections(&mut conn)?;
        ensure_column(&conn, "instances", "resource_packs_path", "TEXT")?;
        ensure_column(&conn, "instances", "shader_packs_path", "TEXT")?;
        ensure_column(&conn, "instances", "data_packs_path", "TEXT")?;
        ensure_column(&conn, "instances", "config_path", "TEXT")?;
        ensure_column(&conn, "mods", "source_url", "TEXT")?;
        ensure_column(&conn, "mods", "to_be_deleted", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_column(&conn, "instance_categories", "color", "TEXT")?;
        conn.execute_batch(
            "UPDATE instance_categories SET color = CASE ((rowid - 1) % 8)
                WHEN 0 THEN '#3b82f6' WHEN 1 THEN '#a855f7'
                WHEN 2 THEN '#22c55e' WHEN 3 THEN '#f59e0b'
                WHEN 4 THEN '#ef4444' WHEN 5 THEN '#06b6d4'
                WHEN 6 THEN '#ec4899' ELSE '#84cc16' END
             WHERE color IS NULL",
        )?;
        ensure_column(&conn, "mods", "installed_at", "TEXT NOT NULL DEFAULT ''")?;
        conn.execute(
            "UPDATE mods SET installed_at = COALESCE(NULLIF(installed_at, ''), CURRENT_TIMESTAMP)",
            [],
        )?;
        reset_legacy_mod_side_defaults(&conn)?;
        ensure_column(&conn, "pack_items", "hash_sha256", "TEXT")?;
        ensure_column(&conn, "pack_items", "installed_at", "TEXT NOT NULL DEFAULT ''")?;
        {
            let mut stmt = conn.prepare("SELECT id, file_path FROM pack_items WHERE installed_at = ''")?;
            let entries = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, path) in entries {
                let timestamp = std::fs::metadata(path)
                    .ok()
                    .and_then(|metadata| metadata.created().or_else(|_| metadata.modified()).ok())
                    .map(|time| chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339())
                    .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
                conn.execute("UPDATE pack_items SET installed_at = ?1 WHERE id = ?2", params![timestamp, id])?;
            }
        }
        let cleared_pack_update_cache: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE key = 'cleared_pack_update_cache_v1')",
            [],
            |row| row.get(0),
        )?;
        if !cleared_pack_update_cache {
            conn.execute("DELETE FROM update_checks", [])?;
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('cleared_pack_update_cache_v1', 'true')",
                [],
            )?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn list_scout_targets(&self) -> Result<Vec<ScoutTarget>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare(
            "SELECT id, name, mods_path, instance_id, created_at, updated_at FROM scout_targets ORDER BY updated_at DESC",
        )?;
        let targets = statement
            .query_map([], Self::row_to_scout_target)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(targets)
    }

    pub fn get_scout_target(&self, id: &str) -> Result<Option<ScoutTarget>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare(
            "SELECT id, name, mods_path, instance_id, created_at, updated_at FROM scout_targets WHERE id = ?1",
        )?;
        let mut rows = statement.query_map(params![id], Self::row_to_scout_target)?;
        rows.next().transpose().map_err(Into::into)
    }

    pub fn upsert_scout_target(
        &self,
        name: String,
        mods_path: String,
        instance_id: Option<String>,
    ) -> Result<ScoutTarget> {
        let now = chrono::Utc::now().to_rfc3339();
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO scout_targets (id, name, mods_path, instance_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(mods_path) DO UPDATE SET name = excluded.name, instance_id = excluded.instance_id, updated_at = excluded.updated_at",
            params![id, name, mods_path, instance_id, now],
        )?;
        conn.query_row(
            "SELECT id, name, mods_path, instance_id, created_at, updated_at FROM scout_targets WHERE mods_path = ?1",
            params![mods_path],
            Self::row_to_scout_target,
        ).map_err(Into::into)
    }

    pub fn save_scout_analysis(&self, analysis: &ScoutAnalysis) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO scout_analyses (id, target_id, scanned_at, analysis_json) VALUES (?1, ?2, ?3, ?4)",
            params![analysis.id, analysis.target_id, analysis.scanned_at, serde_json::to_string(analysis)?],
        )?;
        conn.execute(
            "UPDATE scout_targets SET updated_at = ?1 WHERE id = ?2",
            params![analysis.scanned_at, analysis.target_id],
        )?;
        Ok(())
    }

    pub fn get_latest_scout_analysis(&self, target_id: &str) -> Result<Option<ScoutAnalysis>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare(
            "SELECT analysis_json FROM scout_analyses WHERE target_id = ?1 ORDER BY scanned_at DESC LIMIT 1",
        )?;
        let mut rows = statement.query_map(params![target_id], |row| row.get::<_, String>(0))?;
        rows.next()
            .transpose()?
            .map(|json| serde_json::from_str(&json).map_err(Into::into))
            .transpose()
    }

    pub fn get_scout_pack_profile(&self, target_id: &str) -> Result<Option<ScoutPackProfile>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare("SELECT profile_json FROM scout_pack_profiles WHERE target_id = ?1")?;
        let mut rows = statement.query(params![target_id])?;
        rows.next()?
            .map(|row| serde_json::from_str::<ScoutPackProfile>(&row.get::<_, String>(0)?).map_err(Into::into))
            .transpose()
    }

    pub fn save_scout_pack_profile(&self, profile: &ScoutPackProfile) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO scout_pack_profiles (target_id, profile_json) VALUES (?1, ?2)
             ON CONFLICT(target_id) DO UPDATE SET profile_json = excluded.profile_json",
            params![profile.target_id, serde_json::to_string(profile)?],
        )?;
        Ok(())
    }

    pub fn get_scout_provider_cache(
        &self,
        cache_key: &str,
        max_age_seconds: i64,
    ) -> Result<Option<String>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare(
            "SELECT response_json, fetched_at FROM scout_provider_cache WHERE cache_key = ?1",
        )?;
        let mut rows = statement.query_map(params![cache_key], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let Some((json, fetched_at)) = rows.next().transpose()? else {
            return Ok(None);
        };
        let fetched_at = chrono::DateTime::parse_from_rfc3339(&fetched_at)?;
        let age = chrono::Utc::now().signed_duration_since(fetched_at.with_timezone(&chrono::Utc));
        Ok((age.num_seconds() <= max_age_seconds).then_some(json))
    }

    pub fn get_scout_provider_cache_entry(&self, cache_key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement =
            conn.prepare("SELECT response_json FROM scout_provider_cache WHERE cache_key = ?1")?;
        let mut rows = statement.query_map(params![cache_key], |row| row.get::<_, String>(0))?;
        rows.next().transpose().map_err(Into::into)
    }

    pub fn save_scout_provider_cache(
        &self,
        cache_key: &str,
        response_json: &str,
        fetched_at: &str,
    ) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO scout_provider_cache (cache_key, response_json, fetched_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(cache_key) DO UPDATE SET response_json = excluded.response_json, fetched_at = excluded.fetched_at",
            params![cache_key, response_json, fetched_at],
        )?;
        Ok(())
    }

    pub fn list_scout_recommendation_decisions(
        &self,
        target_id: &str,
    ) -> Result<Vec<ScoutRecommendationDecision>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut statement = conn.prepare(
            "SELECT target_id, project_id, decision, title, categories_json, updated_at FROM scout_recommendation_feedback WHERE target_id = ?1 ORDER BY updated_at DESC"
        )?;
        let rows = statement.query_map(params![target_id], |row| {
            Ok(ScoutRecommendationDecision {
                target_id: row.get(0)?,
                project_id: row.get(1)?,
                decision: row.get(2)?,
                title: row.get(3)?,
                categories: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default(),
                updated_at: row.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn set_scout_recommendation_decision(
        &self,
        target_id: &str,
        project_id: &str,
        decision: &str,
        title: &str,
        categories: &[String],
    ) -> Result<()> {
        if project_id.trim().is_empty() || !matches!(decision, "liked" | "installed" | "disliked" | "seen" | "clear") {
            anyhow::bail!("Invalid recommendation decision");
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let now = chrono::Utc::now().to_rfc3339();
        let categories = serde_json::to_string(categories)?;
        match decision {
            "clear" => {
                conn.execute("DELETE FROM scout_recommendation_feedback WHERE target_id = ?1 AND project_id = ?2", params![target_id, project_id])?;
            }
            // Skipping a mod never replaces a like or dislike.
            "seen" => {
                conn.execute(
                    "INSERT OR IGNORE INTO scout_recommendation_feedback (target_id, project_id, decision, title, categories_json, updated_at) VALUES (?1, ?2, 'seen', ?3, ?4, ?5)",
                    params![target_id, project_id, title, categories, now],
                )?;
            }
            _ => {
                conn.execute(
                    "INSERT INTO scout_recommendation_feedback (target_id, project_id, decision, title, categories_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(target_id, project_id) DO UPDATE SET decision = excluded.decision, title = excluded.title,
                       categories_json = excluded.categories_json, updated_at = excluded.updated_at",
                    params![target_id, project_id, decision, title, categories, now],
                )?;
            }
        }
        Ok(())
    }

    fn row_to_scout_target(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScoutTarget> {
        Ok(ScoutTarget {
            id: row.get(0)?,
            name: row.get(1)?,
            mods_path: row.get(2)?,
            instance_id: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        })
    }

    pub fn get_settings(&self) -> Result<AppSettings> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut settings = AppSettings::default();
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (key, value) = row?;
            match key.as_str() {
                "minecraft_dir" => settings.minecraft_dir = Some(value),
                "instances_dir" => settings.instances_dir = Some(value),
                "export_modpack_dir" => settings.export_modpack_dir = non_empty_setting(value),
                "export_modlist_dir" => settings.export_modlist_dir = non_empty_setting(value),
                "auto_scan_on_instance_add" => settings.auto_scan_on_instance_add = value == "true",
                "auto_scan_after_mod_add" => settings.auto_scan_after_mod_add = value == "true",
                "auto_audit_after_scan" => settings.auto_audit_after_scan = value == "true",
                "audit_stale_days" => settings.audit_stale_days = value.parse().unwrap_or(7),
                "include_disabled_mods_in_exports" => {
                    settings.include_disabled_mods_in_exports = value == "true"
                }
                "include_audit_in_exports" => settings.include_audit_in_exports = value == "true",
                "theme" => settings.theme = value,
                "last_instance_id" => settings.last_instance_id = Some(value),
                "modrinth_enabled" => settings.modrinth_enabled = value == "true",
                "curseforge_enabled" => settings.curseforge_enabled = value == "true",
                "launch_window_mode" => settings.launch_window_mode = value,
                "ai_pack_profiles" => settings.ai_pack_profiles = value == "true",
                "ai_auto_categorize" => settings.ai_auto_categorize = value == "true",
                _ => {}
            }
        }
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let pairs: Vec<(&str, String)> = vec![
            (
                "minecraft_dir",
                settings.minecraft_dir.clone().unwrap_or_default(),
            ),
            (
                "instances_dir",
                settings.instances_dir.clone().unwrap_or_default(),
            ),
            (
                "export_modpack_dir",
                settings.export_modpack_dir.clone().unwrap_or_default(),
            ),
            (
                "export_modlist_dir",
                settings.export_modlist_dir.clone().unwrap_or_default(),
            ),
            (
                "auto_scan_on_instance_add",
                settings.auto_scan_on_instance_add.to_string(),
            ),
            (
                "auto_scan_after_mod_add",
                settings.auto_scan_after_mod_add.to_string(),
            ),
            (
                "auto_audit_after_scan",
                settings.auto_audit_after_scan.to_string(),
            ),
            ("audit_stale_days", settings.audit_stale_days.to_string()),
            (
                "include_disabled_mods_in_exports",
                settings.include_disabled_mods_in_exports.to_string(),
            ),
            (
                "include_audit_in_exports",
                settings.include_audit_in_exports.to_string(),
            ),
            ("theme", settings.theme.clone()),
            (
                "last_instance_id",
                settings.last_instance_id.clone().unwrap_or_default(),
            ),
            ("modrinth_enabled", settings.modrinth_enabled.to_string()),
            (
                "curseforge_enabled",
                settings.curseforge_enabled.to_string(),
            ),
            ("launch_window_mode", settings.launch_window_mode.clone()),
            ("ai_pack_profiles", settings.ai_pack_profiles.to_string()),
            ("ai_auto_categorize", settings.ai_auto_categorize.to_string()),
        ];
        for (key, value) in pairs {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        Ok(())
    }

    pub fn list_instances(&self) -> Result<Vec<Instance>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT i.id, i.name, i.game_dir, i.loader, i.mc_version, i.icon,
                    i.resource_packs_path, i.shader_packs_path, i.data_packs_path, i.config_path,
                    i.created_at, i.updated_at,
                    (SELECT COUNT(*) FROM mods m WHERE m.instance_id = i.id) as mod_count,
                    (SELECT COUNT(*) FROM mods m WHERE m.instance_id = i.id AND m.enabled = 1) as enabled_mod_count
             FROM instances i ORDER BY i.updated_at DESC",
        )?;
        let instances = stmt
            .query_map([], |row| {
                Ok(Instance {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    game_dir: row.get(2)?,
                    loader: LoaderType::from_str(&row.get::<_, String>(3)?),
                    mc_version: row.get(4)?,
                    icon: row.get(5)?,
                    resource_packs_path: row.get(6)?,
                    shader_packs_path: row.get(7)?,
                    data_packs_path: row.get(8)?,
                    config_path: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                    mod_count: row.get(12)?,
                    enabled_mod_count: row.get(13)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(instances)
    }

    pub fn get_instance(&self, id: &str) -> Result<Option<Instance>> {
        Ok(self.list_instances()?.into_iter().find(|i| i.id == id))
    }

    pub fn create_instance(&self, input: CreateInstanceInput) -> Result<Instance> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO instances (
                id, name, game_dir, loader, mc_version,
                resource_packs_path, shader_packs_path, data_packs_path, config_path,
                created_at, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, NULL, NULL, ?6, ?7)",
            params![
                id,
                input.name,
                input.game_dir,
                input.loader.as_str(),
                input.mc_version,
                now,
                now
            ],
        )?;
        drop(conn);
        self.get_instance(&id)
            .and_then(|opt| opt.ok_or_else(|| anyhow::anyhow!("Instance not found after create")))
    }

    pub fn update_instance(&self, input: UpdateInstanceInput) -> Result<Instance> {
        let existing = self
            .get_instance(&input.id)?
            .ok_or_else(|| anyhow::anyhow!("Instance not found"))?;
        let name = input.name.unwrap_or(existing.name);
        let game_dir = input.game_dir.unwrap_or(existing.game_dir);
        let loader = input.loader.unwrap_or(existing.loader);
        let mc_version = input.mc_version.or(existing.mc_version);
        let resource_packs_path = input
            .resource_packs_path
            .unwrap_or(existing.resource_packs_path);
        let shader_packs_path = input
            .shader_packs_path
            .unwrap_or(existing.shader_packs_path);
        let data_packs_path = input.data_packs_path.unwrap_or(existing.data_packs_path);
        let config_path = input.config_path.unwrap_or(existing.config_path);
        let now = chrono::Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE instances
             SET name = ?1, game_dir = ?2, loader = ?3, mc_version = ?4,
                 resource_packs_path = ?5, shader_packs_path = ?6, data_packs_path = ?7, config_path = ?8,
                 updated_at = ?9
             WHERE id = ?10",
            params![
                name,
                game_dir,
                loader.as_str(),
                mc_version,
                resource_packs_path,
                shader_packs_path,
                data_packs_path,
                config_path,
                now,
                input.id
            ],
        )?;
        drop(conn);
        self.get_instance(&input.id)?
            .ok_or_else(|| anyhow::anyhow!("Instance not found after update"))
    }

    pub fn delete_instance(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute("DELETE FROM instances WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn duplicate_instance(
        &self,
        id: &str,
        new_name: &str,
        new_game_dir: &str,
        mut progress: impl FnMut(u64, u64, &str),
    ) -> Result<Instance> {
        let source = self
            .get_instance(id)?
            .ok_or_else(|| anyhow::anyhow!("Source instance not found"))?;
        let source_path = std::path::Path::new(&source.game_dir);
        let target_path = std::path::Path::new(new_game_dir);
        if target_path.exists() {
            anyhow::bail!("Target instance directory already exists");
        }
        if source.game_dir == new_game_dir || target_path.starts_with(source_path) {
            anyhow::bail!("Target instance directory must be different from the source");
        }
        if !source_path.is_dir() {
            anyhow::bail!("Source instance directory does not exist");
        }
        let mut total = count_files(source_path)?;
        for path in [
            &source.resource_packs_path,
            &source.shader_packs_path,
            &source.data_packs_path,
            &source.config_path,
        ].into_iter().flatten() {
            let path = std::path::Path::new(path);
            if path.exists() && !path.starts_with(source_path) {
                total += count_files(path)?;
            }
        }
        for kind in [PackType::ResourcePack, PackType::ShaderPack, PackType::Datapack] {
            let active = source.resolved_pack_path(kind);
            if let Some(parent) = active.parent() {
                let disabled = parent.join(".modly-disabled-packs").join(kind.folder_name());
                if disabled.exists() && !disabled.starts_with(source_path) {
                    total += count_files(&disabled)?;
                }
            }
        }
        let mut completed = 0;
        progress(0, total, "");
        std::fs::create_dir_all(new_game_dir)?;
        let created = (|| -> Result<Instance> {
            copy_dir_recursive(
                source_path,
                target_path,
                &mut completed,
                total,
                &mut progress,
            )?;
            let resource_packs_path = copy_instance_override(
                source_path,
                target_path,
                &source.resource_packs_path,
                "resourcepacks",
                &mut completed,
                total,
                &mut progress,
            )?;
            let shader_packs_path = copy_instance_override(
                source_path,
                target_path,
                &source.shader_packs_path,
                "shaderpacks",
                &mut completed,
                total,
                &mut progress,
            )?;
            let data_packs_path = copy_instance_override(
                source_path,
                target_path,
                &source.data_packs_path,
                "datapacks",
                &mut completed,
                total,
                &mut progress,
            )?;
            for (kind, override_path) in [
                (PackType::ResourcePack, &resource_packs_path),
                (PackType::ShaderPack, &shader_packs_path),
                (PackType::Datapack, &data_packs_path),
            ] {
                let old_active = source.resolved_pack_path(kind);
                let old_disabled = old_active.parent().unwrap().join(".modly-disabled-packs").join(kind.folder_name());
                if old_disabled.exists() && !old_disabled.starts_with(source_path) {
                    let new_active = override_path.as_deref().map(PathBuf::from)
                        .unwrap_or_else(|| target_path.join(kind.folder_name()));
                    let new_disabled = new_active.parent().unwrap().join(".modly-disabled-packs").join(kind.folder_name());
                    copy_dir_recursive(&old_disabled, &new_disabled, &mut completed, total, &mut progress)?;
                }
            }
            let config_path = copy_instance_override(
                source_path,
                target_path,
                &source.config_path,
                "config",
                &mut completed,
                total,
                &mut progress,
            )?;
            let new_id = Uuid::new_v4().to_string();
            let now = chrono::Utc::now().to_rfc3339();
            let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO instances (id, name, game_dir, loader, mc_version, icon,
                    resource_packs_path, shader_packs_path, data_packs_path, config_path,
                    created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                params![
                    new_id,
                    new_name,
                    new_game_dir,
                    source.loader.as_str(),
                    source.mc_version,
                    source.icon,
                    resource_packs_path,
                    shader_packs_path,
                    data_packs_path,
                    config_path,
                    now
                ],
            )?;
            clone_instance_records(
                &tx,
                &source,
                &new_id,
                new_game_dir,
                [
                    &resource_packs_path,
                    &shader_packs_path,
                    &data_packs_path,
                    &config_path,
                ],
            )?;
            tx.commit()?;
            drop(conn);
            self.get_instance(&new_id)?
                .ok_or_else(|| anyhow::anyhow!("Instance not found after duplicate"))
        })();
        if created.is_err() {
            let _ = std::fs::remove_dir_all(new_game_dir);
        }
        created
    }

    pub fn list_mods(&self, instance_id: &str) -> Result<Vec<ModFile>> {
        let mods = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json, to_be_deleted
                 FROM mods WHERE instance_id = ?1 ORDER BY file_name",
            )?;
            let rows = stmt.query_map(params![instance_id], Self::row_to_mod_file)?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        self.attach_mod_details(mods)
    }

    pub fn list_config_mod_ids(&self, instance_id: &str) -> Result<HashSet<String>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare("SELECT mod_id FROM config_mod_ids WHERE instance_id = ?1")?;
        let ids = stmt.query_map(params![instance_id], |row| row.get::<_, String>(0))?;
        ids.collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(Into::into)
    }

    pub fn remember_config_mod_ids(&self, instance_id: &str, mods: &[ModFile]) -> Result<()> {
        let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.transaction()?;
        for mod_file in mods {
            if let Some(metadata) = &mod_file.metadata {
                for id in metadata
                    .mod_id
                    .iter()
                    .chain(metadata.provided_mod_ids.iter())
                {
                    let id = id.trim().to_ascii_lowercase();
                    if !id.is_empty() {
                        tx.execute("INSERT OR IGNORE INTO config_mod_ids (instance_id, mod_id) VALUES (?1, ?2)", params![instance_id, id])?;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_unscanned_mods(
        &self,
        instance_id: &str,
        scanned_paths: &HashSet<String>,
    ) -> Result<usize> {
        let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let stale_ids = {
            let mut stmt = conn.prepare("SELECT id, file_path FROM mods WHERE instance_id = ?1")?;
            let rows = stmt.query_map(params![instance_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .filter_map(|(id, path)| (!scanned_paths.contains(&path)).then_some(id))
                .collect::<Vec<_>>()
        };
        let tx = conn.transaction()?;
        for id in &stale_ids {
            tx.execute("DELETE FROM mods WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(stale_ids.len())
    }

    fn row_to_mod_file(row: &rusqlite::Row<'_>) -> rusqlite::Result<ModFile> {
        let metadata_json: Option<String> = row.get(8)?;
        let metadata = metadata_json
            .as_ref()
            .and_then(|j| serde_json::from_str(j).ok());
        Ok(ModFile {
            id: row.get(0)?,
            instance_id: row.get(1)?,
            file_name: row.get(2)?,
            file_path: row.get(3)?,
            installed_at: row.get(4)?,
            enabled: row.get::<_, i32>(5)? != 0,
            to_be_deleted: row.get::<_, i32>(9)? != 0,
            hash_sha256: row.get(6)?,
            source_url: row.get(7)?,
            metadata,
            categories: vec![],
            related_mods: vec![],
        })
    }

    fn attach_mod_details(&self, mut mods: Vec<ModFile>) -> Result<Vec<ModFile>> {
        if mods.is_empty() {
            return Ok(mods);
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut categories_stmt = conn.prepare(
            "SELECT mct.mod_id, ic.id, ic.instance_id, ic.name, ic.color
             FROM mod_category_tags mct
             JOIN instance_categories ic ON ic.id = mct.category_id
             WHERE mct.mod_id = ?1
             ORDER BY ic.name",
        )?;
        let mut relationships_stmt = conn.prepare(
            "SELECT target_mod_id, relationship_type
             FROM mod_relationships
             WHERE source_mod_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;

        for m in &mut mods {
            let tags = categories_stmt
                .query_map(params![m.id.clone()], |row| {
                    Ok(InstanceCategory {
                        id: row.get(1)?,
                        instance_id: row.get(2)?,
                        name: row.get(3)?,
                        color: row.get(4)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            m.categories = tags;
            m.related_mods = relationships_stmt
                .query_map(params![m.id.clone()], |row| {
                    Ok(UpdateModRelationshipInput {
                        target_mod_id: row.get(0)?,
                        relationship_type: ModRelationshipType::from_str(&row.get::<_, String>(1)?),
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
        }
        Ok(mods)
    }

    pub fn get_mod_by_path(&self, instance_id: &str, file_path: &str) -> Result<Option<ModFile>> {
        let mod_file = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json, to_be_deleted
                 FROM mods WHERE instance_id = ?1 AND file_path = ?2",
            )?;
            let mut rows =
                stmt.query_map(params![instance_id, file_path], Self::row_to_mod_file)?;
            rows.next().transpose()?
        };
        Ok(match mod_file {
            Some(m) => self.attach_mod_details(vec![m])?.into_iter().next(),
            None => None,
        })
    }

    pub fn get_mod_by_id(&self, mod_id: &str) -> Result<Option<ModFile>> {
        let mod_file = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json, to_be_deleted
                 FROM mods WHERE id = ?1",
            )?;
            let mut rows = stmt.query_map(params![mod_id], Self::row_to_mod_file)?;
            rows.next().transpose()?
        };
        Ok(match mod_file {
            Some(m) => self.attach_mod_details(vec![m])?.into_iter().next(),
            None => None,
        })
    }

    #[cfg(test)]
    pub fn upsert_mod(&self, mod_file: &ModFile) -> Result<()> {
        self.upsert_mod_because(mod_file, "a mod save")
    }

    /// `cause` names what is saving the record, for the lost-link log.
    pub fn upsert_mod_because(&self, mod_file: &ModFile, cause: &str) -> Result<()> {
        let existing = self.get_mod_by_path(&mod_file.instance_id, &mod_file.file_path)?;
        let before = existing.clone();
        let now = chrono::Utc::now().to_rfc3339();
        let (id, installed_at, source_url, metadata) = if let Some(existing) = existing {
            let keep_metadata = existing
                .metadata
                .as_ref()
                .map(|m| m.customized)
                .unwrap_or(false);
            let metadata = if keep_metadata {
                existing.metadata
            } else {
                mod_file.metadata.clone()
            };
            let source_url = mod_file.source_url.clone().or(existing.source_url);
            let installed_at = if mod_file.installed_at.trim().is_empty() {
                existing.installed_at
            } else {
                mod_file.installed_at.clone()
            };
            (existing.id, installed_at, source_url, metadata)
        } else {
            (
                mod_file.id.clone(),
                if mod_file.installed_at.trim().is_empty() {
                    now
                } else {
                    mod_file.installed_at.clone()
                },
                normalize_url(mod_file.source_url.clone()),
                mod_file.metadata.clone(),
            )
        };

        let metadata_json = metadata
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(instance_id, file_path) DO UPDATE SET
               file_name = excluded.file_name,
               enabled = excluded.enabled,
               hash_sha256 = excluded.hash_sha256,
               source_url = excluded.source_url,
               metadata_json = excluded.metadata_json",
            params![
                id,
                mod_file.instance_id,
                mod_file.file_name,
                mod_file.file_path,
                installed_at,
                mod_file.enabled as i32,
                mod_file.hash_sha256,
                source_url,
                metadata_json
            ],
        )?;
        drop(conn);
        if let Some(before) = &before {
            self.log_lost_links(before, source_url.as_deref(), metadata.as_ref().and_then(|m| m.modrinth_url.as_deref()), cause);
        }
        Ok(())
    }

    /// Logs a warning when a write leaves a mod without a link it had, naming what removed it.
    /// Call only after the connection lock is released.
    fn log_lost_links(&self, before: &ModFile, after_source: Option<&str>, after_modrinth: Option<&str>, cause: &str) {
        let present = |url: Option<&str>| url.is_some_and(|url| !url.trim().is_empty());
        let mut lost = Vec::new();
        if let Some(url) = before.source_url.as_deref().filter(|url| !url.trim().is_empty()) {
            if !present(after_source) {
                lost.push(format!("source link ({url})"));
            }
        }
        if let Some(url) = before.metadata.as_ref().and_then(|m| m.modrinth_url.as_deref()).filter(|url| !url.trim().is_empty()) {
            if !present(after_modrinth) {
                lost.push(format!("Modrinth link ({url})"));
            }
        }
        if lost.is_empty() {
            return;
        }
        let name = before.metadata.as_ref().map(|m| m.name.as_str()).filter(|name| !name.trim().is_empty()).unwrap_or(&before.file_name);
        let instance = self.get_instance(&before.instance_id).ok().flatten().map(|instance| instance.name);
        let _ = self.append_log(
            "warning",
            &format!("{name} ({}) lost its {} during {cause}", before.file_name, lost.join(" and ")),
            instance.as_deref(),
        );
    }

    pub fn update_mod_relationship_metadata(
        &self,
        mod_id: &str,
        metadata: &crate::models::mod_metadata::ModMetadata,
    ) -> Result<()> {
        let metadata_json = serde_json::to_string(metadata)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE mods SET metadata_json = ?1 WHERE id = ?2",
            params![metadata_json, mod_id],
        )?;
        Ok(())
    }

    pub fn update_mod_metadata(&self, input: &UpdateModMetadataInput) -> Result<ModFile> {
        let existing = self
            .get_mod_by_id(&input.mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Mod not found"))?;

        let metadata = ModMetadata {
            name: input.name.clone(),
            version: input.version.clone(),
            authors: input.authors.clone(),
            modrinth_url: normalize_modrinth_url(input.modrinth_url.clone()),
            dependencies: existing
                .metadata
                .as_ref()
                .map(|m| m.dependencies.clone())
                .unwrap_or_default(),
            loader: input.loader,
            side: input.side,
            mod_id: input.mod_id_field.clone(),
            provided_mod_ids: existing
                .metadata
                .as_ref()
                .map(|metadata| metadata.provided_mod_ids.clone())
                .unwrap_or_default(),
            installed_modrinth_version_id: input.installed_modrinth_version_id.clone(),
            customized: true,
            name_is_fallback: false,
        };
        let source_url = normalize_url(
            input
                .source_url
                .clone()
                .or_else(|| input.modrinth_url.clone()),
        );

        let metadata_json = serde_json::to_string(&metadata)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE mods SET source_url = ?1, metadata_json = ?2 WHERE id = ?3",
            params![source_url, metadata_json, input.mod_id],
        )?;
        drop(conn);
        self.log_lost_links(&existing, source_url.as_deref(), metadata.modrinth_url.as_deref(), "a metadata edit");

        self.set_mod_categories(&input.mod_id, &input.category_ids)?;
        self.replace_mod_relationships(&input.mod_id, &input.related_mods)?;

        self.get_mod_by_id(&input.mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Mod not found after update"))
    }

    pub fn bulk_update_mod_metadata(
        &self,
        input: &BulkUpdateModMetadataInput,
    ) -> Result<Vec<ModFile>> {
        if input.mod_ids.is_empty() {
            return Ok(vec![]);
        }

        let mut existing_mods = Vec::with_capacity(input.mod_ids.len());
        for mod_id in &input.mod_ids {
            let mod_file = self
                .get_mod_by_id(mod_id)?
                .ok_or_else(|| anyhow::anyhow!("Mod not found: {mod_id}"))?;
            if mod_file.instance_id != input.instance_id {
                return Err(anyhow::anyhow!(
                    "All selected mods must belong to the same instance"
                ));
            }
            existing_mods.push(mod_file);
        }

        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.unchecked_transaction()?;
        for mod_file in &existing_mods {
            let mut metadata = mod_file.metadata.clone().unwrap_or_else(|| ModMetadata {
                name: mod_file.file_name.trim_end_matches(".jar").to_string(),
                version: "?".to_string(),
                authors: vec![],
                modrinth_url: None,
                dependencies: vec![],
                loader: input.loader,
                side: input.side,
                mod_id: None,
                provided_mod_ids: vec![],
                installed_modrinth_version_id: None,
                customized: true,
                name_is_fallback: false,
            });
            metadata.loader = input.loader;
            metadata.side = input.side;
            metadata.customized = true;

            tx.execute(
                "UPDATE mods SET metadata_json = ?1 WHERE id = ?2",
                params![serde_json::to_string(&metadata)?, mod_file.id],
            )?;
            tx.execute(
                "DELETE FROM mod_category_tags WHERE mod_id = ?1",
                params![mod_file.id],
            )?;
            for category_id in &input.category_ids {
                tx.execute(
                    "INSERT OR IGNORE INTO mod_category_tags (mod_id, category_id) VALUES (?1, ?2)",
                    params![mod_file.id, category_id],
                )?;
            }
        }
        tx.commit()?;
        drop(conn);

        input
            .mod_ids
            .iter()
            .map(|mod_id| {
                self.get_mod_by_id(mod_id)?
                    .ok_or_else(|| anyhow::anyhow!("Mod not found after bulk update: {mod_id}"))
            })
            .collect()
    }

    pub fn get_mod_relationships(&self, mod_id: &str) -> Result<ModRelationshipsForMod> {
        let source = self
            .get_mod_by_id(mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Mod not found"))?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let outgoing = {
            let mut stmt = conn.prepare(
                "SELECT
                    mr.id,
                    mr.instance_id,
                    mr.source_mod_id,
                    COALESCE(json_extract(source.metadata_json, '$.name'), source.file_name),
                    mr.target_mod_id,
                    COALESCE(json_extract(target.metadata_json, '$.name'), target.file_name),
                    mr.relationship_type,
                    mr.created_at
                 FROM mod_relationships mr
                 JOIN mods source ON source.id = mr.source_mod_id
                 JOIN mods target ON target.id = mr.target_mod_id
                 WHERE mr.source_mod_id = ?1
                 ORDER BY mr.created_at ASC, mr.id ASC",
            )?;
            let rows = stmt.query_map(params![mod_id], Self::row_to_mod_relationship_edge)?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let incoming = {
            let mut stmt = conn.prepare(
                "SELECT
                    mr.id,
                    mr.instance_id,
                    mr.source_mod_id,
                    COALESCE(json_extract(source.metadata_json, '$.name'), source.file_name),
                    mr.target_mod_id,
                    COALESCE(json_extract(target.metadata_json, '$.name'), target.file_name),
                    mr.relationship_type,
                    mr.created_at
                 FROM mod_relationships mr
                 JOIN mods source ON source.id = mr.source_mod_id
                 JOIN mods target ON target.id = mr.target_mod_id
                 WHERE mr.target_mod_id = ?1
                 ORDER BY mr.created_at ASC, mr.id ASC",
            )?;
            let rows = stmt.query_map(params![mod_id], Self::row_to_mod_relationship_edge)?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        Ok(ModRelationshipsForMod {
            mod_id: source.id,
            outgoing,
            incoming,
        })
    }

    pub fn get_instance_relationship_graph(
        &self,
        instance_id: &str,
    ) -> Result<ModRelationshipGraph> {
        let mods = self.list_mods(instance_id)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let nodes = {
            let mut stmt = conn.prepare(
                "SELECT
                    id,
                    instance_id,
                    COALESCE(json_extract(metadata_json, '$.name'), file_name),
                    file_name,
                    source_url
                 FROM mods
                 WHERE instance_id = ?1
                 ORDER BY COALESCE(json_extract(metadata_json, '$.name'), file_name) COLLATE NOCASE ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![instance_id], |row| {
                Ok(ModRelationshipGraphNode {
                    id: row.get(0)?,
                    instance_id: row.get(1)?,
                    label: row.get(2)?,
                    file_name: row.get(3)?,
                    source_url: row.get(4)?,
                })
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        let edges = {
            let mut stmt = conn.prepare(
                "SELECT
                    mr.id,
                    mr.instance_id,
                    mr.source_mod_id,
                    COALESCE(json_extract(source.metadata_json, '$.name'), source.file_name),
                    mr.target_mod_id,
                    COALESCE(json_extract(target.metadata_json, '$.name'), target.file_name),
                    mr.relationship_type,
                    mr.created_at
                 FROM mod_relationships mr
                 JOIN mods source ON source.id = mr.source_mod_id
                 JOIN mods target ON target.id = mr.target_mod_id
                 WHERE mr.instance_id = ?1
                 ORDER BY mr.created_at ASC, mr.id ASC",
            )?;
            let rows = stmt.query_map(params![instance_id], Self::row_to_mod_relationship_edge)?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let node_by_mod_id = mods
            .iter()
            .flat_map(|mod_file| {
                mod_file
                    .metadata
                    .iter()
                    .flat_map(|metadata| {
                        metadata
                            .mod_id
                            .iter()
                            .chain(metadata.provided_mod_ids.iter())
                    })
                    .map(move |mod_id| (mod_id.to_ascii_lowercase(), mod_file))
            })
            .collect::<std::collections::HashMap<_, _>>();
        let mut merged_edges = edges.clone();
        let mut seen_pairs = edges
            .iter()
            .map(|edge| (edge.source_mod_id.clone(), edge.target_mod_id.clone()))
            .collect::<std::collections::HashSet<_>>();
        let excluded_pairs = {
            let mut stmt = conn.prepare(
                "SELECT source_mod_id, target_mod_id FROM mod_relationship_exclusions WHERE instance_id = ?1",
            )?;
            let pairs = stmt
                .query_map(params![instance_id], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<std::collections::HashSet<(String, String)>, _>>()?;
            pairs
        };

        for source in &mods {
            let Some(metadata) = source.metadata.as_ref() else {
                continue;
            };
            for dependency in &metadata.dependencies {
                if dependency.kind != "required" && dependency.kind != "depends" {
                    continue;
                }
                let target_key = dependency.mod_id.to_ascii_lowercase();
                let Some(target) = node_by_mod_id.get(&target_key) else {
                    continue;
                };
                if target.id == source.id {
                    continue;
                }
                let pair = (source.id.clone(), target.id.clone());
                if excluded_pairs.contains(&pair) {
                    continue;
                }
                if !seen_pairs.insert(pair.clone()) {
                    continue;
                }
                merged_edges.push(ModRelationshipEdge {
                    id: format!("detected:{}:{}", pair.0, pair.1),
                    instance_id: instance_id.to_string(),
                    source_mod_id: source.id.clone(),
                    source_mod_name: source
                        .metadata
                        .as_ref()
                        .map(|meta| meta.name.clone())
                        .unwrap_or_else(|| source.file_name.clone()),
                    target_mod_id: target.id.clone(),
                    target_mod_name: target
                        .metadata
                        .as_ref()
                        .map(|meta| meta.name.clone())
                        .unwrap_or_else(|| target.file_name.clone()),
                    relationship_type: ModRelationshipType::Dependency,
                    created_at: "detected".to_string(),
                });
            }
        }

        Ok(ModRelationshipGraph {
            instance_id: instance_id.to_string(),
            nodes,
            edges: merged_edges,
        })
    }

    pub fn replace_mod_relationships(
        &self,
        mod_id: &str,
        related_mods: &[UpdateModRelationshipInput],
    ) -> Result<()> {
        let source = self
            .get_mod_by_id(mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Mod not found"))?;

        let mut seen_targets = std::collections::HashSet::new();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM mod_relationships WHERE source_mod_id = ?1",
            params![mod_id],
        )?;

        for related_mod in related_mods {
            let target_id = related_mod.target_mod_id.trim();
            if target_id.is_empty() {
                continue;
            }
            if target_id == mod_id {
                anyhow::bail!("A mod cannot relate to itself");
            }
            if !seen_targets.insert(target_id.to_string()) {
                anyhow::bail!("A mod can only have one relationship per target mod");
            }

            let target: (String, String) = tx
                .query_row(
                    "SELECT id, instance_id FROM mods WHERE id = ?1",
                    params![target_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|_| anyhow::anyhow!("Related mod not found"))?;

            if target.1 != source.instance_id {
                anyhow::bail!("Related mods must belong to the same instance");
            }

            tx.execute(
                "INSERT INTO mod_relationships (id, instance_id, source_mod_id, target_mod_id, relationship_type, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP)",
                params![
                    Uuid::new_v4().to_string(),
                    source.instance_id,
                    mod_id,
                    target.0,
                    related_mod.relationship_type.as_str(),
                ],
            )?;
            tx.execute(
                "DELETE FROM mod_relationship_exclusions WHERE source_mod_id = ?1 AND target_mod_id = ?2",
                params![mod_id, target_id],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    pub fn set_mod_relationship_excluded(
        &self,
        source_mod_id: &str,
        target_mod_id: &str,
        excluded: bool,
    ) -> Result<()> {
        let source = self
            .get_mod_by_id(source_mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Mod not found"))?;
        let target = self
            .get_mod_by_id(target_mod_id)?
            .ok_or_else(|| anyhow::anyhow!("Related mod not found"))?;
        if source.instance_id != target.instance_id {
            anyhow::bail!("Related mods must belong to the same instance");
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if excluded {
            conn.execute(
                "INSERT OR IGNORE INTO mod_relationship_exclusions (instance_id, source_mod_id, target_mod_id) VALUES (?1, ?2, ?3)",
                params![source.instance_id, source_mod_id, target_mod_id],
            )?;
        } else {
            conn.execute(
                "DELETE FROM mod_relationship_exclusions WHERE source_mod_id = ?1 AND target_mod_id = ?2",
                params![source_mod_id, target_mod_id],
            )?;
        }
        Ok(())
    }

    pub fn set_mod_categories(&self, mod_id: &str, category_ids: &[String]) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "DELETE FROM mod_category_tags WHERE mod_id = ?1",
            params![mod_id],
        )?;
        for category_id in category_ids {
            conn.execute(
                "INSERT OR IGNORE INTO mod_category_tags (mod_id, category_id) VALUES (?1, ?2)",
                params![mod_id, category_id],
            )?;
        }
        Ok(())
    }

    pub fn mark_categorize_attempted(&self, mod_ids: &[String]) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let now = chrono::Utc::now().to_rfc3339();
        for mod_id in mod_ids {
            conn.execute(
                "INSERT OR REPLACE INTO mod_categorize_attempts (mod_id, attempted_at) VALUES (?1, ?2)",
                params![mod_id, now],
            )?;
        }
        Ok(())
    }

    pub fn list_categorize_attempted(&self, instance_id: &str) -> Result<Vec<String>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT attempts.mod_id FROM mod_categorize_attempts attempts
             JOIN mods ON mods.id = attempts.mod_id WHERE mods.instance_id = ?1",
        )?;
        let rows = stmt.query_map(params![instance_id], |row| row.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_mod_suggestions(&self, instance_id: &str) -> Result<Vec<ModSuggestion>> {
        let suggestions = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, file_name, file_path, enabled, hash_sha256, source_url, metadata_json
                 FROM mod_suggestions WHERE instance_id = ?1 ORDER BY file_name",
            )?;
            let rows = stmt.query_map(params![instance_id], Self::row_to_mod_suggestion)?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        self.attach_categories_to_suggestions(suggestions)
    }

    fn row_to_mod_suggestion(row: &rusqlite::Row<'_>) -> rusqlite::Result<ModSuggestion> {
        let metadata_json: Option<String> = row.get(7)?;
        let metadata = metadata_json
            .as_ref()
            .and_then(|j| serde_json::from_str(j).ok());
        Ok(ModSuggestion {
            id: row.get(0)?,
            instance_id: row.get(1)?,
            file_name: row.get(2)?,
            file_path: row.get(3)?,
            enabled: row.get::<_, i32>(4)? != 0,
            hash_sha256: row.get(5)?,
            source_url: row.get(6)?,
            metadata,
            categories: vec![],
            related_mods: vec![],
        })
    }

    fn attach_categories_to_suggestions(
        &self,
        mut suggestions: Vec<ModSuggestion>,
    ) -> Result<Vec<ModSuggestion>> {
        if suggestions.is_empty() {
            return Ok(suggestions);
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT mst.suggestion_id, ic.id, ic.instance_id, ic.name, ic.color
             FROM mod_suggestion_category_tags mst
             JOIN instance_categories ic ON ic.id = mst.category_id
             WHERE mst.suggestion_id = ?1
             ORDER BY ic.name",
        )?;
        for suggestion in &mut suggestions {
            let tags = stmt
                .query_map(params![suggestion.id], |row| {
                    Ok(InstanceCategory {
                        id: row.get(1)?,
                        instance_id: row.get(2)?,
                        name: row.get(3)?,
                        color: row.get(4)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            suggestion.categories = tags;
        }
        Ok(suggestions)
    }

    pub fn upsert_mod_suggestion(&self, input: &UpsertModSuggestionInput) -> Result<ModSuggestion> {
        let id = input
            .id
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let source_url = normalize_url(input.source_url.clone());
        let metadata = ModMetadata {
            name: input.name.trim().to_string(),
            version: input.version.trim().to_string(),
            authors: input.authors.clone(),
            modrinth_url: source_url
                .as_ref()
                .filter(|url| url.contains("modrinth.com"))
                .cloned(),
            dependencies: vec![],
            loader: input.loader,
            side: input.side,
            mod_id: input.mod_id_field.clone(),
            provided_mod_ids: vec![],
            installed_modrinth_version_id: None,
            customized: true,
            name_is_fallback: false,
        };
        let file_name = if input.file_name.trim().is_empty() {
            metadata.name.clone()
        } else {
            input.file_name.trim().to_string()
        };
        let metadata_json = serde_json::to_string(&metadata)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO mod_suggestions (id, instance_id, file_name, file_path, enabled, hash_sha256, source_url, metadata_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
               instance_id = excluded.instance_id,
               file_name = excluded.file_name,
               file_path = excluded.file_path,
               enabled = excluded.enabled,
               hash_sha256 = excluded.hash_sha256,
               source_url = excluded.source_url,
               metadata_json = excluded.metadata_json",
            params![
                id,
                input.instance_id,
                file_name,
                input.file_path,
                input.enabled as i32,
                input.hash_sha256,
                source_url,
                metadata_json
            ],
        )?;
        drop(conn);
        self.set_mod_suggestion_categories(&id, &input.category_ids)?;
        self.get_mod_suggestion_by_id(&id)?
            .ok_or_else(|| anyhow::anyhow!("Mod suggestion not found after save"))
    }

    pub fn set_mod_suggestion_categories(
        &self,
        suggestion_id: &str,
        category_ids: &[String],
    ) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "DELETE FROM mod_suggestion_category_tags WHERE suggestion_id = ?1",
            params![suggestion_id],
        )?;
        for category_id in category_ids {
            conn.execute(
                "INSERT OR IGNORE INTO mod_suggestion_category_tags (suggestion_id, category_id) VALUES (?1, ?2)",
                params![suggestion_id, category_id],
            )?;
        }
        Ok(())
    }

    pub fn get_mod_suggestion_by_id(&self, id: &str) -> Result<Option<ModSuggestion>> {
        let suggestion = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, file_name, file_path, enabled, hash_sha256, source_url, metadata_json
                 FROM mod_suggestions WHERE id = ?1",
            )?;
            let mut rows = stmt.query_map(params![id], Self::row_to_mod_suggestion)?;
            rows.next().transpose()?
        };
        Ok(match suggestion {
            Some(s) => self
                .attach_categories_to_suggestions(vec![s])?
                .into_iter()
                .next(),
            None => None,
        })
    }

    pub fn delete_mod_suggestion(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "DELETE FROM mod_suggestion_category_tags WHERE suggestion_id = ?1",
            params![id],
        )?;
        conn.execute("DELETE FROM mod_suggestions WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_categories(&self, instance_id: &str) -> Result<Vec<InstanceCategory>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, instance_id, name, color FROM instance_categories
             WHERE instance_id = ?1 ORDER BY name",
        )?;
        let rows = stmt
            .query_map(params![instance_id], |row| {
                Ok(InstanceCategory {
                    id: row.get(0)?,
                    instance_id: row.get(1)?,
                    name: row.get(2)?,
                    color: row.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_category_by_id(&self, category_id: &str) -> Result<Option<InstanceCategory>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, instance_id, name, color FROM instance_categories WHERE id = ?1",
        )?;
        let mut rows = stmt.query(params![category_id])?;
        rows.next()?
            .map(|row| {
                Ok(InstanceCategory {
                    id: row.get(0)?,
                    instance_id: row.get(1)?,
                    name: row.get(2)?,
                    color: row.get(3)?,
                })
            })
            .transpose()
    }

    pub fn create_category(&self, input: CreateCategoryInput) -> Result<InstanceCategory> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            anyhow::bail!("Category name cannot be empty");
        }
        if input
            .color
            .as_deref()
            .is_some_and(|color| !valid_category_color(color))
        {
            anyhow::bail!("Category color must be a six-digit hex color");
        }
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let instance_id = input.instance_id.clone();
        let display_name = name.clone();
        conn.execute(
            "INSERT INTO instance_categories (id, instance_id, name, color) VALUES (?1, ?2, ?3, ?4)",
            params![id, instance_id, display_name, input.color],
        )?;
        Ok(InstanceCategory {
            id,
            instance_id: input.instance_id,
            name,
            color: input.color,
        })
    }

    pub fn update_category_color(&self, category_id: &str, color: &str) -> Result<()> {
        if !valid_category_color(color) {
            anyhow::bail!("Category color must be a six-digit hex color");
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let changed = conn.execute(
            "UPDATE instance_categories SET color = ?1 WHERE id = ?2",
            params![color, category_id],
        )?;
        if changed == 0 {
            anyhow::bail!("Category not found");
        }
        Ok(())
    }

    pub fn delete_category(&self, input: &DeleteCategoryInput) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let category: (String, String) = conn.query_row(
            "SELECT id, instance_id FROM instance_categories WHERE id = ?1",
            params![input.category_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;

        let tx = conn.unchecked_transaction()?;
        match input.mode {
            DeleteCategoryMode::Clear => {
                tx.execute(
                    "DELETE FROM mod_category_tags WHERE category_id = ?1",
                    params![category.0],
                )?;
                tx.execute(
                    "DELETE FROM mod_suggestion_category_tags WHERE category_id = ?1",
                    params![category.0],
                )?;
            }
            DeleteCategoryMode::Recategorize => {
                let replacement_id = input
                    .replacement_category_id
                    .as_deref()
                    .ok_or_else(|| anyhow::anyhow!("Replacement category is required"))?;
                if replacement_id == category.0 {
                    anyhow::bail!("Replacement category must be different");
                }

                let replacement_exists: bool = tx.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM instance_categories
                        WHERE id = ?1 AND instance_id = ?2
                    )",
                    params![replacement_id, category.1],
                    |row| row.get(0),
                )?;
                if !replacement_exists {
                    anyhow::bail!("Replacement category must belong to the same instance");
                }

                tx.execute(
                    "INSERT OR IGNORE INTO mod_category_tags (mod_id, category_id)
                     SELECT mod_id, ?1 FROM mod_category_tags WHERE category_id = ?2",
                    params![replacement_id, category.0],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO mod_suggestion_category_tags (suggestion_id, category_id)
                     SELECT suggestion_id, ?1 FROM mod_suggestion_category_tags WHERE category_id = ?2",
                    params![replacement_id, category.0],
                )?;
                tx.execute(
                    "DELETE FROM mod_category_tags WHERE category_id = ?1",
                    params![category.0],
                )?;
                tx.execute(
                    "DELETE FROM mod_suggestion_category_tags WHERE category_id = ?1",
                    params![category.0],
                )?;
            }
        }

        tx.execute(
            "DELETE FROM instance_categories WHERE id = ?1",
            params![category.0],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_mod_enabled(&self, mod_id: &str, enabled: bool) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE mods SET enabled = ?1 WHERE id = ?2",
            params![enabled as i32, mod_id],
        )?;
        Ok(())
    }

    pub fn set_mod_deletion_mark(
        &self,
        instance_id: &str,
        mod_ids: &[String],
        marked: bool,
    ) -> Result<()> {
        let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.transaction()?;
        for id in mod_ids {
            let updated = tx.execute(
                "UPDATE mods SET to_be_deleted = ?1 WHERE id = ?2 AND instance_id = ?3",
                params![marked as i32, id, instance_id],
            )?;
            if updated != 1 {
                anyhow::bail!("Mod not found in selected instance: {id}");
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn set_mod_file_state(&self, mod_id: &str, file_path: &str, enabled: bool) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE mods SET file_path = ?1, file_name = ?2, enabled = ?3 WHERE id = ?4",
            params![
                file_path,
                std::path::Path::new(file_path)
                    .file_name()
                    .unwrap()
                    .to_string_lossy(),
                enabled as i32,
                mod_id
            ],
        )?;
        Ok(())
    }

    pub fn save_mod_integrity_audit(&self, audit: &ModIntegrityAudit) -> Result<()> {
        let reports_json = serde_json::to_string(&audit.reports)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO mod_integrity_audits (
                instance_id, audited_at, total_mods, healthy_mods, corrupted_mods, status, reports_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(instance_id) DO UPDATE SET
               audited_at = excluded.audited_at,
               total_mods = excluded.total_mods,
               healthy_mods = excluded.healthy_mods,
               corrupted_mods = excluded.corrupted_mods,
               status = excluded.status,
               reports_json = excluded.reports_json",
            params![
                audit.instance_id,
                audit.audited_at,
                audit.total_mods as i64,
                audit.healthy_mods as i64,
                audit.corrupted_mods as i64,
                audit.status.as_str(),
                reports_json
            ],
        )?;
        Ok(())
    }

    pub fn get_mod_integrity_audit(&self, instance_id: &str) -> Result<Option<ModIntegrityAudit>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT instance_id, audited_at, total_mods, healthy_mods, corrupted_mods, status, reports_json
             FROM mod_integrity_audits WHERE instance_id = ?1",
        )?;
        let mut rows = stmt.query_map(params![instance_id], |row| {
            let reports_json: String = row.get(6)?;
            let reports: Vec<ModIntegrityReport> =
                serde_json::from_str(&reports_json).unwrap_or_default();
            Ok(ModIntegrityAudit {
                instance_id: row.get(0)?,
                audited_at: row.get(1)?,
                total_mods: row.get::<_, i64>(2)? as usize,
                healthy_mods: row.get::<_, i64>(3)? as usize,
                corrupted_mods: row.get::<_, i64>(4)? as usize,
                status: ModIntegrityAuditStatus::from_str(&row.get::<_, String>(5)?),
                reports,
            })
        })?;
        Ok(rows.next().transpose()?)
    }

    pub fn save_update_check(
        &self,
        instance_id: &str,
        rows: &[UpdateRow],
    ) -> Result<SavedUpdateCheck> {
        let checked_at = chrono::Utc::now().to_rfc3339();
        let rows_json = serde_json::to_string(rows)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO update_checks (instance_id, checked_at, rows_json)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(instance_id) DO UPDATE SET
               checked_at = excluded.checked_at,
               rows_json = excluded.rows_json",
            params![instance_id, checked_at, rows_json],
        )?;
        Ok(SavedUpdateCheck {
            instance_id: instance_id.to_string(),
            checked_at,
            rows: rows.to_vec(),
        })
    }

    pub fn get_update_check(&self, instance_id: &str) -> Result<Option<SavedUpdateCheck>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT instance_id, checked_at, rows_json FROM update_checks WHERE instance_id = ?1",
        )?;
        let mut rows = stmt.query_map(params![instance_id], |row| {
            let rows_json: String = row.get(2)?;
            let update_rows: Vec<UpdateRow> = serde_json::from_str(&rows_json).unwrap_or_default();
            Ok(SavedUpdateCheck {
                instance_id: row.get(0)?,
                checked_at: row.get(1)?,
                rows: update_rows,
            })
        })?;
        Ok(rows.next().transpose()?)
    }

    pub fn save_pack_health_check(&self, instance_id: &str, result: &Value) -> Result<SavedPackHealthCheck> {
        let checked_at = chrono::Utc::now().to_rfc3339();
        let result_json = serde_json::to_string(result)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO pack_health_checks (instance_id, checked_at, result_json)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(instance_id) DO UPDATE SET
               checked_at = excluded.checked_at,
               result_json = excluded.result_json",
            params![instance_id, checked_at, result_json],
        )?;
        Ok(SavedPackHealthCheck { instance_id: instance_id.to_string(), checked_at, result: result.clone() })
    }

    /// Records the pack's mods as the last state with no health errors (replaces the previous one).
    pub fn save_healthy_state(&self, instance_id: &str, mods: &Value) -> Result<SavedHealthyState> {
        let saved_at = chrono::Utc::now().to_rfc3339();
        let mods_json = serde_json::to_string(mods)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO pack_healthy_states (instance_id, saved_at, mods_json)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(instance_id) DO UPDATE SET
               saved_at = excluded.saved_at,
               mods_json = excluded.mods_json",
            params![instance_id, saved_at, mods_json],
        )?;
        Ok(SavedHealthyState { instance_id: instance_id.to_string(), saved_at, mods: mods.clone() })
    }

    pub fn get_healthy_state(&self, instance_id: &str) -> Result<Option<SavedHealthyState>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare("SELECT instance_id, saved_at, mods_json FROM pack_healthy_states WHERE instance_id = ?1")?;
        let mut rows = stmt.query_map(params![instance_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?;
        let Some((instance_id, saved_at, mods_json)) = rows.next().transpose()? else { return Ok(None); };
        Ok(Some(SavedHealthyState { instance_id, saved_at, mods: serde_json::from_str(&mods_json)? }))
    }

    pub fn get_pack_health_check(&self, instance_id: &str) -> Result<Option<SavedPackHealthCheck>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare("SELECT instance_id, checked_at, result_json FROM pack_health_checks WHERE instance_id = ?1")?;
        let mut rows = stmt.query_map(params![instance_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?;
        let Some((instance_id, checked_at, result_json)) = rows.next().transpose()? else { return Ok(None); };
        Ok(Some(SavedPackHealthCheck { instance_id, checked_at, result: serde_json::from_str(&result_json)? }))
    }

    pub fn save_pack_truth_snapshot(
        &self,
        instance_id: &str,
        truth_json: &str,
        files_fingerprint: &str,
        records_fingerprint: &str,
    ) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO pack_truth_snapshots (instance_id, truth_json, files_fingerprint, records_fingerprint)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(instance_id) DO UPDATE SET
               truth_json = excluded.truth_json,
               files_fingerprint = excluded.files_fingerprint,
               records_fingerprint = excluded.records_fingerprint",
            params![instance_id, truth_json, files_fingerprint, records_fingerprint],
        )?;
        Ok(())
    }

    pub fn get_pack_truth_snapshot(
        &self,
        instance_id: &str,
    ) -> Result<Option<(String, String, String)>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT truth_json, files_fingerprint, records_fingerprint
             FROM pack_truth_snapshots WHERE instance_id = ?1",
        )?;
        let mut rows = stmt.query_map(params![instance_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
        Ok(rows.next().transpose()?)
    }

    pub fn capture_mod_edges(&self, mod_id: &str) -> Result<Vec<ManualEdgeBackup>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT source_mod_id, target_mod_id, relationship_type FROM mod_relationships
             WHERE source_mod_id = ?1 OR target_mod_id = ?1",
        )?;
        let edges = stmt.query_map(params![mod_id], |row| {
            Ok(ManualEdgeBackup {
                source_mod_id: row.get(0)?,
                target_mod_id: row.get(1)?,
                relationship_type: row.get(2)?,
            })
        })?;
        edges.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn apply_change_record(
        &self,
        old: Option<&ModFile>,
        new: Option<&ModFile>,
        suggestion: Option<&ModSuggestion>,
    ) -> Result<()> {
        let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.transaction()?;
        match (old, new) {
            (Some(old), Some(new)) => {
                let metadata_json = new
                    .metadata
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?;
                let changed = tx.execute(
                    "UPDATE mods SET file_name = ?1, file_path = ?2, installed_at = ?3,
                     enabled = ?4, hash_sha256 = ?5, source_url = ?6, metadata_json = ?7
                     WHERE id = ?8 AND instance_id = ?9 AND file_path = ?10",
                    params![
                        new.file_name,
                        new.file_path,
                        new.installed_at,
                        new.enabled as i32,
                        new.hash_sha256,
                        new.source_url,
                        metadata_json,
                        old.id,
                        old.instance_id,
                        old.file_path
                    ],
                )?;
                if changed != 1 {
                    anyhow::bail!("Mod record changed since preview");
                }
            }
            (Some(old), None) => {
                let changed = tx.execute(
                    "DELETE FROM mods WHERE id = ?1 AND instance_id = ?2 AND file_path = ?3",
                    params![old.id, old.instance_id, old.file_path],
                )?;
                if changed != 1 {
                    anyhow::bail!("Mod record changed since preview");
                }
            }
            (None, Some(new)) => {
                let metadata_json = new
                    .metadata
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?;
                tx.execute(
                    "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at,
                     enabled, hash_sha256, source_url, metadata_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        new.id,
                        new.instance_id,
                        new.file_name,
                        new.file_path,
                        new.installed_at,
                        new.enabled as i32,
                        new.hash_sha256,
                        new.source_url,
                        metadata_json
                    ],
                )?;
                for category in &new.categories {
                    tx.execute(
                        "INSERT OR IGNORE INTO mod_category_tags (mod_id, category_id) VALUES (?1, ?2)",
                        params![new.id, category.id],
                    )?;
                }
            }
            (None, None) => anyhow::bail!("Change has no mod record"),
        }
        if let Some(suggestion) = suggestion {
            let changed = tx.execute(
                "DELETE FROM mod_suggestions WHERE id = ?1 AND instance_id = ?2",
                params![suggestion.id, suggestion.instance_id],
            )?;
            if changed != 1 {
                anyhow::bail!("Suggestion changed since preview");
            }
        }
        tx.commit()?;
        drop(conn);
        if let (Some(old), Some(new)) = (old, new) {
            self.log_lost_links(old, new.source_url.as_deref(), new.metadata.as_ref().and_then(|m| m.modrinth_url.as_deref()), "an update");
        }
        Ok(())
    }

    pub fn restore_change_record(&self, backup: &ChangeBackup) -> Result<usize> {
        let mut conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tx = conn.transaction()?;
        match (&backup.old_mod, &backup.new_mod) {
            (None, Some(new)) => {
                let changed = tx.execute(
                    "DELETE FROM mods WHERE id = ?1 AND file_path = ?2",
                    params![new.id, new.file_path],
                )?;
                if changed != 1 {
                    anyhow::bail!("Installed mod record changed since backup");
                }
            }
            (Some(old), Some(new)) => {
                let metadata_json = old
                    .metadata
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?;
                let changed = tx.execute(
                    "UPDATE mods SET file_name = ?1, file_path = ?2, installed_at = ?3,
                     enabled = ?4, hash_sha256 = ?5, source_url = ?6, metadata_json = ?7
                     WHERE id = ?8 AND file_path = ?9",
                    params![
                        old.file_name,
                        old.file_path,
                        old.installed_at,
                        old.enabled as i32,
                        old.hash_sha256,
                        old.source_url,
                        metadata_json,
                        old.id,
                        new.file_path
                    ],
                )?;
                if changed != 1 {
                    anyhow::bail!("Updated mod record changed since backup");
                }
            }
            (Some(old), None) => {
                let metadata_json = old
                    .metadata
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?;
                tx.execute(
                    "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at,
                     enabled, hash_sha256, source_url, metadata_json, to_be_deleted)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        old.id,
                        old.instance_id,
                        old.file_name,
                        old.file_path,
                        old.installed_at,
                        old.enabled as i32,
                        old.hash_sha256,
                        old.source_url,
                        metadata_json,
                        old.to_be_deleted as i32
                    ],
                )?;
                for category in &old.categories {
                    tx.execute(
                        "INSERT OR IGNORE INTO mod_category_tags (mod_id, category_id) VALUES (?1, ?2)",
                        params![old.id, category.id],
                    )?;
                }
            }
            (None, None) => anyhow::bail!("Backup has no mod record"),
        }
        let mut restored_edges = 0;
        if backup.old_mod.is_some() && backup.new_mod.is_none() {
            for edge in &backup.manual_edges {
                restored_edges += tx.execute(
                    "INSERT OR IGNORE INTO mod_relationships (id, instance_id, source_mod_id,
                     target_mod_id, relationship_type, created_at)
                     SELECT ?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP
                     WHERE EXISTS (SELECT 1 FROM mods WHERE id = ?3)
                       AND EXISTS (SELECT 1 FROM mods WHERE id = ?4)",
                    params![
                        Uuid::new_v4().to_string(),
                        backup.instance_id,
                        edge.source_mod_id,
                        edge.target_mod_id,
                        edge.relationship_type
                    ],
                )?;
            }
        }
        if let Some(suggestion) = &backup.suggestion {
            let metadata_json = suggestion
                .metadata
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?;
            tx.execute(
                "INSERT INTO mod_suggestions (id, instance_id, file_name, file_path, enabled,
                 hash_sha256, source_url, metadata_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    suggestion.id,
                    suggestion.instance_id,
                    suggestion.file_name,
                    suggestion.file_path,
                    suggestion.enabled as i32,
                    suggestion.hash_sha256,
                    suggestion.source_url,
                    metadata_json
                ],
            )?;
            for category in &suggestion.categories {
                tx.execute(
                    "INSERT OR IGNORE INTO mod_suggestion_category_tags (suggestion_id, category_id)
                     VALUES (?1, ?2)",
                    params![suggestion.id, category.id],
                )?;
            }
        }
        tx.commit()?;
        drop(conn);
        if let (Some(old), Some(new)) = (&backup.old_mod, &backup.new_mod) {
            self.log_lost_links(new, old.source_url.as_deref(), old.metadata.as_ref().and_then(|m| m.modrinth_url.as_deref()), "an undo");
        }
        Ok(restored_edges)
    }

    #[cfg(test)]
    pub fn delete_mod(&self, mod_id: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute("DELETE FROM mods WHERE id = ?1", params![mod_id])?;
        Ok(())
    }

    fn row_to_mod_relationship_edge(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<ModRelationshipEdge> {
        Ok(ModRelationshipEdge {
            id: row.get(0)?,
            instance_id: row.get(1)?,
            source_mod_id: row.get(2)?,
            source_mod_name: row.get(3)?,
            target_mod_id: row.get(4)?,
            target_mod_name: row.get(5)?,
            relationship_type: ModRelationshipType::from_str(&row.get::<_, String>(6)?),
            created_at: row.get(7)?,
        })
    }

    pub fn list_pack_items(&self, instance_id: &str, pack_type: PackType) -> Result<Vec<PackItem>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, instance_id, pack_type, file_name, file_path, is_dir, enabled, metadata_json, installed_at
             FROM pack_items WHERE instance_id = ?1 AND pack_type = ?2 ORDER BY file_name",
        )?;
        let rows = stmt.query_map(
            params![instance_id, pack_type.as_str()],
            Self::row_to_pack_item,
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn row_to_pack_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<PackItem> {
        let metadata_json: Option<String> = row.get(7)?;
        let metadata = metadata_json
            .as_ref()
            .and_then(|j| serde_json::from_str(j).ok());
        Ok(PackItem {
            id: row.get(0)?,
            instance_id: row.get(1)?,
            pack_type: PackType::from_str(&row.get::<_, String>(2)?),
            file_name: row.get(3)?,
            file_path: row.get(4)?,
            installed_at: row.get(8)?,
            is_dir: row.get::<_, i32>(5)? != 0,
            enabled: row.get::<_, i32>(6)? != 0,
            metadata,
        })
    }

    pub fn get_pack_item_by_path(
        &self,
        instance_id: &str,
        pack_type: PackType,
        file_path: &str,
    ) -> Result<Option<PackItem>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, instance_id, pack_type, file_name, file_path, is_dir, enabled, metadata_json, installed_at
             FROM pack_items WHERE instance_id = ?1 AND pack_type = ?2 AND file_path = ?3",
        )?;
        let mut rows = stmt.query_map(
            params![instance_id, pack_type.as_str(), file_path],
            Self::row_to_pack_item,
        )?;
        Ok(rows.next().transpose()?)
    }

    pub fn get_pack_item_by_id(&self, item_id: &str) -> Result<Option<PackItem>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, instance_id, pack_type, file_name, file_path, is_dir, enabled, metadata_json, installed_at
             FROM pack_items WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(params![item_id], Self::row_to_pack_item)?;
        Ok(rows.next().transpose()?)
    }

    pub fn upsert_pack_item(&self, item: &PackItem) -> Result<()> {
        let existing =
            self.get_pack_item_by_path(&item.instance_id, item.pack_type, &item.file_path)?;
        let (id, enabled, metadata, installed_at) = if let Some(existing) = existing {
            let keep_metadata = existing
                .metadata
                .as_ref()
                .map(|m| m.customized)
                .unwrap_or(false);
            (
                existing.id,
                item.enabled,
                if keep_metadata {
                    existing.metadata
                } else {
                    item.metadata.clone()
                },
                existing.installed_at,
            )
        } else {
            (item.id.clone(), item.enabled, item.metadata.clone(), item.installed_at.clone())
        };

        let metadata_json = metadata
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO pack_items (id, instance_id, pack_type, file_name, file_path, is_dir, enabled, metadata_json, installed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(instance_id, pack_type, file_path) DO UPDATE SET
               file_name = excluded.file_name,
               is_dir = excluded.is_dir,
               enabled = ?7,
               metadata_json = excluded.metadata_json",
            params![
                id,
                item.instance_id,
                item.pack_type.as_str(),
                item.file_name,
                item.file_path,
                item.is_dir as i32,
                enabled as i32,
                metadata_json,
                installed_at
            ],
        )?;
        Ok(())
    }

    pub fn update_pack_item_metadata(
        &self,
        input: &UpdatePackItemMetadataInput,
    ) -> Result<PackItem> {
        self.get_pack_item_by_id(&input.item_id)?
            .ok_or_else(|| anyhow::anyhow!("Pack item not found"))?;
        let metadata = PackItemMetadata {
            display_name: input.display_name.clone(),
            author: input.author.clone(),
            website_url: normalize_url(input.website_url.clone()),
            notes: input.notes.clone(),
            customized: true,
        };
        let metadata_json = serde_json::to_string(&metadata)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE pack_items SET metadata_json = ?1 WHERE id = ?2",
            params![metadata_json, input.item_id],
        )?;
        drop(conn);
        self.get_pack_item_by_id(&input.item_id)?
            .ok_or_else(|| anyhow::anyhow!("Pack item not found after update"))
    }

    pub fn set_pack_item_enabled(&self, item_id: &str, enabled: bool) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE pack_items SET enabled = ?1 WHERE id = ?2",
            params![enabled as i32, item_id],
        )?;
        Ok(())
    }

    pub fn set_pack_item_file_state(&self, item_id: &str, file_path: &str, enabled: bool) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE pack_items SET file_path = ?1, enabled = ?2 WHERE id = ?3",
            params![file_path, enabled as i32, item_id],
        )?;
        Ok(())
    }

    pub fn delete_pack_item_by_path(&self, instance_id: &str, pack_type: PackType, file_path: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "DELETE FROM pack_items WHERE instance_id = ?1 AND pack_type = ?2 AND file_path = ?3",
            params![instance_id, pack_type.as_str(), file_path],
        )?;
        Ok(())
    }

    pub fn append_log(&self, level: &str, message: &str, context: Option<&str>) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO logs (level, message, context, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![level, message, context, now],
        )?;
        Ok(())
    }

    pub fn list_logs(
        &self,
        limit: u32,
    ) -> Result<Vec<(i64, String, String, Option<String>, String)>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, level, message, context, created_at FROM logs ORDER BY id DESC LIMIT ?1",
        )?;
        let logs = stmt
            .query_map(params![limit], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(logs)
    }
}

fn normalize_modrinth_url(url: Option<String>) -> Option<String> {
    let url = url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())?;
    if url.starts_with("http://") || url.starts_with("https://") {
        Some(url)
    } else if url.contains("modrinth.com") {
        Some(format!("https://{url}"))
    } else {
        Some(crate::models::mod_metadata::modrinth_url_from_id(&url))
    }
}

fn non_empty_setting(value: String) -> Option<String> {
    if value.trim().is_empty() {
        None
    } else {
        Some(value)
    }
}

fn normalize_url(url: Option<String>) -> Option<String> {
    let url = url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())?;
    if url.starts_with("http://") || url.starts_with("https://") {
        Some(url)
    } else {
        Some(format!("https://{url}"))
    }
}

fn count_files(path: &std::path::Path) -> Result<u64> {
    let mut total = 0;
    for entry in walkdir::WalkDir::new(path) {
        if entry?.file_type().is_file() {
            total += 1;
        }
    }
    Ok(total)
}

fn copy_dir_recursive(
    src: &std::path::Path,
    dst: &std::path::Path,
    completed: &mut u64,
    total: u64,
    progress: &mut impl FnMut(u64, u64, &str),
) -> Result<()> {
    if !src.is_dir() {
        anyhow::bail!("Source instance directory does not exist");
    }
    for entry in walkdir::WalkDir::new(src) {
        let entry = entry?;
        let rel = entry.path().strip_prefix(src)?;
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(entry.path(), &target)?;
            *completed += 1;
            progress(*completed, total, &entry.file_name().to_string_lossy());
        }
    }
    Ok(())
}

fn copy_instance_override(
    source_root: &std::path::Path,
    target_root: &std::path::Path,
    override_path: &Option<String>,
    folder: &str,
    completed: &mut u64,
    total: u64,
    progress: &mut impl FnMut(u64, u64, &str),
) -> Result<Option<String>> {
    let Some(path) = override_path else {
        return Ok(None);
    };
    let source = std::path::Path::new(path);
    let target = source
        .strip_prefix(source_root)
        .map(|relative| target_root.join(relative))
        .unwrap_or_else(|_| target_root.join(folder));
    if source.exists() && !source.starts_with(source_root) {
        copy_dir_recursive(source, &target, completed, total, progress)?;
    }
    Ok(Some(target.to_string_lossy().into_owned()))
}

fn clone_instance_records(
    tx: &rusqlite::Transaction<'_>,
    source: &Instance,
    new_id: &str,
    new_game_dir: &str,
    overrides: [&Option<String>; 4],
) -> Result<()> {
    tx.execute(
        "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled,
            to_be_deleted, hash_sha256, source_url, metadata_json)
         SELECT ?1 || ':' || id, ?1, file_name, ?2 || substr(file_path, length(?3) + 1),
            installed_at, enabled, to_be_deleted, hash_sha256, source_url, metadata_json
         FROM mods WHERE instance_id = ?4",
        params![new_id, new_game_dir, source.game_dir, source.id],
    )?;
    tx.execute(
        "INSERT INTO instance_categories (id, instance_id, name, color)
         SELECT ?1 || ':' || id, ?1, name, color
         FROM instance_categories WHERE instance_id = ?2",
        params![new_id, source.id],
    )?;
    tx.execute(
        "INSERT INTO mod_category_tags (mod_id, category_id)
         SELECT ?1 || ':' || tags.mod_id, ?1 || ':' || tags.category_id
         FROM mod_category_tags tags JOIN mods ON mods.id = tags.mod_id
         WHERE mods.instance_id = ?2",
        params![new_id, source.id],
    )?;
    tx.execute(
        "INSERT INTO mod_relationships (id, instance_id, source_mod_id, target_mod_id,
            relationship_type, created_at)
         SELECT ?1 || ':' || id, ?1, ?1 || ':' || source_mod_id,
            ?1 || ':' || target_mod_id, relationship_type, created_at
         FROM mod_relationships WHERE instance_id = ?2",
        params![new_id, source.id],
    )?;
    tx.execute(
        "INSERT INTO mod_relationship_exclusions (instance_id, source_mod_id, target_mod_id)
         SELECT ?1, ?1 || ':' || source_mod_id, ?1 || ':' || target_mod_id
         FROM mod_relationship_exclusions WHERE instance_id = ?2",
        params![new_id, source.id],
    )?;
    let old_paths = [
        source.resolved_pack_path(PackType::ResourcePack),
        source.resolved_pack_path(PackType::ShaderPack),
        source.resolved_pack_path(PackType::Datapack),
    ];
    let new_paths = [
        PackType::ResourcePack,
        PackType::ShaderPack,
        PackType::Datapack,
    ]
    .iter()
    .enumerate()
    .map(|(index, pack_type)| {
        overrides[index]
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| std::path::Path::new(new_game_dir).join(pack_type.folder_name()))
    })
    .collect::<Vec<_>>();
    let old_disabled = old_paths.iter().zip([PackType::ResourcePack, PackType::ShaderPack, PackType::Datapack])
        .map(|(path, kind)| path.parent().unwrap().join(".modly-disabled-packs").join(kind.folder_name()))
        .collect::<Vec<_>>();
    let new_disabled = new_paths.iter().zip([PackType::ResourcePack, PackType::ShaderPack, PackType::Datapack])
        .map(|(path, kind)| path.parent().unwrap().join(".modly-disabled-packs").join(kind.folder_name()))
        .collect::<Vec<_>>();
    tx.execute(
        "INSERT INTO pack_items (id, instance_id, pack_type, file_name, file_path,
            is_dir, enabled, hash_sha256, metadata_json, installed_at)
         SELECT ?1 || ':' || id, ?1, pack_type, file_name,
            CASE pack_type
                WHEN 'resourcePack' THEN CASE WHEN enabled = 0 AND substr(file_path, 1, length(?9)) = ?9
                    THEN ?10 || substr(file_path, length(?9) + 1) ELSE ?2 || substr(file_path, length(?3) + 1) END
                WHEN 'shaderPack' THEN CASE WHEN enabled = 0 AND substr(file_path, 1, length(?11)) = ?11
                    THEN ?12 || substr(file_path, length(?11) + 1) ELSE ?4 || substr(file_path, length(?5) + 1) END
                ELSE CASE WHEN enabled = 0 AND substr(file_path, 1, length(?13)) = ?13
                    THEN ?14 || substr(file_path, length(?13) + 1) ELSE ?6 || substr(file_path, length(?7) + 1) END
            END, is_dir, enabled, hash_sha256, metadata_json, installed_at
         FROM pack_items WHERE instance_id = ?8",
        params![
            new_id,
            new_paths[0].to_string_lossy(),
            old_paths[0].to_string_lossy(),
            new_paths[1].to_string_lossy(),
            old_paths[1].to_string_lossy(),
            new_paths[2].to_string_lossy(),
            old_paths[2].to_string_lossy(),
            source.id,
            old_disabled[0].to_string_lossy(),
            new_disabled[0].to_string_lossy(),
            old_disabled[1].to_string_lossy(),
            new_disabled[1].to_string_lossy(),
            old_disabled[2].to_string_lossy(),
            new_disabled[2].to_string_lossy()
        ],
    )?;
    tx.execute(
        "INSERT INTO config_mod_ids (instance_id, mod_id)
         SELECT ?1, mod_id FROM config_mod_ids WHERE instance_id = ?2",
        params![new_id, source.id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::category::{DeleteCategoryInput, DeleteCategoryMode};
    use crate::models::instance::{CreateInstanceInput, LoaderType};
    use crate::models::mod_metadata::{
        ModDependency, ModRelationshipType, ModSide, UpdateModRelationshipInput,
    };

    fn test_db() -> Database {
        let dir = std::env::temp_dir().join(format!("modly-db-test-{}", Uuid::new_v4()));
        Database::new(dir).expect("db should initialize")
    }

    #[test]
    fn pack_install_time_survives_rescan() {
        let db = test_db();
        let instance = db.create_instance(CreateInstanceInput {
            name: "Pack sort".into(), game_dir: "pack-sort-test".into(),
            loader: LoaderType::Fabric, mc_version: None,
        }).unwrap();
        let mut item = PackItem {
            id: Uuid::new_v4().to_string(), instance_id: instance.id.clone(),
            pack_type: PackType::ResourcePack, file_name: "example.zip".into(),
            file_path: "example.zip".into(), installed_at: "2024-01-01T00:00:00+00:00".into(),
            is_dir: false, enabled: true, metadata: None,
        };
        db.upsert_pack_item(&item).unwrap();
        item.installed_at = "2026-01-01T00:00:00+00:00".into();
        db.upsert_pack_item(&item).unwrap();
        assert_eq!(db.list_pack_items(&instance.id, PackType::ResourcePack).unwrap()[0].installed_at, "2024-01-01T00:00:00+00:00");
    }

    #[test]
    fn pack_health_check_survives_database_reopen() {
        let dir = std::env::temp_dir().join(format!("modly-health-history-{}", Uuid::new_v4()));
        let db = Database::new(dir.clone()).unwrap();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Health history".into(),
                game_dir: dir.join("game").to_string_lossy().to_string(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        let result = serde_json::json!({"checkedMods": 2, "findings": [{"severity": "warning"}]});
        db.save_pack_health_check(&instance.id, &result).unwrap();
        drop(db);

        let reopened = Database::new(dir).unwrap();
        let saved = reopened.get_pack_health_check(&instance.id).unwrap().unwrap();
        assert_eq!(saved.result, result);
        assert_eq!(saved.instance_id, instance.id);
        assert!(!saved.checked_at.is_empty());
    }

    #[test]
    fn healthy_state_is_replaced_and_survives_reopen() {
        let dir = std::env::temp_dir().join(format!("modly-healthy-state-{}", Uuid::new_v4()));
        let db = Database::new(dir.clone()).unwrap();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Healthy state".into(),
                game_dir: dir.join("game").to_string_lossy().to_string(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        assert!(db.get_healthy_state(&instance.id).unwrap().is_none());
        db.save_healthy_state(&instance.id, &serde_json::json!([{"modId": "old"}])).unwrap();
        let latest = serde_json::json!([{"modId": "sodium", "version": "0.8.13"}]);
        db.save_healthy_state(&instance.id, &latest).unwrap();
        drop(db);

        let saved = Database::new(dir).unwrap().get_healthy_state(&instance.id).unwrap().unwrap();
        assert_eq!(saved.mods, latest);
        assert!(!saved.saved_at.is_empty());
    }

    #[test]
    fn a_write_that_drops_a_link_logs_what_removed_it() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Linked pack".into(),
                game_dir: "C:/linked-pack".into(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        let metadata = |url: Option<&str>| ModMetadata {
            name: "Sodium".into(),
            version: "0.8.13".into(),
            authors: vec![],
            modrinth_url: url.map(Into::into),
            dependencies: vec![],
            loader: crate::models::mod_metadata::LoaderKind::Fabric,
            side: ModSide::Both,
            mod_id: Some("sodium".into()),
            provided_mod_ids: vec![],
            installed_modrinth_version_id: None,
            customized: false,
            name_is_fallback: false,
        };
        let mod_file = |url: Option<&str>| ModFile {
            id: "sodium".into(),
            instance_id: instance.id.clone(),
            file_name: "sodium.jar".into(),
            file_path: "C:/linked-pack/mods/sodium.jar".into(),
            installed_at: "now".into(),
            enabled: true,
            to_be_deleted: false,
            hash_sha256: None,
            source_url: None,
            metadata: Some(metadata(url)),
            categories: vec![],
            related_mods: vec![],
        };
        let warnings = |db: &Database| db.list_logs(50).unwrap().into_iter().filter(|log| log.1 == "warning").map(|log| log.2).collect::<Vec<_>>();

        db.upsert_mod(&mod_file(Some("https://modrinth.com/project/AANobbMI"))).unwrap();
        db.upsert_mod_because(&mod_file(Some("https://modrinth.com/project/AANobbMI")), "a mod scan").unwrap();
        assert!(warnings(&db).is_empty());

        db.upsert_mod_because(&mod_file(None), "a mod scan").unwrap();
        assert_eq!(warnings(&db), vec!["Sodium (sodium.jar) lost its Modrinth link (https://modrinth.com/project/AANobbMI) during a mod scan".to_string()]);
    }

    #[test]
    fn remembered_config_mod_ids_survive_mod_removal() {
        let dir = std::env::temp_dir().join(format!("modly-config-history-{}", Uuid::new_v4()));
        let db = Database::new(dir.clone()).unwrap();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Config history".into(),
                game_dir: dir.join("game").to_string_lossy().to_string(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        db.conn.lock().unwrap().execute(
            "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled, metadata_json) VALUES (?1, ?2, 'old.jar', 'old.jar', CURRENT_TIMESTAMP, 1, ?3)",
            params!["old-row", instance.id, r#"{"name":"Old","version":"1","authors":[],"dependencies":[],"loader":"fabric","modId":"oldmod"}"#],
        ).unwrap();
        drop(db);

        let reopened = Database::new(dir.clone()).unwrap();
        assert!(reopened
            .list_config_mod_ids(&instance.id)
            .unwrap()
            .contains("oldmod"));
        reopened.delete_mod("old-row").unwrap();
        assert!(reopened
            .list_config_mod_ids(&instance.id)
            .unwrap()
            .contains("oldmod"));
    }

    #[test]
    fn crash_analysis_cache_is_scoped_to_instance_and_fingerprint() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Crash test".into(),
                game_dir: "C:\\crash-test".into(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".into()),
            })
            .unwrap();
        let analysis = CrashAnalysis {
            fingerprint: "report-and-pack".into(),
            instance_id: instance.id.clone(),
            source_path: "crash.txt".into(),
            analyzed_at: chrono::Utc::now().to_rfc3339(),
            exception_type: Some("java.lang.IllegalStateException".into()),
            exception_message: None,
            stack_frames: vec![],
            stack_namespaces: vec![],
            unmapped_frames: vec![],
            mentioned_mod_ids: vec![],
            minecraft_version: None,
            loader: Some("fabric".into()),
            loader_version: None,
            environment: vec![],
            candidates: vec![],
            recent_changes: vec![],
        };
        db.save_crash_analysis(&analysis).unwrap();
        assert!(db
            .get_crash_analysis(&instance.id, "different-pack")
            .unwrap()
            .is_none());
        assert!(db
            .get_crash_analysis("another-instance", &analysis.fingerprint)
            .unwrap()
            .is_none());
        assert_eq!(
            db.get_crash_analysis(&instance.id, &analysis.fingerprint)
                .unwrap()
                .unwrap()
                .exception_type,
            analysis.exception_type
        );
        assert_eq!(
            db.get_latest_crash_analysis(&instance.id)
                .unwrap()
                .unwrap()
                .fingerprint,
            analysis.fingerprint
        );
    }

    #[test]
    fn issue_sources_and_search_results_are_saved_locally() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Issue source test".into(),
                game_dir: "C:\\issue-source-test".into(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".into()),
            })
            .unwrap();
        let source = IssueSource {
            instance_id: instance.id.clone(),
            file_path: "mods/alpha.jar".into(),
            project_id: Some("alpha".into()),
            issue_url: Some("https://github.com/acme/alpha/issues".into()),
            source_url: Some("https://github.com/acme/alpha".into()),
            repository: Some("acme/alpha".into()),
            provider: "modrinth".into(),
            checked_at: chrono::Utc::now().to_rfc3339(),
            status: "github".into(),
        };
        db.save_issue_source(&source).unwrap();
        assert_eq!(
            db.get_issue_source(&instance.id, &source.file_path)
                .unwrap()
                .unwrap()
                .repository,
            source.repository
        );
        assert!(db
            .get_issue_source(&instance.id, "mods/other.jar")
            .unwrap()
            .is_none());
        let report = CommunityIssue {
            candidate_file_path: source.file_path.clone(),
            number: 42,
            title: "Crash".into(),
            url: "https://github.com/acme/alpha/issues/42".into(),
            state: "open".into(),
            updated_at: chrono::Utc::now().to_rfc3339(),
            authority: "similar".into(),
            duplicate_of: None,
            similarities: vec!["Same exception type".into()],
            differences: vec![],
        };
        db.save_community_issue_cache("query-a", &[report]).unwrap();
        assert_eq!(
            db.get_community_issue_cache("query-a").unwrap().unwrap().1[0].number,
            42
        );
        assert!(db.get_community_issue_cache("query-b").unwrap().is_none());
    }

    #[test]
    fn crash_analyses_and_community_cache_are_pruned_on_save() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Retention test".into(),
                game_dir: "C:\\retention-test".into(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".into()),
            })
            .unwrap();
        let start = chrono::Utc::now() - chrono::Duration::days(1);
        for index in 0..(CRASH_ANALYSES_KEPT_PER_INSTANCE + 5) {
            let analysis: CrashAnalysis = serde_json::from_value(serde_json::json!({
                "fingerprint": format!("report-{index:02}"), "instanceId": instance.id,
                "sourcePath": "crash.txt",
                "analyzedAt": (start + chrono::Duration::minutes(index as i64)).to_rfc3339(),
                "stackFrames": [], "stackNamespaces": [], "unmappedFrames": [], "mentionedModIds": [],
                "environment": [], "candidates": [], "recentChanges": []
            }))
            .unwrap();
            db.save_crash_analysis(&analysis).unwrap();
        }
        assert!(db.get_crash_analysis(&instance.id, "report-00").unwrap().is_none());
        assert!(db.get_crash_analysis(&instance.id, "report-04").unwrap().is_none());
        assert!(db.get_crash_analysis(&instance.id, "report-05").unwrap().is_some());
        assert_eq!(
            db.get_latest_crash_analysis(&instance.id).unwrap().unwrap().fingerprint,
            format!("report-{:02}", CRASH_ANALYSES_KEPT_PER_INSTANCE + 4)
        );

        {
            let conn = db.conn.lock().unwrap();
            let old = (chrono::Utc::now() - chrono::Duration::days(COMMUNITY_CACHE_DAYS + 1)).to_rfc3339();
            conn.execute(
                "INSERT INTO community_issue_cache (cache_key, fetched_at, issues_json) VALUES ('old', ?1, '[]')",
                params![old],
            )
            .unwrap();
            let recent = (chrono::Utc::now() - chrono::Duration::days(COMMUNITY_CACHE_DAYS - 1)).to_rfc3339();
            conn.execute(
                "INSERT INTO community_issue_cache (cache_key, fetched_at, issues_json) VALUES ('recent', ?1, '[]')",
                params![recent],
            )
            .unwrap();
        }
        db.save_community_issue_cache("new", &[]).unwrap();
        assert!(db.get_community_issue_cache("old").unwrap().is_none());
        assert!(db.get_community_issue_cache("recent").unwrap().is_some());
        assert!(db.get_community_issue_cache("new").unwrap().is_some());
    }

    fn seed_category_fixture(db: &Database) -> (String, String, String, String) {
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Test Instance".to_string(),
                game_dir: "C:\\test-instance".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");
        let source = db
            .create_category(CreateCategoryInput {
                instance_id: instance.id.clone(),
                name: "Source".to_string(),
                color: None,
            })
            .expect("source category should be created");
        let target = db
            .create_category(CreateCategoryInput {
                instance_id: instance.id.clone(),
                name: "Target".to_string(),
                color: None,
            })
            .expect("target category should be created");

        let conn = db.conn.lock().expect("lock should work");
        conn.execute(
            "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json)
             VALUES (?1, ?2, ?3, ?4, CURRENT_TIMESTAMP, 1, NULL, NULL, NULL)",
            params![
                "mod-a",
                instance.id,
                "mod-a.jar",
                "C:\\test-instance\\mods\\mod-a.jar",
            ],
        )
        .expect("mod should be inserted");
        conn.execute(
            "INSERT INTO mod_category_tags (mod_id, category_id) VALUES (?1, ?2)",
            params!["mod-a", source.id],
        )
        .expect("tag should be inserted");
        drop(conn);

        (instance.id, source.id, target.id, "mod-a".to_string())
    }

    #[test]
    fn category_color_updates_are_reflected_on_attached_mods() {
        let db = test_db();
        let (instance_id, category_id, _, mod_id) = seed_category_fixture(&db);

        db.update_category_color(&category_id, "#22c55e").unwrap();
        assert_eq!(
            db.list_categories(&instance_id)
                .unwrap()
                .into_iter()
                .find(|category| category.id == category_id)
                .unwrap()
                .color
                .as_deref(),
            Some("#22c55e")
        );
        assert_eq!(
            db.list_mods(&instance_id)
                .unwrap()
                .into_iter()
                .find(|mod_file| mod_file.id == mod_id)
                .unwrap()
                .categories[0]
                .color
                .as_deref(),
            Some("#22c55e")
        );
        assert!(db
            .update_category_color(&category_id, "not-a-color")
            .is_err());
    }

    #[test]
    fn existing_categories_receive_colors_on_database_open() {
        let dir = std::env::temp_dir().join(format!("modly-category-migration-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = Connection::open(dir.join("modpack_manager.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE instance_categories (
                id TEXT PRIMARY KEY NOT NULL,
                instance_id TEXT NOT NULL,
                name TEXT NOT NULL,
                UNIQUE(instance_id, name)
             );
             INSERT INTO instance_categories (id, instance_id, name)
             VALUES ('old-category', 'old-instance', 'Old category');",
        )
        .unwrap();
        drop(conn);

        let db = Database::new(dir).unwrap();
        assert_eq!(
            db.list_categories("old-instance").unwrap()[0]
                .color
                .as_deref(),
            Some("#3b82f6")
        );
    }

    fn insert_mod(db: &Database, instance_id: &str, mod_id: &str, file_name: &str) {
        let conn = db.conn.lock().expect("lock should work");
        conn.execute(
            "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled, hash_sha256, source_url, metadata_json)
             VALUES (?1, ?2, ?3, ?4, CURRENT_TIMESTAMP, 1, NULL, NULL, NULL)",
            params![
                mod_id,
                instance_id,
                file_name,
                format!(r"C:\test-instance\mods\{file_name}"),
            ],
        )
        .expect("mod should be inserted");
    }

    fn insert_mod_with_metadata(db: &Database, mod_file: &ModFile) {
        db.upsert_mod(mod_file).expect("mod should upsert");
    }

    #[test]
    fn removes_only_unscanned_mod_rows_in_selected_instance() {
        let db = test_db();
        let first = db
            .create_instance(CreateInstanceInput {
                name: "Scanned pack".into(),
                game_dir: "C:\\scanned-pack".into(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        let second = db
            .create_instance(CreateInstanceInput {
                name: "Other pack".into(),
                game_dir: "C:\\other-pack".into(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        insert_mod(&db, &first.id, "kept", "kept.jar");
        insert_mod(&db, &first.id, "stale", "old.jar");
        insert_mod(&db, &second.id, "other", "old.jar");

        let scanned_paths = HashSet::from([r"C:\test-instance\mods\kept.jar".to_string()]);
        assert_eq!(
            db.remove_unscanned_mods(&first.id, &scanned_paths).unwrap(),
            1
        );
        assert_eq!(
            db.list_mods(&first.id)
                .unwrap()
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            vec!["kept"]
        );
        assert_eq!(db.list_mods(&second.id).unwrap().len(), 1);
    }

    #[test]
    fn deletion_mark_survives_rescan_and_enabled_file_rename() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Marked pack".into(),
                game_dir: "C:\\marked-pack".into(),
                loader: LoaderType::Fabric,
                mc_version: None,
            })
            .unwrap();
        insert_mod(&db, &instance.id, "marked", "marked.jar");
        let id = "marked".to_string();
        db.set_mod_deletion_mark(&instance.id, std::slice::from_ref(&id), true)
            .unwrap();
        let mod_file = db.get_mod_by_id(&id).unwrap().unwrap();
        assert!(mod_file.to_be_deleted);

        db.upsert_mod(&mod_file).unwrap();
        let disabled_path = r"C:\test-instance\mods\marked.jar.disabled";
        db.set_mod_file_state(&id, disabled_path, false).unwrap();
        let saved = db.get_mod_by_id(&id).unwrap().unwrap();
        assert!(saved.to_be_deleted);
        assert!(!saved.enabled);
        assert_eq!(saved.file_path, disabled_path);
        assert_eq!(saved.file_name, "marked.jar.disabled");

        assert!(db
            .set_mod_deletion_mark("other-instance", &[id], false)
            .is_err());
        assert!(db.get_mod_by_id("marked").unwrap().unwrap().to_be_deleted);
    }

    fn seed_relationship_fixture(db: &Database) -> (String, String, String, String, String) {
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Relationships".to_string(),
                game_dir: "C:\\relationship-instance".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");
        insert_mod(db, &instance.id, "mod-source", "source.jar");
        insert_mod(db, &instance.id, "mod-dependency", "dependency.jar");
        insert_mod(db, &instance.id, "mod-addon-base", "addon-base.jar");

        let other_instance = db
            .create_instance(CreateInstanceInput {
                name: "Other".to_string(),
                game_dir: "C:\\relationship-instance-other".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("second instance should be created");
        insert_mod(db, &other_instance.id, "mod-other-instance", "other.jar");

        (
            instance.id,
            "mod-source".to_string(),
            "mod-dependency".to_string(),
            "mod-addon-base".to_string(),
            "mod-other-instance".to_string(),
        )
    }

    #[test]
    fn clears_mod_assignments_when_deleting_category_in_clear_mode() {
        let db = test_db();
        let (instance_id, source_id, _target_id, mod_id) = seed_category_fixture(&db);

        db.delete_category(&DeleteCategoryInput {
            category_id: source_id.clone(),
            mode: DeleteCategoryMode::Clear,
            replacement_category_id: None,
        })
        .expect("delete should succeed");

        let remaining = db
            .list_categories(&instance_id)
            .expect("categories should load");
        assert!(remaining.iter().all(|category| category.id != source_id));

        let updated_mod = db
            .get_mod_by_id(&mod_id)
            .expect("mod should load")
            .expect("mod should exist");
        assert!(updated_mod.categories.is_empty());
    }

    #[test]
    fn recategorizes_mod_assignments_when_deleting_category_in_recategorize_mode() {
        let db = test_db();
        let (instance_id, source_id, target_id, mod_id) = seed_category_fixture(&db);

        db.delete_category(&DeleteCategoryInput {
            category_id: source_id.clone(),
            mode: DeleteCategoryMode::Recategorize,
            replacement_category_id: Some(target_id.clone()),
        })
        .expect("delete should succeed");

        let remaining = db
            .list_categories(&instance_id)
            .expect("categories should load");
        assert!(remaining.iter().all(|category| category.id != source_id));

        let updated_mod = db
            .get_mod_by_id(&mod_id)
            .expect("mod should load")
            .expect("mod should exist");
        assert_eq!(updated_mod.categories.len(), 1);
        assert_eq!(updated_mod.categories[0].id, target_id);
    }

    #[test]
    fn stores_custom_instance_paths_on_update() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Paths".to_string(),
                game_dir: "C:\\packs\\paths".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");

        let updated = db
            .update_instance(UpdateInstanceInput {
                id: instance.id,
                name: None,
                game_dir: None,
                loader: None,
                mc_version: instance.mc_version,
                resource_packs_path: Some(Some("D:\\rp".to_string())),
                shader_packs_path: Some(None),
                data_packs_path: Some(Some("D:\\dp".to_string())),
                config_path: Some(Some("D:\\cfg".to_string())),
            })
            .expect("instance should update");

        assert_eq!(updated.resource_packs_path.as_deref(), Some("D:\\rp"));
        assert_eq!(updated.shader_packs_path, None);
        assert_eq!(updated.data_packs_path.as_deref(), Some("D:\\dp"));
        assert_eq!(updated.config_path.as_deref(), Some("D:\\cfg"));
    }

    #[test]
    fn stores_manual_relationships_and_reports_reverse_links() {
        let db = test_db();
        let (_instance_id, source_id, dependency_id, addon_base_id, _other_instance_mod_id) =
            seed_relationship_fixture(&db);

        db.replace_mod_relationships(
            &source_id,
            &[
                UpdateModRelationshipInput {
                    target_mod_id: dependency_id.clone(),
                    relationship_type: ModRelationshipType::Dependency,
                },
                UpdateModRelationshipInput {
                    target_mod_id: addon_base_id.clone(),
                    relationship_type: ModRelationshipType::AddonFor,
                },
            ],
        )
        .expect("relationships should save");

        let relationships = db
            .get_mod_relationships(&source_id)
            .expect("relationships should load");
        assert_eq!(relationships.outgoing.len(), 2);
        assert!(relationships
            .outgoing
            .iter()
            .any(|edge| edge.target_mod_id == dependency_id
                && edge.relationship_type == ModRelationshipType::Dependency));
        assert!(relationships
            .outgoing
            .iter()
            .any(|edge| edge.target_mod_id == addon_base_id
                && edge.relationship_type == ModRelationshipType::AddonFor));

        let reverse = db
            .get_mod_relationships(&dependency_id)
            .expect("reverse relationships should load");
        assert_eq!(reverse.incoming.len(), 1);
        assert_eq!(reverse.incoming[0].source_mod_id, source_id);
        assert_eq!(
            reverse.incoming[0].relationship_type,
            ModRelationshipType::Dependency
        );
    }

    #[test]
    fn lists_instance_relationship_graph_for_manual_edges() {
        let db = test_db();
        let (instance_id, source_id, dependency_id, addon_base_id, _other_instance_mod_id) =
            seed_relationship_fixture(&db);

        db.replace_mod_relationships(
            &source_id,
            &[
                UpdateModRelationshipInput {
                    target_mod_id: dependency_id.clone(),
                    relationship_type: ModRelationshipType::Dependency,
                },
                UpdateModRelationshipInput {
                    target_mod_id: addon_base_id.clone(),
                    relationship_type: ModRelationshipType::AddonFor,
                },
            ],
        )
        .expect("relationships should save");

        let graph = db
            .get_instance_relationship_graph(&instance_id)
            .expect("graph should load");

        assert_eq!(graph.instance_id, instance_id);
        assert_eq!(graph.nodes.len(), 3);
        assert_eq!(graph.edges.len(), 2);
        assert!(graph.nodes.iter().any(|node| node.id == source_id));
        assert!(graph
            .edges
            .iter()
            .any(|edge| edge.target_mod_id == dependency_id
                && edge.relationship_type == ModRelationshipType::Dependency));
        assert!(graph
            .edges
            .iter()
            .any(|edge| edge.target_mod_id == addon_base_id
                && edge.relationship_type == ModRelationshipType::AddonFor));
    }

    #[test]
    fn rejects_invalid_manual_relationships() {
        let db = test_db();
        let (_instance_id, source_id, dependency_id, _addon_base_id, other_instance_mod_id) =
            seed_relationship_fixture(&db);

        let self_error = db
            .replace_mod_relationships(
                &source_id,
                &[UpdateModRelationshipInput {
                    target_mod_id: source_id.clone(),
                    relationship_type: ModRelationshipType::Dependency,
                }],
            )
            .expect_err("self links should be rejected");
        assert!(self_error.to_string().contains("cannot relate to itself"));

        let duplicate_error = db
            .replace_mod_relationships(
                &source_id,
                &[
                    UpdateModRelationshipInput {
                        target_mod_id: dependency_id.clone(),
                        relationship_type: ModRelationshipType::Dependency,
                    },
                    UpdateModRelationshipInput {
                        target_mod_id: dependency_id.clone(),
                        relationship_type: ModRelationshipType::AddonFor,
                    },
                ],
            )
            .expect_err("duplicate targets should be rejected");
        assert!(duplicate_error
            .to_string()
            .contains("one relationship per target mod"));

        let cross_instance_error = db
            .replace_mod_relationships(
                &source_id,
                &[UpdateModRelationshipInput {
                    target_mod_id: other_instance_mod_id,
                    relationship_type: ModRelationshipType::Dependency,
                }],
            )
            .expect_err("cross-instance links should be rejected");
        assert!(cross_instance_error.to_string().contains("same instance"));
    }

    #[test]
    fn cascades_manual_relationships_when_target_mod_is_deleted() {
        let db = test_db();
        let (_instance_id, source_id, dependency_id, _addon_base_id, _other_instance_mod_id) =
            seed_relationship_fixture(&db);

        db.replace_mod_relationships(
            &source_id,
            &[UpdateModRelationshipInput {
                target_mod_id: dependency_id.clone(),
                relationship_type: ModRelationshipType::Dependency,
            }],
        )
        .expect("relationships should save");

        db.delete_mod(&dependency_id)
            .expect("target mod should delete");

        let relationships = db
            .get_mod_relationships(&source_id)
            .expect("relationships should load");
        assert!(relationships.outgoing.is_empty());
    }

    #[test]
    fn removes_legacy_launcher_data_without_changing_pack_data() {
        let dir = std::env::temp_dir().join(format!("modly-db-test-{}", Uuid::new_v4()));
        let db = Database::new(dir.clone()).expect("db should initialize");
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Existing pack".to_string(),
                game_dir: "C:\\existing-pack".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");

        {
            let conn = db.conn.lock().expect("lock should work");
            conn.execute_batch(
                "CREATE TABLE launch_configs (
                    id TEXT PRIMARY KEY,
                    instance_id TEXT REFERENCES instances(id),
                    java_path TEXT NOT NULL
                );
                 INSERT INTO settings (key, value) VALUES
                    ('default_java_path', 'javaw'),
                    ('default_max_memory_mb', '4096'),
                    ('theme', 'light');",
            )
            .expect("legacy data should be seeded");
            conn.execute(
                "INSERT INTO launch_configs (id, instance_id, java_path) VALUES ('old', ?1, 'javaw')",
                [&instance.id],
            )
            .expect("legacy launch row should be seeded");
        }
        drop(db);

        for _ in 0..2 {
            let reopened = Database::new(dir.clone()).expect("database should reopen");
            let conn = reopened.conn.lock().expect("lock should work");
            let launcher_table_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'launch_configs'",
                    [],
                    |row| row.get(0),
                )
                .expect("schema should be readable");
            assert_eq!(launcher_table_count, 0);

            let launcher_settings_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM settings WHERE key IN ('default_java_path', 'default_max_memory_mb')",
                    [],
                    |row| row.get(0),
                )
                .expect("settings should be readable");
            assert_eq!(launcher_settings_count, 0);

            let theme: String = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'theme'",
                    [],
                    |row| row.get(0),
                )
                .expect("unrelated setting should remain");
            assert_eq!(theme, "light");

            let pack_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM instances WHERE id = ?1",
                    [&instance.id],
                    |row| row.get(0),
                )
                .expect("pack should remain");
            assert_eq!(pack_count, 1);
        }
    }

    #[test]
    fn persists_launch_window_mode_in_settings() {
        let db = test_db();
        let mut settings = db.get_settings().expect("settings should load");
        settings.launch_window_mode = "windowed".to_string();

        db.save_settings(&settings).expect("settings should save");

        let saved = db.get_settings().expect("settings should reload");
        assert_eq!(saved.launch_window_mode, "windowed");
    }

    #[test]
    fn duplicate_instance_keeps_disabled_pack_outside_active_folder() {
        let root = std::env::temp_dir().join(format!("modly-duplicate-disabled-{}", Uuid::new_v4()));
        let source_dir = root.join("source");
        let target_dir = root.join("copy");
        let disabled = source_dir.join(".modly-disabled-packs").join("resourcepacks").join("sample.zip");
        std::fs::create_dir_all(disabled.parent().unwrap()).unwrap();
        std::fs::write(&disabled, b"resource pack").unwrap();
        let db = test_db();
        let source = db.create_instance(CreateInstanceInput {
            name: "Source".into(), game_dir: source_dir.to_string_lossy().to_string(),
            loader: LoaderType::Fabric, mc_version: None,
        }).unwrap();
        db.upsert_pack_item(&PackItem {
            id: Uuid::new_v4().to_string(), instance_id: source.id.clone(),
            pack_type: PackType::ResourcePack, file_name: "sample.zip".into(),
            file_path: disabled.to_string_lossy().to_string(), is_dir: false,
            installed_at: chrono::Utc::now().to_rfc3339(), enabled: false, metadata: None,
        }).unwrap();

        let copy = db.duplicate_instance(&source.id, "Copy", &target_dir.to_string_lossy(), |_, _, _| {}).unwrap();
        let copied = db.list_pack_items(&copy.id, PackType::ResourcePack).unwrap();
        assert_eq!(copied.len(), 1);
        assert!(!copied[0].enabled);
        assert_eq!(copied[0].file_path, target_dir.join(".modly-disabled-packs").join("resourcepacks").join("sample.zip").to_string_lossy());
        assert!(std::path::Path::new(&copied[0].file_path).exists());
        assert!(!target_dir.join("resourcepacks/sample.zip").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn duplicate_instance_rejects_existing_target_directory() {
        let db = test_db();
        let source = db
            .create_instance(CreateInstanceInput {
                name: "Source".to_string(),
                game_dir: "C:\\duplicate-source".to_string(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");

        let existing_dir = std::env::temp_dir().join(format!("modly-copy-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&existing_dir).expect("existing target dir should be created");

        let error = db
            .duplicate_instance(
                &source.id,
                "Copy",
                existing_dir.to_str().expect("temp path should be valid"),
                |_, _, _| {},
            )
            .expect_err("existing target dir should be rejected");

        assert!(error.to_string().contains("already exists"));
    }

    #[test]
    fn duplicate_instance_copies_files() {
        let db = test_db();
        let root = std::env::temp_dir().join(format!("modly-duplicate-test-{}", Uuid::new_v4()));
        let source_dir = root.join("source");
        let target_dir = root.join("copy");
        let external_config = root.join("external-config");
        let external_shaders = root.join("external-shaders");
        let disabled_shader = root.join(".modly-disabled-packs").join("shaderpacks").join("disabled.zip");
        std::fs::create_dir_all(source_dir.join("mods")).expect("source directory should exist");
        std::fs::write(source_dir.join("mods").join("example.jar"), b"mod content")
            .expect("source file should be written");
        for (folder, file) in [
            ("saves", "world.dat"),
            ("resourcepacks", "textures.zip"),
            ("shaderpacks", "shaders.zip"),
            ("datapacks", "data.zip"),
        ] {
            std::fs::create_dir_all(source_dir.join(folder)).unwrap();
            std::fs::write(source_dir.join(folder).join(file), folder).unwrap();
        }
        std::fs::create_dir_all(&external_config).unwrap();
        std::fs::write(external_config.join("example.toml"), b"setting=true").unwrap();
        std::fs::create_dir_all(&external_shaders).unwrap();
        std::fs::write(external_shaders.join("external.zip"), b"shader content").unwrap();
        std::fs::create_dir_all(disabled_shader.parent().unwrap()).unwrap();
        std::fs::write(&disabled_shader, b"disabled shader").unwrap();
        let source = db
            .create_instance(CreateInstanceInput {
                name: "Source".to_string(),
                game_dir: source_dir.to_string_lossy().into_owned(),
                loader: LoaderType::Fabric,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("source instance should be created");
        db.update_instance(UpdateInstanceInput {
            id: source.id.clone(),
            name: None,
            game_dir: None,
            loader: None,
            mc_version: None,
            resource_packs_path: None,
            shader_packs_path: Some(Some(external_shaders.to_string_lossy().into_owned())),
            data_packs_path: None,
            config_path: Some(Some(external_config.to_string_lossy().into_owned())),
        })
        .unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO mods (id, instance_id, file_name, file_path, installed_at, enabled)
                 VALUES ('original-mod', ?1, 'example.jar', ?2, 'now', 1)",
                params![
                    source.id,
                    source_dir.join("mods/example.jar").to_string_lossy()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO pack_items (id, instance_id, pack_type, file_name, file_path)
                 VALUES ('original-pack', ?1, 'resourcePack', 'textures.zip', ?2)",
                params![
                    source.id,
                    source_dir
                        .join("resourcepacks/textures.zip")
                        .to_string_lossy()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO pack_items (id, instance_id, pack_type, file_name, file_path)
                 VALUES ('original-shader', ?1, 'shaderPack', 'external.zip', ?2)",
                params![
                    source.id,
                    external_shaders.join("external.zip").to_string_lossy()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO pack_items (id, instance_id, pack_type, file_name, file_path, enabled)
                 VALUES ('disabled-shader', ?1, 'shaderPack', 'disabled.zip', ?2, 0)",
                params![source.id, disabled_shader.to_string_lossy()],
            ).unwrap();
        }

        let mut progress = Vec::new();
        let duplicate = db
            .duplicate_instance(
                &source.id,
                "Source (Copy)",
                &target_dir.to_string_lossy(),
                |processed, total, file| {
                    progress.push((processed, total, file.to_string()));
                },
            )
            .expect("instance should be duplicated");

        assert_eq!(duplicate.name, "Source (Copy)");
        assert_eq!(
            progress.first().map(|entry| (entry.0, entry.1)),
            Some((0, 8))
        );
        assert_eq!(
            progress.last().map(|entry| (entry.0, entry.1)),
            Some((8, 8))
        );
        assert_eq!(duplicate.game_dir, target_dir.to_string_lossy());
        assert_eq!(duplicate.mod_count, 1);
        assert_eq!(
            std::fs::read(target_dir.join("mods").join("example.jar")).unwrap(),
            b"mod content"
        );
        for (folder, file) in [
            ("saves", "world.dat"),
            ("resourcepacks", "textures.zip"),
            ("shaderpacks", "shaders.zip"),
            ("datapacks", "data.zip"),
        ] {
            assert!(target_dir.join(folder).join(file).exists());
        }
        assert_eq!(
            std::fs::read(target_dir.join("config/example.toml")).unwrap(),
            b"setting=true"
        );
        assert_eq!(
            std::fs::read(target_dir.join("shaderpacks/external.zip")).unwrap(),
            b"shader content"
        );
        assert_eq!(std::fs::read(target_dir.join(".modly-disabled-packs").join("shaderpacks").join("disabled.zip")).unwrap(), b"disabled shader");
        assert_eq!(duplicate.resolved_config_path(), target_dir.join("config"));
        assert_eq!(
            duplicate.resolved_pack_path(PackType::ShaderPack),
            target_dir.join("shaderpacks")
        );
        assert_eq!(
            db.list_mods(&duplicate.id).unwrap()[0].file_path,
            target_dir.join("mods/example.jar").to_string_lossy()
        );
        assert_eq!(
            db.list_pack_items(&duplicate.id, PackType::ResourcePack)
                .unwrap()[0]
                .file_path,
            target_dir
                .join("resourcepacks/textures.zip")
                .to_string_lossy()
        );
        assert_eq!(
            db.list_pack_items(&duplicate.id, PackType::ShaderPack)
                .unwrap().iter().find(|item| item.file_name == "external.zip").unwrap().file_path,
            target_dir.join("shaderpacks").join("external.zip").to_string_lossy()
        );
        let copied_disabled = db.list_pack_items(&duplicate.id, PackType::ShaderPack).unwrap().into_iter().find(|item| item.file_name == "disabled.zip").unwrap();
        assert!(!copied_disabled.enabled);
        assert_eq!(copied_disabled.file_path, target_dir.join(".modly-disabled-packs").join("shaderpacks").join("disabled.zip").to_string_lossy());
        std::fs::remove_dir_all(&root).expect("test files should be removed");
    }

    #[test]
    fn merges_detected_dependency_edges_into_relationship_graph() {
        let db = test_db();
        let instance = db
            .create_instance(CreateInstanceInput {
                name: "Detected".to_string(),
                game_dir: "C:\\detected-instance".to_string(),
                loader: LoaderType::NeoForge,
                mc_version: Some("1.20.1".to_string()),
            })
            .expect("instance should be created");

        insert_mod_with_metadata(
            &db,
            &ModFile {
                id: "source".to_string(),
                instance_id: instance.id.clone(),
                file_name: "source.jar".to_string(),
                file_path: "C:\\detected-instance\\mods\\source.jar".to_string(),
                installed_at: "now".to_string(),
                enabled: true,
                to_be_deleted: false,
                hash_sha256: None,
                source_url: None,
                metadata: Some(ModMetadata {
                    name: "Source".to_string(),
                    version: "1.0.0".to_string(),
                    authors: vec![],
                    modrinth_url: None,
                    dependencies: vec![ModDependency {
                        mod_id: "targetmod".to_string(),
                        version_range: Some("[1.0,)".to_string()),
                        kind: "required".to_string(),
                        side: None,
                    }],
                    loader: crate::models::mod_metadata::LoaderKind::NeoForge,
                    side: ModSide::Unknown,
                    mod_id: Some("sourcemod".to_string()),
                    provided_mod_ids: vec![],
                    installed_modrinth_version_id: None,
                    customized: false,
                    name_is_fallback: false,
                }),
                categories: vec![],
                related_mods: vec![],
            },
        );

        insert_mod_with_metadata(
            &db,
            &ModFile {
                id: "target".to_string(),
                instance_id: instance.id.clone(),
                file_name: "target.jar".to_string(),
                file_path: "C:\\detected-instance\\mods\\target.jar".to_string(),
                installed_at: "now".to_string(),
                enabled: true,
                to_be_deleted: false,
                hash_sha256: None,
                source_url: None,
                metadata: Some(ModMetadata {
                    name: "Target".to_string(),
                    version: "1.0.0".to_string(),
                    authors: vec![],
                    modrinth_url: None,
                    dependencies: vec![],
                    loader: crate::models::mod_metadata::LoaderKind::NeoForge,
                    side: ModSide::Unknown,
                    mod_id: Some("targetmod".to_string()),
                    provided_mod_ids: vec![],
                    installed_modrinth_version_id: None,
                    customized: false,
                    name_is_fallback: false,
                }),
                categories: vec![],
                related_mods: vec![],
            },
        );

        db.upsert_mod(&ModFile {
            id: "manual-target".to_string(),
            instance_id: instance.id.clone(),
            file_name: "manual-target.jar".to_string(),
            file_path: "C:\\detected-instance\\mods\\manual-target.jar".to_string(),
            installed_at: "now".to_string(),
            enabled: true,
            to_be_deleted: false,
            hash_sha256: None,
            source_url: None,
            metadata: None,
            categories: vec![],
            related_mods: vec![],
        })
        .expect("manual target should save");
        db.replace_mod_relationships(
            "source",
            &[UpdateModRelationshipInput {
                target_mod_id: "manual-target".to_string(),
                relationship_type: ModRelationshipType::Dependency,
            }],
        )
        .expect("manual relationship should save");

        let graph = db
            .get_instance_relationship_graph(&instance.id)
            .expect("graph should load");

        assert!(graph.edges.iter().any(|edge| {
            edge.source_mod_id == "source"
                && edge.target_mod_id == "target"
                && edge.relationship_type == ModRelationshipType::Dependency
        }));
        assert!(graph.edges.iter().any(|edge| {
            edge.source_mod_id == "source"
                && edge.target_mod_id == "manual-target"
                && edge.relationship_type == ModRelationshipType::Dependency
        }));

        db.set_mod_relationship_excluded("source", "target", true)
            .expect("detected link should be hidden");
        let graph = db
            .get_instance_relationship_graph(&instance.id)
            .expect("graph should reload");
        assert!(!graph
            .edges
            .iter()
            .any(|edge| edge.source_mod_id == "source" && edge.target_mod_id == "target"));

        db.replace_mod_relationships(
            "source",
            &[UpdateModRelationshipInput {
                target_mod_id: "target".to_string(),
                relationship_type: ModRelationshipType::Dependency,
            }],
        )
        .expect("manual link should restore the excluded pair");
        let graph = db
            .get_instance_relationship_graph(&instance.id)
            .expect("graph should reload");
        assert!(graph
            .edges
            .iter()
            .any(|edge| edge.source_mod_id == "source" && edge.target_mod_id == "target"));
    }

    #[test]
    fn scout_feedback_is_scoped_and_skips_never_replace_a_like() {
        let db = test_db();
        let first = db.upsert_scout_target("first".into(), "first/mods".into(), None).unwrap();
        let second = db.upsert_scout_target("second".into(), "second/mods".into(), None).unwrap();
        let mobs = vec!["mobs".to_string()];
        db.set_scout_recommendation_decision(&first.id, "project-a", "liked", "A", &mobs).unwrap();
        db.set_scout_recommendation_decision(&first.id, "project-a", "seen", "", &[]).unwrap();
        db.set_scout_recommendation_decision(&first.id, "project-b", "seen", "", &[]).unwrap();
        assert!(db.list_scout_recommendation_decisions(&second.id).unwrap().is_empty());
        let feedback = db.list_scout_recommendation_decisions(&first.id).unwrap();
        let a = feedback.iter().find(|item| item.project_id == "project-a").unwrap();
        assert_eq!((a.decision.as_str(), a.title.as_str(), a.categories.clone()), ("liked", "A", mobs));
        db.set_scout_recommendation_decision(&first.id, "project-a", "clear", "", &[]).unwrap();
        let remaining = db.list_scout_recommendation_decisions(&first.id).unwrap();
        assert_eq!(remaining.iter().map(|item| (item.project_id.as_str(), item.decision.as_str())).collect::<Vec<_>>(), vec![("project-b", "seen")]);
        assert!(db.set_scout_recommendation_decision(&first.id, "project-c", "rejected", "", &[]).is_err());
    }

    #[test]
    fn old_hidden_recommendations_become_seen_once() {
        let dir = std::env::temp_dir().join(format!("modly-db-test-{}", Uuid::new_v4()));
        let db = Database::new(dir.clone()).unwrap();
        let target = db.upsert_scout_target("pack".into(), "pack/mods".into(), None).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute("DELETE FROM settings WHERE key = 'scout_feedback_v1'", []).unwrap();
            conn.execute("INSERT INTO scout_recommendation_decisions VALUES (?1, 'old', 'rejected', 'then')", params![target.id]).unwrap();
        }
        drop(db);
        let db = Database::new(dir.clone()).unwrap();
        let feedback = db.list_scout_recommendation_decisions(&target.id).unwrap();
        assert_eq!(feedback.iter().map(|item| item.decision.as_str()).collect::<Vec<_>>(), vec!["seen"]);
        db.set_scout_recommendation_decision(&target.id, "old", "clear", "", &[]).unwrap();
        drop(db);
        let db = Database::new(dir).unwrap();
        assert!(db.list_scout_recommendation_decisions(&target.id).unwrap().is_empty());
    }

    #[test]
    fn edited_scout_profile_survives_database_round_trip() {
        let db = test_db();
        let target = db.upsert_scout_target("pack".into(), "pack/mods".into(), None).unwrap();
        let profile = ScoutPackProfile {
            target_id: target.id.clone(),
            description: "A hand tuned exploration pack".into(),
            genres: vec!["Exploration".into()],
            goals: vec!["Find more structures".into()],
            source_count: 2,
            edited: true,
            updated_at: chrono::Utc::now().to_rfc3339(),
        };
        db.save_scout_pack_profile(&profile).unwrap();
        let saved = db.get_scout_pack_profile(&target.id).unwrap().unwrap();
        assert_eq!(saved.description, profile.description);
        assert_eq!(saved.genres, profile.genres);
        assert_eq!(saved.goals, profile.goals);
        assert!(saved.edited);
    }
}
