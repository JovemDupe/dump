// Local OpenAI-compatible proxy for the OpenCode Go gateway.
//
// FreeFall can talk to any /v1/chat/completions server, but OpenCode Go
// requires an `x-opencode-session` header that FreeFall has no way to send.
// This proxy adds it (and the key) and forwards, so FreeFall can point at
// http://127.0.0.1:<port>/v1 and use the OpenCode models.
//
// Run:  node scripts/opencode-proxy.mjs
// Env:  OPENCODE_GO_API_KEY (required), OPENCODE_GO_BASE_URL (optional),
//       OPENCODE_PROXY_PORT (optional, default 20129).

import http from "node:http";

const PORT = Number(process.env.OPENCODE_PROXY_PORT || 20129);
const UPSTREAM = (process.env.OPENCODE_GO_BASE_URL || "https://opencode.ai/inference/go/openai/v1").replace(/\/+$/, "");
const KEY = process.env.OPENCODE_GO_API_KEY || "";
// One stable id per proxy run: the gateway uses it for routing and caching.
const SESSION = `ses_dump_proxy_${process.pid}`;

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url || !req.url.includes("/chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "only POST /v1/chat/completions" } }));
    return;
  }
  if (!KEY) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "OPENCODE_GO_API_KEY is not set" } }));
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const upstream = await fetch(`${UPSTREAM}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${KEY}`,
        "user-agent": "dump/0.1",
        "x-opencode-session": SESSION,
      },
      body: Buffer.concat(chunks),
    });
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") || "application/json",
    });
    if (!upstream.body) {
      res.end();
      return;
    }
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (err) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: String(err) } }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`opencode-proxy on http://127.0.0.1:${PORT}/v1 -> ${UPSTREAM}`);
});
