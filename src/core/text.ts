// Text hygiene shared by chat rendering and speech.

/**
 * Remove control tokens and leaked prompt artifacts that sometimes show up in
 * chat replies: `@26@`-style markers, `<|channel|>`/`<|message|>` special
 * tokens (everything from the first one on is model bookkeeping, never a real
 * answer), echoed internal instructions, chat-template role markers and stray
 * lone surrogates. Safe to call on any string.
 */
export function stripModelArtifacts(raw: string): string {
  let text = String(raw ?? "");
  // Internal instruction blocks (old builds appended one to the prompt) and
  // any bracketed "Instrução..." leak must never reach the chat or TTS.
  text = text.replace(/\s*\[\s*Instru[cç][aã]o\b[^\]]*\]/gi, "\n\n");
  // Leaked chat-template transcripts look like "ok\n\nuserResponda...\n\n
  // assistantanalysis...". Everything from the first role marker on is bookkeeping,
  // not part of the answer.
  const roleLeak =
    /(?:^|\s)(?:user|assistant|system)(?=[A-ZÀ-Ý]|\s*[:：]|analysis|final|commentary|\s*$)/;
  const rm = roleLeak.exec(text);
  if (rm) text = text.slice(0, rm.index);
  text = text.replace(/^\s*(?:user|assistant|system)\s*:?\s*/i, "");
  const special = text.indexOf("<|");
  if (special !== -1) text = text.slice(0, special);
  text = text.replace(/@(?:\d+|[A-Za-z_][\w-]*)@/g, " ");
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

/** Drop emojis, flags, variation selectors and text emoticons from spoken text. */
export function stripEmoji(raw: string): string {
  let text = String(raw ?? "");
  // Keycap sequences (1️⃣), flags (🇧🇷), tag sequences, skin tones, VS16/ZWJ.
  text = text.replace(/[#*0-9]\uFE0F?\u20E3/g, " ");
  text = text.replace(/[\u{1F1E6}-\u{1F1FF}]{1,2}/gu, " ");
  text = text.replace(/[\u{E0020}-\u{E007F}]/gu, "");
  text = text.replace(/\p{Emoji_Modifier}/gu, "");
  text = text.replace(/[\uFE0E\uFE0F\u200D\u20E3]/g, "");
  // Every pictographic emoji (covers 😊, ❤, 🎉, 👍 and pictographs with no
  // Emoji_Presentation flag).
  text = text.replace(/\p{Extended_Pictographic}/gu, " ");
  // Plain-text emoticons like :) :D ;) <3 — only when standalone.
  text = text.replace(/(^|\s)(?:[:;=8xX][-^o']?[)(DPpOo/\\|3]|<3)(?=$|\s|[.,!?])/g, "$1");
  text = text.replace(/\s+([.,!?;:])/g, "$1");
  text = text.replace(/\s{2,}/g, " ");
  return text.trim();
}
