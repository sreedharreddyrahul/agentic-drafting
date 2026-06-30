/** Smoke test for collab.ts (run with: npx tsx smoke-collab.ts). Lives outside src/. */
import http from "node:http";
import { attachCollab } from "./src/collab.js";
import type { CanvasClient } from "./src/canvasClient.js";

// In-memory mock of the CanvasClient helpers collab uses.
function mockCanvas() {
  let content = "# Hello\n\nInitial body.\n";
  let revId = "rev-0";
  let revCounter = 0;
  const revisions = new Map<string, string>([[revId, content]]);
  const users = new Map<string, { id: string; name: string; email: string }>();
  const canvas = {
    /** Current revision counter — used to detect duplicate persists. */
    revCount() {
      return revCounter;
    },
    async getDocument(_name: string) {
      return { name: _name, revisionId: revId, content };
    },
    async updateDocument(_name: string, c: string, opts?: { author?: string; authorId?: string }) {
      revCounter++;
      revId = `rev-${revCounter}`;
      content = c;
      revisions.set(revId, c);
      return { revisionId: revId, _author: opts?.author, _authorId: opts?.authorId };
    },
    async getRevision(_name: string, id: string, includeContent = false) {
      return {
        id, parentId: null, op: "update", summary: null, author: null,
        createdAt: "t", kind: "snapshot",
        ...(includeContent ? { content: revisions.get(id) ?? "" } : {}),
      };
    },
    async registerUser(name: string, email: string) {
      const existing = [...users.values()].find((u) => u.email === email);
      if (existing) return { userId: existing.id, name: existing.name, email: existing.email };
      const id = `u-${users.size + 1}`;
      users.set(id, { id, name, email });
      return { userId: id, name, email };
    },
    async joinSession(_name: string, userId: string) {
      return { userId, name: _name, joinedAt: "t" };
    },
  };
  return canvas as unknown as CanvasClient & { revCount: () => number };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const canvas = mockCanvas();
  const server = http.createServer((_req, res) => res.end("ok"));
  const collab = await attachCollab(server, canvas, {
    docName: "session.md",
    path: "/collaboration",
    debounceMs: 100,
  });

  // 1) getLiveMarkdown should reflect onLoadDocument seeding from canvas head.
  const live0 = await collab.getLiveMarkdown();
  console.log("1) seeded live:", JSON.stringify(live0.content.slice(0, 40)));
  if (!live0.content.startsWith("# Hello")) throw new Error("seed failed");
  if (canvas.revCount() !== 0) throw new Error(`seed should not persist, got rev ${canvas.revCount()}`);

  // 2) Agent write (update_document) -> exactly ONE revision (no debounced dup).
  const before = canvas.revCount();
  const r1 = await collab.applyAgentWrite("update_document", {
    name: "session.md", content: "# Hello\n\n## Glossary\n\n- term\n", summary: "add glossary",
  });
  console.log("2) agent write:", r1);
  if (r1.isError) throw new Error("agent write failed");
  await wait(260); // let any debounced onStoreDocument fire
  const after = canvas.revCount();
  console.log(`   revisions: ${before} -> ${after} (expected +1)`);
  if (after - before !== 1) throw new Error(`agent write made ${after - before} revisions, expected 1`);
  const live1 = await collab.getLiveMarkdown();
  if (!live1.content.includes("## Glossary")) throw new Error("agent write not applied to live doc");

  // 3) explicit flush persists to canvas (+1).
  const beforeF = canvas.revCount();
  const f = await collab.flush();
  console.log("3) flush revision:", f.revisionId);
  await wait(260);
  if (canvas.revCount() - beforeF !== 1) throw new Error(`flush made ${canvas.revCount() - beforeF} revisions, expected 1`);
  const persisted = (await canvas.getDocument("session.md")).content;
  if (!persisted.includes("## Glossary")) throw new Error("flush did not persist");

  // 4) apply_patch on the live doc -> exactly ONE revision.
  const beforeP = canvas.revCount();
  const r2 = await collab.applyAgentWrite("apply_patch", {
    name: "session.md",
    patch: "@@ -16,13 +16,13 @@\n term\n-defined\n+UPDATED\n",
  });
  console.log("4) apply_patch:", r2);
  if (r2.isError) throw new Error("apply_patch failed");
  await wait(260);
  if (canvas.revCount() - beforeP !== 1) throw new Error(`apply_patch made ${canvas.revCount() - beforeP} revisions, expected 1`);
  const live2 = await collab.getLiveMarkdown();
  console.log("   live now:", JSON.stringify(live2.content));
  if (!live2.content.includes("UPDATED")) throw new Error("apply_patch not applied");

  // 5) register_user.
  const u = await collab.registerUser("Alice", "alice@x.com");
  console.log("5) register_user:", u);
  if (!u.userId) throw new Error("register_user failed");

  await collab.close();
  server.close();
  console.log("SMOKE OK");
}

main().catch((e) => { console.error("SMOKE FAILED:", e?.stack || e); process.exit(1); });