// Dump adapter for OpenCode.
//
// Drop this file into ~/.config/opencode/plugins/ (or <project>/.opencode/plugins/)
// and restart OpenCode. It forwards session/tool events to the Dump companion
// (via the dump-hook relay binary) using the same JSON schema the Dump hook
// server already understands, so OpenCode sessions show up as the primary
// "OpenCode" pill in Dump.
//
// The relay binary (dump-hook.exe) must sit next to dump.exe (or be on PATH).
// It reads one JSON object from stdin, forwards it to \\.\pipe\dump-hook and
// prints any reply. If Dump is not running it exits silently.

import { spawn } from "node:child_process";

// Resolve the relay binary next to this plugin's host (OpenCode) — adjust if needed.
const RELAY = process.env.DUMP_HOOK_BIN || "dump-hook";

function forward(payload: Record<string, unknown>) {
  try {
    const child = spawn(RELAY, [], { stdio: ["pipe", "pipe", "ignore"] });
    child.stdin.end(JSON.stringify(payload));
    // Replies (approvals/questions) are handled by Dump's FIFO queue; nothing to do here.
  } catch {
    // Dump not running — ignore.
  }
}

function basePayload(ctx: any, extra: Record<string, unknown> = {}) {
  return {
    hook_event_name: extra.hook_event_name,
    session_id: ctx?.sessionID ?? ctx?.session?.id ?? "opencode-session",
    cwd: ctx?.directory ?? process.cwd(),
    term_program: "opencode",
    bundle_id: "",
    coucou_agent: "opencode",
    ...extra,
  };
}

export default {
  id: "dump-opencode",
  setup() {},
  server: async (ctx: any) => {
    const dir = ctx?.directory;
    return {
      "session.created": async (input: any) => {
        forward(basePayload(ctx, { hook_event_name: "SessionStart", cwd: dir ?? input?.cwd }));
      },
      "session.idle": async (input: any) => {
        forward(basePayload(ctx, { hook_event_name: "Stop", cwd: dir ?? input?.cwd, last_assistant_message: input?.summary }));
      },
      "tool.execute.before": async (input: any) => {
        forward(basePayload(ctx, {
          hook_event_name: "PreToolUse",
          tool_name: input?.tool,
          tool_input: input?.args,
          cwd: dir,
        }));
      },
      "tool.execute.after": async (input: any, output: any) => {
        const failed = !!output?.error;
        forward(basePayload(ctx, {
          hook_event_name: failed ? "PostToolUseFailure" : "PostToolUse",
          tool_name: input?.tool,
          tool_input: input?.args,
          cwd: dir,
          message: output?.error ? String(output.error) : undefined,
        }));
      },
    };
  },
};
