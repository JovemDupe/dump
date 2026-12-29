//! Weather for the island.
//!
//! Open-Meteo is free and needs no key, so the app can paint a forecast without
//! asking anyone to sign up. Everything here only reads the fields the view
//! uses: current conditions, the next twelve hours and seven days. Coordinates
//! come from the city the person picked, or from an IP lookup on first run.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

const GEOCODE_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL: &str = "https://api.open-meteo.com/v1/forecast";
const IP_URL: &str = "https://ipwho.is/";
const TIMEOUT_SECS: u64 = 12;
const HOURS_AHEAD: usize = 12;

/// A city the forecast can be pinned to.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Now {
    pub temperature: f64,
    pub feels_like: f64,
    pub humidity: f64,
    pub wind: f64,
    pub code: u16,
    pub is_day: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hour {
    /// ISO local time as Open-Meteo returns it ("2026-12-29T18:00").
    pub at: String,
    pub temperature: f64,
    pub code: u16,
    pub rain: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    pub date: String,
    pub code: u16,
    pub max: f64,
    pub min: f64,
    pub rain: f64,
    pub sunrise: String,
    pub sunset: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub place: Place,
    pub now: Now,
    pub hours: Vec<Hour>,
    #[serde(rename = "days")]
    pub days: Vec<Day>,
    pub timezone: String,
    pub fetched_at: u64,
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .user_agent(format!("Dump/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| format!("cliente HTTP: {err}"))
}

fn num(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64)
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_string)
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

/// Open-Meteo sends `weather_code` as a small integer; anything else means "no
/// idea", which the view paints as a plain cloud.
fn weather_code(value: Option<&Value>) -> u16 {
    value
        .and_then(Value::as_u64)
        .and_then(|code| u16::try_from(code).ok())
        .unwrap_or(0)
}

/// The hourly array starts at midnight, so the strip has to skip the hours that
/// already went by. Returns the index of the first hour at or after `current`.
fn hour_start(times: &[Value], current: &str) -> usize {
    if current.is_empty() {
        return 0;
    }
    let key = &current[..current.len().min(13)];
    times
        .iter()
        .position(|slot| slot.as_str().is_some_and(|s| s.starts_with(key)))
        .unwrap_or(0)
}

#[tauri::command]
pub async fn weather_locate() -> Result<Place, String> {
    let resp = client()?
        .get(IP_URL)
        .send()
        .await
        .map_err(|err| format!("localizacao: {err}"))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|err| format!("localizacao: {err}"))?;
    if body.get("success").and_then(Value::as_bool) == Some(false) {
        return Err("nao consegui descobrir a cidade pelo IP".into());
    }
    let latitude = num(body.get("latitude")).ok_or("localizacao sem coordenadas")?;
    let longitude = num(body.get("longitude")).ok_or("localizacao sem coordenadas")?;
    Ok(Place {
        name: text(body.get("city")).unwrap_or_else(|| "Sua cidade".into()),
        region: text(body.get("region")),
        country: text(body.get("country")),
        latitude,
        longitude,
    })
}

#[tauri::command]
pub async fn weather_search(query: String) -> Result<Vec<Place>, String> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let resp = client()?
        .get(GEOCODE_URL)
        .query(&[
            ("name", query),
            ("count", "5"),
            ("language", "pt"),
            ("format", "json"),
        ])
        .send()
        .await
        .map_err(|err| format!("busca: {err}"))?;
    let body: Value = resp.json().await.map_err(|err| format!("busca: {err}"))?;
    let mut places = Vec::new();
    for item in body
        .get("results")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(latitude), Some(longitude)) = (
            num(item.get("latitude")),
            num(item.get("longitude")),
        ) else {
            continue;
        };
        let Some(name) = text(item.get("name")) else {
            continue;
        };
        places.push(Place {
            name,
            region: text(item.get("admin1")),
            country: text(item.get("country")),
            latitude,
            longitude,
        });
    }
    Ok(places)
}

#[tauri::command]
pub async fn weather_report(
    latitude: f64,
    longitude: f64,
    name: Option<String>,
    region: Option<String>,
    country: Option<String>,
) -> Result<Report, String> {
    let resp = client()?
        .get(FORECAST_URL)
        .query(&[
            ("latitude", format!("{latitude:.4}")),
            ("longitude", format!("{longitude:.4}")),
            (
                "current",
                "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day".into(),
            ),
            (
                "hourly",
                "temperature_2m,weather_code,precipitation_probability".into(),
            ),
            (
                "daily",
                "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset".into(),
            ),
            ("timezone", "auto".into()),
            ("forecast_days", "7".into()),
        ])
        .send()
        .await
        .map_err(|err| format!("previsao: {err}"))?;
    if !resp.status().is_success() {
        return Err(format!("previsao: HTTP {}", resp.status().as_u16()));
    }
    let body: Value = resp.json().await.map_err(|err| format!("previsao: {err}"))?;

    let current = body.get("current").unwrap_or(&Value::Null);
    let now = Now {
        temperature: round1(num(current.get("temperature_2m")).unwrap_or_default()),
        feels_like: round1(num(current.get("apparent_temperature")).unwrap_or_default()),
        humidity: num(current.get("relative_humidity_2m")).unwrap_or_default().round(),
        wind: round1(num(current.get("wind_speed_10m")).unwrap_or_default()),
        code: weather_code(current.get("weather_code")),
        is_day: current
            .get("is_day")
            .and_then(Value::as_u64)
            .map(|flag| flag == 1)
            .unwrap_or(true),
    };

    let hourly = body.get("hourly").unwrap_or(&Value::Null);
    let empty = Vec::new();
    let times = hourly
        .get("time")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let temps = hourly
        .get("temperature_2m")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let codes = hourly
        .get("weather_code")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let rain = hourly
        .get("precipitation_probability")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let current_time = text(current.get("time")).unwrap_or_default();
    let start = hour_start(times, &current_time);
    let mut hours = Vec::new();
    for index in start..times.len().min(start + HOURS_AHEAD) {
        let Some(at) = text(times.get(index)) else {
            continue;
        };
        hours.push(Hour {
            at,
            temperature: round1(num(temps.get(index)).unwrap_or_default()),
            code: weather_code(codes.get(index)),
            rain: num(rain.get(index)).unwrap_or_default().round(),
        });
    }

    let daily = body.get("daily").unwrap_or(&Value::Null);
    let dates = daily.get("time").and_then(Value::as_array).unwrap_or(&empty);
    let day_codes = daily
        .get("weather_code")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let highs = daily
        .get("temperature_2m_max")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let lows = daily
        .get("temperature_2m_min")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let day_rain = daily
        .get("precipitation_probability_max")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let sunrises = daily.get("sunrise").and_then(Value::as_array).unwrap_or(&empty);
    let sunsets = daily.get("sunset").and_then(Value::as_array).unwrap_or(&empty);
    let mut days = Vec::new();
    for index in 0..dates.len().min(7) {
        let Some(date) = text(dates.get(index)) else {
            continue;
        };
        days.push(Day {
            date,
            code: weather_code(day_codes.get(index)),
            max: round1(num(highs.get(index)).unwrap_or_default()),
            min: round1(num(lows.get(index)).unwrap_or_default()),
            rain: num(day_rain.get(index)).unwrap_or_default().round(),
            sunrise: text(sunrises.get(index)).unwrap_or_default(),
            sunset: text(sunsets.get(index)).unwrap_or_default(),
        });
    }

    let fetched_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|dur| dur.as_millis() as u64)
        .unwrap_or_default();

    Ok(Report {
        place: Place {
            name: name.unwrap_or_else(|| "Sua cidade".into()),
            region,
            country,
            latitude,
            longitude,
        },
        now,
        hours,
        days,
        timezone: text(body.get("timezone")).unwrap_or_else(|| "auto".into()),
        fetched_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn weather_code_falls_back_to_clear() {
        assert_eq!(weather_code(Some(&json!(61))), 61);
        assert_eq!(weather_code(Some(&json!("chuva"))), 0);
        assert_eq!(weather_code(None), 0);
    }

    #[test]
    fn hour_start_skips_past_hours() {
        let times = vec![
            json!("2026-12-29T00:00"),
            json!("2026-12-29T01:00"),
            json!("2026-12-29T02:00"),
        ];
        assert_eq!(hour_start(&times, "2026-12-29T01:00"), 1);
        assert_eq!(hour_start(&times, "2026-12-29T03:00"), 0);
        assert_eq!(hour_start(&times, ""), 0);
    }

    #[test]
    fn round1_keeps_one_decimal() {
        assert_eq!(round1(21.44), 21.4);
        assert_eq!(round1(21.45), 21.5);
    }
}
