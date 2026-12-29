// Minimal OpenAI-compatible streaming chat client for the OpenCode Go gateway.

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  /** Plain text, or multimodal parts (text + image_url data URL) for vision models. */
  content: string | ChatContentPart[];
}

export interface StreamChatOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  messages: ChatMessage[];
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
}

/**
 * POSTs a streaming chat/completions request and calls `onDelta` for every
 * content chunk. Resolves with the full assistant reply. Throws on HTTP/parse
 * errors so the caller can surface them.
 */
// The gateway names models without the app's "opencode-go/" prefix, and wants
// a stable x-opencode-session id per client (it answers MissingSessionID
// without one). One id per page load keeps routing and caching coherent.
const SESSION_ID = `ses_dump_${Math.random().toString(36).slice(2, 12)}`;

export async function streamChat(opts: StreamChatOptions): Promise<string> {
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
      "x-opencode-session": SESSION_ID,
    },
    body: JSON.stringify({
      model: opts.model.replace(/^opencode-go\//, ""),
      messages: opts.messages,
      stream: true,
    }),
    signal: opts.signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  if (!res.body) throw new Error("No response body");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return full;
      if (!data) continue;
      try {
        const json = JSON.parse(data) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = json?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          full += delta;
          opts.onDelta(delta);
        }
      } catch {
        // Ignore malformed SSE frames; the stream continues.
      }
    }
  }
  return full;
}
