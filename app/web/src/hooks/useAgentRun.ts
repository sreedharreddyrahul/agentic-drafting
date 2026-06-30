import { useCallback, useRef, useState } from "react";
import type { Action } from "../types";

// Runs one agent turn: POSTs the message to /api/chat and consumes the SSE
// Action stream via fetch + ReadableStream (EventSource can't POST). `onDone`
// fires after the stream closes so the caller can reload the document the
// agent just edited. The `sessionId` is the Yjs room / Canvas doc name the
// agent targets.
export function useAgentRun(
  onAction: (a: Action) => void,
  sessionId: string,
  onDone?: () => void,
) {
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(
    async (message: string) => {
      setRunning(true);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const resp = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, session: sessionId }),
          signal: ctrl.signal,
        });
        if (!resp.ok || !resp.body) {
          throw new Error(`request failed: ${resp.status}`);
        }
        await consumeSSE(resp.body, onAction);
      } catch (e) {
        if ((e as Error).name !== "AbortError") {
          onAction({
            type: "error",
            message: String((e as Error).message ?? e),
          });
        }
      } finally {
        setRunning(false);
        abortRef.current = null;
        onDone?.();
      }
    },
    [onAction, onDone, sessionId],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // Resolve a pending tool approval (accept/reject) on the server. The SSE
  // stream carries the resulting tool_result; a network failure here is not
  // fatal — it surfaces via the stream rather than throwing.
  const decideTool = useCallback(
    (toolUseId: string, decision: "accept" | "reject") => {
      void fetch("/api/tool_decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: sessionId, tool_use_id: toolUseId, decision }),
      }).catch(() => {
        /* network errors surface via the SSE stream, not fatal */
      });
    },
    [sessionId],
  );
  return { running, run, stop, decideTool };
}

async function consumeSSE(
  body: ReadableStream<Uint8Array>,
  onAction: (a: Action) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const action = parseFrame(frame);
      if (action) onAction(action);
    }
  }
}

function parseFrame(frame: string): Action | null {
  let dataLine = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("data:")) dataLine = line.slice(5).trim();
  }
  if (!dataLine) return null;
  try {
    const parsed = JSON.parse(dataLine) as Action;
    return parsed.type ? parsed : null;
  } catch {
    return null;
  }
}