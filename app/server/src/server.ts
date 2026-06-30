// HTTP layer (NFR-1: stdlib node:http, no web framework for one SSE route).
// Knows nothing about the Anthropic SDK (NFR-4); it calls runAgent and pipes
// Action events to SSE.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAgent, resolveToolDecision } from "./agent.js";
import { CanvasClient } from "./canvasClient.js";
import { attachCollab, type Collab } from "./collab.js";
import { assertConfig, config } from "./config.js";
import { sseEnd, sseInit, sseSend } from "./sse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(__dirname, "../../web/dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json",
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c: Buffer) => {
      data += c.toString();
      if (data.length > 1_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

// Vite content-hashes files under /assets/, so they're safe to cache forever.
// index.html (and the SPA fallback) must always revalidate so a new deploy's
// hashed bundle reference actually reaches the browser — without this the
// browser heuristically caches the old index.html and runs a stale bundle.
function cacheControlFor(url: string): string {
  if (url.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  return "no-cache";
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): void {
  let url = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (url === "/") url = "/index.html";
  const file = path.join(WEB_DIST, url);
  if (!file.startsWith(WEB_DIST)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      // SPA fallback to index.html
      fs.readFile(path.join(WEB_DIST, "index.html"), (e2, b2) => {
        if (e2) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": cacheControlFor("/index.html"),
        });
        res.end(b2);
      });
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": cacheControlFor(url),
    });
    res.end(buf);
  });
}

export async function startServer(): Promise<void> {
  assertConfig();

  const canvas = new CanvasClient();
  await canvas.connect();
  console.log(
    `Canvas tools (${canvas.listTools().length}): ${canvas.listTools()
      .map((t) => t.name)
      .join(", ")}`,
  );

  let collab: Collab | undefined;

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && req.url === "/api/document") {
      try {
        const doc = await canvas.ensureDocument(config.sessionDocName);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            name: doc.name,
            content: doc.content,
            revisionId: doc.revisionId,
          }),
        );
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String((e as Error).message ?? e) }));
      }
      return;
    }

    if (req.method === "POST" && req.url === "/api/document") {
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        res.writeHead(413);
        res.end("request body too large");
        return;
      }
      let parsed: { content?: unknown };
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        res.writeHead(400);
        res.end("invalid json");
        return;
      }
      if (typeof parsed.content !== "string") {
        res.writeHead(400);
        res.end("missing 'content'");
        return;
      }
      try {
        const ref = await canvas.updateDocument(
          config.sessionDocName,
          parsed.content,
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ revisionId: ref.revisionId }));
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String((e as Error).message ?? e) }));
      }
      return;
    }

    if (req.method === "POST" && req.url === "/api/register_user") {
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        res.writeHead(413);
        res.end("request body too large");
        return;
      }
      let parsed: { name?: unknown; email?: unknown };
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        res.writeHead(400);
        res.end("invalid json");
        return;
      }
      const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
      const email = typeof parsed.email === "string" ? parsed.email.trim() : "";
      if (!name || !email) {
        res.writeHead(400);
        res.end("missing 'name' or 'email'");
        return;
      }
      try {
        const u = await canvas.registerUser(name, email);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ user_id: u.userId, name: u.name, email: u.email }),
        );
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String((e as Error).message ?? e) }));
      }
      return;
    }

    if (req.method === "POST" && req.url === "/api/save") {
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        res.writeHead(413);
        res.end("request body too large");
        return;
      }
      let parsed: { session?: unknown };
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        res.writeHead(400);
        res.end("invalid json");
        return;
      }
      const session =
        typeof parsed.session === "string" ? parsed.session.trim() : "";
      if (!session) {
        res.writeHead(400);
        res.end("missing 'session'");
        return;
      }
      if (!collab) {
        res.writeHead(503);
        res.end("collab not enabled");
        return;
      }
      try {
        const { revisionId } = await collab.flush(session);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ revisionId }));
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String((e as Error).message ?? e) }));
      }
      return;
    }

    if (req.method === "POST" && req.url === "/api/tool_decision") {
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        res.writeHead(413);
        res.end("request body too large");
        return;
      }
      let parsed: { session?: unknown; tool_use_id?: unknown; decision?: unknown };
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        res.writeHead(400);
        res.end("invalid json");
        return;
      }
      const toolUseId =
        typeof parsed.tool_use_id === "string" ? parsed.tool_use_id.trim() : "";
      const decision = parsed.decision;
      if (!toolUseId || (decision !== "accept" && decision !== "reject")) {
        res.writeHead(400);
        res.end("missing 'tool_use_id' or invalid 'decision'");
        return;
      }
      const session =
        typeof parsed.session === "string" ? parsed.session.trim() : "";
      const sessionDocName = session || config.sessionDocName;
      const ok = resolveToolDecision(sessionDocName, toolUseId, decision);
      res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok }));
      return;
    }

    if (req.method === "POST" && req.url === "/api/chat") {
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        res.writeHead(413);
        res.end("request body too large");
        return;
      }
      let parsed: { message?: unknown; session?: unknown };
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        res.writeHead(400);
        res.end("invalid json");
        return;
      }
      const message =
        typeof parsed.message === "string" ? parsed.message.trim() : "";
      if (!message) {
        res.writeHead(400);
        res.end("missing 'message'");
        return;
      }
      // The session id is the Canvas doc name / Yjs room name (the client sends
      // the `?s=` value from the URL). Fall back to the configured default if a
      // caller omits it so the agent still targets a real doc.
      const session =
        typeof parsed.session === "string" ? parsed.session.trim() : "";
      const sessionDocName = session || config.sessionDocName;

      sseInit(res);
      // Abort the agent loop when the client disconnects (e.g. the user clicks
      // stop, which aborts the fetch). Without this the server keeps running —
      // and editing the document — after the UI has stopped.
      const ac = new AbortController();
      res.on("close", () => ac.abort());
      try {
        await runAgent(
          message,
          canvas,
          (a) => sseSend(res, a),
          sessionDocName,
          collab,
          ac.signal,
        );
      } catch (e) {
        try {
          sseSend(res, {
            type: "error",
            message: String((e as Error).message ?? e),
          });
        } catch {
          /* client already gone */
        }
      }
      try {
        sseEnd(res);
      } catch {
        /* client already disconnected */
      }
      return;
    }

    if (req.method === "GET") {
      serveStatic(req, res);
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  if (config.collabEnabled) {
    try {
      collab = await attachCollab(server, canvas, {
        path: config.collabPath,
        debounceMs: config.collabDebounceMs,
      });
      console.log(
        `Collab ws at ws://localhost:${config.port}${config.collabPath} (rooms per session id)`,
      );
    } catch (e) {
      console.error(
        "Collab attach failed — falling back to pull-based editor:",
        (e as Error).message,
      );
    }
  }

  server.listen(config.port, () =>
    console.log(`AgenticDrafting server on http://localhost:${config.port}`),
  );
}