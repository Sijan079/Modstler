use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashAnalysis {
    pub fingerprint: String,
    pub instance_id: String,
    pub source_path: String,
    pub analyzed_at: String,
    pub exception_type: Option<String>,
    pub exception_message: Option<String>,
    pub stack_frames: Vec<String>,
    pub stack_namespaces: Vec<String>,
    pub unmapped_frames: Vec<String>,
    pub mentioned_mod_ids: Vec<String>,
    pub minecraft_version: Option<String>,
    #[serde(default)]
    pub loader: Option<String>,
    pub loader_version: Option<String>,
    pub environment: Vec<CrashEnvironmentEntry>,
    pub candidates: Vec<CrashCandidate>,
    pub recent_changes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashEnvironmentEntry {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashCandidate {
    pub file_path: String,
    pub name: String,
    pub evidence: Vec<CrashEvidence>,
}

/// Why a mod is a crash candidate. Direct kinds come from the report itself;
/// the others are context and never point at a cause on their own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CrashEvidenceKind {
    ExplicitModId,
    ModFileEntry,
    StackTrace,
    DeclaredDependency,
    RecentChange,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "SavedCrashEvidence")]
pub struct CrashEvidence {
    pub kind: CrashEvidenceKind,
    pub detail: String,
}

impl CrashEvidence {
    pub fn new(kind: CrashEvidenceKind, detail: String) -> Self {
        Self { kind, detail }
    }
}

/// Analyses saved before evidence was typed stored plain strings.
#[derive(Deserialize)]
#[serde(untagged)]
enum SavedCrashEvidence {
    Typed {
        kind: CrashEvidenceKind,
        detail: String,
    },
    Legacy(String),
}

impl From<SavedCrashEvidence> for CrashEvidence {
    fn from(saved: SavedCrashEvidence) -> Self {
        match saved {
            SavedCrashEvidence::Typed { kind, detail } => Self { kind, detail },
            SavedCrashEvidence::Legacy(detail) => {
                let kind = if detail.starts_with("Explicit mod ID") {
                    CrashEvidenceKind::ExplicitModId
                } else if detail.starts_with("Mod File entry") {
                    CrashEvidenceKind::ModFileEntry
                } else if detail.starts_with("Appears in stack trace") {
                    CrashEvidenceKind::StackTrace
                } else if detail.starts_with("Possible relationship") {
                    CrashEvidenceKind::DeclaredDependency
                } else if detail.starts_with("Recent ") {
                    CrashEvidenceKind::RecentChange
                } else {
                    CrashEvidenceKind::Other
                };
                Self { kind, detail }
            }
        }
    }
}
