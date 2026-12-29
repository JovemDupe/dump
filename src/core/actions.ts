// Chat integration actions: recognizes short commands typed in the chat
// ("manda um whatsapp…", "envia um email…", "agenda uma reunião…") and
// prepares them in the native app / official web composer. Nothing is sent,
// saved or charged without the user confirming in the app/browser — the chat
// reply and the alert always say so.

export interface WhatsAppAction {
  kind: "whatsapp";
  /** Digits only (empty when no number was given). */
  phone: string;
  /** Contact name typed instead of a number (e.g. "pro contato maria"), empty when a phone was given. */
  contact: string;
  message: string;
}

export interface EmailAction {
  kind: "email";
  to: string;
  subject: string;
  body: string;
}

export interface CalendarAction {
  kind: "calendar";
  title: string;
  details: string;
  /** Epoch ms, in the local time zone of this machine. */
  start: number;
  end: number;
  allDay: boolean;
  /** Human label in pt-BR, e.g. "sex., 19 de dez. às 15:00". */
  whenLabel: string;
}

export type ChatAction = WhatsAppAction | EmailAction | CalendarAction;

// ── Text folding (accent/case-insensitive matching that keeps original slices)

interface Folded {
  s: string;
  /** folded index -> original index (length = s.length + 1). */
  map: number[];
}

function fold(text: string): Folded {
  let s = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const base = text[i].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    for (const ch of base) {
      s += ch;
      map.push(i);
    }
  }
  map.push(text.length);
  return { s, map };
}

function sliceOrig(text: string, f: Folded, from: number, to: number): string {
  const a = f.map[Math.max(0, Math.min(from, f.s.length))] ?? text.length;
  const b = f.map[Math.max(0, Math.min(to, f.s.length))] ?? text.length;
  return text.slice(a, b);
}

function findFrom(s: string, re: RegExp, from: number): { index: number; end: number } | null {
  const flags = re.flags.replace("g", "");
  const m = new RegExp(re.source, flags).exec(s.slice(from));
  if (!m) return null;
  return { index: from + m.index, end: from + m.index + m[0].length };
}

function cleanText(s: string): string {
  let t = s.trim().replace(/^[,;:.\-]\s*/, "").trim();
  let changed = true;
  while (changed && t.length >= 2) {
    changed = false;
    const a = t[0];
    const b = t[t.length - 1];
    if (
      (a === '"' && b === '"') ||
      (a === "'" && b === "'") ||
      (a === "“" && b === "”") ||
      (a === "‘" && b === "’")
    ) {
      t = t.slice(1, -1).trim();
      changed = true;
    }
  }
  return t.replace(/[;,\s]+$/, "").trim();
}

// ── Detection

const ACTION_START =
  /^\s*(?:por favor[, ]*)?(?:(?:pode|quero que|queria que|preciso que|gostaria que)\s+(?:voce\s+|vc\s+)?)?(?:manda|mande|mandar|mandasse|envia|envie|enviar|enviasse|dispara|dispare|disparar|disparasse|agenda|agende|agendar|agendasse|marca|marque|marcar|marcasse|adiciona|adicione|adicionar|adicionasse|coloca|coloque|colocar|colocasse|cria|crie|criar|criasse|anota|anote|anotar|anotasse|lembra|lembre|lembrar|lembrasse|reserva|reserve|reservar|reservasse|salva|salve|salvar|salvasse)\b/;

// Conversational lead-ins the speech recognizer keeps before the actual
// request ("OK, eu preciso que você envie…", "olha, queria que você mandasse…").
const ACTION_LEAD_IN =
  /^(?:(?:por favor|faz favor|me ajuda(?:r)?(?:\s+a)?|ok(?:ay)?|beleza|certo|ta|tá|entao|então|agora|ai|aí|olha|ei|bom|bem|muito bem|tudo bem|legal|show|perfeito|cara|meu querido|minha querida|ah|ahn|hum|hmm|ser[aá]\s+que|tem\s+como|e|eu|que|voce|você|vc|me|quero|queria|preciso|gostaria|pode|poderia|consegue|d[aá]\s+pra)(?=[\s,]|$)[\s,]*)+/i;

function stripActionLeadIn(raw: string): string {
  let t = raw.trim().replace(/^[,;:.\-!?…]+\s*/, "");
  for (let i = 0; i < 14; i++) {
    const m = ACTION_LEAD_IN.exec(t);
    if (!m || !m[0]) break;
    const next = t.slice(m[0].length).trim();
    if (!next) break;
    t = next;
  }
  return t.replace(/^[,;:.\-!?…]+\s*/, "").trim();
}

/**
 * Voice transcripts often keep the previous sentences before the command
 * ("Muito bem, estou bem. É de falar. Manda um oi…", "OK, eu preciso que você
 * envie…"). Accept the action verb at the start or at any sentence/clause
 * boundary, dropping fillers and lead-ins before the verb.
 */
function extractActionCommand(trimmed: string): string | null {
  const tryCandidate = (raw: string): string | null => {
    const candidate = stripActionLeadIn(raw);
    if (candidate && ACTION_START.test(fold(candidate).s)) return candidate;
    return null;
  };
  const first = tryCandidate(trimmed);
  if (first) return first;
  const boundary = /[.!?…,;:]\s+|\n+/g;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(trimmed))) {
    const candidate = tryCandidate(trimmed.slice(m.index + m[0].length));
    if (candidate) return candidate;
  }
  return null;
}

export function detectChatAction(text: string, now = new Date()): ChatAction | null {
  const command = extractActionCommand(text.trim());
  if (!command) return null;
  const f = fold(command);
  const wa = detectWhatsApp(command, f);
  if (wa) return wa;
  const email = detectEmail(command, f);
  if (email) return email;
  return detectCalendar(command, f, now);
}

export type VoiceConfirmationIntent = "confirm" | "cancel" | null;

/**
 * Interpret a spoken reply on the action confirmation card. Explicit commands
 * ("confirmo", "pode enviar", "cancelar") win; silence/ambiguous speech returns
 * null so the caller can ask again without ever sending by accident.
 */
export function detectVoiceConfirmation(text: string): VoiceConfirmationIntent {
  const t = fold(String(text ?? "").trim())
    .s.replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  // Negations and cancel words first: "não confirmo" must never send.
  const cancelRe =
    /\b(?:cancel\w*|nao|negativo|esquece\w*|desisti\w*|volta\w*|fecha\w*|sair|nada|nunca|pare|parar)\b|deixa\s+(?:pra|para)\s+(?:la|tras)/;
  if (cancelRe.test(t)) return "cancel";
  const confirmRe =
    /\b(?:confirm\w*|sim|isso|mesmo|pode|manda\w*|envi\w*|dispara\w*|executa\w*|faz|faca|ok|okay|beleza|certo|claro|positivo|autorizo|toca|vai|aham|uhum|yes)\b|com\s+certeza|manda\s+ver/;
  if (confirmRe.test(t)) return "confirm";
  return null;
}

export type MediaIntent = "playPause" | "next" | "previous" | "stop" | "volumeUp" | "volumeDown" | "mute";

/**
 * Music spoken or typed at the island ("pula a música", "aumenta o volume"):
 * the action to run right away, or null when the text isn't clearly a
 * playback control. Deliberately strict: "toca uma música" is a request for
 * something new and stays with the chat agent.
 */
export function detectMediaCommand(text: string): MediaIntent | null {
  const t = fold(String(text ?? "").trim())
    .s.replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  // Asking for music, not controlling what is already on.
  if (/\b(?:toca|coloca|bota|poe)\s+(?:uma|alguma|outra)\s+musica\b/.test(t)) return null;
  const music = /\b(?:musica|faixa|track|som|player|spotify|audio|video|youtube)\b/.test(t);
  const volume = /\bvolume\b/.test(t);
  const playback = /\b(?:musica|faixa|track|player)\b/.test(t);
  if (/\b(?:muta|mutar|mudo|silencia|silenciar|sem som)\b/.test(t)) return "mute";
  if (
    /\b(?:aumenta|aumente|aumentar|sobe|suba|subir|mais alto|mais volume)\b/.test(t) &&
    (volume || /\bsom\b/.test(t))
  ) {
    return "volumeUp";
  }
  if (
    /\b(?:diminui|diminua|diminuir|abaixa|abaixe|abaixar|baixa|menos volume|mais baixo)\b/.test(t) &&
    (volume || /\bsom\b/.test(t))
  ) {
    return "volumeDown";
  }
  if (
    /\b(?:pausa|pausar|pause|para|parar|continua|continuar|retoma|retomar|despausa|play|toca|tocar)\b/.test(t) &&
    music
  ) {
    return "playPause";
  }
  if (/\b(?:pula|pule|pular|passa|passe|passar|proxima|avanca|avance|avancar)\b/.test(t) && playback) return "next";
  if (/\b(?:volta|volte|voltar|anterior)\b/.test(t) && playback) return "previous";
  if (/\b(?:encerra|encerrar|fecha|fechar)\b/.test(t) && /\b(?:musica|player|audio)\b/.test(t)) return "stop";
  return null;
}

const WA_APP = "whatsapp|whats|zapzap|zap|wapp";
const WA_APP_END = new RegExp(`[\\s,;]*(?:(?:no|na|pelo|pela|via|por)\\s+)?(?:${WA_APP})\\b[\\s.!?]*$`, "i");
const WA_APP_LEAD = new RegExp(`^(?:(?:um|uma|o|a|os|as)\\s+)?(?:${WA_APP})\\b\\s*`, "i");
// "manda <mensagem> pra <alguém>" without the word WhatsApp/zap: only message
// verbs count, and only when the request really is a person-directed message.
const WA_MSG_VERB_START =
  /^\s*(?:por favor[, ]*)?(?:(?:pode|quero que|preciso que)\s+(?:voce\s+)?)?(?:manda|mande|mandar|envia|envie|enviar|dispara|dispare)\b/;
const WA_NOT_A_MESSAGE =
  /\b(?:email|e-mail|gmail|outlook|calendario|calendar|reuniao|evento|compromisso|consulta|lembrete|agenda|arquivo|pdf|documento|planilha|print|screenshot|audio|video|liga(?:cao|r))\b/;
const WA_NOT_A_PERSON = /^(?:mim|eu|voce|vc|nos|gente|todos|aqui|isso|isto|ele|ela|eles|elas|dele|dela|o time|meu time|minha equipe)$/;
const WA_STOP = new RegExp(
  `\\b(?:dizendo|falando|com\\s+a\\s+mensagem|mensagem|texto)\\b|\\b(?:no|na|pelo|pela|via|por)\\s+(?:${WA_APP})\\b|\\b(?:${WA_APP})\\b`,
);

/** Tidy a WhatsApp message typed right after the verb ("manda um oi ..." → "oi"). */
function cleanWhatsAppMessage(raw: string): string {
  let t = cleanText(raw);
  t = t.replace(WA_APP_LEAD, "");
  t = t.replace(/^(?:um|uma|o|a|os|as)\s+/i, "");
  t = t.replace(/^(?:mensagem|texto)\b\s*:?\s*/i, "");
  t = t.replace(WA_APP_END, "");
  return cleanText(t);
}

/** Tidy a WhatsApp recipient ("para para o contato maria do meu WhatsApp" → "maria"). */
function cleanWhatsAppContact(raw: string): string {
  let t = cleanText(raw);
  // The transcript can repeat the preposition ("para para o contato…").
  t = t.replace(/^(?:(?:para|pra|pro|ao|aos|pelo|pela|com)\s+)+/i, "");
  t = t.replace(/^(?:(?:o|a|os|as|meu|minha|seu|sua|nosso|nossa)\s+)+/i, "");
  t = t.replace(/^(?:contato|contatinho)\s+(?=\S)/i, "");
  // Leftovers between the name and the app mention ("maria do meu WhatsApp").
  t = t.replace(
    /\s+(?:(?:no|na|do|da|de|em)\s+)?(?:meu|minha|nosso|nossa|seu|sua)(?:\s+(?:whatsapp|zap|wpp|celular|telefone))?\s*$/i,
    "",
  );
  t = t.replace(/\s+(?:no|na|do|da|pelo|pela|via|por)\s*$/i, "");
  return t.replace(/[.,;:!?]+$/, "").trim().slice(0, 60);
}

function detectWhatsApp(text: string, f: Folded): WhatsAppAction | null {
  const s = f.s;
  const hasApp = new RegExp(`\\b(?:${WA_APP})\\b`).test(s);
  const verb = ACTION_START.exec(s);
  const cmdStart = verb ? verb[0].length : 0;
  const head = s.slice(cmdStart);
  const msgRe =
    /\b(?:dizendo(?:\s+que)?|falando(?:\s+que)?|mandando(?:\s+que)?|enviando(?:\s+que)?|escrevendo(?:\s+que)?|com\s+a\s+mensagem|mensagem\s*(?::|é|e)\s+|texto\s*(?::|é|e)\s+|que)\b\s*:?\s*/;
  const msgM = msgRe.exec(head);
  const msgAt = msgM ? cmdStart + msgM.index : -1;
  const msgBodyAt = msgM ? cmdStart + msgM.index + msgM[0].length : -1;
  const headEnd = msgAt >= 0 ? msgAt : s.length;

  // Phone number: digits anywhere before the message marker.
  let phone = "";
  const phoneRe = /(?:\+?\d[\d\s().-]{7,}\d)/g;
  const phoneHead = s.slice(0, headEnd);
  let pm: RegExpExecArray | null;
  while ((pm = phoneRe.exec(phoneHead))) {
    const digits = pm[0].replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) {
      phone = digits;
      break;
    }
  }

  // Recipient: a phone above, or a contact name after "pro/para/pra/ao/pelo …".
  let contact = "";
  let recStart = -1;
  let recEnd = -1;
  const recipientRe = /\b(?:para\s+os|para\s+as|para\s+o|para\s+a|pros|pras|para|pelo|pela|pro|pra|aos|ao)\b/;
  const beforeMsg = recipientRe.exec(s.slice(cmdStart, headEnd));
  let recipientAt = beforeMsg ? cmdStart + beforeMsg.index : -1;
  let recipientLen = beforeMsg ? beforeMsg[0].length : 0;
  let recipientTailEnd = headEnd;
  if (recipientAt >= 0) {
    recStart = recipientAt;
    recEnd = recStart + recipientLen;
    const tail = s.slice(recEnd, recipientTailEnd);
    const sm = WA_STOP.exec(tail);
    const endAt = recEnd + (sm ? sm.index : tail.length);
    contact = cleanWhatsAppContact(sliceOrig(text, f, recEnd, endAt));
  } else if (msgM) {
    // Recipient can also come after the message ("manda uma mensagem dizendo
    // que chego em 10 min pro contato maria").
    const after = recipientRe.exec(s.slice(msgBodyAt));
    if (after) {
      recipientAt = msgBodyAt + after.index;
      recipientLen = after[0].length;
      recStart = recipientAt;
      recEnd = recipientAt + recipientLen;
      recipientTailEnd = s.length;
      const tail = s.slice(recEnd, recipientTailEnd);
      const sm = WA_STOP.exec(tail);
      const endAt = recEnd + (sm ? sm.index : tail.length);
      contact = cleanWhatsAppContact(sliceOrig(text, f, recEnd, endAt));
    }
  } else {
    // "manda um oi no WhatsApp da Júlia": the recipient comes right after the app name.
    const appAt = new RegExp(`\\b(?:${WA_APP})\\b`, "i").exec(s.slice(cmdStart, headEnd));
    if (appAt) {
      const afterApp = cmdStart + appAt.index + appAt[0].length;
      const recM = /^\s*(?:de|da|do|das|dos|para|pra|pro|pela|pelo)\s+/.exec(s.slice(afterApp, headEnd));
      if (recM) {
        recStart = afterApp;
        recEnd = afterApp + recM[0].length;
        recipientAt = afterApp;
        recipientLen = recM[0].length;
        const tail = s.slice(recEnd, headEnd);
        const sm = WA_STOP.exec(tail);
        const endAt = recEnd + (sm ? sm.index : tail.length);
        contact = cleanWhatsAppContact(sliceOrig(text, f, recEnd, endAt));
      }
    }
  }
  if (phone) contact = "";

  // Message: explicit marker ("dizendo que…", "mensagem: …"), or the object
  // right after the verb ("manda um oi pro contato maria no whatsapp" → "oi").
  let message = "";
  if (msgM) {
    const msgEnd = recStart > msgBodyAt ? recStart : s.length;
    message = cleanText(sliceOrig(text, f, msgBodyAt, msgEnd)).replace(/^que\s+/i, "");
    message = message.replace(WA_APP_END, "").trim();
  } else {
    const beforeEnd = recStart >= 0 ? recStart : s.length;
    message = cleanWhatsAppMessage(sliceOrig(text, f, cmdStart, beforeEnd));
  }
  message = message.replace(/[\s.;,]+$/, "").trim();
  // No "whatsapp"/"zap" word in the request: accept it only when it reads like
  // a real person-directed message ("manda um eu te amo pra @maria"), never a
  // note-to-self, an email/calendar ask, a file or a call.
  if (!hasApp) {
    const addr = contact.trim();
    const handle = addr.startsWith("@");
    const nameFold = fold(addr).s.replace(/^@+/, "").trim();
    if (!WA_MSG_VERB_START.test(s) || !message.trim() || WA_NOT_A_MESSAGE.test(s)) return null;
    if (phone) {
      // "manda um oi pro +55 11 99999-0000"
    } else if (handle) {
      if (nameFold.length < 2) return null;
    } else if (nameFold.length < 2 || WA_NOT_A_PERSON.test(nameFold)) {
      return null;
    }
  }
  return { kind: "whatsapp", phone, contact, message };
}

function detectEmail(text: string, f: Folded): EmailAction | null {
  const s = f.s;
  const emailRe = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/;
  const em = emailRe.exec(s);
  if (!em) return null;
  const to = sliceOrig(text, f, em.index, em.index + em[0].length);
  const after = em.index + em[0].length;
  const subj = findFrom(s, /\b(?:assunto|titulo)\b\s*:?\s*/i, after);
  const bodyMark = findFrom(s, /\b(?:mensagem|texto|corpo|dizendo(?:\s+que)?|falando(?:\s+que)?)\b\s*:?\s*/i, after);
  let subject = "";
  if (subj) {
    const end = bodyMark && bodyMark.index > subj.end ? bodyMark.index : s.length;
    subject = cleanText(sliceOrig(text, f, subj.end, end));
  }
  let body = "";
  if (bodyMark) {
    const end = subj && subj.index > bodyMark.end ? subj.index : s.length;
    body = cleanText(sliceOrig(text, f, bodyMark.end, end)).replace(/^que\s+/i, "");
  }
  if (!subject && !body) {
    const rest = cleanText(sliceOrig(text, f, after, s.length).replace(/^[\s,.;:!?-]+/, ""));
    if (rest) body = rest;
  }
  return { kind: "email", to, subject, body };
}

// ── Calendar detection

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + n);
  return out;
}

function parseTime(s: string): { h: number; m: number } | null {
  if (/\bmeio[- ]dia\b/.test(s)) return { h: 12, m: 0 };
  let m = /\b(\d{1,2})\s*h(?:\s*(\d{2}))?\b/.exec(s);
  if (!m) m = /\b(\d{1,2}):(\d{2})\b/.exec(s);
  if (!m) m = /\b(?:as|a partir das|pelas?|por volta das)\s+(\d{1,2})(?:\s*horas?)?\b/.exec(s);
  if (!m) m = /\b(\d{1,2})\s+horas?\b/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = m[2] ? Number(m[2]) : 0;
  if (h > 23 || mi > 59) return null;
  return { h, m: mi };
}

function parseDuration(s: string): number {
  const hm = /\b(?:por|durante|duracao de|dura)\s+(\d{1,2})\s*h(?:\s*(\d{2}))?\b/.exec(s);
  if (hm) return Math.max(15, Number(hm[1]) * 60 + (hm[2] ? Number(hm[2]) : 0));
  const hr = /\b(?:por|durante|duracao de|dura)\s+(\d{1,2})\s*horas?\b/.exec(s);
  if (hr) return Math.max(15, Number(hr[1]) * 60);
  const mn = /\b(?:por|durante|duracao de|dura)\s+(\d{1,3})\s*min(?:utos?)?\b/.exec(s);
  if (mn) return Math.max(15, Number(mn[1]));
  if (/\bmeia hora\b/.test(s)) return 30;
  return 60;
}

interface When {
  start: Date;
  end: Date;
  allDay: boolean;
  whenLabel: string;
}

function parseWhen(s: string, now: Date): When | null {
  const time = parseTime(s);
  let day: { y: number; m: number; d: number } | null = null;
  const ymdFull = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(s);
  const dm = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s);
  if (ymdFull) {
    day = { y: Number(ymdFull[1]), m: Number(ymdFull[2]) - 1, d: Number(ymdFull[3]) };
  } else if (dm) {
    let y = dm[3] ? Number(dm[3]) : now.getFullYear();
    if (y < 100) y += 2000;
    day = { y, m: Number(dm[2]) - 1, d: Number(dm[1]) };
  } else if (/\bdepois de amanha\b/.test(s)) {
    const d = addDays(now, 2);
    day = { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
  } else if (/\bamanha\b/.test(s)) {
    const d = addDays(now, 1);
    day = { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
  } else if (/\bhoje\b/.test(s)) {
    day = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
  } else {
    const dia = /\bdia\s+(\d{1,2})\b/.exec(s);
    if (dia) {
      const d = Number(dia[1]);
      let y = now.getFullYear();
      let m = now.getMonth();
      if (d < now.getDate()) {
        m += 1;
        if (m > 11) {
          m = 0;
          y += 1;
        }
      }
      day = { y, m, d };
    } else {
      const wd = /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\b/.exec(s);
      if (wd) {
        const names = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
        const target = names.findIndex((n) => wd[0].startsWith(n));
        if (target >= 0) {
          const diff = (target - now.getDay() + 7) % 7;
          const d = addDays(now, diff);
          day = { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
        }
      }
    }
  }
  if (!day && !time) return null;
  if (!day) day = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
  const start = time
    ? new Date(day.y, day.m, day.d, time.h, time.m, 0, 0)
    : new Date(day.y, day.m, day.d, 0, 0, 0, 0);
  if (Number.isNaN(start.getTime()) || start.getMonth() !== day.m || start.getDate() !== day.d) return null;
  const durationMin = parseDuration(s);
  const end = new Date(start.getTime() + durationMin * 60000);
  const allDay = !time;
  const dayFmt = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "short" });
  const whenLabel = allDay ? dayFmt.format(start) : `${dayFmt.format(start)} às ${pad2(time!.h)}:${pad2(time!.m)}`;
  return { start, end, allDay, whenLabel };
}

const BOUNDARY_RE =
  /(?:\d{1,2}\s*h|\d{1,2}:\d{2}|\d{1,2}\/\d{1,2})\b|\b(?:hoje|amanha|depois de amanha|dia|as|a partir|pelas?|por|durante|detalhes|descricao|dizendo|falando|sobre|pauta|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/i;

function detectCalendar(text: string, f: Folded, now: Date): CalendarAction | null {
  const s = f.s;
  const calendarWords = /\b(?:evento|reuniao|compromisso|lembrete|consulta|servico|horario|agenda|agendamento|marcacao)\b/.test(s);
  const calendarVerb =
    /^(?:agenda|agende|agendar|agendasse|marca|marque|marcar|marcasse|adiciona|adicione|adicionar|adicionasse|anota|anote|anotar|anotasse|lembra|lembre|lembrar|lembrasse|reserva|reserve|reservar|reservasse|coloca|coloque|colocar|colocasse)\b/.test(
      s.trim(),
    );
  const when = parseWhen(s, now);
  if (!when) return null;
  if (!calendarWords && !calendarVerb) return null;

  let title = "";
  const tidyTitle = (raw: string) => cleanText(raw).replace(/[.!?;:]+$/, "").trim();
  const titleMarker = findFrom(s, /\b(?:chamad[oa]|intitulad[oa]|titulo|nome)\b\s*:?\s*/i, 0);
  if (titleMarker) {
    const b = findFrom(s, BOUNDARY_RE, titleMarker.end);
    title = tidyTitle(sliceOrig(text, f, titleMarker.end, b ? b.index : s.length));
  }
  if (!title) {
    const withMark = findFrom(
      s,
      /\b(?:reuniao|evento|compromisso|consulta|servico|horario|lembrete)\s+(?:(?:com|sobre|de|do|da)\s+|(?:para|pra)\s+(?!(?:hoje|amanha|depois|segunda|terca|quarta|quinta|sexta|sabado|domingo|dia|as|a\s+partir|meio|meia|\d)\b))/i,
      0,
    );
    if (withMark) {
      const b = findFrom(s, BOUNDARY_RE, withMark.end);
      title = tidyTitle(sliceOrig(text, f, withMark.index, b ? b.index : s.length));
    }
  }
  if (!title) {
    // "marca um serviço na agenda…" / "adiciona uma consulta…" → use the noun.
    if (/\breuniao\b/.test(s)) title = "Reunião";
    else if (/\bconsulta\b/.test(s)) title = "Consulta";
    else if (/\bservico\b/.test(s)) title = "Serviço";
    else if (/\bhorario\b/.test(s)) title = "Compromisso";
    else if (/\bcompromisso\b/.test(s)) title = "Compromisso";
    else if (/\blembrete\b/.test(s)) title = "Lembrete";
    else title = "Evento";
  }
  title = title.charAt(0).toUpperCase() + title.slice(1);
  if (title.length > 80) title = title.slice(0, 78).trimEnd() + "…";

  let details = "";
  const detMarker = findFrom(s, /\b(?:detalhes|descricao|dizendo(?:\s+que)?|falando(?:\s+que)?|pauta|sobre)\b\s*:?\s*/i, 0);
  if (detMarker) {
    let end = s.length;
    if (s.slice(detMarker.index, detMarker.end).startsWith("sobre")) {
      const b = findFrom(s, BOUNDARY_RE, detMarker.end);
      if (b) end = b.index;
    }
    details = cleanText(sliceOrig(text, f, detMarker.end, end)).replace(/^que\s+/i, "");
  }
  return {
    kind: "calendar",
    title,
    details: details.slice(0, 400),
    start: when.start.getTime(),
    end: when.end.getTime(),
    allDay: when.allDay,
    whenLabel: when.whenLabel,
  };
}

// ── URLs (official compose/template pages; user confirms before anything happens)

export function gmailComposeUrl(a: EmailAction): string {
  return (
    "https://mail.google.com/mail/?view=cm&fs=1" +
    `&to=${encodeURIComponent(a.to)}` +
    `&su=${encodeURIComponent(a.subject)}` +
    `&body=${encodeURIComponent(a.body)}`
  );
}

function gcalUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function gcalLocalDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

export function calendarTemplateUrl(a: CalendarAction): string {
  let dates: string;
  if (a.allDay) {
    const end = new Date(a.start);
    end.setDate(end.getDate() + 1);
    dates = `${gcalLocalDay(a.start)}/${gcalLocalDay(end.getTime())}`;
  } else {
    dates = `${gcalUtc(a.start)}/${gcalUtc(a.end)}`;
  }
  return (
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    `&text=${encodeURIComponent(a.title)}` +
    `&dates=${dates}` +
    `&details=${encodeURIComponent(a.details)}`
  );
}
