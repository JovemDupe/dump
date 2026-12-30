// Chat model catalog + automatic rotation by request difficulty.
//
// Every model here has a usage limit — including the free tier of DeepSeek
// V4.1 Flash. The free model handles short/quick requests while it lasts;
// harder prompts rotate to the strongest available model, and every use of a
// limited/paid model (and every exhausted limit) is announced as an alert.

export type ModelTier = "free" | "limited" | "paid";
export type RequestLevel = "quick" | "standard" | "deep";

export interface ChatModel {
  /** Model id understood by the OpenCode CLI/API, e.g. "opencode-go/grok-4.7". */
  id: string;
  /** Short display name. */
  name: string;
  tier: ModelTier;
  /** True when the model has a usage quota — including the free tier. */
  limited: boolean;
  /** Explanation shown in the picker and in alerts. */
  note: string;
  /** Capability score: 1 = fast/simple … 3 = strongest. */
  power: number;
  /** True when the model can read images (needed to look at a screenshot). */
  vision: boolean;
}

/** Value of `settings.chatModel` when the difficulty heuristic picks the model. */
export const AUTO_MODEL = "auto";

// OpenCode Go models currently unlimited ("∞") on the user's OpenCode Go:
// used for EVERYTHING related to Dump for now (relax when going public).
export const OPENCODE_GO_PREFIX = "opencode-go/";
export const BEAM_MODEL_ID = "opencode-go/beam-contributor";
export const SUBQ_MODEL_ID = "opencode-go/subq-savant-1.4";
export const ICEMAN_MODEL_ID = "opencode-go/iceman-contributor-free";

/** True for models served only through an OpenCode Go subscription. */
export function isGoModel(model: ChatModel): boolean {
  return model.id.startsWith(OPENCODE_GO_PREFIX);
}

export const BEAM_MODEL: ChatModel = {
  id: BEAM_MODEL_ID,
  name: "Beam Contributor",
  tier: "free",
  limited: false,
  note: "OpenCode Go (beam-contributor): sem limite de uso agora — padrão para texto; não enxerga imagens",
  power: 3,
  vision: false,
};

export const SUBQ_MODEL: ChatModel = {
  id: SUBQ_MODEL_ID,
  name: "SubQ Savant 1.4",
  tier: "free",
  limited: false,
  note: "OpenCode Go (subq-savant-1.4): sem limite de uso agora — enxerga imagens; padrão do Guia/Tela",
  power: 3,
  vision: true,
};

export const ICEMAN_MODEL: ChatModel = {
  id: ICEMAN_MODEL_ID,
  name: "Iceman Contributor Free",
  tier: "free",
  limited: false,
  note: "OpenCode Go (iceman-contributor-free): sem limite de uso agora — não enxerga imagens",
  power: 2,
  vision: false,
};

export const DEFAULT_FREE_MODEL: ChatModel = {
  id: "opencode/deepseek-v4.1-flash-free",
  name: "DeepSeek V4.1 Flash",
  tier: "free",
  limited: true,
  note: "grátis, mas com limite diário de uso (não é ilimitado) — respostas curtas e rápidas; também enxerga imagens",
  power: 1,
  // The OpenCode Zen catalog lists image/png, jpeg, gif and webp input for
  // this free model, so it is also the vision fallback when there is no Go.
  vision: true,
};

export const CHAT_MODELS: ChatModel[] = [
  BEAM_MODEL,
  SUBQ_MODEL,
  ICEMAN_MODEL,
  DEFAULT_FREE_MODEL,
  {
    id: "opencode-go/deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    tier: "limited",
    limited: true,
    note: "incluído no OpenCode Go — sujeito a limite de uso",
    power: 2,
    vision: false,
  },
  {
    id: "opencode-go/qwen4-max",
    name: "Qwen4 Max",
    tier: "limited",
    limited: true,
    note: "incluído no OpenCode Go — sujeito a limite de uso",
    power: 2,
    vision: true,
  },
  {
    id: "opencode-go/gpt-6-luna",
    name: "GPT-6 Luna",
    tier: "limited",
    limited: true,
    note: "incluído no OpenCode Go — sujeito a limite de uso",
    power: 3,
    vision: true,
  },
  {
    id: "opencode-go/grok-4.7",
    name: "Grok 4.7",
    tier: "limited",
    limited: true,
    note: "incluído no OpenCode Go — sujeito a limite de uso",
    power: 3,
    vision: true,
  },
];

export function modelById(id: string): ChatModel | undefined {
  return CHAT_MODELS.find((m) => m.id === id);
}

export function tierLabel(tier: ModelTier, limited = true): string {
  if (tier === "free") return limited ? "Grátis · com limite" : "Grátis · sem limite";
  return tier === "limited" ? "Com limite" : "Pago";
}

// ── Request difficulty heuristic ────────────────────────────────────────────

const QUICK_RE =
  /^(oi+|ol[áa]|bom dia|boa tarde|boa noite|tudo bem|tudo certo|obrigad[oa]|valeu|vlw|ok|okay|certo|beleza|blz|sim|n[ãa]o|hmm+|show|top|boa)[\s!.,?]*$/i;
const SIMPLE_Q_RE =
  /^(qual|quais|quando|onde|quem|que horas|quantos?|como se (escreve|diz)|qual (o|a) (significado|diferen[çc]a|hor[áa]rio))/i;
const HEAVY_RE =
  /(refator|implement|cri(ar|e|ando) (um|uma|o|a)? ?(app|site|api|fun[çc][ãa]o|classe|componente|script|m[óo]dulo|sistema|projeto)|arquitet|debug|corrig|conserte?|stack ?trace|exce[çc][ãa]o|exception|teste|testes|migra|otimiz|performance|seguran[çc]a|banco de dados|sql|regex|algoritmo|integra[çc][ãa]o|analis|compar[ae]r?|expli(que|car|cando)|passo a passo|documenta|planej|projeto|c[óo]digo|script|fun[çc][ãa]o|erro)/i;
const CODE_RE = /(```|function\s|const\s|let\s|class\s|import\s|def\s|=>|<\w+[^>]*>|\{\s*\n|;\s*$)/m;
const MULTI_STEP_RE = /\b(e depois|em seguida|al[ée]m disso|tamb[ée]m|junto com|junto disso|e tamb[ée]m|por fim|depois disso)\b/i;

export interface RequestAssessment {
  level: RequestLevel;
  reason: string;
  score: number;
}

export function assessRequest(text: string, hasContext = false): RequestAssessment {
  const t = text.trim();
  if (QUICK_RE.test(t)) return { level: "quick", reason: "resposta rápida", score: -2 };
  let score = 0;
  const reasons: string[] = [];
  if (t.length > 400) {
    score += 2;
    reasons.push("pedido longo");
  } else if (t.length > 120) {
    score += 1;
    reasons.push("pedido médio");
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim()).length;
  if (lines >= 4) {
    score += 1;
    reasons.push("várias linhas");
  }
  if (CODE_RE.test(t)) {
    score += 2;
    reasons.push("código");
  }
  const heavy = t.match(HEAVY_RE);
  if (heavy) {
    score += 2;
    reasons.push(`tarefa de ${heavy[0].toLowerCase()}`);
  }
  if (MULTI_STEP_RE.test(t)) {
    score += 1;
    reasons.push("vários passos");
  }
  if (hasContext) {
    score += 1;
    reasons.push("arquivo anexado");
  }
  if (score >= 3) return { level: "deep", reason: reasons.join(", ") || "pedido complexo", score };
  if (score >= 1) return { level: "standard", reason: reasons.join(", ") || "pedido médio", score };
  if (SIMPLE_Q_RE.test(t)) return { level: "quick", reason: "pergunta simples", score };
  // Anything short without code/heavy verbs is a quick answer.
  if (t.length <= 80 && lines <= 1) return { level: "quick", reason: "pedido curto", score };
  return { level: "standard", reason: reasons.join(", ") || "pedido médio", score };
}

// ── Auto rotation ───────────────────────────────────────────────────────────

export function pickAutoModel(level: RequestLevel, models: ChatModel[] = CHAT_MODELS): ChatModel {
  const free = models.find((m) => m.tier === "free");
  // An unlimited free-tier model (Beam) handles every request in automatic mode.
  if (free && !free.limited) return free;
  const stronger = models
    .filter((m) => m.tier !== "free")
    .slice()
    .sort((a, b) => a.power - b.power);
  if (level === "quick" && free) return free;
  if (stronger.length === 0) return free ?? DEFAULT_FREE_MODEL;
  // Quick ask while the free tier is in cooldown: fall back to the least
  // powerful available model (it will be warned as a limited model).
  if (level === "quick") return stronger[0];
  if (level === "standard") {
    const mid = stronger.filter((m) => m.power >= 2);
    return mid[0] ?? stronger[stronger.length - 1];
  }
  return stronger[stronger.length - 1];
}

export interface AutoModelChoice {
  model: ChatModel;
  level: RequestLevel;
  reason: string;
  score: number;
}

/** Pick the best-fit model for `text` from the available (non-cooling) models. */
export function autoModelFor(text: string, hasContext = false, models: ChatModel[] = CHAT_MODELS): AutoModelChoice {
  const assessed = assessRequest(text, hasContext);
  return {
    model: pickAutoModel(assessed.level, models),
    level: assessed.level,
    reason: assessed.reason,
    score: assessed.score,
  };
}

// ── Limit detection + temporary cooldown for exhausted models ───────────────

const LIMIT_RE = /(limit|quota|exceed|esgotad|rate.?limit|too many requests|429|usage|credit|billing|insufficient|402|payment|subscription|upgrade)/i;
const UNAVAILABLE_RE =
  /(model unavailable|provider\.no-route|model not found|unknown model|no such model|provider not found|no provider)/i;

/** True when an error message looks like a quota/limit/billing exhaustion. */
export function isLimitError(message: string): boolean {
  return LIMIT_RE.test(message);
}

/** True when OpenCode rejected the model/provider itself (not a usage limit). */
export function isModelUnavailableError(message: string): boolean {
  return !LIMIT_RE.test(message) && UNAVAILABLE_RE.test(message);
}

const MODEL_COOLDOWN_KEY = "dump:chatModelCooldown";
/** How long an exhausted model is skipped by the automatic rotation. */
export const MODEL_COOLDOWN_MS = 6 * 60 * 60 * 1000;

function readCooldowns(now: number): Record<string, number> {
  try {
    const raw = localStorage.getItem(MODEL_COOLDOWN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ts === "number" && now - ts < MODEL_COOLDOWN_MS) out[id] = ts;
    }
    return out;
  } catch {
    return {};
  }
}

/** True while an exhausted model is still in cooldown (skipped by auto mode). */
export function isModelCoolingDown(id: string, now = Date.now()): boolean {
  return readCooldowns(now)[id] != null;
}

/** Remember that `id` just ran out of limit; auto mode skips it for a while. */
export function markModelCoolingDown(id: string, now = Date.now()): void {
  const map = readCooldowns(now);
  map[id] = now;
  try {
    localStorage.setItem(MODEL_COOLDOWN_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

/** Catalog minus models that recently hit their limit (free tier included). */
export function modelsAvailable(now = Date.now()): ChatModel[] {
  const cooling = readCooldowns(now);
  return CHAT_MODELS.filter((m) => cooling[m.id] == null);
}

/**
 * Next model to retry with after `failedId` hit its limit (it must already be
 * in cooldown). A limited/paid failure falls back to the free model when it is
 * still available; a free-tier exhaustion falls back to the least powerful
 * available model (DeepSeek V4 Pro), which the UI warns about.
 */
export function fallbackModel(failedId: string, now = Date.now(), pool?: ChatModel[]): ChatModel | null {
  const failed = modelById(failedId);
  const available = (pool ?? modelsAvailable(now)).filter((m) => m.id !== failedId);
  if (available.length === 0) return null;
  const free = available.find((m) => m.tier === "free");
  if (failed && failed.tier !== "free" && free) return free;
  const sorted = available.slice().sort((a, b) => a.power - b.power);
  return sorted[0] ?? null;
}

// ── Vision model choice (Pilot: looking at a screenshot) ────────────────────

/**
 * Pick a vision-capable model that is not cooling down. Keeps `preferredId`
 * when it can see images; otherwise picks the strongest available vision model.
 */
export function pickVisionModel(
  preferredId?: string | null,
  now = Date.now(),
  models?: ChatModel[],
): ChatModel | undefined {
  const available = (models ?? modelsAvailable(now)).filter((m) => m.vision);
  if (preferredId) {
    const pref = available.find((m) => m.id === preferredId);
    if (pref) return pref;
  }
  // Prefer a vision model without usage limit when one exists.
  const unlimited = available.filter((m) => !m.limited);
  const pool = unlimited.length > 0 ? unlimited : available;
  let best: ChatModel | undefined;
  for (const m of pool) {
    if (!best || m.power > best.power) best = m;
  }
  return best;
}
