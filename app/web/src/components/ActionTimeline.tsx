import { useEffect, useMemo, useRef } from "react";
import type { Action } from "../types";

// A display row: consecutive streaming deltas (thinking / text) are folded into
// a single row so the timeline reads as actions, not per-token noise.
interface Row {
  key: number;
  kind: "thinking" | "text" | "tool_use" | "tool_result" | "step" | "done" | "error";
  text?: string;
  name?: string;
  input?: unknown;
  content?: string;
  isError?: boolean;
  step?: number;
  stopReason?: string;
  usage?: { inputTokens: number; outputTokens: number };
  message?: string;
}

function toRows(actions: Action[]): Row[] {
  const rows: Row[] = [];
  let i = 0;
  let key = 0;
  while (i < actions.length) {
    const a = actions[i];
    if (a.type === "thinking" || a.type === "text_delta") {
      const kind = a.type === "thinking" ? "thinking" : "text";
      let text = "";
      while (i < actions.length && actions[i].type === a.type) {
        text += (actions[i] as { text: string }).text;
        i++;
      }
      rows.push({ key: key++, kind, text });
      continue;
    }
    if (a.type === "step_start") {
      rows.push({ key: key++, kind: "step", step: a.step });
      i++;
      continue;
    }
    if (a.type === "step_end") {
      i++; // step_start already marks the step
      continue;
    }
    if (a.type === "tool_use") {
      rows.push({ key: key++, kind: "tool_use", name: a.name, input: a.input });
      i++;
      continue;
    }
    if (a.type === "tool_result") {
      rows.push({
        key: key++,
        kind: "tool_result",
        content: a.content,
        isError: a.isError,
      });
      i++;
      continue;
    }
    if (a.type === "done") {
      rows.push({
        key: key++,
        kind: "done",
        stopReason: a.stopReason,
        usage: a.usage,
      });
      i++;
      continue;
    }
    if (a.type === "error") {
      rows.push({ key: key++, kind: "error", message: a.message });
      i++;
      continue;
    }
    i++;
  }
  return rows;
}

function fmtInput(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

export function ActionTimeline({
  actions,
  running,
}: {
  actions: Action[];
  running: boolean;
}) {
  const rows = useMemo(() => toRows(actions), [actions]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [rows]);

  return (
    <section className="timeline">
      {rows.map((r) => (
        <div key={r.key} className={`row row--${r.kind}`}>
          {r.kind === "step" && <div className="row__label">Step {r.step}</div>}
          {r.kind === "thinking" && (
            <>
              <div className="row__label">Thinking</div>
              <pre className="row__text row__text--muted">{r.text}</pre>
            </>
          )}
          {r.kind === "text" && (
            <>
              <div className="row__label">Assistant</div>
              <pre className="row__text">{r.text}</pre>
            </>
          )}
          {r.kind === "tool_use" && (
            <>
              <div className="row__label">Tool call: {r.name}</div>
              <pre className="row__code">{fmtInput(r.input)}</pre>
            </>
          )}
          {r.kind === "tool_result" && (
            <>
              <div className={`row__label${r.isError ? " row__label--error" : ""}`}>
                {r.isError ? "Tool error" : "Tool result"}
              </div>
              <pre className={`row__code${r.isError ? " row__code--error" : ""}`}>
                {r.content}
              </pre>
            </>
          )}
          {r.kind === "done" && (
            <div className="row__done">
              Done ({r.stopReason ?? "end_turn"})
              {r.usage &&
                ` · in ${r.usage.inputTokens} / out ${r.usage.outputTokens} tokens`}
            </div>
          )}
          {r.kind === "error" && (
            <div className="row__error">Error: {r.message}</div>
          )}
        </div>
      ))}
      {running && <div className="row__running">working…</div>}
      <div ref={bottomRef} />
    </section>
  );
}