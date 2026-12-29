import { describe, expect, it } from "vitest";
import {
  calendarTemplateUrl,
  detectChatAction,
  detectMediaCommand,
  detectVoiceConfirmation,
  gmailComposeUrl,
} from "./actions";

// A fixed "now" (Tue 22 Dec 2026, 10:00 local) keeps calendar parsing stable.
const NOW = new Date(2026, 11, 22, 10, 0, 0);

describe("detectChatAction - WhatsApp", () => {
  it("reads contact and message from 'manda um oi pro @maria no whatsapp'", () => {
    const a = detectChatAction("manda um oi pro @maria no whatsapp", NOW);
    expect(a).toEqual({ kind: "whatsapp", phone: "", contact: "@maria", message: "oi" });
  });

  it("keeps the phone digits and drops the contact when a number is given", () => {
    const a = detectChatAction("envia um oi pro +55 21 99999-0000", NOW);
    expect(a).toMatchObject({ kind: "whatsapp", phone: "5521999990000", contact: "", message: "oi" });
  });

  it("uses the explicit message marker ('dizendo que ...')", () => {
    const a = detectChatAction("manda pro contato maria no zap dizendo que chego em 10 min", NOW);
    expect(a).toMatchObject({ kind: "whatsapp", contact: "maria", message: "chego em 10 min" });
  });

  it("does not turn a note-to-self into a WhatsApp action", () => {
    expect(detectChatAction("lembra de comprar pão", NOW)).toBeNull();
  });

  it("does not steal an email request", () => {
    const a = detectChatAction("manda um email pra fulano@exemplo.com", NOW);
    expect(a?.kind).toBe("email");
  });
});

describe("detectChatAction - email", () => {
  it("reads recipient, subject and body", () => {
    const a = detectChatAction(
      "envia um email pra fulano@exemplo.com assunto Teste mensagem Olá tudo bem",
      NOW,
    );
    expect(a).toEqual({
      kind: "email",
      to: "fulano@exemplo.com",
      subject: "Teste",
      body: "Olá tudo bem",
    });
  });

  it("uses the rest of the sentence as body when there is no marker", () => {
    const a = detectChatAction("manda um email pra fulano@exemplo.com combinado?", NOW);
    expect(a).toMatchObject({ kind: "email", to: "fulano@exemplo.com", body: "combinado?" });
  });
});

describe("detectChatAction - calendar", () => {
  it("parses 'amanhã às 15h' with the default 1h duration", () => {
    const a = detectChatAction("agenda uma reunião amanhã às 15h", NOW);
    expect(a).toMatchObject({
      kind: "calendar",
      title: "Reunião",
      allDay: false,
      start: new Date(2026, 11, 23, 15, 0).getTime(),
      end: new Date(2026, 11, 23, 16, 0).getTime(),
    });
    expect(a && "whenLabel" in a ? a.whenLabel : "").toContain("15:00");
  });

  it("parses a date + explicit duration", () => {
    const a = detectChatAction("marca uma consulta dia 28/12 por 30 minutos", NOW);
    expect(a).toMatchObject({
      kind: "calendar",
      title: "Consulta",
      start: new Date(2026, 11, 28, 0, 0).getTime(),
      allDay: true,
    });
    const cal = a as Extract<NonNullable<typeof a>, { kind: "calendar" }>;
    expect((cal.end - cal.start) / 60000).toBe(30);
  });

  it("keeps the meeting name as title and 'sobre' as details", () => {
    const a = detectChatAction("agenda reunião com o time sobre o projeto amanhã às 9h", NOW);
    expect(a).toMatchObject({ kind: "calendar", title: "Reunião com o time" });
    const cal = a as Extract<NonNullable<typeof a>, { kind: "calendar" }>;
    expect(cal.details).toBe("o projeto");
  });

  it("does not treat a bare time as an event", () => {
    expect(detectChatAction("que horas são?", NOW)).toBeNull();
  });
});

describe("detectChatAction - lead-ins", () => {
  it("skips conversational fillers before the verb", () => {
    const a = detectChatAction("ok, eu preciso que você envie um oi pro maria no whatsapp", NOW);
    expect(a).toMatchObject({ kind: "whatsapp", contact: "maria", message: "oi" });
  });

  it("finds the command after a previous sentence (voice transcript)", () => {
    const a = detectChatAction("Muito bem, estou bem. Manda um oi pro maria no whatsapp", NOW);
    expect(a).toMatchObject({ kind: "whatsapp", contact: "maria", message: "oi" });
  });

  it("returns null for plain conversation", () => {
    expect(detectChatAction("como você está hoje?", NOW)).toBeNull();
  });
});

describe("detectVoiceConfirmation", () => {
  it("confirms on explicit yes", () => {
    expect(detectVoiceConfirmation("sim, pode enviar")).toBe("confirm");
    expect(detectVoiceConfirmation("confirmo")).toBe("confirm");
  });

  it("cancels on no/cancel words", () => {
    expect(detectVoiceConfirmation("não, cancela")).toBe("cancel");
    expect(detectVoiceConfirmation("deixa pra lá")).toBe("cancel");
  });

  it("negation wins over confirmation words", () => {
    expect(detectVoiceConfirmation("não confirmo")).toBe("cancel");
  });

  it("returns null when it is ambiguous", () => {
    expect(detectVoiceConfirmation("talvez depois")).toBeNull();
    expect(detectVoiceConfirmation("")).toBeNull();
  });
});

describe("detectMediaCommand", () => {
  it("recognizes playback controls", () => {
    expect(detectMediaCommand("pula a música")).toBe("next");
    expect(detectMediaCommand("volta a faixa")).toBe("previous");
    expect(detectMediaCommand("pausa a música")).toBe("playPause");
    expect(detectMediaCommand("muta o som")).toBe("mute");
    expect(detectMediaCommand("aumenta o volume")).toBe("volumeUp");
    expect(detectMediaCommand("diminui o som")).toBe("volumeDown");
    expect(detectMediaCommand("fecha o player")).toBe("stop");
  });

  it("leaves requests for new music to the chat agent", () => {
    expect(detectMediaCommand("toca uma música")).toBeNull();
    expect(detectMediaCommand("coloca outra música")).toBeNull();
  });

  it("returns null when there is no clear control", () => {
    expect(detectMediaCommand("pausa")).toBeNull();
    expect(detectMediaCommand("")).toBeNull();
  });
});

describe("compose URLs", () => {
  it("encodes the Gmail compose fields", () => {
    const url = gmailComposeUrl({ kind: "email", to: "a@b.com", subject: "Oi & tchau", body: "linha 1\nlinha 2" });
    expect(url).toContain("to=a%40b.com");
    expect(url).toContain("su=Oi%20%26%20tchau");
    expect(url).toContain("body=linha%201%0Alinha%202");
  });

  it("builds an all-day Google Calendar template spanning the next day", () => {
    const start = new Date(2026, 11, 22).getTime();
    const url = calendarTemplateUrl({
      kind: "calendar",
      title: "Feriado",
      details: "",
      start,
      end: start + 86400000,
      allDay: true,
      whenLabel: "",
    });
    expect(url).toContain("action=TEMPLATE");
    expect(url).toContain("dates=20261222/20261223");
    expect(url).toContain("text=Feriado");
  });

  it("builds a timed Google Calendar template in UTC", () => {
    const url = calendarTemplateUrl({
      kind: "calendar",
      title: "Call",
      details: "x",
      start: new Date(2026, 11, 22, 15, 0).getTime(),
      end: new Date(2026, 11, 22, 16, 0).getTime(),
      allDay: false,
      whenLabel: "",
    });
    expect(url).toMatch(/dates=\d{8}T\d{6}Z\/\d{8}T\d{6}Z/);
  });
});
