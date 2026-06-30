// All environment + configuration in one place (NFR-3). Everything else reads
// from this module, never directly from process.env.
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveCanvasCommand(): { command: string; args: string[] } {
  const override = process.env.CANVAS_MCP_COMMAND;
  if (override) {
    const args = process.env.CANVAS_MCP_ARGS
      ? process.env.CANVAS_MCP_ARGS.split(/\s+/).filter(Boolean)
      : [];
    return { command: override, args };
  }
  // Default: the existing CanvasMCP launcher, repo-relative. `src` and the
  // built `dist` both sit one level under server/, so three ups reach Recipes/.
  return {
    command: path.resolve(__dirname, "../../../CanvasMCP/.venv/bin/canvas-mcp"),
    args: [],
  };
}

export const config = {
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? "",
  anthropicAuthToken: process.env.ANTHROPIC_AUTH_TOKEN ?? "",
  anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL ?? "",
  model: process.env.MODEL ?? "claude-opus-4-8",
  maxTokens: Number(process.env.MAX_TOKENS ?? 16000),
  port: Number(process.env.PORT ?? 3000),
  // When set, the CanvasClient connects to a CanvasMCP HTTP server
  // (StreamableHTTP) at this URL instead of spawning a stdio `canvas-mcp`
  // child. Lets you run CanvasMCP standalone (e.g. `fastmcp run server.py` on
  // :8000) and point the backend at it — more robust than the stdio child.
  canvasHttpUrl: process.env.CANVAS_MCP_URL ?? "",
  canvas: resolveCanvasCommand(),
  // The single markdown document both the editor and the agent edit. Auto-created
  // on session load; overridable via SESSION_DOC.
  sessionDocName: process.env.SESSION_DOC ?? "session.md",
  // Live collaboration (Hocuspocus/Yjs). When enabled, the ws server shares the
  // same :3000 http server at `collabPath`; disable to fall back to the
  // pull-based single-user editor (no regression).
  collabEnabled: process.env.COLLAB_ENABLED !== "false",
  collabPath: process.env.COLLAB_PATH ?? "/collaboration",
  collabDebounceMs: Number(process.env.COLLAB_DEBOUNCE_MS ?? 2000),
  // Agent per-session conversation memory. The agent loop keeps the running
  // conversation in memory (see agent.ts) keyed by session doc name. When the
  // last turn's input tokens cross `agentContextLimit * agentSummarizeRatio`,
  // the history is replaced with a model-generated summary plus the current
  // document snapshot — so a long session compacts itself before overflowing
  // the context window. Conservative defaults for the local gateway; tunable.
  agentContextLimit: Number(process.env.AGENT_CONTEXT_LIMIT_TOKENS ?? 100000),
  agentSummarizeRatio: Number(process.env.AGENT_SUMMARIZE_RATIO ?? 0.8),
};

export function assertConfig(): void {
  // Real Anthropic: ANTHROPIC_API_KEY. A compatible gateway: ANTHROPIC_AUTH_TOKEN
  // and/or ANTHROPIC_BASE_URL. A no-auth local gateway (e.g. Ollama) only needs
  // ANTHROPIC_BASE_URL — we then pass a dummy key the gateway ignores.
  if (
    !config.anthropicApiKey &&
    !config.anthropicAuthToken &&
    !config.anthropicBaseUrl
  ) {
    throw new Error(
      "No Anthropic credentials or base URL found. Set ANTHROPIC_API_KEY (for api.anthropic.com), or ANTHROPIC_BASE_URL for a compatible local gateway (e.g. `npm run dev:local`).",
    );
  }
}