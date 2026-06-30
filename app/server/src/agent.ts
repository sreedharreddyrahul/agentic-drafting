// The agentic loop (NFR-2: follows Anthropic's documented manual streaming
// tool-use loop). Knows nothing about HTTP (NFR-4); it emits Action events to a
// callback the caller wires to SSE.
import Anthropic from "@anthropic-ai/sdk";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import type { CanvasClient } from "./canvasClient.js";
import type { Collab } from "./collab.js";
import { config } from "./config.js";
import type { Action } from "./types.js";

type Emit = (action: Action) => void;

const MAX_STEPS = 25;

const SYSTEM_PROMPT = [
  "You are AgenticDrafting, a drafting agent. You edit versioned documents",
  "through the CanvasMCP tools provided (create_document, get_document,",
  "list_documents, update_document, apply_patch, list_revisions, get_revision,",
  "diff, revert).",
  "",
  "Plan with thinking, then call the appropriate canvas tool. Prefer apply_patch",
  "for small targeted edits and update_document for full rewrites. Read a",
  "document before editing it. When the task is complete, briefly summarize what",
  "you created or changed.",
].join("\n");

const SUMMARY_PROMPT = [
  "You are summarizing an in-progress drafting conversation between a user and",
  "an editing agent. Produce a concise prose summary that captures: the user's",
  "goals and requests so far, what edits were made to the document (sections",
  "added/changed, rough content), key decisions, and any open tasks. Omit",
  "verbatim tool I/O — keep only what the next turn needs to stay coherent.",
].join("\n");

// In-memory per-session conversation memory (NFR: "in memory session"). NOT
// persisted — cleared on server restart, so a fresh turn after a restart has no
// memory. Keyed by session doc name (the `?s=` id). A soft cap bounds memory
// across many sessions (drop oldest, Map iterates in insertion order).
const MAX_SESSIONS = 64;
const sessions = new Map<
  string,
  { messages: Anthropic.MessageParam[]; lastInputTokens: number }
>();

type SessionRec = { messages: Anthropic.MessageParam[]; lastInputTokens: number };

// Mutating tools gated behind a human accept/reject before they execute. The
// loop pauses after emitting the tool_use and awaits a decision from the
// /api/tool_decision endpoint (resolveToolDecision). Read-only tools run now.
const APPROVAL_TOOLS = new Set([
  "update_document",
  "create_document",
  "apply_patch",
  "revert",
]);

// Pending approvals keyed by `${sessionDocName}:${toolUseId}` — the toolUseId is
// Anthropic-generated (unique per call); the session prefix avoids any
// cross-session collision. The resolver unblocks the paused loop.
const pendingApprovals = new Map<string, (d: "accept" | "reject") => void>();

/** Resolve a pending tool approval from the /api/tool_decision endpoint.
 *  Returns whether a matching pending approval was found. */
export function resolveToolDecision(
  session: string,
  toolUseId: string,
  decision: "accept" | "reject",
): boolean {
  const key = `${session}:${toolUseId}`;
  const resolve = pendingApprovals.get(key);
  if (!resolve) return false;
  pendingApprovals.delete(key);
  resolve(decision);
  return true;
}

/** On abort, strip this turn's tail off the session history so the next turn
 *  starts clean — never leave an orphaned tool_use (which would error the next
 *  request) or a dangling user prompt. Pops trailing tool_result/assistant
 *  pairs, any orphaned assistant, then the turn's user prompt; stops at the
 *  prior turn's boundary (the `break` keeps a compaction summary-user intact). */
function cleanupAbortedTurn(messages: Anthropic.MessageParam[]): void {
  while (messages.length > 0) {
    const last = messages[messages.length - 1];
    if (last.role === "user" && Array.isArray(last.content)) {
      const prev = messages[messages.length - 2];
      if (prev?.role === "assistant") messages.length -= 2;
      else messages.length -= 1;
      continue;
    }
    if (last.role === "assistant") {
      messages.length -= 1;
      continue;
    }
    if (last.role === "user" && typeof last.content === "string") {
      messages.length -= 1;
      break;
    }
    break;
  }
}

/** Drop `thinking` blocks from an assistant turn before persisting it. Thinking
 *  is the biggest token hog, isn't needed for future-turn context (the model
 *  regenerates it), and never carries tool_use blocks we must preserve. */
function stripThinking(
  content: Anthropic.ContentBlock[],
): Anthropic.ContentBlock[] {
  return content.filter((b) => b.type !== "thinking");
}

/** One non-streaming summarization call over the running history. Its input is
 *  ~the current context size, which is why compaction triggers at
 *  `agentSummarizeRatio` (<1.0) of the limit — headroom for this call. */
async function summarize(
  client: Anthropic,
  messages: Anthropic.MessageParam[],
): Promise<string> {
  const res = await client.messages.create({
    model: config.model,
    max_tokens: 2000,
    system: SUMMARY_PROMPT,
    messages: [
      ...messages,
      {
        role: "user",
        content:
          "Produce a concise summary: the user's goals, what edits were made to the document, key decisions, and any open tasks.",
      },
    ],
  });
  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  return text;
}

export async function runAgent(
  message: string,
  canvas: CanvasClient,
  emit: Emit,
  sessionDocName: string,
  collab?: Collab,
  signal?: AbortSignal,
): Promise<void> {
  const system = `${SYSTEM_PROMPT}\n\nYou are editing the document "${sessionDocName}". Use the canvas tools to read and change that document.`;
  // Auth: prefer an explicit API key, then an auth token, then (for a no-auth
  // local gateway) a dummy key the gateway ignores. assertConfig guarantees one
  // of these paths applies.
  const client = new Anthropic({
    baseURL: config.anthropicBaseUrl || undefined,
    ...(config.anthropicApiKey
      ? { apiKey: config.anthropicApiKey }
      : config.anthropicAuthToken
        ? { authToken: config.anthropicAuthToken }
        : { apiKey: "dummy" }),
  });
  const tools = bridgeTools(canvas.listTools());

  // Load (or create) this session's running conversation. `messages` is the
  // live accumulator — mutated in place across steps, so it stays aliased to
  // `rec.messages` and the map entry sees every change.
  let rec: SessionRec =
    sessions.get(sessionDocName) ?? { messages: [], lastInputTokens: 0 };
  if (!sessions.has(sessionDocName)) {
    if (sessions.size >= MAX_SESSIONS) {
      // Drop the oldest session to bound memory.
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    sessions.set(sessionDocName, rec);
  }
  const messages = rec.messages;

  // Compaction gate: between turns, if the prior turn's input tokens have
  // crossed the threshold, replace the entire history with a summary + the
  // current document snapshot. Wholesale replacement (not truncation) sidesteps
  // the Anthropic constraint that a tool_use block can't survive without its
  // tool_result. Note: compaction is between turns only — a single turn with
  // many tool steps can still grow within a turn (bounded by MAX_STEPS).
  if (
    rec.lastInputTokens >=
    config.agentContextLimit * config.agentSummarizeRatio
  ) {
    try {
      const liveMd = collab
        ? (await collab.getLiveMarkdown(sessionDocName)).content
        : (await canvas.getDocument(sessionDocName)).content;
      const tokensBefore = rec.lastInputTokens;
      const summary = await summarize(client, messages);
      messages.length = 0;
      messages.push({
        role: "user",
        content: `<prior-conversation-summary>\n${summary}\n</prior-conversation-summary>\n\n<current-document>\n${liveMd}\n</current-document>`,
      });
      rec.lastInputTokens = 0;
      emit({ type: "summarized", summary, tokensBefore });
    } catch (e) {
      // Summarization failed — keep the full history and proceed; the next
      // turn may still fit, and we don't want a summary error to abort the run.
      emit({
        type: "error",
        message: `Summarization failed: ${(e as Error).message}`,
      });
    }
  }

  // Track this turn's accumulated context size locally; commit to the session
  // record only on a clean end_turn. On abort we discard it (and the turn's
  // tail via cleanupAbortedTurn), so the record reflects the prior turn.
  let lastInputTokens = rec.lastInputTokens;

  messages.push({ role: "user", content: message });

  // When collab is live, route session-doc reads/writes through the live Yjs
  // doc so agent edits broadcast to all users and the agent reads fresh live
  // content. History tools (list_revisions/get_revision/diff/list_documents)
  // and non-session docs still go straight to Canvas.
  const intercepted = new Set([
    "update_document",
    "create_document",
    "apply_patch",
    "revert",
    "get_document",
  ]);
  async function dispatchTool(
    name: string,
    input: Record<string, unknown>,
  ): Promise<{ content: string; isError: boolean }> {
    const docName = typeof input.name === "string" ? input.name : null;
    if (collab && docName === sessionDocName && intercepted.has(name)) {
      if (name === "get_document") {
        const { revisionId, content } = await collab.getLiveMarkdown(sessionDocName);
        return {
          content: JSON.stringify({ revision_id: revisionId, content }),
          isError: false,
        };
      }
      return collab.applyAgentWrite(sessionDocName, name, input);
    }
    return canvas.callTool(name, input);
  }

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (signal?.aborted) {
      cleanupAbortedTurn(messages);
      return;
    }
    emit({ type: "step_start", step });

    const stream = client.messages.stream(
      {
        model: config.model,
        max_tokens: config.maxTokens,
        thinking: { type: "adaptive", display: "summarized" },
        system,
        tools,
        messages,
      },
      { signal },
    );

    let msg: Anthropic.Message | undefined;
    try {
      for await (const event of stream) {
        if (event.type !== "content_block_delta") continue;
        const d = event.delta;
        if (d.type === "thinking_delta") {
          emit({ type: "thinking", text: d.thinking });
        } else if (d.type === "text_delta") {
          emit({ type: "text_delta", text: d.text });
        }
      }
      msg = await stream.finalMessage();
    } catch (e) {
      if (signal?.aborted) {
        cleanupAbortedTurn(messages);
        return;
      }
      throw e;
    }
    if (!msg) return;
    emit({ type: "step_end", step });
    // Track accumulated context size for this turn; commit on end_turn below.
    lastInputTokens = msg.usage.input_tokens;

    if (signal?.aborted) {
      cleanupAbortedTurn(messages);
      return;
    }

    if (msg.stop_reason === "end_turn") {
      // Persist the assistant reply (thinking stripped) so the next turn in
      // this session can recall it — without this, memory would lose replies.
      messages.push({ role: "assistant", content: stripThinking(msg.content) });
      rec.lastInputTokens = lastInputTokens;
      emit({
        type: "done",
        stopReason: msg.stop_reason,
        usage: {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
        },
      });
      return;
    }

    if (msg.stop_reason === "pause_turn") {
      // Server-side tool hit its iteration limit; re-send the assistant turn.
      messages.push({ role: "assistant", content: stripThinking(msg.content) });
      if (signal?.aborted) {
        cleanupAbortedTurn(messages);
        return;
      }
      continue;
    }

    const toolUses = msg.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
    );

    if (toolUses.length === 0) {
      // No tool to run and not end_turn (e.g. refusal / unknown stop) — bail.
      emit({
        type: "error",
        message: `Unexpected stop_reason "${msg.stop_reason}" with no tool calls.`,
      });
      return;
    }

    messages.push({ role: "assistant", content: stripThinking(msg.content) });

    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const tu of toolUses) {
      if (signal?.aborted) {
        // Drop the orphaned assistant tool_use (no matching results) and stop.
        cleanupAbortedTurn(messages);
        return;
      }
      const requiresApproval = APPROVAL_TOOLS.has(tu.name);
      emit({
        type: "tool_use",
        id: tu.id,
        name: tu.name,
        input: tu.input,
        requiresApproval,
      });
      if (requiresApproval) {
        // Pause the loop until the user accepts or rejects via
        // /api/tool_decision. Abort (stop/disconnect) resolves "reject" so the
        // signal?.aborted check below cleans up without a dangling pending entry.
        const decision = await new Promise<"accept" | "reject">((resolve) => {
          const key = `${sessionDocName}:${tu.id}`;
          pendingApprovals.set(key, resolve);
          signal?.addEventListener(
            "abort",
            () => {
              if (pendingApprovals.delete(key)) resolve("reject");
            },
            { once: true },
          );
        });
        if (signal?.aborted) {
          cleanupAbortedTurn(messages);
          return;
        }
        if (decision === "reject") {
          // Feed the rejection back to the model so it can react (try again /
          // ask / stop). isError pairs the tool_result with the tool_use.
          const content = "User rejected this tool call.";
          emit({
            type: "tool_result",
            id: tu.id,
            content,
            isError: true,
            rejected: true,
          });
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content,
            is_error: true,
          });
          continue;
        }
      }
      let result: { content: string; isError: boolean };
      try {
        result = await dispatchTool(tu.name, tu.input as Record<string, unknown>);
      } catch (e) {
        result = { content: String((e as Error).message ?? e), isError: true };
      }
      emit({
        type: "tool_result",
        id: tu.id,
        content: result.content,
        isError: result.isError,
      });
      toolResults.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: result.content,
        is_error: result.isError,
      });
    }
    messages.push({ role: "user", content: toolResults });
  }

  // Exhausted MAX_STEPS with a valid (if long) history — commit the token count
  // so the next turn's compaction gate sees the real context size.
  rec.lastInputTokens = lastInputTokens;
  emit({ type: "error", message: `Exceeded ${MAX_STEPS} agent steps.` });
}

// FR-2: each CanvasMCP tool maps 1:1 to an Anthropic tool definition — no
// duplicated/hardcoded schemas.
function bridgeTools(mcpTools: McpTool[]): Anthropic.Tool[] {
  return mcpTools.map((t) => ({
    name: t.name,
    description: t.description ?? t.name,
    input_schema:
      (t.inputSchema as Anthropic.Tool.InputSchema) ?? {
        type: "object",
        properties: {},
      },
  }));
}