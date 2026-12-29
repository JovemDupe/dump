//! OpenCode Go usage & limits.
//!
//! Queries the Go usage endpoint (5-hour rolling, weekly and monthly windows)
//! and, when the credential allows it, the console 7-day CSV export for spend
//! and token totals. Tokens are resolved from the app keyring, environment
//! variables, the local OpenCode database or its legacy auth.json, in that
//! order. They never leave this module: the command returns sanitized numbers.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::types::ValueRef;
use serde::Serialize;
use serde_json::Value;

const USAGE_URL: &str = "https://opencode.ai/inference/go/v1/usage";
const EXPORT_URL: &str = "https://opencode.ai/console/api/v2/usage/export?range=7d";
const USER_AGENT: &str = "dump-island/1.0";
const SECRET_KEY: &str = "opencode-go-api-key";

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoUsageStats {
    requests: u64,
    cost: f64,
    input: u64,
    output: u64,
    cache_read: u64,
}

impl GoUsageStats {
    fn add(&mut self, other: &GoUsageStats) {
        self.requests += other.requests;
        self.cost += other.cost;
        self.input += other.input;
        self.output += other.output;
        self.cache_read += other.cache_read;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoUsageDay {
    day: String,
    requests: u64,
    cost: f64,
    input: u64,
    output: u64,
    cache_read: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoUsageResult {
    ok: bool,
    fetched_at: u64,
    usage: Option<Value>,
    days: Vec<GoUsageDay>,
    today: GoUsageStats,
    week: GoUsageStats,
    account: Option<String>,
    source: Option<String>,
    error: Option<String>,
    error_kind: Option<&'static str>,
}

#[derive(Clone)]
struct TokenCandidate {
    token: String,
    source: &'static str,
}

enum AttemptError {
    Unauthorized,
    Entitlement(String),
    Network(String),
    Other(String),
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn failure(fetched_at: u64, message: &str, kind: &'static str) -> GoUsageResult {
    GoUsageResult {
        ok: false,
        fetched_at,
        usage: None,
        days: Vec::new(),
        today: GoUsageStats::default(),
        week: GoUsageStats::default(),
        account: None,
        source: None,
        error: Some(message.to_string()),
        error_kind: Some(kind),
    }
}

// ── Token resolution ────────────────────────────────────────────────────────

fn clean_token(raw: &str) -> Option<String> {
    let t = raw.trim().trim_matches('"').trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

/// Accepts a raw token string, a JSON-encoded string or an object with the
/// common credential field names used by OpenCode (access, key, apiKey...).
fn token_from_json(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') {
                serde_json::from_str::<Value>(trimmed)
                    .ok()
                    .and_then(|inner| token_from_json(&inner))
            } else {
                clean_token(trimmed)
            }
        }
        Value::Object(map) => {
            for key in [
                "access",
                "access_token",
                "accessToken",
                "apiKey",
                "api_key",
                "key",
                "token",
            ] {
                if let Some(token) = map.get(key).and_then(|v| v.as_str()).and_then(clean_token) {
                    return Some(token);
                }
            }
            None
        }
        _ => None,
    }
}

fn push_token(out: &mut Vec<TokenCandidate>, token: Option<String>, source: &'static str) {
    let Some(token) = token else { return };
    if out.iter().any(|c| c.token == token) {
        return;
    }
    out.push(TokenCandidate { token, source });
}

fn push_dir(dirs: &mut Vec<PathBuf>, path: PathBuf) {
    if path.as_os_str().is_empty() || dirs.iter().any(|d| d == &path) {
        return;
    }
    dirs.push(path);
}

fn opencode_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(v) = std::env::var("OPENCODE_DATA_DIR") {
        if !v.trim().is_empty() {
            push_dir(&mut dirs, PathBuf::from(v));
        }
    }
    if let Ok(v) = std::env::var("XDG_DATA_HOME") {
        if !v.trim().is_empty() {
            push_dir(&mut dirs, PathBuf::from(v).join("opencode"));
        }
    }
    if let Some(home) = dirs::home_dir() {
        push_dir(&mut dirs, home.join(".local").join("share").join("opencode"));
        if cfg!(target_os = "macos") {
            push_dir(&mut dirs, home.join("Library").join("Application Support").join("opencode"));
        }
    }
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            push_dir(&mut dirs, PathBuf::from(appdata).join("opencode"));
        }
    }
    dirs
}

fn db_candidates() -> Vec<TokenCandidate> {
    let mut out: Vec<TokenCandidate> = Vec::new();
    for dir in opencode_dirs() {
        for name in ["opencode.db", "opencode-.db"] {
            let path = dir.join(name);
            if !path.is_file() {
                continue;
            }
            let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let Ok(conn) = rusqlite::Connection::open_with_flags(&path, flags) else {
                continue;
            };
            let _ = conn.busy_timeout(Duration::from_millis(600));
            let Ok(mut stmt) = conn.prepare(
                "select value, time_updated from credential \
                 where integration_id in ('opencode','opencode-go') \
                 order by active desc, time_updated desc",
            ) else {
                continue;
            };
            let Ok(rows) = stmt.query_map([], |row| {
                let raw = match row.get_ref(0)? {
                    ValueRef::Text(b) | ValueRef::Blob(b) => {
                        Some(String::from_utf8_lossy(b).into_owned())
                    }
                    _ => None,
                };
                Ok(raw)
            }) else {
                continue;
            };
            let before = out.len();
            for raw in rows.flatten().flatten() {
                let token = token_from_json(&Value::String(raw.clone())).or_else(|| clean_token(&raw));
                push_token(&mut out, token, "OpenCode local");
            }
            if out.len() > before {
                return out;
            }
        }
    }
    out
}

fn auth_file_candidates() -> Vec<TokenCandidate> {
    let mut out: Vec<TokenCandidate> = Vec::new();
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        push_dir(&mut paths, home.join(".local").join("share").join("opencode").join("auth.json"));
    }
    if let Ok(v) = std::env::var("OPENCODE_DATA_DIR") {
        if !v.trim().is_empty() {
            push_dir(&mut paths, PathBuf::from(v).join("auth.json"));
        }
    }
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            push_dir(&mut paths, PathBuf::from(appdata).join("opencode").join("auth.json"));
        }
    }
    for path in paths {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(map) = json.as_object() else { continue };
        for key in ["opencode-go", "opencode"] {
            let token = map.get(key).and_then(token_from_json);
            push_token(&mut out, token, "auth.json do OpenCode");
        }
    }
    out
}

fn collect_candidates() -> Vec<TokenCandidate> {
    let mut out: Vec<TokenCandidate> = Vec::new();
    if let Ok(secret) = crate::secrets::load(SECRET_KEY) {
        push_token(&mut out, secret.as_deref().and_then(clean_token), "Chave do app");
    }
    if let Ok(v) = std::env::var("OPENCODE_GO_API_KEY") {
        push_token(&mut out, clean_token(&v), "Variável de ambiente");
    }
    if let Ok(v) = std::env::var("OPENCODE_API_KEY") {
        push_token(&mut out, clean_token(&v), "Variável de ambiente");
    }
    for c in db_candidates() {
        push_token(&mut out, Some(c.token), c.source);
    }
    for c in auth_file_candidates() {
        push_token(&mut out, Some(c.token), c.source);
    }
    out
}

// ── HTTP ────────────────────────────────────────────────────────────────────

fn network_message(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "Tempo esgotado ao consultar o OpenCode Go.".to_string()
    } else if err.is_connect() {
        "Sem conexão com o OpenCode Go. Verifique a internet.".to_string()
    } else {
        "Falha ao consultar o OpenCode Go.".to_string()
    }
}

/// Keeps only the three usage windows and their numeric/status fields.
fn sanitize_usage(body: &Value) -> Option<Value> {
    let usage = body.get("usage")?.as_object()?;
    let mut out = serde_json::Map::new();
    for key in ["rolling", "weekly", "monthly"] {
        let Some(window) = usage.get(key).and_then(|w| w.as_object()) else {
            continue;
        };
        let status = window
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("ok");
        let percent = match window.get("percent") {
            Some(v) if v.is_number() => v.clone(),
            _ => Value::from(0),
        };
        let resets_at = window
            .get("resetsAt")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        out.insert(
            key.to_string(),
            serde_json::json!({
                "status": status,
                "percent": percent,
                "resetsAt": resets_at,
            }),
        );
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

async fn error_detail(resp: reqwest::Response) -> String {
    let text = resp.text().await.unwrap_or_default();
    if let Ok(value) = serde_json::from_str::<Value>(&text) {
        if let Some(msg) = value
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .or_else(|| value.get("message").and_then(|v| v.as_str()))
        {
            return msg.trim().to_string();
        }
    }
    text.trim().chars().take(160).collect()
}

async fn fetch_usage(client: &reqwest::Client, token: &str) -> Result<Value, AttemptError> {
    let resp = client
        .get(USAGE_URL)
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| AttemptError::Network(network_message(&e)))?;
    let status = resp.status();
    if status.is_success() {
        let body: Value = resp
            .json()
            .await
            .map_err(|_| AttemptError::Other("Resposta inválida do OpenCode Go.".to_string()))?;
        return sanitize_usage(&body)
            .ok_or_else(|| AttemptError::Other("O OpenCode Go não retornou os limites de uso.".to_string()));
    }
    let detail = error_detail(resp).await;
    match status.as_u16() {
        401 => Err(AttemptError::Unauthorized),
        403 => Err(AttemptError::Entitlement(
            "Sua conta não tem uma assinatura OpenCode Go ativa.".to_string(),
        )),
        code => {
            let suffix = if detail.is_empty() {
                String::new()
            } else {
                format!(" ({detail})")
            };
            Err(AttemptError::Other(format!(
                "OpenCode Go respondeu {code}{suffix}."
            )))
        }
    }
}

async fn fetch_export(client: &reqwest::Client, token: &str) -> Option<String> {
    let resp = client
        .get(EXPORT_URL)
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
        .header(reqwest::header::ACCEPT, "text/csv")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.text().await.ok()
}

// ── Console CSV export ──────────────────────────────────────────────────────

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' {
            quoted = true;
        } else if c == ',' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    out.push(cur);
    out
}

fn parse_u64(s: &str) -> u64 {
    let clean: String = s.chars().filter(|c| c.is_ascii_digit() || *c == '.').collect();
    clean.parse::<f64>().unwrap_or(0.0).max(0.0).round() as u64
}

fn parse_f64(s: &str) -> f64 {
    let clean: String = s
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    clean.parse::<f64>().unwrap_or(0.0).max(0.0)
}

/// Sums the `opencode-go` rows of the console export per UTC day, plus today
/// and the whole 7-day range. Unknown layouts yield empty stats, never errors.
fn parse_export(text: &str, now_ms: u64) -> (Vec<GoUsageDay>, GoUsageStats, GoUsageStats) {
    let mut days: Vec<GoUsageDay> = Vec::new();
    let mut today = GoUsageStats::default();
    let mut week = GoUsageStats::default();
    let mut lines = text.lines();
    let Some(first) = lines.next() else {
        return (days, today, week);
    };
    let header_line = first.trim_start_matches('\u{feff}');
    let headers: Vec<String> = parse_csv_line(header_line)
        .into_iter()
        .map(|h| h.trim().trim_matches('"').to_ascii_lowercase())
        .collect();
    let find = |names: &[&str]| -> Option<usize> {
        names
            .iter()
            .find_map(|name| headers.iter().position(|h| h == name))
    };
    let Some(day_i) = find(&["day", "date"]) else {
        return (days, today, week);
    };
    let Some(provider_i) = find(&["provider"]) else {
        return (days, today, week);
    };
    let requests_i = find(&["requests", "request_count", "count"]);
    let cost_i = find(&["cost_usd", "cost"]);
    let input_i = find(&["input_tokens", "input"]);
    let output_i = find(&["output_tokens", "output"]);
    let cache_i = find(&["cache_read_tokens", "cache_read", "cached_tokens"]);

    let mut per_day: BTreeMap<String, GoUsageStats> = BTreeMap::new();
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        let cols = parse_csv_line(line);
        let cell = |idx: Option<usize>| -> &str {
            idx.and_then(|i| cols.get(i))
                .map(|s| s.trim().trim_matches('"'))
                .unwrap_or("")
        };
        let provider = cell(Some(provider_i));
        if !provider.starts_with("opencode-go") {
            continue;
        }
        let day_raw = cell(Some(day_i));
        if day_raw.len() < 10 {
            continue;
        }
        let day: String = day_raw.chars().take(10).collect();
        let stats = per_day.entry(day).or_default();
        stats.requests += parse_u64(cell(requests_i));
        stats.cost += parse_f64(cell(cost_i));
        stats.input += parse_u64(cell(input_i));
        stats.output += parse_u64(cell(output_i));
        stats.cache_read += parse_u64(cell(cache_i));
    }

    let today_key = utc_day(now_ms);
    for (day, stats) in per_day {
        week.add(&stats);
        if day == today_key {
            today = stats;
        }
        days.push(GoUsageDay {
            day,
            requests: stats.requests,
            cost: stats.cost,
            input: stats.input,
            output: stats.output,
            cache_read: stats.cache_read,
        });
    }
    (days, today, week)
}

// ── UTC dates without a calendar crate ──────────────────────────────────────

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

fn utc_day(ms: u64) -> String {
    let days = (ms / 86_400_000) as i64;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

// ── Command ─────────────────────────────────────────────────────────────────

async fn query_usage() -> GoUsageResult {
    let started = now_ms();
    let candidates = collect_candidates();
    if candidates.is_empty() {
        return failure(
            started,
            "Nenhuma chave do OpenCode Go encontrada. Salve sua API key em Configurações.",
            "no-token",
        );
    }
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(6))
        .user_agent(USER_AGENT)
        .build()
    {
        Ok(c) => c,
        Err(_) => return failure(started, "Não consegui iniciar a consulta ao OpenCode Go.", "other"),
    };

    let mut last: Option<(String, &'static str)> = None;
    for candidate in &candidates {
        match fetch_usage(&client, &candidate.token).await {
            Ok(usage) => {
                let fetched_at = now_ms();
                let (days, today, week) = match fetch_export(&client, &candidate.token).await {
                    Some(text) => parse_export(&text, fetched_at),
                    None => (Vec::new(), GoUsageStats::default(), GoUsageStats::default()),
                };
                return GoUsageResult {
                    ok: true,
                    fetched_at,
                    usage: Some(usage),
                    days,
                    today,
                    week,
                    account: None,
                    source: Some(candidate.source.to_string()),
                    error: None,
                    error_kind: None,
                };
            }
            Err(AttemptError::Unauthorized) => {
                last = Some((
                    "Chave do OpenCode Go recusada ou expirada. Revise a chave em Configurações ou reabra o OpenCode para renovar.".to_string(),
                    "auth",
                ));
            }
            Err(AttemptError::Entitlement(message)) => {
                return failure(started, &message, "auth");
            }
            Err(AttemptError::Network(message)) => {
                return failure(started, &message, "network");
            }
            Err(AttemptError::Other(message)) => {
                last = Some((message, "other"));
            }
        }
    }
    let (message, kind) = last.unwrap_or_else(|| {
        (
            "Não consegui consultar o OpenCode Go.".to_string(),
            "other",
        )
    });
    failure(now_ms(), &message, kind)
}

/// Fetch the current OpenCode Go usage windows and 7-day consumption.
#[tauri::command]
pub async fn opencode_go_usage() -> GoUsageResult {
    query_usage().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_days() {
        assert_eq!(utc_day(0), "1970-01-01");
        // 2026-12-22T00:00:00Z
        assert_eq!(utc_day(1_797_897_600_000), "2026-12-22");
    }

    #[test]
    fn sanitizes_usage_payload() {
        let body = serde_json::json!({
            "usage": {
                "rolling": { "status": "ok", "percent": 30, "resetsAt": "2026-11-21T15:00:00.000Z", "extra": 1 },
                "weekly": { "status": "rate-limited", "percent": 100, "resetsAt": "2026-11-23T00:00:00.000Z" },
                "monthly": { "status": "ok", "percent": 50, "resetsAt": "2026-12-01T00:00:00.000Z" },
                "unexpected": { "secret": "x" }
            },
            "user": "ignored"
        });
        let clean = sanitize_usage(&body).expect("usage");
        assert_eq!(clean.pointer("/rolling/percent").and_then(|v| v.as_i64()), Some(30));
        assert_eq!(clean.pointer("/weekly/status").and_then(|v| v.as_str()), Some("rate-limited"));
        assert!(clean.get("unexpected").is_none());
        assert!(clean.get("user").is_none());
    }

    #[test]
    fn parses_console_csv() {
        let csv = "\u{feff}day,provider,model,requests,cost_usd,input_tokens,output_tokens,cache_read_tokens\n\
                   2026-12-22,opencode-go,kimi-k2,10,0.425,1000,200,500\n\
                   2026-12-22,opencode-go,glm-5,2,0.075,300,100,0\n\
                   2026-12-22,anthropic,claude,99,9.99,999,999,0\n\
                   2026-12-21,opencode-go,kimi-k2,4,0.10,400,80,20\n\
                   2026-12-20,other,model,7,1.0,10,10,0\n";
        let now = 1_797_897_600_000; // 2026-12-22 UTC
        let (days, today, week) = parse_export(csv, now);
        assert_eq!(days.len(), 2);
        assert_eq!(today.requests, 12);
        assert!((today.cost - 0.5).abs() < 1e-9);
        assert_eq!(today.input, 1300);
        assert_eq!(today.output, 300);
        assert_eq!(today.cache_read, 500);
        assert_eq!(week.requests, 16);
        assert!((week.cost - 0.6).abs() < 1e-9);
        assert_eq!(days[0].day, "2026-12-21");
        assert_eq!(days[1].day, "2026-12-22");
    }

    #[test]
    fn reads_tokens_from_credential_shapes() {
        assert_eq!(clean_token("  oc_abc  ").as_deref(), Some("oc_abc"));
        assert_eq!(token_from_json(&serde_json::json!("oc_raw")).as_deref(), Some("oc_raw"));
        assert_eq!(
            token_from_json(&serde_json::json!({ "access": "oc_json", "refresh": "r" })).as_deref(),
            Some("oc_json")
        );
        assert_eq!(
            token_from_json(&serde_json::json!("{\"access_token\":\"oc_nested\"}")).as_deref(),
            Some("oc_nested")
        );
        assert!(token_from_json(&serde_json::json!({ "refresh": "r" })).is_none());
    }

    /// Live smoke test: `cargo test opencode_go -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "consulta a rede e as credenciais locais"]
    async fn live_usage_smoke() {
        let result = query_usage().await;
        let text = serde_json::to_string_pretty(&result).expect("serialize");
        println!("{text}");
        assert!(result.fetched_at > 0);
    }
}
