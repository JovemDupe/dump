// Weather helpers: WMO code to label/icon, and small formatters.
// The Rust side (src-tauri/src/weather.rs) only sends numbers and ISO strings.



export interface WeatherPlace {
  name: string;
  region?: string;
  country?: string;
  latitude: number;
  longitude: number;
}

export interface WeatherNow {
  temperature: number;
  feelsLike: number;
  humidity: number;
  wind: number;
  code: number;
  isDay: boolean;
}

export interface WeatherHour {
  at: string;
  temperature: number;
  code: number;
  rain: number;
}

export interface WeatherDay {
  date: string;
  code: number;
  max: number;
  min: number;
  rain: number;
  sunrise: string;
  sunset: string;
}

export interface WeatherReport {
  place: WeatherPlace;
  now: WeatherNow;
  hours: WeatherHour[];
  days: WeatherDay[];
  timezone: string;
  fetchedAt: number;
}

export type WeatherIcon =
  | "sun"
  | "moon"
  | "partly"
  | "cloud"
  | "rain"
  | "storm"
  | "snow"
  | "fog";

/** Extra icons drawn only by the weather view, in the same 24x24 stroke style. */
export const WEATHER_ICONS: Record<WeatherIcon, string> = {
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M19.1 4.9l-1.6 1.6M6.5 17.5l-1.6 1.6"/>',
  moon: '<path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1Z"/>',
  partly:
    '<circle cx="8" cy="8" r="2.8"/><path d="M8 2.2v1.8M2.2 8h1.8M3.9 3.9l1.3 1.3M12.1 3.9l-1.3 1.3"/><path d="M11.6 19.6h7a3 3 0 0 0 .2-6 4.2 4.2 0 0 0-8 1 2.9 2.9 0 0 0 .8 5Z"/>',
  cloud:
    '<path d="M6.6 18.5h10.2a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.4 3.4 0 0 0-.6 5.9Z"/>',
  rain:
    '<path d="M6.6 15.5h10.2a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.4 3.4 0 0 0-.6 5.9Z"/><path d="M8.4 18.4 7.6 21M12 18.4 11.2 21M15.6 18.4 14.8 21"/>',
  storm:
    '<path d="M6.6 14.5h10.2a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.4 3.4 0 0 0-.6 5.9Z"/><path d="m12.8 16.6-2.6 3.2h2.4l-1 2.2 3-3.4h-2.3l1-2Z"/>',
  snow:
    '<path d="M6.6 14.8h10.2a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.4 3.4 0 0 0-.6 5.9Z"/><path d="M8.3 18v3M6.9 18.8l2.8 1.5M9.7 18.8l-2.8 1.5M15.7 18v3M14.3 18.8l2.8 1.5M17.1 18.8l-2.8 1.5"/>',
  fog:
    '<path d="M7.4 12.2h9.2a3.2 3.2 0 0 0 .2-6.4 4.8 4.8 0 0 0-9.1 1.2 3 3 0 0 0-.3 5.2Z"/><path d="M4.5 16.4h13M6.5 19.4h13M4.5 22.2h13"/>',
};

export interface WeatherLook {
  key: WeatherIcon;
  label: string;
}

/**
 * WMO codes, as Open-Meteo documents them. Night only changes how "clear" and
 * "mostly clear" look; rain at night is still rain.
 */
export function weatherLook(code: number, isDay = true): WeatherLook {
  const clear: WeatherIcon = isDay ? "sun" : "moon";
  switch (code) {
    case 0:
      return { key: clear, label: "Céu limpo" };
    case 1:
      return { key: clear, label: "Quase limpo" };
    case 2:
      return { key: "partly", label: "Parcialmente nublado" };
    case 3:
      return { key: "cloud", label: "Nublado" };
    case 45:
    case 48:
      return { key: "fog", label: "Nevoeiro" };
    case 51:
    case 53:
    case 55:
      return { key: "rain", label: "Garoa" };
    case 56:
    case 57:
      return { key: "rain", label: "Garoa congelante" };
    case 61:
      return { key: "rain", label: "Chuva fraca" };
    case 63:
      return { key: "rain", label: "Chuva" };
    case 65:
      return { key: "rain", label: "Chuva forte" };
    case 66:
    case 67:
      return { key: "rain", label: "Chuva congelante" };
    case 71:
      return { key: "snow", label: "Neve fraca" };
    case 73:
      return { key: "snow", label: "Neve" };
    case 75:
      return { key: "snow", label: "Neve forte" };
    case 77:
      return { key: "snow", label: "Grãos de neve" };
    case 80:
    case 81:
      return { key: "rain", label: "Pancadas de chuva" };
    case 82:
      return { key: "rain", label: "Pancadas fortes" };
    case 85:
    case 86:
      return { key: "snow", label: "Pancadas de neve" };
    case 95:
      return { key: "storm", label: "Tempestade" };
    case 96:
    case 99:
      return { key: "storm", label: "Tempestade com granizo" };
    default:
      return { key: "cloud", label: "Sem dados" };
  }
}

export type WeatherUnit = "c" | "f";

export function formatTemp(value: number, unit: WeatherUnit = "c"): string {
  const shown = unit === "f" ? value * 1.8 + 32 : value;
  return `${Math.round(shown)}°`;
}

/** "2026-12-29T18:00" -> "18h"; the API always sends local time. */
export function formatHour(iso: string): string {
  const hours = iso.slice(11, 13);
  return hours ? `${hours}h` : "--";
}

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"];

/** "2026-12-29" -> "seg" (today becomes "hoje", handled by the view). */
export function formatWeekday(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return "--";
  const parsed = new Date(year, month - 1, day);
  return WEEKDAYS[parsed.getDay()] ?? "--";
}

/** "2026-12-29T06:52" -> "06:52". */
export function formatClock(iso: string): string {
  const time = iso.slice(11, 16);
  return time.length === 5 ? time : "--:--";
}

export function describePlace(place: WeatherPlace): string {
  return [place.region, place.country].filter(Boolean).join(", ");
}

/** Cached report is stale after 15 minutes; the tab refreshes on its own. */
export const WEATHER_TTL_MS = 15 * 60_000;

export function isStale(report: WeatherReport | null, now = Date.now()): boolean {
  return !report || now - report.fetchedAt > WEATHER_TTL_MS;
}

/** Deterministic forecast for the browser previews (`#weather`). */
export function sampleWeatherReport(): WeatherReport {
  const base = new Date();
  base.setHours(base.getHours(), 0, 0, 0);
  const start = base.getTime();
  const hours: WeatherHour[] = Array.from({ length: 12 }, (_, index) => {
    const at = new Date(start + index * 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      at: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:00`,
      temperature: 24 - Math.sin((index / 12) * Math.PI) * 5,
      code: index < 4 ? 2 : index < 8 ? 3 : 61,
      rain: index >= 8 ? 1.2 : 0,
    };
  });
  const days: WeatherDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start + index * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return {
      date: day,
      code: [2, 61, 63, 0, 1, 2, 80][index] ?? 3,
      max: [28, 26, 24, 29, 31, 30, 27][index] ?? 27,
      min: [18, 17, 16, 18, 20, 20, 18][index] ?? 18,
      rain: [1, 6, 9, 0, 0, 2, 4][index] ?? 0,
      sunrise: `${day}T06:52`,
      sunset: `${day}T19:12`,
    };
  });
  return {
    place: { name: "São Paulo", region: "SP", country: "Brasil", latitude: -23.55, longitude: -46.63 },
    now: { temperature: 24, feelsLike: 26, humidity: 70, wind: 11, code: 2, isDay: true },
    hours,
    days,
    timezone: "America/Sao_Paulo",
    fetchedAt: Date.now(),
  };
}

