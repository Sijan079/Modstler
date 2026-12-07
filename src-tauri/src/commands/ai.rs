//! AI provider keys. A key entered in Settings lives in the system credential store
//! (Windows Credential Manager), never in the app database.

use serde::Serialize;

const KEY_SERVICE: &str = "Modstler";
const GEMINI_ACCOUNT: &str = "gemini-api-key";

fn gemini_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEY_SERVICE, GEMINI_ACCOUNT).map_err(|error| format!("Could not open the credential store: {error}"))
}

/// The Gemini key saved in Settings, if any.
pub fn stored_gemini_key() -> Option<String> {
    gemini_entry().ok()?.get_password().ok().filter(|key| !key.trim().is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiKeyStatus {
    /// "app" when saved in Settings, "environment" when only GEMINI_API_KEY is set, "none" otherwise.
    pub gemini: &'static str,
}

#[tauri::command]
pub fn get_ai_key_status() -> AiKeyStatus {
    let gemini = if stored_gemini_key().is_some() {
        "app"
    } else if super::scout::environment_api_key("GEMINI_API_KEY").is_some() {
        "environment"
    } else {
        "none"
    };
    AiKeyStatus { gemini }
}

/// Checks the key with Google, then saves it. Listing models costs no quota.
#[tauri::command]
pub async fn save_gemini_api_key(key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("Paste a Gemini API key first.".to_string());
    }
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build().map_err(|error| error.to_string())?;
    let response = client.get("https://generativelanguage.googleapis.com/v1beta/models")
        .header("x-goog-api-key", &key).query(&[("pageSize", "1")]).send().await
        .map_err(|error| format!("Couldn't reach Gemini: {error}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::BAD_REQUEST || status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Gemini didn't accept this key. Check that you copied all of it.".to_string());
    }
    if !status.is_success() {
        return Err(format!("Gemini couldn't check the key right now (HTTP {status}). Try again shortly."));
    }
    gemini_entry()?.set_password(&key).map_err(|error| format!("Could not save the key: {error}"))
}

#[tauri::command]
pub fn clear_gemini_api_key() -> Result<(), String> {
    match gemini_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("Could not remove the key: {error}")),
    }
}
