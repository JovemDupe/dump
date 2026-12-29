// Built-in pills (OpenCode, Claude, Codex, Gemini, GitHub) — defined in code
// and always present in the overview.

export interface PillConfig {
  /** Unique id, e.g. "integration_github" or "agent_claude". */
  id: string;
  /** Display label. */
  name: string;
  /** Hex colour. */
  color: string;
  /** "agent" = coding agent; "integration" = service connected to the island. */
  kind: "agent" | "integration";
  builtin?: boolean;
}

const BUILTIN_PILLS: PillConfig[] = [
  // OpenCode Go is the primary chat provider and always comes first.
  { id: "integration_opencode", name: "OpenCode", color: "#4ade80", kind: "integration", builtin: true },
  { id: "agent_claude", name: "Claude", color: "#d97757", kind: "agent", builtin: true },
  { id: "agent_codex", name: "Codex", color: "#2dd4bf", kind: "agent", builtin: true },
  { id: "agent_gemini", name: "Gemini", color: "#8ab4f8", kind: "agent", builtin: true },
  { id: "integration_github", name: "GitHub", color: "#f5f6f8", kind: "integration", builtin: true },
];

export function pillCatalog(): PillConfig[] {
  return [...BUILTIN_PILLS];
}
