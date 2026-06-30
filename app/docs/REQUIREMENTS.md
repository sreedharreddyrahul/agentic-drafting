# AgenticDrafting — Requirements

> **Status:** Spec v0.1 — proposed. Living document; iterations update
> `docs/CHANGELOG.md`. Requirements carry stable IDs (`FR-x`, `NFR-x`) that are
> never reused; a change bumps version + notes a changelog entry, not a delete.

## 1. Purpose & vision

AgenticDrafting is an **agent that drives CanvasMCP**. Using the Anthropic SDK,
it runs the documented agentic tool-use loop: it receives a drafting request from
the user, decides which canvas tool to call, executes that tool against the
versioned CanvasMCP store, reads the result, and loops until the task is done.
Every edit the agent makes lands on the real, append-only canvas — so the
revision trail in CanvasMCP *is* the agent's audit log.

A React + TypeScript UI shows the agent's actions live as they happen.

We do not reimplement a canvas; CanvasMCP owns storage, patching, and versioning.
This project owns the agent loop and the UI.

## 2. Scope

**In scope (v1):**
- A TypeScript backend that is both an MCP **client** (to CanvasMCP) and an
  Anthropic SDK **agent** (the agentic tool-use loop, hosted by us).
- Auto-discovery of CanvasMCP's tools at startup — no tool schema is duplicated
  or hardcoded here.
- Streaming each agent action to a React frontend over Server-Sent Events.
- A single chat + live-action-timeline UI.

**Out of scope (v1, revisit later):**
- Authentication, multi-user, multi-tenant isolation.
- Persisting chat history server-side (each request is a fresh conversation).
- A separate documents/revisions REST view in the UI (edits are already surfaced
  in the timeline as tool calls + results).
- Managed Agents / the SDK tool-runner beta (we use the manual loop for
  fine-grained streaming control).
- Branching/merge UI, rich-text editing.

## 3. Glossary

| Term | Meaning |
|------|---------|
| **Agent** | The Anthropic-SDK loop that decides and calls canvas tools. |
| **Action** | One observable step the agent takes: thinking, text, tool call, tool result. |
| **Timeline** | The UI list of Actions, appended live as the run proceeds. |
| **Canvas tool** | A tool exposed by CanvasMCP (create_document, apply_patch, …). |
| **Bridged tool** | A CanvasMCP tool mapped 1:1 into an Anthropic tool definition. |
| **SSE** | Server-Sent Events; the transport from backend to UI for the live Action stream. |

## 4. Functional requirements

### Tool bridging
- **FR-1 Discover canvas tools.** On startup the backend connects to CanvasMCP
  (stdio MCP client) and lists its tools.
- **FR-2 Bridge tools to the model.** Each discovered CanvasMCP tool is exposed
  to Claude as a tool with the same name, description, and input schema — no
  duplication, no hardcoded schemas. New CanvasMCP tools appear automatically.

### Agentic loop
- **FR-3 Streaming loop.** The agent runs the manual tool-use loop with streaming:
  on each iteration it streams thinking and text deltas to the UI, then resolves
  the full message.
- **FR-4 Tool execution.** For each `tool_use` block, the backend calls the
  corresponding CanvasMCP tool via the MCP client and feeds the result back as a
  `tool_result`.
- **FR-5 Termination.** The loop ends when `stop_reason === "end_turn"`. A
  `pause_turn` (server-side tool iteration limit) appends the assistant turn and
  continues.
- **FR-6 Error surfacing.** A tool that errors (`isError`, or a thrown exception)
  is returned to the model as `tool_result` with `is_error: true` so the agent can
  react; the error is also shown in the UI.

### Edits land on the canvas
- **FR-7 Real persistence.** Agent edits are real: a `create_document` /
  `apply_patch` / `update_document` call produces a genuine CanvasMCP revision
  (verifiable via `list_revisions`).

### UI
- **FR-8 Chat input.** The user can submit a drafting instruction that starts a
  run.
- **FR-9 Live action timeline.** The UI appends Actions as they stream: thinking,
  assistant text (streamed), tool call (name + arguments), tool result (content +
  error state), and a final done/usage line.
- **FR-10 Run status.** The UI shows whether a run is in progress or finished.

## 5. Non-functional requirements

- **NFR-1 Minimal dependencies.** Backend deps: `@anthropic-ai/sdk` +
  `@modelcontextprotocol/sdk` only. HTTP via stdlib `node:http` (no web framework
  for one SSE route). Frontend: Vite + React + TS, nothing more.
- **NFR-2 Follow Anthropic's documented patterns.** Manual agentic tool-use loop
  with streaming, as documented in the SDK; model `claude-opus-4-8`; adaptive
  thinking with `display: "summarized"` so thinking is visible.
- **NFR-3 Config in one file.** All env/config (API key, model, port, canvas-mcp
  command) reads through a single `config.ts`.
- **NFR-4 Layered backend.** `config` → `canvasClient` (MCP) → `agent` (loop) →
  `sse`/`server` (transport). The agent knows nothing about HTTP; the server
  knows nothing about the Anthropic SDK.
- **NFR-5 Type-safe.** `tsc --noEmit` passes for both workspaces; the `Action`
  event type is shared between backend and frontend.
- **NFR-6 Local-only dev.** Vite dev server proxies `/api` to the backend; no
  remote services beyond the Anthropic API.

## 6. Architecture

Two npm workspaces under `AgenticDrafting/`:

```
server/  Node + TS backend (MCP client + agent + SSE)
  config.ts        env/config in one place
  canvasClient.ts  spawn canvas-mcp, listTools, callTool
  agent.ts         streaming manual agentic loop → emits Action events
  sse.ts           SSE writer
  server.ts        node:http: POST /api/chat (SSE); static serve built web
  index.ts         entrypoint
web/     Vite + React + TS frontend
  hooks/useAgentRun.ts   fetch + ReadableStream SSE consumer
  components/ChatInput.tsx, ActionTimeline.tsx
  App.tsx, types.ts, styles.css
```

### Action events (backend → frontend, over SSE)

`step_start` · `thinking` · `text_delta` · `tool_use` · `tool_result` ·
`step_end` · `done` · `error`

## 7. Open decisions (resolved 2026-06-26, pre-build)

- **OD-1 Agent's job.** ✅ Drive CanvasMCP (edits land on the versioned canvas).
- **OD-2 Backend language.** ✅ TypeScript full-stack (matches the React UI).
- **OD-3 Anthropic surface.** ✅ Manual agentic tool-use loop with streaming
  (max control for the UI; not the tool-runner beta, not Managed Agents).
- **OD-4 UI scope.** ✅ Chat input + live action timeline (minimal).
- **OD-5 CanvasMCP transport.** ✅ Spawn the existing `canvas-mcp` launcher over
  stdio as an MCP client. Default command resolves repo-relative to
  `../CanvasMCP/.venv/bin/canvas-mcp`; overridable via `CANVAS_MCP_COMMAND` /
  `CANVAS_MCP_ARGS`.
- **OD-6 HTTP layer.** ✅ Native `node:http` (one SSE route + static serving),
  not Express — keeps deps at two.

## 8. Acceptance criteria (per requirement, draft)

- FR-1/2: backend logs the discovered canvas tool names on startup (the 9
  CanvasMCP tools) with no hardcoded list.
- FR-3/4: a run streams thinking → tool_use → tool_result → … → final text.
- FR-5: a simple "create a doc" request ends cleanly with `end_turn`.
- FR-6: forcing a bad patch surfaces an error to both the model and the timeline.
- FR-7: after a run that creates + edits a doc, `list_revisions` on that doc
  shows the real revisions.
- FR-9: the timeline renders every Action type above.
- NFR-1/5: `npm install` resolves only the listed deps; `tsc --noEmit` passes
  for both workspaces; `vite build` succeeds.