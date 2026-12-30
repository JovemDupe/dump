// Persistent MCP client that keeps the Playwright shared browser alive after
// each OpenCode turn exits. It connects at startup (no browser is opened yet),
// waits for "acquire" lines on stdin (sent by Dump when the agent uses a
// playwright tool) and holds the shared browser context with a browser_tabs call.
import fs from "node:fs";
import readline from "node:readline";

const port = process.argv[2] || "8931";
const logPath = process.argv[3] || "";
const url = `http://127.0.0.1:${port}/mcp`;
const baseHeaders = { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" };

function log(...parts) {
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${parts.map((p) => typeof p === "string" ? p : JSON.stringify(p)).join(" ")}\n`);
  } catch {
    // ignore logging errors
  }
}

let sid = "";
let counter = 100;

function parseMcp(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:")) {
      try { out.push(JSON.parse(trimmed.slice(5).trim())); } catch { /* ignore */ }
    } else if (trimmed.startsWith("{")) {
      try { out.push(JSON.parse(trimmed)); } catch { /* ignore */ }
    }
  }
  return out;
}

async function init() {
  sid = "";
  const res = await fetch(url, {
    method: "POST",
    headers: baseHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "dump-browser-host", version: "1.0" },
      },
    }),
  });
  if (!res.ok) throw new Error("init http " + res.status);
  await res.text();
  const newSid = res.headers.get("mcp-session-id") || "";
  if (!newSid) throw new Error("no mcp-session-id");
  sid = newSid;
  await fetch(url, {
    method: "POST",
    headers: { ...baseHeaders, "mcp-session-id": sid },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
}

async function reset() {
  const old = sid;
  sid = "";
  if (!old) return;
  try {
    await fetch(url, { method: "DELETE", headers: { "mcp-session-id": old } });
  } catch {
    // ignore
  }
}

async function rpc(method, params, id) {
  const res = await fetch(url, {
    method: "POST",
    headers: { ...baseHeaders, "mcp-session-id": sid },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!res.ok) throw new Error("http " + res.status);
  const msgs = parseMcp(await res.text());
  const reply = msgs.find((m) => m && m.id === id);
  if (!reply) throw new Error("no reply for " + method);
  if (reply.error) throw new Error(reply.error.message || JSON.stringify(reply.error));
  return reply.result;
}

async function acquire() {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (!sid) await init();
      const result = await rpc("tools/call", { name: "browser_tabs", arguments: { action: "list" } }, ++counter);
      log("acquire ok", JSON.stringify(result).slice(0, 240));
      return;
    } catch (err) {
      log("acquire err", String(err && err.message || err));
      await reset();
      await new Promise((r) => setTimeout(r, 600));
    }
  }
}

async function ping() {
  if (!sid) return;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { ...baseHeaders, "mcp-session-id": sid },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++counter, method: "tools/list" }),
    });
    if (!res.ok) throw new Error("http " + res.status);
    await res.text();
  } catch (err) {
    log("ping err", String(err && err.message || err));
    await reset();
  }
}

// Handshake with retries while the Playwright MCP server starts.
for (let i = 0; i < 80; i++) {
  try {
    await init();
    log("keeper ready");
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}

let busy = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const cmd = line.trim();
  if (cmd === "acquire") {
    busy = busy.then(() => acquire()).catch((err) => log("queue err", String(err)));
  } else if (cmd === "quit") {
    process.exit(0);
  }
});
setInterval(() => {
  busy = busy.then(() => ping()).catch(() => {});
}, 20000);
process.stdin.on("close", () => process.exit(0));
