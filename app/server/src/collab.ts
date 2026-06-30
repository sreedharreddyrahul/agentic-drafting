/**
 * Live collaboration layer (Hocuspocus/Yjs) for the session document.
 *
 * One shared `Y.Doc` per session — the session id IS the room/doc name (and the
 * Canvas document name). Plate editors on the clients bind to it via
 * `@platejs/yjs`, and this module:
 *   - attaches the Hocuspocus WebSocket server to the EXISTING `:3000`
 *     `http.Server` at `path` (no second port), wiring its `upgrade` event to
 *     the Hocuspocus `crossws` adapter;
 *   - seeds each room from Canvas markdown on first load (`onLoadDocument`);
 *   - persists Yjs -> markdown -> Canvas on debounced `onStoreDocument`,
 *     stamping the editing user's `author_id` (single writer -> no head races);
 *   - after every successful persist, stamps a `__save` Y.Map on the doc
 *     (`{rev, at}`, origin-tagged `META_ORIGIN`) so every client can render a
 *     Canvas-persist-confirmed "Saved ✓" indicator (it lives outside Plate's
 *     bound XmlText, so the editor binding ignores it);
 *   - intercepts the agent's session-doc writes (`applyAgentWrite`) and reads
 *     (`getLiveMarkdown`), applying markdown to the live Yjs doc so agent edits
 *     appear live to all users, then flushing to Canvas with the agent author.
 *
 * CanvasMCP stays the durable, append-only, versioned source of truth; this
 * layer is the ephemeral live multi-user + agent broadcast layer over it.
 */
import type { Server as HttpServer } from "node:http";
import { Server as HocuspocusServer } from "@hocuspocus/server";
import * as Y from "yjs";
import type { CanvasClient, CanvasToolResult } from "./canvasClient.js";
import {
  applyUpdateToDoc,
  prepareMarkdownUpdate,
  yjsIsEmpty,
  yjsToMarkdown,
} from "./plate-bridge.js";

export interface AttachCollabOptions {
  /** WebSocket path on the http server, e.g. "/collaboration". */
  path: string;
  /** `onStoreDocument` debounce in ms. */
  debounceMs: number;
}

export interface Collab {
  /** Apply an agent's session-doc write to the live Yjs doc, then flush. */
  applyAgentWrite(
    docName: string,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<CanvasToolResult>;
  /** Read the live session doc as markdown (fresh, not Canvas head). */
  getLiveMarkdown(
    docName: string,
  ): Promise<{ revisionId: string | null; content: string }>;
  /** Force-persist the live Yjs doc to Canvas now; returns the new revision id. */
  flush(docName: string): Promise<{ revisionId: string }>;
  /** Upsert a user by email (CanvasMCP register_user). */
  registerUser(name: string, email: string): Promise<{
    userId: string;
    name: string;
    email: string;
  }>;
  close(): Promise<void>;
}

/** Per-connection identity carried into `onStoreDocument` as the author. */
interface UserContext {
  name: string;
  userId: string;
}

const AGENT_AUTHOR = "agent";
const AGENT_EMAIL = "agent@agenticdrafting.local";
/** Tags Yjs transactions produced by agent writes so onStoreDocument can skip
 *  them — `applyAgentWrite` persists explicitly, avoiding duplicate revisions. */
const AGENT_ORIGIN = { __agent: true };
/** Tags the `__save` marker transaction so the recursive `onStoreDocument` it
 *  triggers is skipped (no persist, no loop). */
const META_ORIGIN = { __meta: true };

interface SessionConn {
  conn: {
    document: Y.Doc;
    disconnect: () => Promise<void>;
  };
  lastRevisionId: string | null;
}

export async function attachCollab(
  httpServer: HttpServer,
  canvas: CanvasClient,
  opts: AttachCollabOptions,
): Promise<Collab> {
  // Register the agent as a user so its revisions carry a real author_id.
  let agentUserId: string | undefined;
  try {
    agentUserId = (await canvas.registerUser(AGENT_AUTHOR, AGENT_EMAIL)).userId;
  } catch {
    agentUserId = undefined; // non-fatal: agent revisions get author_id NULL
  }

  // Per-session direct connections. Opening one loads that room's Y.Doc into
  // the Hocuspocus server's memory (triggering `onLoadDocument` seeding from
  // Canvas head) and pins it so agent writes work even before any ws client has
  // joined. We reuse a single direct connection per session instead of
  // opening+closing one per op — closing a DirectConnection fires
  // `storeDocumentHooks` (and, at count 0, `onDisconnect`), which would create
  // spurious duplicate revisions.
  const conns = new Map<string, SessionConn>();
  type DirectConn = SessionConn["conn"];
  // Session doc names known to exist on the Canvas side. `onStoreDocument`
  // bypasses `getConn` (which would `ensureDocument`), so a brand-new session's
  // first autosave would otherwise hit `update_document` on a doc that was never
  // created (onLoadDocument only reads). Ensure once per session before the
  // first updateDocument so the autosave path doesn't fail.
  const ensured = new Set<string>();

  async function getConn(docName: string): Promise<SessionConn> {
    let entry = conns.get(docName);
    if (entry) return entry;
    try {
      await canvas.ensureDocument(docName);
    } catch {
      /* non-fatal: first persist may fail if creation failed */
    }
    let lastRevisionId: string | null = null;
    try {
      lastRevisionId = (await canvas.getDocument(docName)).revisionId;
    } catch {
      /* doc may not exist yet; created on first load/persist */
    }
    const conn: DirectConn = await (
      hp as unknown as {
        hocuspocus: { openDirectConnection: (name: string) => Promise<DirectConn> };
      }
    ).hocuspocus.openDirectConnection(docName);
    entry = { conn, lastRevisionId };
    conns.set(docName, entry);
    return entry;
  }

  /** Persist the live Yjs doc to Canvas (the single writer path), then stamp the
   *  `__save` marker so clients can confirm the autosave/manual save landed. */
  async function persist(
    docName: string,
    doc: Y.Doc,
    author: string,
    authorId: string | undefined,
    summary?: string,
  ): Promise<string> {
    const md = yjsToMarkdown(doc);
    if (!ensured.has(docName)) {
      try {
        await canvas.ensureDocument(docName);
      } catch {
        /* non-fatal: updateDocument below will surface a real error */
      }
      ensured.add(docName);
    }
    const ref = await canvas.updateDocument(docName, md, {
      author,
      authorId,
      summary,
    });
    const entry = conns.get(docName);
    if (entry) entry.lastRevisionId = ref.revisionId;
    // Stamp outside the hook transaction (setTimeout) so we never write to the
    // doc from inside onStoreDocument's own pipeline. The tagged origin makes
    // the recursive onStoreDocument this triggers a no-op.
    setTimeout(() => stampSaved(doc, ref.revisionId), 0);
    return ref.revisionId;
  }

  /** Write the Canvas-persist confirmation into the shared Y.Doc. Broadcasts to
   *  every client in the room via the normal Yjs update path. */
  function stampSaved(doc: Y.Doc, revId: string): void {
    doc.transact(() => {
      const meta = doc.getMap("__save");
      meta.set("rev", revId);
      meta.set("at", Date.now());
    }, META_ORIGIN);
  }

  const hp = new HocuspocusServer({
    debounce: opts.debounceMs,
    maxDebounce: opts.debounceMs * 2,
    async onConnect({ documentName, requestParameters, context }) {
      const name = requestParameters.get("name") || "anonymous";
      const userId = requestParameters.get("id") || "";
      (context as UserContext) = { name, userId };
      // Record membership (fire-and-forget); presence itself stays in awareness.
      if (userId) {
        canvas.joinSession(documentName, userId).catch(() => {});
      }
    },
    async onLoadDocument({ documentName, document }) {
      if (yjsIsEmpty(document)) {
        try {
          const { content } = await canvas.getDocument(documentName);
          if (content) {
            Y.applyUpdate(document, await prepareMarkdownUpdate(content));
          }
        } catch {
          /* doc may not exist yet; clients start from empty */
        }
      }
    },
    async onStoreDocument({
      documentName,
      document,
      lastContext,
      lastTransactionOrigin,
    }) {
      // Agent writes persist explicitly in applyAgentWrite; the __save marker
      // persists nothing. Skip both so each human edit yields exactly one
      // revision and the marker never loops.
      const origin = lastTransactionOrigin as
        | { __agent?: boolean; __meta?: boolean }
        | null;
      if (origin?.__agent || origin?.__meta) {
        return;
      }
      const ctx = lastContext as UserContext | undefined;
      try {
        await persist(
          documentName,
          document,
          ctx?.name ?? "live",
          ctx?.userId || undefined,
        );
      } catch (e) {
        console.error("collab onStoreDocument failed:", (e as Error).message);
      }
    },
    // No onDisconnect flush: one persistent server-side DirectConnection per
    // session (see `getConn`) pins each room's doc in memory, so
    // `getConnectionsCount()` is always >= 1 and the `clientsCount === 0` "last
    // user left" branch never fires on a ws leave. Human edits are persisted by
    // the debounced `onStoreDocument` (with `maxDebounce` as a hard cap), which
    // is independent of connection count.
  });

  // Wire the existing http server's WebSocket upgrades to Hocuspocus, gated on
  // the collab path. `new Server()` already built its crossws adapter + its own
  // (unused) http server; we bypass `listen()` and route upgrades ourselves so
  // the ws server shares :3000 with the REST routes.
  const crossws = (hp as unknown as { crossws: { handleUpgrade: (req: unknown, socket: unknown, head: unknown) => void } }).crossws;
  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname === opts.path || pathname.startsWith(opts.path + "/")) {
      crossws.handleUpgrade(req, socket, head);
    }
  });

  function jsonResult(obj: unknown): CanvasToolResult {
    return { content: JSON.stringify(obj), isError: false };
  }

  function errorResult(tool: string, message: string): CanvasToolResult {
    return { content: `${tool}: ${message}`, isError: true };
  }

  async function computeTargetMarkdown(
    docName: string,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<{ content: string; result?: CanvasToolResult } | CanvasToolResult> {
    if (tool === "update_document" || tool === "create_document") {
      const content = typeof input.content === "string" ? input.content : "";
      return { content };
    }
    if (tool === "revert") {
      const revisionId = String(input.revision_id ?? "");
      try {
        const rev = await canvas.getRevision(docName, revisionId, true);
        return { content: rev.content ?? "" };
      } catch (e) {
        return errorResult("revert", (e as Error).message);
      }
    }
    if (tool === "apply_patch") {
      const search = typeof input.search === "string" ? input.search : "";
      const replace = typeof input.replace === "string" ? input.replace : "";
      const live = await getLiveMarkdown(docName);
      // Same exactly-once contract as the Canvas store: forces the agent to
      // include enough context to pinpoint the edit. Matches the live Yjs doc
      // (not the Canvas head) so agent edits apply to what users currently see.
      if (!search) {
        return errorResult("apply_patch", "`search` is empty.");
      }
      const occurrences = live.content.split(search).length - 1;
      if (occurrences === 0) {
        return errorResult(
          "apply_patch",
          "`search` string not found in the document. Re-read the document and copy the exact text (mind whitespace and trailing newlines).",
        );
      }
      if (occurrences > 1) {
        return errorResult(
          "apply_patch",
          `\`search\` matched ${occurrences} places. Include more surrounding context so it matches exactly once.`,
        );
      }
      return { content: live.content.replace(search, replace) };
    }
    return errorResult(tool, "not an intercepted write tool");
  }

  async function getLiveMarkdown(
    docName: string,
  ): Promise<{ revisionId: string | null; content: string }> {
    const { conn, lastRevisionId } = await getConn(docName);
    return {
      revisionId: lastRevisionId,
      content: yjsToMarkdown(conn.document),
    };
  }

  const collab: Collab = {
    async applyAgentWrite(docName, tool, input) {
      // Only the session doc is intercepted; other docs pass through elsewhere.
      const target = await computeTargetMarkdown(docName, tool, input);
      if ("isError" in target) return target;
      const { conn } = await getConn(docName);
      const liveDoc = conn.document;
      try {
        const update = await prepareMarkdownUpdate(target.content);
        // Apply directly to the live Y.Doc with the AGENT_ORIGIN tag. We bypass
        // `conn.transact` (which would hardcode a `{source:"local"}` origin and
        // hide the agent tag): a raw applyUpdate fires the doc's `update` event,
        // which Hocuspocus routes to `handleDocumentUpdate` -> the debounced
        // `onStoreDocument` carrying `lastTransactionOrigin = AGENT_ORIGIN` (so
        // the skip above drops it) AND broadcasts the update to every connected
        // ws client (so the edit appears live).
        applyUpdateToDoc(liveDoc, update, AGENT_ORIGIN);
        // Single explicit persist -> exactly one Canvas revision per agent write.
        const revisionId = await persist(
          docName,
          liveDoc,
          AGENT_AUTHOR,
          agentUserId,
          input.summary as string | undefined,
        );
        // Match the tool-result shape the agent expects.
        if (tool === "apply_patch") {
          return jsonResult({ ok: true, revision_id: revisionId, applied: [true] });
        }
        if (tool === "create_document") {
          return jsonResult({ document_id: "", revision_id: revisionId });
        }
        return jsonResult({ revision_id: revisionId });
      } catch (e) {
        return errorResult(tool, (e as Error).message);
      }
    },
    getLiveMarkdown,
    async flush(docName) {
      const { conn } = await getConn(docName);
      const revisionId = await persist(
        docName,
        conn.document,
        AGENT_AUTHOR,
        agentUserId,
      );
      return { revisionId };
    },
    async registerUser(name, email) {
      return canvas.registerUser(name, email);
    },
    async close() {
      for (const entry of conns.values()) {
        try {
          await entry.conn.disconnect();
        } catch {
          /* best effort */
        }
      }
      conns.clear();
      try {
        await (hp as unknown as { destroy?: () => Promise<void> }).destroy?.();
      } catch {
        /* best effort */
      }
    },
  };

  return collab;
}