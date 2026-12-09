//! Auto-categorize. In order: the player's own choices for the same mod in other instances,
//! then Gemini picking from this instance's categories, then Gemini proposing new categories
//! from a fixed set of names. Runs as the last step of Scan mods and saves straight away; each mod
//! goes to Gemini once.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::scout::{backend_api_key, gemini_generate};
use crate::models::category::{CreateCategoryInput, InstanceCategory};
use crate::models::mod_metadata::ModFile;
use crate::state::with_state;

const BATCH_SIZE: usize = 40;
const EXISTING_PROMPT: &str = "You sort Minecraft mods into the player's own categories. For each numbered mod, \
pick exactly one category from the list, using the category name exactly as written. If no category \
clearly fits, answer with an empty string. Do not invent categories.\n\n";
const NEW_PROMPT: &str = "These Minecraft mods fit none of the player's categories. For each numbered mod, pick \
the one category from the list that clearly describes it, using the name exactly as written. If none \
clearly fits, answer with an empty string. Do not invent categories.\n\n";

/// Names that mean the same category. A new category is never proposed when the instance already
/// has one in the same group, and choices from other instances match across a group.
const GROUPS: &[(&str, &[&str])] = &[
    ("Performance", &["performance", "optimization", "optimisation", "fps"]),
    ("Libraries", &["library", "libraries", "dependency", "dependencies", "api", "apis", "lib", "libs", "core"]),
    ("QoL", &["qol", "quality of life", "utility", "utilities", "tweak", "tweaks"]),
    ("World Generation", &["world generation", "worldgen", "world gen", "terrain", "biome", "biomes"]),
    ("Structures", &["structure", "structures"]),
    ("Adventure", &["adventure", "exploration", "dungeon", "dungeons"]),
    ("Food & Farming", &["food and farming", "food", "farming", "cooking", "agriculture"]),
    ("Building", &["building", "decoration", "decorations", "decor", "furniture"]),
    ("Visuals", &["visual", "visuals", "graphics", "cosmetic", "cosmetics", "animation", "animations"]),
    ("Magic", &["magic"]),
    ("Technology", &["technology", "tech", "automation"]),
    ("Storage", &["storage", "inventory"]),
    ("Mobs", &["mob", "mobs", "creature", "creatures", "animal", "animals"]),
    ("Equipment", &["equipment", "weapon", "weapons", "armor", "armour", "tools", "gear"]),
    ("Combat", &["combat", "pvp"]),
    ("Transportation", &["transportation", "transport", "vehicles"]),
    ("Audio", &["audio", "sound", "sounds", "music"]),
    ("Multiplayer", &["multiplayer", "social", "chat"]),
];

fn normalize(name: &str) -> String {
    name.to_lowercase().replace('&', " and ")
        .chars().map(|character| if character.is_alphanumeric() { character } else { ' ' }).collect::<String>()
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The same key for names that mean the same category.
fn category_key(name: &str) -> String {
    let name = normalize(name);
    GROUPS.iter().position(|(_, aliases)| aliases.contains(&name.as_str()))
        .map(|index| format!("group:{index}"))
        .unwrap_or_else(|| format!("name:{name}"))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CategorySuggestion {
    pub mod_id: String,
    pub mod_name: String,
    pub category_id: String,
    /// The other instance this choice comes from; none when Gemini chose it.
    pub source: Option<String>,
}

/// A mod for a category the instance does not have yet. The client keeps a new category only when
/// it gets at least two mods, and at most five new categories per run.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewCategoryProposal {
    pub mod_id: String,
    pub mod_name: String,
    pub name: String,
    pub key: String,
    pub source: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySuggestions {
    pub existing: Vec<CategorySuggestion>,
    pub proposals: Vec<NewCategoryProposal>,
}

#[derive(Debug, Deserialize)]
struct Answer {
    index: usize,
    category: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryAssignment {
    pub mod_id: String,
    pub category_id: Option<String>,
    pub new_category: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCategoryInput {
    pub name: String,
    pub color: String,
}

struct ModEvidence {
    mod_id: String,
    name: String,
    line: String,
}

fn display_name(item: &ModFile) -> String {
    item.metadata.as_ref().map(|metadata| metadata.name.clone()).unwrap_or_else(|| item.file_name.clone())
}

fn mod_key(item: &ModFile) -> Option<String> {
    item.metadata.as_ref()?.mod_id.as_ref().map(|id| id.trim().to_lowercase()).filter(|id| !id.is_empty())
}

/// What the player chose for one mod in other instances: (instance name, category name) pairs.
/// The most common category wins; a tie is left for Gemini.
fn history_choice(choices: &[(String, String)]) -> Option<(String, String)> {
    let mut counts = HashMap::<String, (usize, &(String, String))>::new();
    for choice in choices {
        counts.entry(category_key(&choice.1)).or_insert((0, choice)).0 += 1;
    }
    let best = counts.values().map(|(count, _)| *count).max()?;
    let mut winners = counts.values().filter(|(count, _)| *count == best);
    let (_, winner) = winners.next()?;
    winners.next().is_none().then(|| (*winner).clone())
}

/// Names Gemini may propose: the player's own names from other instances first, then the standard
/// names, leaving out any group the instance already has and any group already offered.
fn allowed_new_names(existing: &[InstanceCategory], own_names: &[String]) -> Vec<String> {
    let mut taken = existing.iter().map(|category| category_key(&category.name)).collect::<HashSet<_>>();
    let mut names = Vec::new();
    for name in own_names.iter().map(String::as_str).chain(GROUPS.iter().map(|(name, _)| *name)) {
        if taken.insert(category_key(name)) {
            names.push(name.trim().to_string());
        }
    }
    names
}

/// Keeps answers that name a listed category (case and spacing ignored) for a mod in the batch.
fn match_answers(answers: Vec<Answer>, batch: &[ModEvidence], categories: &[InstanceCategory]) -> Vec<CategorySuggestion> {
    let by_name = categories.iter().map(|category| (normalize(&category.name), category.id.clone())).collect::<HashMap<_, _>>();
    let mut seen = HashSet::new();
    answers.into_iter().filter_map(|answer| {
        let item = batch.get(answer.index.checked_sub(1)?)?;
        let category_id = by_name.get(&normalize(&answer.category))?.clone();
        seen.insert(answer.index).then(|| CategorySuggestion { mod_id: item.mod_id.clone(), mod_name: item.name.clone(), category_id, source: None })
    }).collect()
}

/// Keeps answers that name one of the allowed new names for a mod in the batch.
fn match_new_answers(answers: Vec<Answer>, batch: &[ModEvidence], allowed: &[String]) -> Vec<NewCategoryProposal> {
    let by_name = allowed.iter().map(|name| (normalize(name), name.clone())).collect::<HashMap<_, _>>();
    let mut seen = HashSet::new();
    answers.into_iter().filter_map(|answer| {
        let item = batch.get(answer.index.checked_sub(1)?)?;
        let name = by_name.get(&normalize(&answer.category))?.clone();
        seen.insert(answer.index).then(|| NewCategoryProposal { mod_id: item.mod_id.clone(), mod_name: item.name.clone(), key: category_key(&name), name, source: None })
    }).collect()
}

fn build_prompt(intro: &str, batch: &[ModEvidence], names: &[String]) -> String {
    let mut prompt = String::from(intro);
    prompt.push_str("Categories:\n");
    for name in names { prompt.push_str(&format!("- {name}\n")); }
    prompt.push_str("\nMods:\n");
    for (index, item) in batch.iter().enumerate() { prompt.push_str(&format!("{}. {}\n", index + 1, item.line)); }
    prompt
}

async fn ask_gemini(instance_id: &str, key: &str, prompt: String) -> Result<Vec<Answer>, String> {
    let request = serde_json::json!({
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {"index": {"type": "INTEGER"}, "category": {"type": "STRING"}},
                    "required": ["index", "category"]
                }
            }
        }
    });
    let response = gemini_generate(key, &request, |retry, reason| {
        log_for_instance(instance_id, "warn", &format!("Categorizing: Gemini request retry {retry} of 3 ({reason})"));
    }).await?;
    let text = response.pointer("/candidates/0/content/parts/0/text").and_then(|value| value.as_str())
        .ok_or_else(|| "Gemini didn't return any categories. Try again later.".to_string())?;
    parse_answers(text)
}

/// A malformed reply fails only this batch, so its mods aren't marked as tried and the next scan asks again.
fn parse_answers(text: &str) -> Result<Vec<Answer>, String> {
    serde_json::from_str(text).map_err(|error| format!("Gemini returned categories that couldn't be read: {error}"))
}

/// Writes to the Logs page, tagged with the instance's name. Logging never fails the caller.
fn log_for_instance(instance_id: &str, level: &str, message: &str) {
    let _ = with_state(|state| {
        let name = state.db.get_instance(instance_id).ok().flatten().map(|instance| instance.name);
        state.db.append_log(level, message, name.as_deref()).map_err(|error| error.to_string())
    });
}

struct Context {
    mods: Vec<ModFile>,
    categories: Vec<InstanceCategory>,
    /// Category names the player uses in other instances, most used first.
    own_names: Vec<String>,
    provider: HashMap<String, crate::models::scout::ScoutProviderMetadata>,
}

fn load_context(instance_id: &str) -> Result<Context, String> {
    with_state(|state| {
        let error = |error: anyhow::Error| error.to_string();
        let mods = state.db.list_mods(instance_id).map_err(error)?;
        let categories = state.db.list_categories(instance_id).map_err(error)?;
        let mut usage = HashMap::<String, usize>::new();
        for instance in state.db.list_instances().map_err(error)?.into_iter().filter(|instance| instance.id != instance_id) {
            for item in state.db.list_mods(&instance.id).map_err(error)? {
                for category in item.categories { *usage.entry(category.name).or_default() += 1; }
            }
        }
        let mut own_names = usage.into_iter().collect::<Vec<_>>();
        own_names.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
        let target = state.db.list_scout_targets().map_err(error)?
            .into_iter().find(|target| target.instance_id.as_deref() == Some(instance_id));
        let analysis = match target { Some(target) => state.db.get_latest_scout_analysis(&target.id).map_err(error)?, None => None };
        // Modrinth labels and descriptions from the last Discover scan, when there is one.
        let provider = analysis.map(|analysis| analysis.mods.into_iter()
            .filter_map(|item| item.provider_metadata.map(|metadata| (item.file_path.to_lowercase(), metadata)))
            .collect()).unwrap_or_default();
        Ok(Context { mods, categories, own_names: own_names.into_iter().map(|(name, _)| name).collect(), provider })
    })
}

fn evidence(context: &Context, mod_ids: &[String]) -> Vec<ModEvidence> {
    let wanted = mod_ids.iter().collect::<HashSet<_>>();
    context.mods.iter().filter(|item| item.categories.is_empty() && !item.to_be_deleted && wanted.contains(&item.id)).map(|item| {
        let name = display_name(item);
        let mut line = name.clone();
        if let Some(mod_id) = item.metadata.as_ref().and_then(|metadata| metadata.mod_id.as_ref()) { line.push_str(&format!(" (id: {mod_id})")); }
        if let Some(metadata) = context.provider.get(&item.file_path.to_lowercase()) {
            if !metadata.categories.is_empty() { line.push_str(&format!(" | labels: {}", metadata.categories.join(", "))); }
            if !metadata.description.is_empty() { line.push_str(&format!(" | {}", metadata.description.chars().take(200).collect::<String>())); }
        }
        ModEvidence { mod_id: item.id.clone(), name, line }
    }).collect()
}

fn ensure_enabled() -> Result<String, String> {
    let settings = with_state(|state| state.db.get_settings().map_err(|error| error.to_string()))?;
    if !settings.ai_auto_categorize {
        return Err("Auto-categorize mods is turned off in Settings › AI.".to_string());
    }
    backend_api_key("GEMINI_API_KEY").ok_or_else(|| "Add a Gemini API key in Settings › AI.".to_string())
}

/// Step 1: the player's own choices for the same mod (same mod ID) in other instances. No Gemini.
#[tauri::command]
pub async fn suggest_categories_from_history(instance_id: String) -> Result<HistorySuggestions, String> {
    let (mods, categories, history) = with_state(|state| {
        let error = |error: anyhow::Error| error.to_string();
        let mods = state.db.list_mods(&instance_id).map_err(error)?;
        let categories = state.db.list_categories(&instance_id).map_err(error)?;
        let mut history = HashMap::<String, Vec<(String, String)>>::new();
        for instance in state.db.list_instances().map_err(error)?.into_iter().filter(|instance| instance.id != instance_id) {
            for item in state.db.list_mods(&instance.id).map_err(error)? {
                let Some(key) = mod_key(&item) else { continue };
                for category in item.categories { history.entry(key.clone()).or_default().push((instance.name.clone(), category.name)); }
            }
        }
        Ok((mods, categories, history))
    })?;
    let by_key = categories.iter().map(|category| (category_key(&category.name), category)).collect::<HashMap<_, _>>();
    let mut result = HistorySuggestions { existing: Vec::new(), proposals: Vec::new() };
    for item in mods.iter().filter(|item| item.categories.is_empty() && !item.to_be_deleted) {
        let Some((source, name)) = mod_key(item).and_then(|key| history.get(&key)).and_then(|choices| history_choice(choices)) else { continue };
        let key = category_key(&name);
        match by_key.get(&key) {
            Some(category) => result.existing.push(CategorySuggestion { mod_id: item.id.clone(), mod_name: display_name(item), category_id: category.id.clone(), source: Some(source) }),
            None => result.proposals.push(NewCategoryProposal { mod_id: item.id.clone(), mod_name: display_name(item), name: name.trim().to_string(), key, source: Some(source) }),
        }
    }
    Ok(result)
}

/// Step 2: Gemini picks one of this instance's categories for each given mod.
#[tauri::command]
pub async fn suggest_mod_categories(instance_id: String, mod_ids: Vec<String>) -> Result<Vec<CategorySuggestion>, String> {
    let key = ensure_enabled()?;
    let context = load_context(&instance_id)?;
    if context.categories.is_empty() { return Ok(Vec::new()); }
    let names = context.categories.iter().map(|category| category.name.clone()).collect::<Vec<_>>();
    let mut suggestions = Vec::new();
    for batch in evidence(&context, &mod_ids).chunks(BATCH_SIZE) {
        let answers = ask_gemini(&instance_id, &key, build_prompt(EXISTING_PROMPT, batch, &names)).await?;
        suggestions.extend(match_answers(answers, batch, &context.categories));
    }
    Ok(suggestions)
}

/// Step 3: Gemini proposes a new category, from a fixed set of names, for mods that fit none.
#[tauri::command]
pub async fn propose_new_categories(instance_id: String, mod_ids: Vec<String>) -> Result<Vec<NewCategoryProposal>, String> {
    let key = ensure_enabled()?;
    let context = load_context(&instance_id)?;
    let allowed = allowed_new_names(&context.categories, &context.own_names);
    let mut proposals = Vec::new();
    for batch in evidence(&context, &mod_ids).chunks(BATCH_SIZE) {
        let answers = ask_gemini(&instance_id, &key, build_prompt(NEW_PROMPT, batch, &allowed)).await?;
        proposals.extend(match_new_answers(answers, batch, &allowed));
        // This is each mod's last Gemini step: whatever the answer, later scans don't ask again.
        let ids = batch.iter().map(|item| item.mod_id.clone()).collect::<Vec<_>>();
        with_state(|state| state.db.mark_categorize_attempted(&ids).map_err(|error| error.to_string()))?;
    }
    Ok(proposals)
}

/// Mods already sent to Gemini in an earlier run.
#[tauri::command]
pub async fn list_categorize_attempted(instance_id: String) -> Result<Vec<String>, String> {
    with_state(|state| state.db.list_categorize_attempted(&instance_id).map_err(|error| error.to_string()))
}

/// Saves approved suggestions. New categories are created once (or reused when one with the same
/// name now exists), and mods that got a category in the meantime are skipped.
#[tauri::command]
pub async fn apply_mod_categories(instance_id: String, assignments: Vec<CategoryAssignment>, new_categories: Vec<NewCategoryInput>) -> Result<usize, String> {
    with_state(|state| {
        let error = |error: anyhow::Error| error.to_string();
        let uncategorised = state.db.list_mods(&instance_id).map_err(error)?
            .into_iter().filter(|item| item.categories.is_empty()).map(|item| item.id).collect::<HashSet<_>>();
        let assignments = assignments.into_iter().filter(|item| uncategorised.contains(&item.mod_id)).collect::<Vec<_>>();
        let categories = state.db.list_categories(&instance_id).map_err(error)?;
        let valid = categories.iter().map(|category| category.id.clone()).collect::<HashSet<_>>();
        let mut by_name = categories.iter().map(|category| (normalize(&category.name), category.id.clone())).collect::<HashMap<_, _>>();
        let used = assignments.iter().filter_map(|item| item.new_category.as_deref().map(normalize)).collect::<HashSet<_>>();
        for category in new_categories.iter().filter(|category| used.contains(&normalize(&category.name))) {
            if by_name.contains_key(&normalize(&category.name)) { continue; }
            let created = state.db.create_category(CreateCategoryInput { instance_id: instance_id.clone(), name: category.name.trim().to_string(), color: Some(category.color.clone()) }).map_err(error)?;
            by_name.insert(normalize(&created.name), created.id);
        }
        let mut applied = 0;
        for assignment in assignments {
            let category_id = match (&assignment.category_id, &assignment.new_category) {
                (Some(id), _) if valid.contains(id) => id.clone(),
                (None, Some(name)) => match by_name.get(&normalize(name)) { Some(id) => id.clone(), None => continue },
                _ => continue,
            };
            state.db.set_mod_categories(&assignment.mod_id, std::slice::from_ref(&category_id)).map_err(error)?;
            applied += 1;
        }
        Ok(applied)
    })
}

#[cfg(test)]
mod tests {
    use super::{allowed_new_names, build_prompt, category_key, history_choice, match_answers, match_new_answers, parse_answers, Answer, ModEvidence, EXISTING_PROMPT};
    use crate::models::category::InstanceCategory;

    fn category(id: &str, name: &str) -> InstanceCategory {
        InstanceCategory { id: id.into(), instance_id: "pack".into(), name: name.into(), color: None }
    }

    fn batch() -> Vec<ModEvidence> {
        ["Sodium", "Farmer's Delight", "Mystery"].iter().map(|name| ModEvidence { mod_id: format!("id-{name}"), name: name.to_string(), line: name.to_string() }).collect()
    }

    fn answer(index: usize, category: &str) -> Answer {
        Answer { index, category: category.into() }
    }

    fn choice(instance: &str, name: &str) -> (String, String) {
        (instance.into(), name.into())
    }

    #[test]
    fn keeps_only_listed_categories_for_known_mods() {
        let categories = [category("perf", "Performance"), category("food", "Food & Farming")];
        let suggestions = match_answers(vec![
            answer(1, " performance "), answer(2, "Food & Farming"), answer(3, "Magic"), answer(3, ""),
            answer(9, "Performance"), answer(0, "Performance"), answer(1, "Food & Farming"),
        ], &batch(), &categories);
        assert_eq!(suggestions.iter().map(|item| (item.mod_name.as_str(), item.category_id.as_str())).collect::<Vec<_>>(),
            vec![("Sodium", "perf"), ("Farmer's Delight", "food")]);
    }

    #[test]
    fn prompt_numbers_mods_and_lists_categories() {
        let prompt = build_prompt(EXISTING_PROMPT, &batch(), &["Performance".to_string()]);
        assert!(prompt.contains("- Performance\n"));
        assert!(prompt.contains("1. Sodium\n2. Farmer's Delight\n3. Mystery\n"));
    }

    #[test]
    fn synonyms_share_a_key() {
        assert_eq!(category_key("Dependencies"), category_key("Libraries"));
        assert_eq!(category_key("Optimization"), category_key("performance"));
        assert_eq!(category_key("Food and Farming"), category_key("Food & Farming"));
        assert_ne!(category_key("Structures"), category_key("World Generation"));
        assert_eq!(category_key("Space Travel"), "name:space travel");
    }

    #[test]
    fn real_instance_categories_never_share_a_group() {
        let instances: [&[&str]; 4] = [
            &["Adventure", "Building", "Food & Farming", "Libraries", "Performance", "QoL", "Structures", "Visuals", "World Generation"],
            &["Dependencies", "Performance", "QoL", "Structures", "World Generation"],
            &["Performance"],
            &[],
        ];
        for names in instances {
            let keys = names.iter().map(|name| category_key(name)).collect::<std::collections::HashSet<_>>();
            assert_eq!(keys.len(), names.len(), "{names:?}");
        }
    }

    #[test]
    fn history_uses_the_most_common_choice_and_leaves_ties_to_gemini() {
        assert_eq!(history_choice(&[choice("Kuronan", "QoL"), choice("Gugu", "Utility"), choice("Sam", "Performance")]).map(|item| item.1), Some("QoL".to_string()));
        assert_eq!(history_choice(&[choice("Kuronan", "QoL"), choice("Gugu", "Performance")]), None);
        assert_eq!(history_choice(&[choice("Kuronan", "Dependencies")]), Some(choice("Kuronan", "Dependencies")));
        assert_eq!(history_choice(&[]), None);
    }

    #[test]
    fn new_names_prefer_the_players_spelling_and_skip_groups_already_present() {
        let existing = [category("perf", "Performance")];
        let allowed = allowed_new_names(&existing, &["Dependencies".to_string(), "Optimization".to_string(), "Space".to_string()]);
        assert_eq!(&allowed[..2], ["Dependencies", "Space"]);
        assert!(!allowed.iter().any(|name| name == "Libraries" || name == "Performance" || name == "Optimization"));
        assert!(allowed.contains(&"QoL".to_string()));
    }

    #[test]
    fn new_answers_must_use_an_allowed_name() {
        let allowed = vec!["QoL".to_string(), "Food & Farming".to_string()];
        let proposals = match_new_answers(vec![answer(1, "qol"), answer(2, "Food and Farming"), answer(3, "Performance")], &batch(), &allowed);
        assert_eq!(proposals.iter().map(|item| (item.mod_name.as_str(), item.name.as_str())).collect::<Vec<_>>(),
            vec![("Sodium", "QoL"), ("Farmer's Delight", "Food & Farming")]);
    }

    #[test]
    fn malformed_reply_fails_the_batch_instead_of_counting_as_no_answer() {
        assert_eq!(parse_answers(r#"[{"index": 1, "category": "QoL"}]"#).unwrap().len(), 1);
        assert!(parse_answers("[]").unwrap().is_empty());
        for garbled in ["", "not json", r#"[{"index": 1"#, r#"{"index": 1, "category": "QoL"}"#] {
            assert!(parse_answers(garbled).is_err(), "{garbled:?} should fail");
        }
    }
}
