export type LoaderType =
  | "vanilla"
  | "fabric"
  | "forge"
  | "neoforge"
  | "quilt"
  | "unknown";

export interface Instance {
  id: string;
  name: string;
  gameDir: string;
  loader: LoaderType;
  mcVersion: string | null;
  icon: string | null;
  resourcePacksPath: string | null;
  shaderPacksPath: string | null;
  dataPacksPath: string | null;
  configPath: string | null;
  createdAt: string;
  updatedAt: string;
  modCount: number;
  enabledModCount: number;
}

export interface UnusedConfigCandidate {
  name: string;
  path: string;
  modId: string;
  isDir: boolean;
  fileCount: number;
}

export interface ConfigScanResult {
  tree: ConfigTreeNode[];
  unused: UnusedConfigCandidate[];
  needsModScan: boolean;
}

export interface ConfigRemovalResult {
  removed: string[];
  errors: string[];
}

export interface InstanceCategory {
  id: string;
  instanceId: string;
  name: string;
  color: string | null;
}

export interface ModFile {
  id: string;
  instanceId: string;
  fileName: string;
  filePath: string;
  installedAt: string;
  enabled: boolean;
  toBeDeleted: boolean;
  hashSha256: string | null;
  sourceUrl: string | null;
  metadata: ModMetadata | null;
  categories: InstanceCategory[];
  relatedMods: UpdateModRelationshipInput[];
}

export type ModSuggestion = ModFile;

export interface ExportModListInput {
  instanceName: string;
  appliedSearch: string;
  statusFilter: string;
  loaderFilter: string;
  sideFilter: string;
  categoryFilter: string | null;
  totalCount: number;
  mods: ModFile[];
  outputPath: string;
}

export type ExportModAudience = "any" | "player" | "server";
export type ExportModState = "enabled" | "disabled" | "both";

export interface ExportModFilters {
  modAudience: ExportModAudience;
  modCategoryId: string | null;
  modState: ExportModState;
}

export type ModLoaderKind =
  | "fabric"
  | "forge"
  | "neoforge"
  | "quilt"
  | "unknown";

export type ModSide = "unknown" | "client" | "server" | "both";

export interface ModMetadata {
  name: string;
  version: string;
  authors: string[];
  modrinthUrl: string | null;
  dependencies: ModDependency[];
  loader: ModLoaderKind;
  side: ModSide;
  modId: string | null;
  providedModIds?: string[];
  installedModrinthVersionId?: string | null;
  customized?: boolean;
  nameIsFallback?: boolean;
}

export interface CreateCategoryInput {
  instanceId: string;
  name: string;
  color?: string;
}

export type DeleteCategoryMode = "clear" | "recategorize";

export interface DeleteCategoryInput {
  categoryId: string;
  mode: DeleteCategoryMode;
  replacementCategoryId?: string | null;
}

export interface UpdateModMetadataInput {
  modId: string;
  name: string;
  version: string;
  authors: string[];
  modrinthUrl: string | null;
  sourceUrl?: string | null;
  loader: ModLoaderKind;
  side: ModSide;
  modIdField: string | null;
  installedModrinthVersionId?: string | null;
  categoryIds: string[];
  relatedMods: UpdateModRelationshipInput[];
}

export interface BulkUpdateModMetadataInput {
  instanceId: string;
  modIds: string[];
  categoryIds: string[];
  loader: ModLoaderKind;
  side: ModSide;
}

export interface UpsertModSuggestionInput {
  id?: string | null;
  instanceId: string;
  fileName: string;
  filePath?: string;
  enabled: boolean;
  hashSha256?: string | null;
  sourceUrl?: string | null;
  name: string;
  version: string;
  authors: string[];
  loader: ModLoaderKind;
  side: ModSide;
  modIdField?: string | null;
  categoryIds: string[];
}

export type ParseStatus = "parsed" | "missingManifest" | "parseFailed";
export type RelationshipResolution =
  | "installed"
  | "missing"
  | "ambiguous"
  | "external"
  | "embedded";

export interface ProviderEnrichment {
  provider: string;
  name: string;
  version: string;
  projectUrl: string | null;
  versionId: string | null;
}

export interface UserAnnotation {
  metadata: ModMetadata | null;
  categories: InstanceCategory[];
  relationships: UpdateModRelationshipInput[];
}

export interface ObservedMod {
  fileName: string;
  filePath: string;
  enabled: boolean;
  hashSha256: string | null;
  manifestPath: string | null;
  parseStatus: ParseStatus;
  parseError: string | null;
  observed: ModMetadata | null;
  minecraftConstraints: string[];
  providerEnrichment: ProviderEnrichment | null;
  userAnnotation: UserAnnotation | null;
}

export interface DeclaredRelationship {
  sourceFilePath: string;
  targetModId: string;
  targetFilePath: string | null;
  kind: string;
  versionRange: string | null;
  side: ModSide | null;
  manifestPath: string;
  resolution: RelationshipResolution;
}

export interface PackArchiveIssue {
  filePath: string;
  message: string;
  kind?: "unreadableArchive" | "missingRecordedJar";
}

export interface PackTruth {
  instanceId: string;
  mods: ObservedMod[];
  relationships: DeclaredRelationship[];
}

export type ChangeKind = "add" | "update" | "remove" | "replace";

export interface ChangeRequest {
  kind: ChangeKind;
  instanceId: string;
  targetModId?: string | null;
  sourcePath?: string | null;
  downloadUrl?: string | null;
  fileName?: string | null;
  expectedSha256?: string | null;
  versionId?: string | null;
  suggestionId?: string | null;
}

export interface ChangePlan {
  id: string;
  kind: ChangeKind;
  instanceId: string;
  oldFilePath: string | null;
  newFilePath: string | null;
  sourceSha256: string | null;
  candidate: ModMetadata | null;
  truth: PackTruth;
  directDependents: string[];
  transitiveDependents: string[][];
  backupPath: string | null;
}

export interface ChangeApplyResult {
  instanceId: string;
  kind: ChangeKind;
  verified: boolean;
  backupId: string | null;
  modFile: ModFile | null;
}

export interface ChangeBackup {
  id: string;
  instanceId: string;
  kind: ChangeKind;
  createdAt: string;
  status: string;
  oldFilePath: string | null;
  newFilePath: string | null;
  oldMod: ModFile | null;
  newMod: ModFile | null;
}

export interface RequirementVersionOption {
  versionId: string;
  versionNumber: string;
  versionType: string;
  downloadUrl: string;
  fileName: string;
  expectedSha256: string | null;
  releaseDate: string;
}

export interface RequirementVersions {
  projectId: string;
  title: string;
  versions: RequirementVersionOption[];
}

export interface ChangeRestoreResult {
  instanceId: string;
  backupId: string;
  verified: boolean;
  warnings: string[];
}

export interface ModTruthRelationships {
  filePath: string;
  outgoing: DeclaredRelationship[];
  incoming: DeclaredRelationship[];
  requiredDependencyPaths: string[][];
  requiredDependentPaths: string[][];
}

export interface ModDependency {
  modId: string;
  versionRange: string | null;
  kind: string;
  side?: ModSide | null;
}

export type ModRelationshipType = "related" | "dependency" | "addon_for";

export interface UpdateModRelationshipInput {
  targetModId: string;
  relationshipType: ModRelationshipType;
}

export interface ModRelationshipEdge {
  id: string;
  instanceId: string;
  sourceModId: string;
  sourceModName: string;
  targetModId: string;
  targetModName: string;
  relationshipType: ModRelationshipType;
  createdAt: string;
}

export interface ModRelationshipsForMod {
  modId: string;
  outgoing: ModRelationshipEdge[];
  incoming: ModRelationshipEdge[];
}

export interface ModRelationshipGraphNode {
  id: string;
  instanceId: string;
  label: string;
  fileName: string;
  sourceUrl: string | null;
}

export interface ModRelationshipGraph {
  instanceId: string;
  nodes: ModRelationshipGraphNode[];
  edges: ModRelationshipEdge[];
}

export interface MinecraftScanResult {
  minecraftDir: string | null;
  detectedPaths: DetectedPath[];
  loaders: DetectedLoader[];
  content: ScanContentSummary;
}

export interface DetectedPath {
  path: string;
  kind: string;
  fileCount: number;
}

export interface DetectedLoader {
  loader: LoaderType;
  version: string | null;
  path: string;
}

export interface ScanContentSummary {
  modCount: number;
  resourcePackCount: number;
  shaderPackCount: number;
  datapackCount: number;
  saveCount: number;
}

export interface AppSettings {
  minecraftDir: string | null;
  instancesDir: string | null;
  exportModpackDir: string | null;
  exportModlistDir: string | null;
  autoScanOnInstanceAdd: boolean;
  autoScanAfterModAdd: boolean;
  autoAuditAfterScan: boolean;
  auditStaleDays: number;
  includeDisabledModsInExports: boolean;
  includeAuditInExports: boolean;
  theme: string;
  lastInstanceId: string | null;
  modrinthEnabled: boolean;
  curseforgeEnabled: boolean;
  launchWindowMode: "maximized" | "fullscreen" | "windowed";
  aiPackProfiles: boolean;
  aiAutoCategorize: boolean;
}

export interface LogEntry {
  id: number;
  level: string;
  message: string;
  context: string | null;
  createdAt: string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export type PackType = "resourcePack" | "shaderPack" | "datapack";

export interface PackItemMetadata {
  displayName: string;
  author: string;
  websiteUrl: string | null;
  notes: string;
  customized?: boolean;
}

export interface PackItem {
  id: string;
  instanceId: string;
  packType: PackType;
  fileName: string;
  filePath: string;
  installedAt: string;
  isDir: boolean;
  enabled: boolean;
  metadata: PackItemMetadata | null;
}

export interface UpdatePackItemMetadataInput {
  itemId: string;
  displayName: string;
  author: string;
  websiteUrl: string | null;
  notes: string;
}

export type UpdateItemType = "mod";
export type UpdateStatus = "updateAvailable" | "upToDate" | "unknown" | "error";
export type UpdateMatchConfidence = "exact" | "candidate" | "unknown";

export interface UpdateFile {
  fileName: string;
  url: string;
  sha256: string | null;
}

export interface UpdateCandidate {
  projectId: string;
  slug: string;
  title: string;
  projectUrl: string;
  source: string;
}

export interface UpdateRow {
  itemId: string;
  itemType: UpdateItemType;
  fileName: string;
  filePath: string;
  currentVersion: string | null;
  latestVersion: string | null;
  latestVersionId: string | null;
  source: string;
  projectId: string | null;
  projectUrl: string | null;
  releaseDate: string | null;
  status: UpdateStatus;
  matchConfidence: UpdateMatchConfidence;
  confirmed: boolean;
  candidates: UpdateCandidate[];
  latestFile: UpdateFile | null;
  changelog: string | null;
  message: string | null;
}

export interface SavedUpdateCheck {
  instanceId: string;
  checkedAt: string;
  rows: UpdateRow[];
}

export interface UpdateTarget {
  itemId: string;
  itemType: UpdateItemType;
  fileName: string;
}

export interface CheckUpdateTargetInput {
  instanceId: string;
  itemId: string;
}

export interface ConfirmUpdateMatchInput {
  itemId: string;
  projectId: string;
  projectUrl: string;
}

export interface SuggestionVersionOption {
  versionId: string;
  versionNumber: string;
  downloadUrl: string;
  fileName: string;
  expectedSha256: string | null;
  releaseDate: string;
}

export interface ModrinthProjectSummary {
  projectId: string;
  title: string;
  description: string;
  body: string | null;
  iconUrl: string | null;
  downloads: number | null;
  followers: number | null;
  categories: string[];
  gameVersions: string[];
  loaders: string[];
}

export interface ModrinthProjectDetails {
  project: ModrinthProjectSummary;
  authors: string[];
}

export type ScoutModClassification = "gameplay" | "library" | "unknown";

export interface ScoutTarget {
  id: string;
  name: string;
  modsPath: string;
  instanceId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScoutParseFailure {
  fileName: string;
  message: string;
}

export interface ScoutInstalledMod {
  fileName: string;
  filePath: string;
  metadata: ModMetadata;
  classification: ScoutModClassification;
  hashSha512: string;
  hashSha256?: string | null;
  providerMetadata: ScoutProviderMetadata | null;
}

export interface ScoutProviderMetadata {
  provider: string;
  projectId: string;
  slug: string;
  title: string;
  categories: string[];
  projectUrl: string;
  description: string;
}

export interface ScoutPackProfile {
  targetId: string;
  description: string;
  genres: string[];
  goals: string[];
  sourceCount: number;
  edited: boolean;
  updatedAt: string;
}

export interface ScoutAnalysis {
  id: string;
  targetId: string;
  minecraftVersion: string | null;
  loader: ModLoaderKind;
  scannedAt: string;
  totalJars: number;
  parsedMods: number;
  failedMods: number;
  mods: ScoutInstalledMod[];
  failures: ScoutParseFailure[];
  providerCacheHits: number;
  providerFetches: number;
  providerWarning: string | null;
  profileWarning: string | null;
}

export interface CandidateMod {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  categories: string[];
  supportedVersions: string[];
  downloads: number;
  iconUrl: string | null;
  dateModified: string;
  projectUrl: string;
}

export interface CandidateSearchResult {
  query: string;
  searchQueries: string[];
  searchWarning: string | null;
  minecraftVersion: string;
  loader: ModLoaderKind;
  fetchedAt: string;
  fromCache: boolean;
  recommendations: Recommendation[];
}

export interface Recommendation {
  candidate: CandidateMod;
  fit: { label: string; reason: string; matchingCategories: string[]; matchingGoalTerms: string[]; likedCategory?: string | null };
  availability: "matched" | "none" | "unknown";
  versionEvidence: CandidateVersionEvidence | null;
  evidenceWarning: string | null;
}

export interface CrashAnalysis {
  fingerprint: string;
  instanceId: string;
  sourcePath: string;
  analyzedAt: string;
  exceptionType: string | null;
  exceptionMessage: string | null;
  stackFrames: string[];
  stackNamespaces: string[];
  unmappedFrames: string[];
  mentionedModIds: string[];
  minecraftVersion: string | null;
  loader: string | null;
  loaderVersion: string | null;
  environment: { label: string; value: string }[];
  candidates: { filePath: string; name: string; evidence: CrashEvidence[] }[];
  recentChanges: string[];
}

/** Direct kinds come from the crash report itself; the rest are context only. */
export type CrashEvidenceKind = "explicitModId" | "modFileEntry" | "stackTrace" | "declaredDependency" | "recentChange" | "other";
export interface CrashEvidence {
  kind: CrashEvidenceKind;
  detail: string;
}

export interface CommunitySearchResult {
  fingerprint: string;
  fetchedAt: string;
  fromCache: boolean;
  sources: {
    instanceId: string;
    filePath: string;
    projectId: string | null;
    issueUrl: string | null;
    sourceUrl: string | null;
    repository: string | null;
    provider: string;
    checkedAt: string;
    status: string;
  }[];
  reports: {
    candidateFilePath: string;
    number: number;
    title: string;
    url: string;
    state: string;
    updatedAt: string;
    authority: "maintainerLabeled" | "duplicate" | "similar" | "unverified";
    duplicateOf: string | null;
    similarities: string[];
    differences: string[];
  }[];
  warnings: string[];
}

export interface CandidateVersionEvidence {
  versionId: string;
  versionNumber: string;
  publishedAt: string;
  gameVersions: string[];
  loaders: string[];
  dependencies: CandidateDependency[];
}

export interface CandidateDependency {
  projectId: string | null;
  versionId: string | null;
  fileName: string | null;
  dependencyType: string;
}

/** "seen" means shown earlier and skipped: it only moves the mod down. */
export type ScoutFeedback = "liked" | "installed" | "disliked" | "seen";

export interface ScoutRecommendationDecision {
  targetId: string;
  projectId: string;
  decision: ScoutFeedback;
  title: string;
  categories: string[];
  updatedAt: string;
}

export interface ConfigTreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: ConfigTreeNode[];
}

export interface CreateInstanceInput {
  name: string;
  gameDir: string;
  loader: LoaderType;
  mcVersion?: string | null;
}

export interface UpdateInstanceInput {
  id: string;
  name?: string | null;
  gameDir?: string | null;
  loader?: LoaderType | null;
  mcVersion?: string | null;
  resourcePacksPath?: string | null;
  shaderPacksPath?: string | null;
  dataPacksPath?: string | null;
  configPath?: string | null;
}

export interface ExportInstanceZipInput {
  instanceId: string;
  outputPath: string;
  includeMods: boolean;
  includeConfigs: boolean;
  includeResourcePacks: boolean;
  includeShaderPacks: boolean;
  includeDatapacks: boolean;
  includeManifest: boolean;
  modAudience: ExportModAudience;
  modCategoryId: string | null;
  modState: ExportModState;
}

export interface ExportModsZipInput extends ExportModFilters {
  instanceId: string;
  outputPath: string;
}
