import { invoke } from "@tauri-apps/api/core";
import type { PackHealthResult, SavedPackHealthCheck } from "./pack-health";
import type { StateMod } from "./pack-history";
import type { CategorySuggestion, NewCategoryProposal } from "./new-categories";
import type {
  ScoutFeedback,
  RequirementVersions,
  AppSettings,
  CreateInstanceInput,
  ExportInstanceZipInput,
  ExportModsZipInput,
  Instance,
  LogEntry,
  CrashAnalysis,
  CommunitySearchResult,
  MinecraftScanResult,
  ModFile,
  PackTruth,
  ChangeRequest,
  ChangePlan,
  ChangeApplyResult,
  ChangeBackup,
  ChangeRestoreResult,
  PackArchiveIssue,
  ModTruthRelationships,
  ModMetadata,
  ModRelationshipGraph,
  ModRelationshipsForMod,
  ModSuggestion,
  UpdateModMetadataInput,
  UpdateModRelationshipInput,
  BulkUpdateModMetadataInput,
  UpsertModSuggestionInput,
  InstanceCategory,
  CreateCategoryInput,
  DeleteCategoryInput,
  ExportModListInput,
  DirectoryEntry,
  PackItem,
  PackType,
  UpdatePackItemMetadataInput,
  UpdateInstanceInput,
  ConfigTreeNode,
  ConfigScanResult,
  ConfigRemovalResult,
  CheckUpdateTargetInput,
  ConfirmUpdateMatchInput,
  SavedUpdateCheck,
  UpdateRow,
  UpdateTarget,
  SuggestionVersionOption,
  ModrinthProjectDetails,
  ModrinthProjectSummary,
  ScoutAnalysis,
  ScoutPackProfile,
  ScoutTarget,
  CandidateSearchResult,
  Recommendation,
  ScoutRecommendationDecision,
} from "./types";

export const api = {
  crash: {
    analyze: (instanceId: string, sourcePath: string) => invoke<CrashAnalysis>("analyze_crash_report", { instanceId, sourcePath }),
    latest: (instanceId: string) => invoke<CrashAnalysis | null>("get_latest_crash_analysis", { instanceId }),
    latestReport: (instanceId: string) => invoke<{ path: string; modifiedAt: string } | null>("find_latest_crash_report", { instanceId }),
    validate: (instanceId: string, fingerprintKey: string) => invoke<boolean>("validate_crash_analysis", { instanceId, fingerprintKey }),
    community: (instanceId: string, fingerprintKey: string) => invoke<CommunitySearchResult>("search_crash_community", { instanceId, fingerprintKey }),
  },
  changes: {
    preview: (request: ChangeRequest) => invoke<ChangePlan>("preview_mod_change", { request }),
    previewBulkRemovals: (requests: ChangeRequest[]) => invoke<{ fingerprint: string; items: Array<{ oldFilePath: string; directDependents: string[]; transitiveDependents: string[][] }> }>("preview_bulk_mod_removals", { requests }),
    apply: (planId: string) => invoke<ChangeApplyResult>("apply_mod_change", { planId }),
    applyBulkRemovals: (batchId: string, requests: ChangeRequest[], reviewedFingerprint: string) => invoke<[number, boolean]>("apply_bulk_mod_removals", { batchId, requests, reviewedFingerprint }),
    cancelBulkRemovals: (batchId: string) => invoke<void>("cancel_bulk_mod_removals", { batchId }),
    pauseBulkRemovals: (batchId: string) => invoke<void>("pause_bulk_mod_removals", { batchId }),
    resumeBulkRemovals: (batchId: string) => invoke<void>("resume_bulk_mod_removals", { batchId }),
    discard: (planId: string) => invoke<void>("discard_mod_change_plan", { planId }),
    prefetch: (url: string, expectedSha256: string | null, batchId: string, modName: string, position: number, attempt: number) =>
      invoke<string>("prefetch_mod_update", { url, expectedSha256, batchId, modName, position, attempt }),
    discardPrefetch: (path: string) => invoke<void>("discard_prefetched_mod_update", { path }),
    backups: (instanceId: string) => invoke<ChangeBackup[]>("list_mod_change_backups", { instanceId }),
    restore: (instanceId: string, backupId: string) => invoke<ChangeRestoreResult>("restore_mod_change", { instanceId, backupId }),
  },
  categorize: {
    fromHistory: (instanceId: string) => invoke<{ existing: CategorySuggestion[]; proposals: NewCategoryProposal[] }>("suggest_categories_from_history", { instanceId }),
    suggest: (instanceId: string, modIds: string[]) => invoke<CategorySuggestion[]>("suggest_mod_categories", { instanceId, modIds }),
    proposeNew: (instanceId: string, modIds: string[]) => invoke<NewCategoryProposal[]>("propose_new_categories", { instanceId, modIds }),
    attempted: (instanceId: string) => invoke<string[]>("list_categorize_attempted", { instanceId }),
    apply: (instanceId: string, assignments: Array<{ modId: string; categoryId?: string; newCategory?: string }>, newCategories: Array<{ name: string; color: string }>) =>
      invoke<number>("apply_mod_categories", { instanceId, assignments, newCategories }),
  },
  ai: {
    keyStatus: () => invoke<{ gemini: "app" | "environment" | "none" }>("get_ai_key_status"),
    saveGeminiKey: (key: string) => invoke<void>("save_gemini_api_key", { key }),
    clearGeminiKey: () => invoke<void>("clear_gemini_api_key"),
  },
  scout: {
    listDecisions: (targetId: string) => invoke<ScoutRecommendationDecision[]>("list_scout_recommendation_decisions", { targetId }),
    setDecision: (targetId: string, projectId: string, decision: ScoutFeedback | "clear", title = "", categories: string[] = []) =>
      invoke<void>("set_scout_recommendation_decision", { targetId, projectId, decision, title, categories }),
    listTargets: () => invoke<ScoutTarget[]>("list_scout_targets"),
    createTarget: (path: string, name?: string | null) =>
      invoke<ScoutTarget>("create_scout_target", { input: { path, name: name ?? null } }),
    createInstanceTarget: (instanceId: string) =>
      invoke<ScoutTarget>("create_scout_instance_target", { instanceId }),
    latestAnalysis: (targetId: string) =>
      invoke<ScoutAnalysis | null>("get_latest_scout_analysis", { targetId }),
    profile: (targetId: string) => invoke<ScoutPackProfile | null>("get_scout_pack_profile", { targetId }),
    saveProfile: (targetId: string, description: string, genres: string[], goals: string[]) => invoke<ScoutPackProfile>("save_scout_pack_profile", { targetId, description, genres, goals }),
    generateProfile: (targetId: string) => invoke<ScoutPackProfile>("generate_scout_pack_profile", { targetId }),
    profileGenerationAvailable: () => invoke<boolean>("scout_profile_generation_available"),
    recommendations: (targetId: string) =>
      invoke<CandidateSearchResult | null>("get_scout_recommendations", { targetId }),
    discoverCandidates: (targetId: string, jobId: string, previousRecommendations: Recommendation[]) =>
      invoke<CandidateSearchResult>("discover_scout_candidates", { targetId, jobId, previousRecommendations: previousRecommendations.map(({ candidate }) => ({ projectId: candidate.projectId, projectUrl: candidate.projectUrl })) }),
    cancelRecommendations: (jobId: string) => invoke<void>("cancel_scout_recommendations", { jobId }),
    pauseRecommendations: (jobId: string) => invoke<void>("pause_scout_recommendations", { jobId }),
    resumeRecommendations: (jobId: string) => invoke<void>("resume_scout_recommendations", { jobId }),
    searchCandidates: (targetId: string, query: string) =>
      invoke<CandidateSearchResult>("search_scout_candidates", { targetId, query }),
  },
  scan: {
    defaultMinecraft: () =>
      invoke<MinecraftScanResult>("scan_default_minecraft"),
    path: (path: string) =>
      invoke<MinecraftScanResult>("scan_minecraft_path", { path }),
    defaultPath: () =>
      invoke<string | null>("get_default_minecraft_path"),
  },
  instances: {
    list: () => invoke<Instance[]>("list_instances"),
    get: (id: string) => invoke<Instance | null>("get_instance", { id }),
    create: (input: CreateInstanceInput) =>
      invoke<Instance>("create_instance", { input }),
    update: (input: UpdateInstanceInput) =>
      invoke<Instance>("update_instance", { input }),
    delete: (id: string, deleteFiles: boolean, jobId: string) =>
      invoke<void>("delete_instance", { id, deleteFiles, jobId }),
    duplicate: (id: string, newName: string, newGameDir: string, jobId: string) =>
      invoke<Instance>("duplicate_instance", { id, newName, newGameDir, jobId }),
    exportZip: (input: ExportInstanceZipInput, jobId: string) =>
      invoke<void>("export_instance_zip", { input, jobId }),
    exportModsZip: (input: ExportModsZipInput, jobId: string) =>
      invoke<void>("export_mods_zip", { input, jobId }),
    importZip: (name: string, archivePath: string, destParent: string) =>
      invoke<Instance>("import_instance_zip", { name, archivePath, destParent }),
    backup: (instanceId: string, outputPath: string) =>
      invoke<void>("backup_instance", { instanceId, outputPath }),
  },
  mods: {
    list: (instanceId: string) =>
      invoke<ModFile[]>("list_mods", { instanceId }),
    listSuggestions: (instanceId: string) =>
      invoke<ModSuggestion[]>("list_mod_suggestions", { instanceId }),
    scan: (instanceId: string, jobId?: string) =>
      invoke<ModFile[]>("scan_instance_mods", { instanceId, jobId }),
    cancelScan: (jobId: string) => invoke<void>("cancel_mod_scan", { jobId }),
    truth: (instanceId: string) =>
      invoke<PackTruth>("get_pack_truth", { instanceId }),
    healthIntegrity: (instanceId: string) =>
      invoke<PackArchiveIssue[]>("get_pack_health_integrity", { instanceId }),
    healthLatest: (instanceId: string) =>
      invoke<SavedPackHealthCheck | null>("get_latest_pack_health_check", { instanceId }),
    healthSave: (instanceId: string, result: PackHealthResult) =>
      invoke<SavedPackHealthCheck>("save_pack_health_check", { instanceId, result }),
    healthyState: (instanceId: string) =>
      invoke<{ instanceId: string; savedAt: string; mods: StateMod[] } | null>("get_healthy_state", { instanceId }),
    saveHealthyState: (instanceId: string, mods: StateMod[]) =>
      invoke<{ instanceId: string; savedAt: string; mods: StateMod[] }>("save_healthy_state", { instanceId, mods }),
    truthRelationships: (instanceId: string, filePath: string) =>
      invoke<ModTruthRelationships>("get_mod_truth_relationships", { instanceId, filePath }),
    parse: (filePath: string) =>
      invoke<ModMetadata>("parse_mod_metadata", { filePath }),
    toggle: (instanceId: string, modId: string, enabled: boolean) =>
      invoke<void>("toggle_mod_enabled", { instanceId, modId, enabled }),
    setDeletionMark: (instanceId: string, modIds: string[], marked: boolean) =>
      invoke<void>("set_mod_deletion_mark", { instanceId, modIds, marked }),
    deleteSuggestion: (id: string) =>
      invoke<void>("delete_mod_suggestion", { id }),
    reconcileSuggestions: (instanceId: string) =>
      invoke<{ suggestionId: string; suggestionName: string; modFileName: string; matchedBy: string }[]>("reconcile_mod_suggestions", { instanceId }),
    exportHtml: (input: ExportModListInput) =>
      invoke<void>("export_mod_list_html", { input }),
    updateMetadata: (input: UpdateModMetadataInput) =>
      invoke<ModFile>("update_mod_metadata", { input }),
    bulkUpdateMetadata: (input: BulkUpdateModMetadataInput) =>
      invoke<ModFile[]>("bulk_update_mod_metadata", { input }),
    relationshipGraph: (instanceId: string) =>
      invoke<ModRelationshipGraph>("list_instance_relationship_graph", { instanceId }),
      rescanRelationships: (instanceId: string, jobId: string) =>
        invoke<{ graph: ModRelationshipGraph; scanned: number; skipped: number }>("rescan_instance_relationships", { instanceId, jobId }),
    relationships: (modId: string) =>
      invoke<ModRelationshipsForMod>("list_mod_relationships", { modId }),
      setRelationships: (modId: string, relatedMods: UpdateModRelationshipInput[]) =>
        invoke<ModFile>("set_mod_relationships", { modId, relatedMods }),
      setRelationshipExcluded: (sourceModId: string, targetModId: string, excluded: boolean) =>
        invoke<void>("set_mod_relationship_excluded", { sourceModId, targetModId, excluded }),
    upsertSuggestion: (input: UpsertModSuggestionInput) =>
      invoke<ModSuggestion>("upsert_mod_suggestion", { input }),
    resetMetadata: (modId: string) =>
      invoke<ModFile>("reset_mod_metadata", { modId }),
  },
  categories: {
    list: (instanceId: string) =>
      invoke<InstanceCategory[]>("list_categories", { instanceId }),
    create: (input: CreateCategoryInput) =>
      invoke<InstanceCategory>("create_category", { input }),
    updateColor: (categoryId: string, color: string) =>
      invoke<void>("update_category_color", { categoryId, color }),
    delete: (input: DeleteCategoryInput) =>
      invoke<void>("delete_category", { input }),
  },
  packs: {
    copy: (instanceId: string, packType: PackType, filePath: string, destinationInstanceId: string) =>
      invoke<void>("copy_pack_item", { instanceId, packType, filePath, destinationInstanceId }),
    delete: (instanceId: string, packType: PackType, filePath: string) =>
      invoke<void>("delete_pack_item", { instanceId, packType, filePath }),
    setEnabled: (instanceId: string, packType: PackType, filePath: string, enabled: boolean) =>
      invoke<void>("set_pack_item_enabled", { instanceId, packType, filePath, enabled }),
    importFiles: (instanceId: string, packType: PackType, sourcePaths: string[]) =>
      invoke<void>("import_pack_files", { instanceId, packType, sourcePaths }),
    list: (instanceId: string, packType: PackType) =>
      invoke<PackItem[]>("list_pack_items", { instanceId, packType }),
    scan: (instanceId: string, packType: PackType) =>
      invoke<PackItem[]>("scan_pack_items", { instanceId, packType }),
    toggle: (itemId: string, enabled: boolean) =>
      invoke<void>("toggle_pack_item_enabled", { itemId, enabled }),
    updateMetadata: (input: UpdatePackItemMetadataInput) =>
      invoke<PackItem>("update_pack_item_metadata", { input }),
  },
  updates: {
    check: (instanceId: string) =>
      invoke<UpdateRow[]>("check_updates", { instanceId }),
    latest: (instanceId: string) =>
      invoke<SavedUpdateCheck | null>("get_latest_update_check", { instanceId }),
    saveCheck: (instanceId: string, rows: UpdateRow[]) =>
      invoke<SavedUpdateCheck>("save_update_check", { instanceId, rows }),
    listTargets: (instanceId: string) =>
      invoke<UpdateTarget[]>("list_update_targets", { instanceId }),
    checkTarget: (input: CheckUpdateTargetInput) =>
      invoke<UpdateRow>("check_update_target", { input }),
    confirmMatch: (input: ConfirmUpdateMatchInput) =>
      invoke<void>("confirm_update_match", { input }),
    requirementVersions: (instanceId: string, modId: string, projectId: string | null, dependentVersionId: string | null) =>
      invoke<RequirementVersions | null>("find_requirement_versions", { instanceId, modId, projectId, dependentVersionId }),
    listSuggestionVersions: (
      suggestionId: string,
      gameVersion?: string | null,
      loader?: string | null
    ) =>
      invoke<SuggestionVersionOption[]>("list_suggestion_modrinth_versions", {
        suggestionId,
        gameVersion: gameVersion ?? null,
        loader: loader ?? null,
      }),
    modrinthProjects: (projectIds: string[]) =>
      invoke<ModrinthProjectSummary[]>("get_modrinth_projects", { projectIds }),
    modrinthProjectDetails: (projectId: string) =>
      invoke<ModrinthProjectDetails>("get_modrinth_project_details", { projectId }),
    log: (instanceId: string, level: string, message: string) =>
      invoke<void>("append_update_log", { instanceId, level, message }),
  },
  configs: {
    scanTree: (configPath: string) =>
      invoke<ConfigTreeNode[]>("scan_config_tree", { configPath }),
    scanTreeJob: (instanceId: string, jobId: string) =>
      invoke<ConfigScanResult>("scan_config_tree_job", { instanceId, jobId }),
    cancelScan: (jobId: string) => invoke<void>("cancel_config_scan", { jobId }),
    removeUnused: (instanceId: string, paths: string[]) =>
      invoke<ConfigRemovalResult>("remove_unused_config_items", { instanceId, paths }),
    readFile: (path: string) =>
      invoke<string>("read_config_file", { path }),
    writeFile: (path: string, content: string) =>
      invoke<void>("write_config_file", { path, content }),
  },
  files: {
    openInExplorer: (path: string) =>
      invoke<void>("open_in_explorer", { path }),
    hash: (path: string) => invoke<string>("hash_file_sha256", { path }),
    copy: (source: string, destination: string) =>
      invoke<void>("copy_file", { source, destination }),
    move: (source: string, destination: string) =>
      invoke<void>("move_file", { source, destination }),
    delete: (path: string) => invoke<void>("delete_file", { path }),
    appDataDir: () => invoke<string>("get_app_data_dir"),
    defaultBrowser: () => invoke<string>("get_default_browser"),
    listDirectory: (path: string) =>
      invoke<DirectoryEntry[]>("list_directory", { path }),
    logs: (limit = 200) => invoke<LogEntry[]>("list_logs", { limit }),
    appendLog: (level: string, message: string, context?: string) =>
      invoke<void>("append_log", { level, message, context }),
  },
  settings: {
    get: () => invoke<AppSettings>("get_settings"),
    save: (settings: AppSettings) =>
      invoke<void>("save_settings", { settings }),
  },
};
