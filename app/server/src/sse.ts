// SSE writer. Knows nothing about the agent; just serializes Action events.
import type { ServerResponse } from "node:http";
import type { Action } from "./types.js";

export function sseInit(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "X-Accel-Buffering": "no",
  });
}

export function sseSend(res: ServerResponse, action: Action): void {
  res.write(`event: ${action.type}\ndata: ${JSON.stringify(action)}\n\n`);
}

export function sseEnd(res: ServerResponse): void {
  res.write(`event: close\ndata: {}\n\n`);
  res.end();
}