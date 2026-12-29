// GitHub contribution calendar (GraphQL) and the update check (latest release).

use serde::Serialize;

use crate::*;
// ── GitHub contribution calendar (GraphQL via Rust: the webview fetch would
//    hit CORS on api.github.com/graphql) ─────────────────────────────────────

const GITHUB_ACTIVITY_QUERY: &str = r#"
query {
  viewer {
    login
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date contributionCount contributionLevel weekday
          }
        }
      }
    }
  }
}
"#;

fn contribution_level(raw: &str) -> u8 {
    match raw {
        "FIRST_QUARTILE" => 1,
        "SECOND_QUARTILE" => 2,
        "THIRD_QUARTILE" => 3,
        "FOURTH_QUARTILE" => 4,
        _ => 0,
    }
}

#[tauri::command]
pub async fn github_activity() -> Result<serde_json::Value, String> {
    let token = secrets::load("github-token")?.ok_or_else(|| "no github token".to_string())?;
    let client = reqwest::Client::builder()
        .user_agent("Dump")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post("https://api.github.com/graphql")
        .header("Authorization", format!("Bearer {token}"))
        .json(&serde_json::json!({ "query": GITHUB_ACTIVITY_QUERY }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let root: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let viewer = root.pointer("/data/viewer");
    let calendar = viewer
        .and_then(|v| v.pointer("/contributionsCollection/contributionCalendar"))
        .ok_or_else(|| "no contribution calendar".to_string())?;
    let login = viewer
        .and_then(|v| v.get("login"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let total = calendar
        .get("totalContributions")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut weeks: Vec<serde_json::Value> = Vec::new();
    if let Some(ws) = calendar.get("weeks").and_then(|v| v.as_array()) {
        for week in ws {
            let mut days: Vec<serde_json::Value> = Vec::new();
            if let Some(ds) = week.get("contributionDays").and_then(|v| v.as_array()) {
                for d in ds {
                    let date = d.get("date").and_then(|v| v.as_str()).unwrap_or("");
                    let count = d.get("contributionCount").and_then(|v| v.as_i64()).unwrap_or(0);
                    let level = contribution_level(
                        d.get("contributionLevel").and_then(|v| v.as_str()).unwrap_or(""),
                    );
                    let weekday = d.get("weekday").and_then(|v| v.as_u64()).unwrap_or(0);
                    days.push(serde_json::json!({
                        "date": date,
                        "count": count,
                        "level": level,
                        "weekday": weekday,
                    }));
                }
            }
            if !days.is_empty() {
                weeks.push(serde_json::Value::Array(days));
            }
        }
    }
    Ok(serde_json::json!({ "login": login, "total": total, "weeks": weeks }))
}

// ── Update check (latest GitHub release; installation stays manual) ─────────

#[derive(Clone, Serialize)]
pub struct UpdateRelease {
    pub version: String,
    pub url: String,
    pub notes: String,
    pub published_at: String,
}

#[tauri::command]
pub async fn check_update(repo: String) -> Result<Option<UpdateRelease>, String> {
    let repo = repo.trim().trim_matches('/').to_string();
    if repo.is_empty() || !repo.contains('/') {
        return Err("repositório inválido (use owner/repo)".to_string());
    }
    let client = reqwest::Client::builder()
        .user_agent("Dump")
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("falha na rede: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("GitHub respondeu HTTP {}", resp.status().as_u16()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if version.is_empty() {
        return Ok(None);
    }
    Ok(Some(UpdateRelease {
        version,
        url: json.get("html_url").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        notes: json.get("body").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        published_at: json
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }))
}

#[tauri::command]
pub fn open_release_url(url: String) -> Result<(), String> {
    let url = url.trim().to_string();
    if !url.starts_with("https://github.com/") {
        return Err("url não permitida".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = url;
    }
    Ok(())
}
