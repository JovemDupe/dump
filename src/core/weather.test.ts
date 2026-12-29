import { describe, expect, it } from "vitest";
import {
  WEATHER_TTL_MS,
  describePlace,
  formatClock,
  formatHour,
  formatTemp,
  formatWeekday,
  isStale,
  weatherLook,
  type WeatherReport,
} from "./weather";

function report(fetchedAt: number): WeatherReport {
  return {
    place: { name: "São Paulo", region: "SP", country: "Brasil", latitude: -23.5, longitude: -46.6 },
    now: { temperature: 24, feelsLike: 26, humidity: 70, wind: 11, code: 2, isDay: true },
    hours: [],
    days: [],
    timezone: "America/Sao_Paulo",
    fetchedAt,
  };
}

describe("weatherLook", () => {
  it("troca sol por lua quando é noite", () => {
    expect(weatherLook(0, true)).toEqual({ key: "sun", label: "Céu limpo" });
    expect(weatherLook(0, false)).toEqual({ key: "moon", label: "Céu limpo" });
    expect(weatherLook(1, false).key).toBe("moon");
  });

  it("separa nublado, névoa e chuva", () => {
    expect(weatherLook(2).key).toBe("partly");
    expect(weatherLook(3).key).toBe("cloud");
    expect(weatherLook(45).key).toBe("fog");
    expect(weatherLook(61).label).toBe("Chuva fraca");
    expect(weatherLook(65).label).toBe("Chuva forte");
    expect(weatherLook(80).label).toBe("Pancadas de chuva");
  });

  it("reconhece neve e tempestade", () => {
    expect(weatherLook(71).key).toBe("snow");
    expect(weatherLook(86).label).toBe("Pancadas de neve");
    expect(weatherLook(95)).toEqual({ key: "storm", label: "Tempestade" });
    expect(weatherLook(99).label).toBe("Tempestade com granizo");
  });

  it("cai em nublado para códigos desconhecidos", () => {
    expect(weatherLook(123)).toEqual({ key: "cloud", label: "Sem dados" });
  });
});

describe("formatTemp", () => {
  it("arredonda em Celsius por padrão", () => {
    expect(formatTemp(23.4)).toBe("23°");
    expect(formatTemp(23.6, "c")).toBe("24°");
  });

  it("converte para Fahrenheit", () => {
    expect(formatTemp(0, "f")).toBe("32°");
    expect(formatTemp(30, "f")).toBe("86°");
  });
});

describe("formatadores de tempo", () => {
  it("mostra a hora cheia", () => {
    expect(formatHour("2026-12-29T18:00")).toBe("18h");
    expect(formatHour("")).toBe("--");
  });

  it("mostra o dia da semana da data", () => {
    expect(formatWeekday("2026-12-29")).toBe("ter");
    expect(formatWeekday("2026-12-27")).toBe("dom");
    expect(formatWeekday("nope")).toBe("--");
  });

  it("mostra o relógio do nascer e do pôr do sol", () => {
    expect(formatClock("2026-12-29T06:52")).toBe("06:52");
    expect(formatClock("2026-12-29")).toBe("--:--");
  });
});

describe("describePlace", () => {
  it("junta região e país", () => {
    expect(describePlace({ name: "São Paulo", region: "SP", country: "Brasil", latitude: 0, longitude: 0 })).toBe(
      "SP, Brasil",
    );
  });

  it("não sobra vírgula quando falta a região", () => {
    expect(describePlace({ name: "Lisboa", country: "Portugal", latitude: 0, longitude: 0 })).toBe("Portugal");
    expect(describePlace({ name: "Lisboa", latitude: 0, longitude: 0 })).toBe("");
  });
});

describe("isStale", () => {
  it("trata a ausência de relatório como desatualizada", () => {
    expect(isStale(null)).toBe(true);
  });

  it("mantém o relatório por 15 minutos", () => {
    const now = 1_800_000_000_000;
    expect(isStale(report(now - 1_000), now)).toBe(false);
    expect(isStale(report(now - WEATHER_TTL_MS), now)).toBe(false);
    expect(isStale(report(now - WEATHER_TTL_MS - 1), now)).toBe(true);
  });
});
