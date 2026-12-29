// Pilot Phase B (Modo Guia / sombra): the vision model answers with simple
// drawing commands that the transparent overlay shows on top of the screen.
// Nothing here clicks or types — Guide only points at things.

export type GuideCommand =
  | { kind: "point"; x: number; y: number }
  | { kind: "circle"; x: number; y: number; r: number }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "say"; text: string }
  | { kind: "done"; text: string };

/** A drawing mark in normalized screen coordinates (0..1), drawn by the overlay. */
export interface PilotMark {
  kind: "point" | "circle" | "arrow" | "say";
  nx?: number;
  ny?: number;
  nx2?: number;
  ny2?: number;
  nr?: number;
  text?: string;
}

/** Instructions for the planner model: command-only reply, never claims to click. */
export function pilotSystemPrompt(frameW: number, frameH: number): string {
  return [
    `Você é o piloto visual do Dump em MODO GUIA (sombra): você OLHA a captura da tela (${frameW}x${frameH} px) e APONTA onde o usuário deve clicar ou olhar.`,
    "Você NUNCA clica, digita, abre nada nem executa comandos — só desenha marcações na tela.",
    "Responda APENAS comandos, um por linha, sem markdown, sem explicações fora dos comandos:",
    `point X Y — marcador pulsante no ponto (X,Y em pixels da captura, 0..${frameW} e 0..${frameH})`,
    "circle X Y R — círculo em volta do alvo (X,Y centro, R raio em pixels)",
    "arrow X1 Y1 X2 Y2 — seta de (X1,Y1) até (X2,Y2)",
    'say "texto curto" — fala do Mochi (até 120 caracteres)',
    'done "resumo" — frase final quando pode concluir',
    "Regras: no máximo 5 comandos; use say/done para explicar; se não achar o alvo, diga com say/done; nunca afirme que clicou; textos em português do Brasil.",
    "Precisão:",
    "- Se o usuário pedir onde está / onde clicar / como abrir um app, ícone, botão ou item que JÁ está visível na tela, aponte DIRETO nele com point (ou circle) — não mande pesquisar ou digitar como alternativa.",
    "- Marque só o que você tem certeza que está visível na captura; não invente atalhos. No máximo 2 marcações de posição (point/circle/arrow).",
    "- As coordenadas são em pixels da captura (0..W, 0..H); estime com cuidado o centro do alvo (ex.: a barra de tarefas fica no rodapé, ícones são pequenos).",
  ].join("\n");
}

const NUM = "(-?\\d+(?:\\.\\d+)?)";
const POINT_RE = new RegExp(`^point\\s+${NUM}\\s+${NUM}`, "i");
const CIRCLE_RE = new RegExp(`^circle\\s+${NUM}\\s+${NUM}\\s+${NUM}`, "i");
const ARROW_RE = new RegExp(`^arrow\\s+${NUM}\\s+${NUM}\\s+${NUM}\\s+${NUM}`, "i");
const SAY_RE = /^(say|done)\b[:\s-]*(.*)$/i;

/** Parse a model reply (one command per line) into drawing commands. */
export function parseGuideCommands(raw: string): GuideCommand[] {
  const out: GuideCommand[] = [];
  for (const original of raw.split(/\r?\n/)) {
    let line = original.trim();
    if (!line || line.startsWith("```")) continue;
    line = line
      .replace(/^[-*•>]+\s*/, "")
      .replace(/^\d+[.)]\s*/, "")
      .replace(/^`+|`+$/g, "")
      .trim();
    if (!line) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(POINT_RE))) {
      out.push({ kind: "point", x: Number(m[1]), y: Number(m[2]) });
    } else if ((m = line.match(CIRCLE_RE))) {
      out.push({ kind: "circle", x: Number(m[1]), y: Number(m[2]), r: Number(m[3]) });
    } else if ((m = line.match(ARROW_RE))) {
      out.push({ kind: "arrow", x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) });
    } else if ((m = line.match(SAY_RE))) {
      const kind = m[1].toLowerCase() as "say" | "done";
      const text = (m[2] ?? "")
        .trim()
        .replace(/^["“”'‘’]+|["“”'‘’]+$/g, "")
        .trim();
      if (text) out.push({ kind, text });
    }
  }
  return out;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Convert pixel commands (capture frame size) to normalized overlay marks. */
export function normalizeGuideCommands(commands: GuideCommand[], frameW: number, frameH: number): PilotMark[] {
  const w = Math.max(1, frameW);
  const h = Math.max(1, frameH);
  const marks: PilotMark[] = [];
  for (const c of commands) {
    if (c.kind === "point") {
      marks.push({ kind: "point", nx: clamp01(c.x / w), ny: clamp01(c.y / h) });
    } else if (c.kind === "circle") {
      marks.push({
        kind: "circle",
        nx: clamp01(c.x / w),
        ny: clamp01(c.y / h),
        nr: Math.max(0.005, Math.min(0.5, Math.abs(c.r) / w)),
      });
    } else if (c.kind === "arrow") {
      marks.push({
        kind: "arrow",
        nx: clamp01(c.x1 / w),
        ny: clamp01(c.y1 / h),
        nx2: clamp01(c.x2 / w),
        ny2: clamp01(c.y2 / h),
      });
    } else {
      marks.push({ kind: "say", text: c.text.slice(0, 160) });
    }
  }
  return marks;
}

// ── Zoom refinement (2nd pass): precise localization over an upscaled crop ──

export interface ZoomCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ZoomFrameInfo {
  x: number;
  y: number;
  cropW: number;
  cropH: number;
  width: number;
  height: number;
}

/**
 * Prompt for the zoom pass: the model sees only an upscaled crop of the full
 * capture and must give the exact point of the target inside it (or notfound).
 */
export function pilotZoomPrompt(
  frameW: number,
  frameH: number,
  crop: ZoomCrop,
  zoomW: number,
  zoomH: number,
): string {
  const factor = crop.w > 0 ? zoomW / crop.w : 1;
  return [
    `Esta imagem é uma AMPLIAÇÃO (~${factor.toFixed(1)}x) de um recorte da captura de tela original (${frameW}x${frameH} px).`,
    `O recorte corresponde à região x=${crop.x}..${crop.x + crop.w}, y=${crop.y}..${crop.y + crop.h} da captura original e está exibido aqui em ${zoomW}x${zoomH} px.`,
    "Você é o piloto visual do Dump em MODO GUIA. Você NUNCA clica, digita nem usa ferramentas — apenas aponta.",
    "A tela cheia já foi analisada e o palpite inicial pode ter errado por alguns pixels (ex.: marcar a pasta do Explorador em vez do Chrome ao lado).",
    "Sua tarefa: localizar com precisão EXTREMA o elemento exato que atende ao pedido do usuário nesta ampliação.",
    "Olhe o desenho, as cores e o ícone de cada elemento — vizinhos parecidos NÃO servem.",
    "Responda APENAS, uma instrução por linha, sem markdown:",
    `- point X Y — pixels DESTA imagem ampliada (0..${zoomW}, 0..${zoomH}), no centro exato do elemento que atende ao pedido, se ele estiver visível nesta ampliação;`,
    '- say "texto curto" — o que você encontrou nesse ponto (para conferência);',
    "- notfound — se o elemento pedido NÃO estiver visível nesta ampliação.",
  ].join("\n");
}

export interface ZoomReply {
  found: boolean;
  x?: number;
  y?: number;
  say?: string;
}

/** Parse a zoom-pass reply: the first `point X Y` wins; otherwise not found. */
export function parseZoomReply(raw: string): ZoomReply {
  const cmds = parseGuideCommands(raw);
  const pt = cmds.find((c): c is Extract<GuideCommand, { kind: "point" }> => c.kind === "point");
  const say = cmds.find((c): c is Extract<GuideCommand, { kind: "say" }> => c.kind === "say");
  if (pt) return { found: true, x: pt.x, y: pt.y, say: say?.text };
  return { found: false, say: say?.text };
}

/** Convert a point in the zoomed image back to full-capture pixel coordinates. */
export function unzoomPoint(zoom: ZoomFrameInfo, px: number, py: number): { x: number; y: number } {
  const sx = zoom.width > 0 ? zoom.cropW / zoom.width : 1;
  const sy = zoom.height > 0 ? zoom.cropH / zoom.height : 1;
  return { x: zoom.x + px * sx, y: zoom.y + py * sy };
}

export interface GuideTarget {
  /** Index into the commands array. */
  index: number;
  kind: "point" | "circle" | "arrow";
  /** Guessed location in capture pixels (arrow uses the tip x2,y2). */
  x: number;
  y: number;
}

/** Pointer marks whose location should be refined by the zoom pass (points, then circles, then arrow tips). */
export function guideTargets(commands: GuideCommand[], max = 2): GuideTarget[] {
  const out: GuideTarget[] = [];
  const kinds = ["point", "circle", "arrow"] as const;
  for (const kind of kinds) {
    for (let i = 0; i < commands.length && out.length < max; i++) {
      const c = commands[i];
      if (out.some((t) => t.index === i)) continue;
      if (kind === "point" && c.kind === "point") out.push({ index: i, kind, x: c.x, y: c.y });
      else if (kind === "circle" && c.kind === "circle") out.push({ index: i, kind, x: c.x, y: c.y });
      else if (kind === "arrow" && c.kind === "arrow") out.push({ index: i, kind, x: c.x2, y: c.y2 });
    }
  }
  return out;
}

export interface ZoomRefinement {
  found: boolean;
  x?: number;
  y?: number;
}

/**
 * Apply zoom results to the full-pass commands: verified targets get the exact
 * zoomed coordinates; rejected guesses are dropped when at least one other
 * target was verified (if nothing was verified, keep the originals as fallback).
 */
export function applyZoomRefinements(
  commands: GuideCommand[],
  targets: GuideTarget[],
  results: ZoomRefinement[],
): GuideCommand[] {
  const byIndex = new Map<number, ZoomRefinement>();
  targets.forEach((t, i) => {
    const r = results[i];
    if (r) byIndex.set(t.index, r);
  });
  const isFound = (r: ZoomRefinement | undefined): r is ZoomRefinement & { x: number; y: number } =>
    !!r && r.found && typeof r.x === "number" && Number.isFinite(r.x) && typeof r.y === "number" && Number.isFinite(r.y);
  const anyFound = targets.some((_t, i) => isFound(results[i]));
  const out: GuideCommand[] = [];
  for (let i = 0; i < commands.length; i++) {
    const c = commands[i];
    const r = byIndex.get(i);
    if (!r) {
      out.push(c);
      continue;
    }
    if (!isFound(r)) {
      if (!anyFound) out.push(c); // nothing verified → keep the original guess
      continue; // verified another target → this guess was wrong, drop it
    }
    if (c.kind === "point") out.push({ ...c, x: r.x, y: r.y });
    else if (c.kind === "circle") out.push({ ...c, x: r.x, y: r.y });
    else if (c.kind === "arrow") out.push({ ...c, x2: r.x, y2: r.y });
    else out.push(c);
  }
  return out;
}

// ── Guide intent detection (typed questions that should open Modo Guia) ────

function foldForMatch(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const GUIDE_PATTERNS: RegExp[] = [
  // "onde clico…", "onde eu aperto…", "aonde clico pra…"
  /\b(onde|aonde)\b[^.!?\n]{0,40}\b(clico|clica|clicar|clique|aperto|apertar|toco|tocar|digito|digitar)\b/,
  // "clico onde…", "clico em que lugar…"
  /\b(clico|clica|clicar|clique|aperto|apertar)\b[^.!?\n]{0,40}\b(onde|aonde|em que|em qual|qual)\b/,
  // "o que clico…", "que botão eu aperto…"
  /\b(o que|que)\b\s+(eu\s+)?(clico|aperto|toco)\b/,
  // "qual botão clico…", "em que lugar clico…"
  /\b(em que|em qual|qual|que)\s+(lugar|canto|parte|aba|botao|icone|menu|link|caminho|opcao|item)\b[^.!?\n]{0,40}\b(clico|clica|clicar|clique|aperto|abre|abrir)\b/,
  // "onde fica o botão…", "cadê o menu…", "onde está o ícone…"
  /\b(onde|aonde|cade)\b[^.!?\n]{0,40}\b(tela|janela|aqui|nessa|nesta|nesse|neste|barra de tarefas|menu|botao|icone|configuracoes)\b/,
  // "onde está o Chrome…?", "onde fica o WhatsApp…?", "onde estão os ícones do Chrome?"
  /\b(onde|aonde)\b[^.!?\n]{0,25}\b(esta|estao|fica|ficam|ta|tah|aparece|aparecem|encontro|acho)\b[^.!?\n]{0,25}\b(chrome|firefox|edge|navegador|whatsapp|telegram|spotify|explorer|explorador|discord|steam|roblox|instagram|calculadora|bloco de notas)\b/,
  // "cadê o Chrome?", "cade o explorer?"
  /\bcade\b[^.!?\n]{0,25}\b(chrome|firefox|edge|navegador|whatsapp|telegram|spotify|explorer|explorador|discord|steam|roblox|instagram|calculadora|bloco de notas)\b/,
  // "me mostra onde…", "pode apontar como…"
  /\b(me (mostra|mostre|aponta|aponte|indica|indique|ensina|ensine)|pode (mostrar|apontar|indicar|ensinar)|quero ver)\b[^.!?\n]{0,30}\b(onde|como|qual)\b/,
  // "como faço pra abrir as configurações do windows?", "como abro o chrome?"
  /\bcomo\b[^.!?\n]{0,50}\b(abro|abrir|clico|clicar|clica|aperto|apertar|chego|chegar|encontro|encontrar|acho|achar)\b[^.!?\n]{0,50}\b(configuracoes|botao|icone|menu|barra de tarefas|tela|janela|navegador|chrome|edge|firefox|whatsapp|telegram|spotify|explorer|gerenciador de tarefas|painel de controle|windows|aqui|nesse|nessa|neste|nesta|no meu pc|no pc|no computador|no app|no aplicativo)\b/,
];

/**
 * True when a chat message asks where to click / how to open something on the
 * screen — those asks should go to Modo Guia (marks on the click-through
 * overlay) instead of the general chat agent.
 */
export function looksLikeGuideQuestion(text: string): boolean {
  const t = foldForMatch(text).trim();
  if (!t) return false;
  return GUIDE_PATTERNS.some((re) => re.test(t));
}
