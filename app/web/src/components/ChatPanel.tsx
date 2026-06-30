import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatInput } from "./ChatInput";

// One chronological row in the chat transcript. Streaming deltas (thinking /
// assistant text) are folded into a single entry per turn by App's onAction
// reducer; a tool_use + its tool_result are merged into one "tool" entry
// (matched by id) so it renders as a single ChatGPT-style step.
export interface ChatEntry {
  id: number;
  turn: number;
  kind:
    | "user"
    | "thinking"
    | "assistant"
    | "tool"
    | "summarized"
    | "done"
    | "error";
  // thinking / assistant
  text?: string;
  startedAt?: number;
  endedAt?: number;
  // tool
  toolUseId?: string;
  name?: string;
  input?: unknown;
  result?: string;
  isError?: boolean;
  pending?: boolean;
  approval?: "required" | "accept" | "reject";
  rejected?: boolean;
  // summarized
  summary?: string;
  tokensBefore?: number;
  // done
  stopReason?: string;
  usage?: { inputTokens: number; outputTokens: number };
  // error
  message?: string;
}

function fmtInput(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

// Split a string into lines, preserving the choice of \n vs no trailing newline.
function toLines(s: string): string[] {
  if (s.length === 0) return [""];
  return s.split("\n");
}

// Line-level LCS diff between two strings. Returns one entry per output line:
// eq (context), del (removed, from `search`), add (inserted, from `replace`).
// Caps the DP at 500k cells; above that it falls back to all-del-then-all-add
// (still a correct +/- diff, just without matched context) to bound memory.
type DiffLine = { type: "eq" | "del" | "add"; text: string };
function lineDiff(search: string, replace: string): DiffLine[] {
  const a = toLines(search);
  const b = toLines(replace);
  const n = a.length;
  const m = b.length;
  const out: DiffLine[] = [];
  if (n * m > 500_000) {
    for (const t of a) out.push({ type: "del", text: t });
    for (const t of b) out.push({ type: "add", text: t });
    return out;
  }
  // dp[i][j] = LCS length of a[i:] vs b[j:].
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: "eq", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: a[i] });
      i++;
    } else {
      out.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ type: "del", text: a[i] });
    i++;
  }
  while (j < m) {
    out.push({ type: "add", text: b[j] });
    j++;
  }
  return out;
}

/** Renders a search/replace patch as a colored +/- diff (red deletions, green
 *  insertions, muted context). Shown in the tool body while a patch awaits
 *  approval so the user can review exactly what changes before accepting. */
function DiffView({ search, replace }: { search: string; replace: string }) {
  const lines = lineDiff(search, replace);
  return (
    <div className="diff">
      {lines.map((l, idx) => (
        <div
          key={idx}
          className={`diff__line${
            l.type === "del"
              ? " diff__line--del"
              : l.type === "add"
                ? " diff__line--add"
                : ""
          }`}
        >
          <span className="diff__sign">{l.type === "del" ? "−" : l.type === "add" ? "+" : " "}</span>
          <span className="diff__text">{l.text}</span>
        </div>
      ))}
    </div>
  );
}

// Friendlier ChatGPT-style labels for the tool chips.
const TOOL_LABELS: Record<string, string> = {
  create_document: "Created document",
  update_document: "Updated document",
  apply_patch: "Edited document",
  get_document: "Read document",
  list_documents: "Listed documents",
  list_revisions: "Listed revisions",
  get_revision: "Read revision",
  diff: "Diffed revisions",
  revert: "Reverted document",
  register_user: "Registered user",
  join_session: "Joined session",
  list_participants: "Listed participants",
};

/** Collapsible "Thought for Ns" row. Open (streaming live) while thinking and
 *  STAYS open when the trace finishes — the title switches to "Thought for N
 *  seconds" but the body remains visible so you can read the thoughts while the
 *  agent drafts its answer. Collapse manually by clicking the header. */
function ThinkingRow({ entry }: { entry: ChatEntry }) {
  const [expanded, setExpanded] = useState(true);
  const done = entry.endedAt != null && entry.startedAt != null;
  const secs = done
    ? Math.max(1, Math.round((entry.endedAt! - entry.startedAt!) / 1000))
    : 0;
  return (
    <div className="think">
      <button
        type="button"
        className="think__head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className="think__chev">{expanded ? "▾" : "▸"}</span>
        <span className="think__title">
          {done ? `Thought for ${secs} second${secs === 1 ? "" : "s"}` : "Thinking"}
        </span>
        {!done && <span className="think__dots" aria-hidden />}
      </button>
      {expanded && entry.text && <pre className="think__body">{entry.text}</pre>}
    </div>
  );
}

/** A tool step rendered as a compact chip (✓ / ⚠ / ·) that expands to show
 *  its input + result. Collapsed by default, except a mutating tool awaiting
 *  approval auto-expands to reveal the proposed input + Accept/Reject. */
function ToolRow({
  entry,
  onDecision,
}: {
  entry: ChatEntry;
  onDecision: (id: string, decision: "accept" | "reject") => void;
}) {
  const [open, setOpen] = useState(false);
  // Auto-open the moment approval is required so the input + buttons are visible
  // without an extra click.
  useEffect(() => {
    if (entry.approval === "required") setOpen(true);
  }, [entry.approval]);
  const label = TOOL_LABELS[entry.name ?? ""] ?? entry.name ?? "tool";
  const rejected = entry.rejected || entry.approval === "reject";
  const icon = entry.pending
    ? "·"
    : rejected
      ? "⊘"
      : entry.isError
        ? "⚠"
        : "✓";
  const needsButtons = entry.approval === "required";
  return (
    <div className="tool">
      <button
        type="button"
        className="tool__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span
          className={`tool__icon${rejected ? " tool__icon--rej" : entry.isError ? " tool__icon--err" : ""}${
            entry.pending ? " tool__icon--pend" : ""
          }`}
        >
          {icon}
        </span>
        <span className="tool__label">
          {label}
          {rejected && <span className="tool__rej-tag"> · rejected</span>}
        </span>
        <span className="tool__chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="tool__body">
          {(() => {
            // For apply_patch, render the search→replace as a colored +/-
            // diff instead of raw JSON so the proposed edit is reviewable.
            const inp = entry.input as
              | { search?: unknown; replace?: unknown }
              | null;
            if (
              entry.name === "apply_patch" &&
              inp &&
              typeof inp.search === "string" &&
              typeof inp.replace === "string"
            ) {
              return (
                <div className="tool__block">
                  <div className="tool__sub">proposed edit</div>
                  <DiffView search={inp.search} replace={inp.replace} />
                </div>
              );
            }
            if (entry.input != null) {
              return (
                <div className="tool__block">
                  <div className="tool__sub">input</div>
                  <pre className="tool__code">{fmtInput(entry.input)}</pre>
                </div>
              );
            }
            return null;
          })()}
          {needsButtons && (
            <div className="tool__actions">
              <button
                type="button"
                className="tool__btn"
                onClick={() => onDecision(entry.toolUseId!, "accept")}
              >
                Accept
              </button>
              <button
                type="button"
                className="tool__btn tool__btn--reject"
                onClick={() => onDecision(entry.toolUseId!, "reject")}
              >
                Reject
              </button>
            </div>
          )}
          {entry.result != null && (
            <div className="tool__block">
              <div className="tool__sub">{entry.isError ? "error" : "result"}</div>
              <pre
                className={`tool__code${rejected ? " tool__code--rej" : entry.isError ? " tool__code--err" : ""}`}
              >
                {entry.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPanel({
  entries,
  running,
  onSubmit,
  onStop,
  onDecideTool,
  onClose,
}: {
  entries: ChatEntry[];
  running: boolean;
  onSubmit: (message: string) => void;
  onStop: () => void;
  onDecideTool: (id: string, decision: "accept" | "reject") => void;
  onClose: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const rows = useMemo(() => entries, [entries]);

  // Stick to the bottom only while the user is already there. Once they scroll
  // up (e.g. to expand and read a tool/thinking dropdown mid-stream), stop
  // yanking the view back down — otherwise the expanded dropdown scrolls out of
  // sight the moment the next streaming delta arrives.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // A new turn (running flips true) means the user just submitted — snap to
  // bottom so they see their message + the agent's response.
  const prevRunning = useRef(false);
  useEffect(() => {
    if (running && !prevRunning.current) stick.current = true;
    prevRunning.current = running;
  }, [running]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
  }, [rows, running]);

  const last = entries[entries.length - 1];
  const showWorking = running && (!last || last.kind === "user");

  return (
    <section className="chat-panel">
      <div className="chat-panel__head">
        <span className="chat-panel__title">Conversation</span>
        <button
          type="button"
          className="chat-panel__close"
          aria-label="Close chat"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="chat-panel__scroll" ref={scrollRef} onScroll={onScroll}>
        {rows.length === 0 && !running && (
          <div className="chat-empty">
            Ask the agent to draft or edit the document.
          </div>
        )}
        {rows.map((r, idx) => {
          const streaming = running && idx === rows.length - 1;
          switch (r.kind) {
            case "user":
              return (
                <div key={r.id} className="msg msg--user">
                  <div className="msg__bubble">{r.text}</div>
                </div>
              );
            case "assistant":
              return (
                <div key={r.id} className="msg msg--assistant">
                  <div className="msg__role">Assistant</div>
                  <div className="msg__text">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {r.text || ""}
                    </ReactMarkdown>
                    {streaming && <span className="msg__caret" aria-hidden />}
                  </div>
                </div>
              );
            case "thinking":
              return <ThinkingRow key={r.id} entry={r} />;
            case "tool":
              return <ToolRow key={r.id} entry={r} onDecision={onDecideTool} />;
            case "summarized":
              return (
                <div key={r.id} className="meta meta--ok" title={r.summary}>
                  ✓ Conversation summarized · {r.tokensBefore} tokens
                </div>
              );
            case "done":
              return (
                <div key={r.id} className="meta">
                  Done{r.usage && ` · in ${r.usage.inputTokens} / out ${r.usage.outputTokens} tokens`}
                </div>
              );
            case "error":
              return (
                <div key={r.id} className="meta meta--err">
                  Error: {r.message}
                </div>
              );
            default:
              return null;
          }
        })}
        {showWorking && <div className="meta">working…</div>}
      </div>
      <div className="chat-panel__input">
        <ChatInput
          onSubmit={onSubmit}
          onStop={onStop}
          running={running}
          onClose={onClose}
        />
      </div>
    </section>
  );
}