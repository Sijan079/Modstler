use std::collections::{HashMap, HashSet, VecDeque};

use chrono::{DateTime, Utc};

use crate::models::scout::{
    CandidateMod, PackFit, Recommendation, ScoutInstalledMod, ScoutModClassification, ScoutRecommendationDecision,
};

const TERMS_PER_GOAL: usize = 4;
const STALE_AFTER_DAYS: i64 = 730;
const BARELY_USED_DOWNLOADS: u64 = 1000;
/// A like or dislike counts half as much after this many days, so taste can change.
const FEEDBACK_HALF_LIFE_DAYS: f64 = 60.0;
/// Of every ten picks, this many ignore likes and dislikes, so a disliked kind keeps showing up now and then.
const EXPLORE_SLOTS: usize = 2;
const LIST_SIZE: usize = 10;
pub const EXPLORE_LABEL: &str = "Something different";

/// What the player said about earlier recommendations for this pack.
#[derive(Default)]
pub struct Feedback {
    /// Shown before and skipped or liked: moved behind new picks.
    pub seen: HashSet<String>,
    /// Signed, fading weights of liked, installed and disliked mods, with their categories.
    signals: Vec<(f64, Vec<String>)>,
}

impl Feedback {
    pub fn from_decisions(decisions: &[ScoutRecommendationDecision], now: DateTime<Utc>) -> Self {
        let mut feedback = Feedback::default();
        for decision in decisions {
            let strength = match decision.decision.as_str() {
                // A liked mod still teaches taste, but sits behind new picks like any other shown before.
                "liked" => { feedback.seen.insert(decision.project_id.clone()); 1.0 }
                "installed" => 2.0,
                "disliked" => -1.0,
                _ => {
                    feedback.seen.insert(decision.project_id.clone());
                    continue;
                }
            };
            let age_days = DateTime::parse_from_rfc3339(&decision.updated_at)
                .map(|at| (now - at.with_timezone(&Utc)).num_hours() as f64 / 24.0)
                .unwrap_or(0.0)
                .max(0.0);
            feedback.signals.push((strength * 0.5_f64.powf(age_days / FEEDBACK_HALF_LIFE_DAYS), decision.categories.clone()));
        }
        feedback
    }

    /// Taste per category. A single dislike only marks a mod; a kind moves down after more than one.
    fn taste(&self) -> HashMap<&str, f64> {
        let mut totals = HashMap::<&str, f64>::new();
        for (weight, categories) in &self.signals {
            for category in categories.iter().filter(|category| !SUPPORT_CATEGORIES.contains(&category.as_str())) {
                *totals.entry(category.as_str()).or_default() += weight;
            }
        }
        totals.into_iter().map(|(category, total)| (category, if total > 0.0 { total } else { (total + 1.0).min(0.0) })).collect()
    }
}

/// Modrinth categories that say how a mod works, not what it adds to the game.
const SUPPORT_CATEGORIES: [&str; 6] = ["library", "optimization", "utility", "management", "social", "datapack"];

/// Words that appear in goals but do not say which mods the player wants.
const GENERIC_WORDS: [&str; 78] = [
    "across", "active", "around", "build", "catch", "centered", "complete", "content", "custom", "datapacks",
    "descriptions", "dynamic", "engage", "enhance", "expand", "experience", "explore", "featuring", "find", "first",
    "focused", "from", "further", "game", "games", "highlight", "improve", "include", "installed", "into", "introduce",
    "item", "items", "keep", "landscape", "level", "long", "maintain", "master", "mechanic", "mechanics", "minecraft",
    "modpack", "mods", "more", "natural", "naturally", "pack", "person", "prosperous", "provide", "rely", "relying",
    "resource", "screen", "screens", "source", "standard", "support", "system", "systems", "term", "that", "their",
    "third", "this", "through", "throughout", "tool", "tools", "usage", "using", "various", "with", "within", "without",
    "world", "your",
];

/// Verbs that open a goal but would find the wrong mods, such as "train" finding railways.
const OPENING_VERBS: [&str; 14] = [
    "become", "collect", "create", "defeat", "discover", "gather", "grow", "live", "make", "play", "train", "travel",
    "unlock", "upgrade",
];

fn words(text: &str) -> Vec<String> {
    text.split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_ascii_lowercase)
        .collect()
}

/// Reduces plurals and "-ing" forms so "strongholds" matches "Stronghold". Compares whole words only.
fn stem(word: &str) -> String {
    let long_enough = |rest: &&str| rest.len() >= 4;
    if let Some(rest) = word.strip_suffix("ies").filter(long_enough) {
        return format!("{rest}y");
    }
    if let Some(rest) = word.strip_suffix("ing").filter(long_enough) {
        return rest.to_string();
    }
    if ["shes", "ches", "xes", "sses"].iter().any(|ending| word.ends_with(ending)) {
        return word[..word.len() - 2].to_string();
    }
    word.strip_suffix('s').filter(|rest| rest.len() >= 4 && !rest.ends_with('s')).unwrap_or(word).to_string()
}

/// The subjects of a goal: "Train and travel with a horse companion" gives "horse" and "companion".
/// Opening verbs of a full sentence say what the player does rather than what to look for.
pub fn goal_terms(goal: &str) -> Vec<String> {
    let words = words(goal);
    let sentence = words.len() >= 5;
    let subjects = words.into_iter().skip_while(|word| sentence && (word == "and" || OPENING_VERBS.contains(&word.as_str())));
    let mut terms: Vec<String> = Vec::new();
    for word in subjects {
        let describes = word.ends_with("ed") && !word.ends_with("eed");
        if word.len() < 4 || describes || GENERIC_WORDS.contains(&word.as_str()) || terms.iter().any(|term| stem(term) == stem(&word)) {
            continue;
        }
        terms.push(word);
        if terms.len() == TERMS_PER_GOAL { break; }
    }
    terms
}

/// Ranks candidates by how well they fit one of the pack's goals, then by shared gameplay categories,
/// the player's likes and dislikes, popularity and upkeep. The score only orders the list; people see
/// the matched words, goal and liked category. Goals take turns, so one broad goal cannot fill the list.
pub fn explain_candidates(
    candidates: Vec<CandidateMod>,
    installed: &[ScoutInstalledMod],
    goals: &[String],
    feedback: &Feedback,
    now: DateTime<Utc>,
) -> Vec<Recommendation> {
    let category_counts = installed
        .iter()
        .filter(|item| {
            item.classification != ScoutModClassification::Library
                && !item.file_name.to_ascii_lowercase().ends_with(".disabled")
        })
        .filter_map(|item| item.provider_metadata.as_ref())
        .flat_map(|metadata| metadata.categories.iter())
        .filter(|category| !SUPPORT_CATEGORIES.contains(&category.as_str()))
        .fold(HashMap::<&str, usize>::new(), |mut counts, category| {
            *counts.entry(category).or_default() += 1;
            counts
        });
    let top_category = category_counts.values().copied().max().unwrap_or(1) as f64;
    let goals = goals.iter().map(|goal| (goal, goal_terms(goal))).collect::<Vec<_>>();

    let stems = |text: &str| words(text).iter().map(|word| stem(word)).collect::<HashSet<_>>();
    let texts = candidates.iter().map(|candidate| (stems(&candidate.title), stems(&candidate.description))).collect::<Vec<_>>();

    // A category on most candidates, such as "adventure", says nothing about taste.
    let broad = {
        let mut counts = HashMap::<String, usize>::new();
        for candidate in &candidates {
            for category in &candidate.categories { *counts.entry(category.clone()).or_default() += 1; }
        }
        counts.into_iter().filter(|(_, count)| *count * 2 > candidates.len()).map(|(category, _)| category).collect::<HashSet<_>>()
    };
    let taste = feedback.taste();

    let mut entries = Vec::new();
    for (candidate, (title, description)) in candidates.into_iter().zip(&texts) {
        let mut best = (0.0, goals.len(), Vec::new());
        for (index, (_, terms)) in goals.iter().enumerate() {
            let mut words_score = 0.0;
            let mut matched = Vec::new();
            for (position, term) in terms.iter().enumerate() {
                let stemmed = stem(term);
                let in_title = title.contains(&stemmed);
                if !in_title && !description.contains(&stemmed) { continue; }
                // A goal names its main subject first: "horse companion across varied terrain".
                words_score += 4.0 * 0.75_f64.powi(position as i32) * if in_title { 1.5 } else { 1.0 };
                matched.push(term.clone());
            }
            let score = words_score * (1.0 + 0.35 * matched.len().saturating_sub(1) as f64);
            if score > best.0 { best = (score, index, matched); }
        }
        let (goal_score, goal_index, matching_goal_terms) = best;

        let gameplay = candidate.categories.iter().filter(|category| !SUPPORT_CATEGORIES.contains(&category.as_str())).collect::<Vec<_>>();
        let matching_categories = gameplay.iter().filter(|category| category_counts.contains_key(category.as_str())).map(|category| category.to_string()).collect::<Vec<_>>();
        let category_score = matching_categories.iter().map(|category| category_counts[category.as_str()] as f64 / top_category).sum::<f64>() / gameplay.len().max(1) as f64;
        let stale = DateTime::parse_from_rfc3339(&candidate.date_modified)
            .is_ok_and(|modified| (now - modified.with_timezone(&Utc)).num_days() > STALE_AFTER_DAYS);
        let score = goal_score
            + 2.0 * category_score
            + 0.8 * (candidate.downloads as f64 + 10.0).log10()
            - if gameplay.is_empty() && !candidate.categories.is_empty() { 3.0 } else { 0.0 }
            - if stale { 2.0 } else { 0.0 }
            - if candidate.downloads < BARELY_USED_DOWNLOADS { 3.0 } else { 0.0 };

        let tasted = gameplay.iter().filter(|category| !broad.contains(category.as_str()))
            .filter_map(|category| taste.get(category.as_str()).map(|weight| (category.to_string(), *weight)))
            .collect::<Vec<_>>();
        let preference = (1.5 * tasted.iter().map(|(_, weight)| weight).sum::<f64>() / tasted.len().max(1) as f64).clamp(-3.0, 3.0);
        let liked_category = tasted.iter().filter(|(_, weight)| *weight > 0.0)
            .max_by(|left, right| left.1.total_cmp(&right.1)).map(|(category, _)| category.clone());
        let seen = feedback.seen.contains(&candidate.project_id);

        let (label, reason) = if let Some((goal, _)) = goals.get(goal_index) {
            ("Goal match", format!("Matches {} in your goal: {goal}", matching_goal_terms.join(", ")))
        } else if !matching_categories.is_empty() {
            ("Pack theme match", format!("Shares {} with installed mods identified through Modrinth file hashes.", matching_categories.join(", ")))
        } else {
            ("Explore", "Appeared in the provider search; no direct relationship to this pack was established.".to_string())
        };
        entries.push(Entry { score, preference, goal_index, seen, recommendation: Recommendation {
            candidate,
            fit: PackFit { label: label.to_string(), reason, matching_categories, matching_goal_terms, liked_category },
            availability: "unknown".to_string(),
            version_evidence: None,
            evidence_warning: None,
        }});
    }

    let with_taste = order(&entries, goals.len(), true);
    let without_taste = order(&entries, goals.len(), false);
    let mut ranked = with_taste[..with_taste.len().min(LIST_SIZE - EXPLORE_SLOTS)].to_vec();
    // Picks that likes and dislikes pushed out of the list get a couple of slots back.
    let pushed_out = |index: &usize| with_taste.iter().position(|item| item == index).is_some_and(|position| position >= LIST_SIZE);
    let explore = without_taste.iter().copied()
        .filter(|index| !ranked.contains(index) && !entries[*index].seen && pushed_out(index))
        .take(EXPLORE_SLOTS)
        .collect::<Vec<_>>();
    ranked.extend(&explore);
    ranked.extend(with_taste.iter().filter(|index| !ranked.contains(index)).collect::<Vec<_>>());

    let mut slots = entries.into_iter().map(|entry| Some(entry.recommendation)).collect::<Vec<_>>();
    ranked.into_iter().map(|index| {
        let mut recommendation = slots[index].take().expect("each candidate is ranked once");
        if explore.contains(&index) {
            recommendation.fit.label = EXPLORE_LABEL.to_string();
            recommendation.fit.reason = format!("Outside your usual picks. {}", recommendation.fit.reason);
        }
        recommendation
    }).collect()
}

struct Entry {
    score: f64,
    preference: f64,
    goal_index: usize,
    seen: bool,
    recommendation: Recommendation,
}

/// New picks before ones shown earlier; within each, goals take turns, best first, and mods matching
/// no goal come last.
fn order(entries: &[Entry], goal_count: usize, with_taste: bool) -> Vec<usize> {
    let mut ordered = Vec::new();
    for seen in [false, true] {
        let mut groups: Vec<VecDeque<usize>> = (0..=goal_count).map(|_| VecDeque::new()).collect();
        let mut indexes = (0..entries.len()).filter(|index| entries[*index].seen == seen).collect::<Vec<_>>();
        let value = |index: &usize| entries[*index].score + if with_taste { entries[*index].preference } else { 0.0 };
        indexes.sort_by(|left, right| value(right).total_cmp(&value(left)));
        for index in indexes { groups[entries[index].goal_index].push_back(index); }
        let unmatched = groups.pop().unwrap_or_default();
        while groups.iter().any(|group| !group.is_empty()) {
            ordered.extend(groups.iter_mut().filter_map(VecDeque::pop_front));
        }
        ordered.extend(unmatched);
    }
    ordered
}

#[cfg(test)]
mod tests {
    use super::{explain_candidates, goal_terms, Feedback, EXPLORE_LABEL};
    use crate::models::scout::ScoutRecommendationDecision;
    use crate::models::scout::{CandidateMod, Recommendation};

    fn candidate(title: &str, description: &str, downloads: u64) -> CandidateMod {
        CandidateMod {
            project_id: title.into(),
            slug: title.into(),
            title: title.into(),
            description: description.into(),
            author: "author".into(),
            categories: vec!["adventure".into()],
            supported_versions: vec![],
            downloads,
            icon_url: None,
            date_modified: "2026-10-01T00:00:00Z".into(),
            project_url: String::new(),
        }
    }

    fn now() -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339("2026-12-04T00:00:00Z").unwrap().with_timezone(&chrono::Utc)
    }

    fn rank(candidates: Vec<CandidateMod>, goals: &[&str]) -> Vec<Recommendation> {
        rank_with(candidates, goals, &Feedback::default())
    }

    fn rank_with(candidates: Vec<CandidateMod>, goals: &[&str], feedback: &Feedback) -> Vec<Recommendation> {
        explain_candidates(candidates, &[], &goals.iter().map(|goal| goal.to_string()).collect::<Vec<_>>(), feedback, now())
    }

    fn tagged(title: &str, category: &str) -> CandidateMod {
        let mut item = candidate(title, "Horse", 10_000);
        item.categories = vec!["adventure".into(), category.into()];
        item
    }

    fn decision(project: &str, kind: &str, category: &str, at: &str) -> ScoutRecommendationDecision {
        ScoutRecommendationDecision {
            target_id: "pack".into(), project_id: project.into(), decision: kind.into(), title: project.into(),
            categories: vec![category.into()], updated_at: at.into(),
        }
    }

    fn feedback(decisions: &[ScoutRecommendationDecision]) -> Feedback {
        Feedback::from_decisions(decisions, now())
    }

    /// Two horse mods tagged decoration, two tagged mobs; equal otherwise.
    fn horse_pool() -> Vec<CandidateMod> {
        vec![tagged("Deco One", "decoration"), tagged("Deco Two", "decoration"), tagged("Mobs One", "mobs"), tagged("Mobs Two", "mobs")]
    }

    fn titles(ranked: &[Recommendation]) -> Vec<&str> {
        ranked.iter().map(|item| item.candidate.title.as_str()).collect()
    }

    const HORSE: &str = "Train and travel with an upgraded long-term horse companion across varied terrain.";
    const WEAPON: &str = "Level up item enchantments naturally through active tool and weapon usage.";

    #[test]
    fn goal_terms_are_the_subjects_not_the_verbs() {
        assert_eq!(goal_terms(HORSE), vec!["horse", "companion", "terrain"]);
        assert_eq!(goal_terms("Engage in dynamic third-person combat equipped with custom animations and weapon mechanics."), vec!["combat", "animations", "weapon"]);
        assert_eq!(goal_terms("Explore overhauled dungeons, temples, and strongholds throughout the modified landscape."), vec!["dungeons", "temples", "strongholds"]);
        assert_eq!(goal_terms("Magic exploration"), vec!["magic", "exploration"]);
        assert_eq!(goal_terms("Farming and cooking with seasonal crops"), vec!["farming", "cooking", "seasonal", "crops"]);
        assert_eq!(goal_terms("Dungeons full of loot and bosses"), vec!["dungeons", "full", "loot", "bosses"]);
    }

    #[test]
    fn horse_goal_prefers_horses_over_trains_and_trainers() {
        let ranked = rank(vec![
            candidate("More Radical Trainers: SV", "Additional Trainers for the Radical Cobblemon Trainers mod", 3_338_718),
            candidate("Create: Threaded Trains", "Runs the railway network on a separate thread", 987_562),
            candidate("Epic Terrain", "Reshapes terrain", 859_698),
            candidate("Small horse stable", "Adds a stable", 122_967),
        ], &[HORSE]);
        assert_eq!(titles(&ranked)[0], "Small horse stable");
        assert_eq!(ranked.iter().filter(|item| item.fit.label == "Goal match").count(), 2);
    }

    #[test]
    fn more_matching_words_beat_popularity() {
        let ranked = rank(vec![
            candidate("Popular Enchantments", "", 500_000),
            candidate("Weapon Leveling", "Weapon enchantments grow with use", 150_000),
        ], &[WEAPON]);
        assert_eq!(titles(&ranked), vec!["Weapon Leveling", "Popular Enchantments"]);
    }

    #[test]
    fn generic_words_are_not_goal_matches() {
        let ranked = rank(vec![candidate("KubeJS GUI", "An in-game GUI for adding custom recipes without code", 16_331)], &[WEAPON]);
        assert_eq!(ranked[0].fit.label, "Explore");
    }

    #[test]
    fn goals_take_turns_and_stale_mods_drop() {
        let mut stale = candidate("Old Horse", "", 1000);
        stale.date_modified = "2023-01-01T00:00:00Z".into();
        let ranked = rank(vec![
            stale,
            candidate("Horse One", "", 1000),
            candidate("Weapon One", "", 1000),
            candidate("Unrelated", "", 9_999_999),
        ], &[HORSE, WEAPON]);
        assert_eq!(titles(&ranked), vec!["Horse One", "Weapon One", "Old Horse", "Unrelated"]);
    }

    #[test]
    fn goal_evidence_is_explicit_and_has_no_numeric_score() {
        let results = rank(vec![candidate("Farming Tools", "", 0), candidate("Other", "", 0)], &["farming"]);
        assert_eq!(results[0].fit.label, "Goal match");
        assert!(results[0].fit.reason.contains("farming"));
        assert!(serde_json::to_value(&results[0]).unwrap().get("score").is_none());
        assert_eq!(results[1].fit.label, "Explore");
    }

    #[test]
    fn one_dislike_marks_a_mod_and_two_move_its_kind_down_without_removing_it() {
        let recent = "2026-12-03T00:00:00Z";
        let one = rank_with(horse_pool(), &[HORSE], &feedback(&[decision("x", "disliked", "decoration", recent)]));
        assert_eq!(titles(&one), titles(&rank(horse_pool(), &[HORSE])));
        let two = rank_with(horse_pool(), &[HORSE], &feedback(&[decision("x", "disliked", "decoration", recent), decision("y", "disliked", "decoration", recent)]));
        assert_eq!(titles(&two), vec!["Mobs One", "Mobs Two", "Deco One", "Deco Two"]);
    }

    #[test]
    fn a_like_reorders_mods_within_a_goal_and_names_the_kind() {
        let ranked = rank_with(horse_pool(), &[HORSE], &feedback(&[decision("x", "liked", "mobs", "2026-12-03T00:00:00Z")]));
        assert_eq!(titles(&ranked)[..2], ["Mobs One", "Mobs Two"]);
        assert_eq!(ranked[0].fit.liked_category.as_deref(), Some("mobs"));
        assert_eq!(ranked[2].fit.liked_category, None);
    }

    #[test]
    fn feedback_fades_by_half_after_sixty_days() {
        let fresh = feedback(&[decision("x", "liked", "mobs", "2026-12-04T00:00:00Z")]);
        let old = feedback(&[decision("x", "liked", "mobs", "2026-10-05T00:00:00Z")]);
        let weight = |feedback: &Feedback| feedback.taste()["mobs"];
        assert!((weight(&old) - weight(&fresh) / 2.0).abs() < 0.01);
    }

    #[test]
    fn explore_slots_bring_back_picks_that_dislikes_pushed_out() {
        let mut pool = (0..10).map(|index| tagged(&format!("Mobs {index}"), "mobs")).collect::<Vec<_>>();
        pool.extend((0..3).map(|index| tagged(&format!("Deco {index}"), "decoration")));
        let recent = "2026-12-03T00:00:00Z";
        let ranked = rank_with(pool, &[HORSE], &feedback(&[decision("x", "disliked", "decoration", recent), decision("y", "disliked", "decoration", recent)]));
        assert_eq!(ranked[8..10].iter().map(|item| (item.candidate.title.as_str(), item.fit.label.as_str())).collect::<Vec<_>>(),
            vec![("Deco 0", EXPLORE_LABEL), ("Deco 1", EXPLORE_LABEL)]);
        assert_eq!(ranked.len(), 13);
    }

    #[test]
    fn a_liked_mod_moves_behind_new_picks() {
        let ranked = rank_with(horse_pool(), &[HORSE], &feedback(&[decision("Mobs One", "liked", "mobs", "2026-12-03T00:00:00Z")]));
        assert_eq!(titles(&ranked), vec!["Mobs Two", "Deco One", "Deco Two", "Mobs One"]);
    }

    #[test]
    fn skipped_mods_come_after_new_ones() {
        let ranked = rank_with(horse_pool(), &[HORSE], &feedback(&[decision("Deco One", "seen", "decoration", "2026-12-03T00:00:00Z")]));
        assert_eq!(titles(&ranked).last(), Some(&"Deco One"));
        assert!(ranked.iter().all(|item| item.fit.label != EXPLORE_LABEL));
    }
}
