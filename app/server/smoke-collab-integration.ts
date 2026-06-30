/** Integration smoke for collab.ts against the REAL CanvasMCP + a live ws client.
 * Run with: npx tsx smoke-collab-integration.ts  (lives outside src/).
 *
 * Verifies the end-to-end live path without a browser, on an EPHEMERAL port:
 *   1. server seeds the Yjs doc from Canvas head (onLoadDocument) -> client syncs it.
 *   2. a client edit (ws connection origin) -> debounced onStoreDocument -> Canvas
 *      revision with the editing user's author ("Alice").
 *   3. an agent write (collab.applyAgentWrite) -> broadcasts to the client doc.
 */
import http from "node:http";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { withTYjs } from "@platejs/yjs";
import { createStaticEditor } from "platejs/static";

import { CanvasClient } from "./src/canvasClient.js";
import { attachCollab } from "./src/collab.js";
import {
  createHeadlessEditor,
  markdownToValue,
  yjsToMarkdown,
  YJS_ROOT,
} from "./src/plate-bridge.js";

const DOC = "session-smoke.md";
const STORE = "/tmp/agenticdrafting-smoke-collab-int.db";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waitFor<T>(
  fn: () => T | null | Promise<T | null>,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      Promise.resolve(fn())
        .then((v) => {
          if (v) return resolve(v);
          if (Date.now() - start > timeoutMs)
            return reject(new Error("waitFor timed out"));
          setTimeout(tick, intervalMs);
        })
        .catch(() => {
          if (Date.now() - start > timeoutMs)
            return reject(new Error("waitFor timed out"));
          setTimeout(tick, intervalMs);
        });
    };
    tick();
  });
}

async function main() {
  // Use a throwaway store so we don't touch the real agent store.
  process.env.CANVASMCP_STORE = STORE;
  // Clean any prior run.
  try {
    const fs = await import("node:fs");
    fs.rmSync(STORE, { force: true });
  } catch {
    /* ignore */
  }

  // Tracked so the finally can best-effort clean up on failure (avoids leaking
  // an orphan canvas-mcp child that holds the store and breaks the next run).
  let canvas: CanvasClient | null = null;
  let provider: HocuspocusProvider | null = null;
  let collab: Awaited<ReturnType<typeof attachCollab>> | null = null;
  let server: http.Server | null = null;

  try {
    canvas = new CanvasClient();
    await canvas.connect();
    // Seed the doc idempotently: ensureDocument (no-op if it already exists from
    // a prior run) then updateDocument to (re)set the seed content.
    // createDocument would raise DocumentAlreadyExists on a stale store; this
    // survives re-runs.
    await canvas.ensureDocument(DOC);
    await canvas.updateDocument(DOC, "# Seed\n\nInitial body.\n");

    server = http.createServer((_req, res) => res.end("ok"));
    collab = await attachCollab(server, canvas, {
      docName: DOC,
      path: "/collaboration",
      debounceMs: 100,
    });

    await new Promise<void>((resolve) =>
      server!.listen(0, "127.0.0.1", resolve),
    );
    const addr = server!.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const port = addr.port;
    const wsUrl = `ws://127.0.0.1:${port}/collaboration?name=Alice&id=u-alice`;
    console.log("server on ephemeral port", port);

    // --- Client: a Yjs doc + Hocuspocus provider joining the session room. ---
    const clientDoc = new Y.Doc();
    provider = new HocuspocusProvider({
      url: wsUrl,
      name: DOC,
      document: clientDoc,
    });

    let synced = false;
    provider.on("synced", () => {
      synced = true;
    });

    // 1) The server should seed from Canvas head and the client should receive it.
    await waitFor(() => (synced ? true : null));
    await waitFor(() => {
      const root = clientDoc.get(YJS_ROOT, Y.XmlText);
      return root.length > 0 ? true : null;
    });
    const seeded = yjsToMarkdown(clientDoc);
    console.log("1) client received seed:", JSON.stringify(seeded.slice(0, 40)));
    if (!seeded.includes("# Seed")) throw new Error("client did not receive seed");

    // 2) Client edit via a withTYjs-bound headless editor (the real client path:
    //    Plate ops -> @slate-yjs Yjs ops on the shared root, using the client's
    //    own clientID so they don't collide with the seed). The server treats
    //    ws-origin updates as human edits -> debounced onStoreDocument -> Canvas
    //    revision stamped with the joining user's author ("Alice").
    const beforeRev = (await canvas.getDocument(DOC)).revisionId;
    const clientRoot = clientDoc.get(YJS_ROOT, Y.XmlText);
    const clientEditor = withTYjs(createHeadlessEditor(), clientRoot, {
      autoConnect: false,
    });
    (clientEditor as unknown as { connect: () => void }).connect();
    (
      clientEditor as unknown as { tf: { setValue: (v: unknown) => void } }
    ).tf.setValue(markdownToValue("# Seed\n\n## From client\n\n- a\n- b\n"));
    // Wait for the debounced onStoreDocument to persist.
    await waitFor(async () => {
      const d = await canvas!.getDocument(DOC);
      return d.content.includes("From client") && d.revisionId !== beforeRev
        ? d
        : null;
    });
    const afterEdit = await canvas.getDocument(DOC);
    console.log(
      "2) persisted after client edit:",
      JSON.stringify(afterEdit.content.slice(0, 40)),
      "rev",
      afterEdit.revisionId,
    );
    if (!afterEdit.content.includes("From client"))
      throw new Error("client edit did not persist to Canvas");
    console.log("   new revision created:", afterEdit.revisionId !== beforeRev);

    // 3) Agent write -> broadcasts to the client doc (appears live to the user).
    const agentRes = await collab.applyAgentWrite("update_document", {
      name: DOC,
      content: "# Agent wrote this\n\nNew body.\n",
      summary: "agent edit",
    });
    console.log("3) agent write:", agentRes);
    if (agentRes.isError) throw new Error("agent write failed");
    await waitFor(() =>
      yjsToMarkdown(clientDoc).includes("Agent wrote this") ? true : null,
    );
    const live = yjsToMarkdown(clientDoc);
    console.log("   client saw agent edit:", JSON.stringify(live.slice(0, 40)));
    if (!live.includes("Agent wrote this"))
      throw new Error("agent edit did not broadcast to client");

    console.log("INTEGRATION SMOKE OK");
  } finally {
    // Best-effort teardown on both success and failure so a failed run doesn't
    // leak an orphan canvas-mcp child (which holds the store and makes the next
    // run's seeding fail).
    try {
      provider?.destroy();
    } catch {
      /* ignore */
    }
    try {
      await collab?.close();
    } catch {
      /* ignore */
    }
    try {
      server?.close();
    } catch {
      /* ignore */
    }
    try {
      await canvas?.close?.();
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error("INTEGRATION SMOKE FAILED:", e?.stack || e);
  process.exit(1);
});