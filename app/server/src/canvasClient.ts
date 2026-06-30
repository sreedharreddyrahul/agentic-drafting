// MCP client wrapper around CanvasMCP. Connects either to a CanvasMCP HTTP
// server (StreamableHTTP, when config.canvasHttpUrl is set) or by spawning a
// stdio `canvas-mcp` child (fallback). Discovers tools and forwards calls.
// Knows nothing about the Anthropic SDK or HTTP routing (NFR-4).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { config } from "./config.js";

export interface CanvasToolResult {
  content: string;
  isError: boolean;
}

// Typed views of the JSON the canvas tools return (see CanvasMCP store.py).
export interface CanvasDocument {
  name: string;
  revisionId: string | null;
  content: string;
}
export interface CanvasRevisionRef {
  revisionId: string;
}

export class CanvasToolError extends Error {
  constructor(
    public readonly tool: string,
    message: string,
  ) {
    super(`${tool}: ${message}`);
    this.name = "CanvasToolError";
  }
}

export class CanvasClient {
  // Reassignable: reconnect() swaps in a fresh Client + transport to recover
  // from a lost StreamableHTTP session ("Session not found") or a dead stdio
  // child, without restarting the whole server.
  private client: Client = new Client({
    name: "agentic-drafting",
    version: "0.1.0",
  });
  private tools: McpTool[] = [];

  private makeTransport(): StdioClientTransport | StreamableHTTPClientTransport {
    // HTTP (StreamableHTTP) when configured; otherwise spawn a stdio child.
    return config.canvasHttpUrl
      ? new StreamableHTTPClientTransport(new URL(config.canvasHttpUrl))
      : new StdioClientTransport({
          command: config.canvas.command,
          args: config.canvas.args,
        });
  }

  // Discover tools (paginated — CanvasMCP won't cursor, but be safe).
  private async discoverTools(): Promise<void> {
    this.tools = [];
    let cursor: string | undefined;
    do {
      const res = await this.client.listTools({ cursor });
      this.tools.push(...res.tools);
      cursor = res.nextCursor;
    } while (cursor);
  }

  async connect(): Promise<void> {
    await this.client.connect(this.makeTransport());
    await this.discoverTools();
  }

  /** Tear down the current client/transport and open a fresh session. */
  async reconnect(): Promise<void> {
    try {
      await this.client.close();
    } catch {
      /* best effort — the old session may already be gone */
    }
    this.client = new Client({
      name: "agentic-drafting",
      version: "0.1.0",
    });
    await this.client.connect(this.makeTransport());
    await this.discoverTools();
  }

  // True when an error means the MCP session/transport is unusable and a
  // reconnect+retry might succeed (StreamableHTTP "Session not found" after the
  // canvas-mcp server restarted, or a stdio child that died).
  private isSessionLost(e: unknown): boolean {
    const msg = String((e as Error)?.message ?? e);
    return /Session not found|Streamable HTTP error|Not connected|ECONNREFUSED/i.test(
      msg,
    );
  }

  listTools(): McpTool[] {
    return this.tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<CanvasToolResult> {
    const res = await this.callRaw(name, args);
    const text = (res.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n");
    const content = text || JSON.stringify(res.structuredContent ?? "(no content)");
    return { content, isError: !!res.isError };
  }

  // callTool's return is a union of the real result and a compatibility branch
  // (index-signature only), so `content` collapses to `unknown`. Cast to the
  // shape we actually use. Reconnects once on a lost session, then retries.
  private async callRaw(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<{ type: string; text?: string }>;
    isError: boolean;
    structuredContent: unknown;
  }> {
    try {
      return await this.doCall(name, args);
    } catch (e) {
      if (!this.isSessionLost(e)) throw e;
      await this.reconnect();
      return this.doCall(name, args);
    }
  }

  private async doCall(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<{ type: string; text?: string }>;
    isError: boolean;
    structuredContent: unknown;
  }> {
    const res = (await this.client.callTool({
      name,
      arguments: args,
    })) as unknown as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
      structuredContent?: unknown;
    };
    return {
      content: res.content ?? [],
      isError: !!res.isError,
      structuredContent: res.structuredContent,
    };
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  // Typed helpers for the document routes. Each canvas tool returns a JSON
  // object/array as its text content; parse it and surface tool errors.
  private async callJson<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const r = await this.callTool(name, args);
    if (r.isError) throw new CanvasToolError(name, r.content);
    try {
      return JSON.parse(r.content) as T;
    } catch {
      throw new CanvasToolError(name, `unexpected content: ${r.content}`);
    }
  }

  async getDocument(name: string): Promise<CanvasDocument> {
    const r = await this.callJson<{ revision_id: string | null; content: string }>(
      "get_document",
      { name },
    );
    return { name, revisionId: r.revision_id, content: r.content ?? "" };
  }

  async createDocument(
    name: string,
    content: string,
  ): Promise<CanvasRevisionRef> {
    const r = await this.callJson<{ revision_id: string }>("create_document", {
      name,
      content,
    });
    return { revisionId: r.revision_id };
  }

  async updateDocument(
    name: string,
    content: string,
    opts?: { author?: string; authorId?: string; summary?: string },
  ): Promise<CanvasRevisionRef> {
    const r = await this.callJson<{ revision_id: string }>("update_document", {
      name,
      content,
      author: opts?.author,
      author_id: opts?.authorId,
      summary: opts?.summary,
    });
    return { revisionId: r.revision_id };
  }

  async listDocuments(): Promise<string[]> {
    // FastMCP serializes a list return as one text content *per row* (each a
    // separate JSON object), not a single JSON array — so parse each row.
    const raw = await this.callRaw("list_documents", {});
    if (raw.isError) {
      throw new CanvasToolError(
        "list_documents",
        raw.content.map((c) => c.text ?? "").join("\n"),
      );
    }
    const names: string[] = [];
    for (const c of raw.content) {
      if (c.type !== "text" || !c.text) continue;
      try {
        const obj = JSON.parse(c.text) as { name?: unknown };
        if (typeof obj.name === "string") names.push(obj.name);
      } catch {
        /* skip non-JSON rows */
      }
    }
    return names;
  }

  /** Ensure `name` exists (create empty if missing), return its head content. */
  async ensureDocument(name: string): Promise<CanvasDocument> {
    const names = await this.listDocuments();
    if (!names.includes(name)) {
      await this.createDocument(name, "");
      return { name, revisionId: null, content: "" };
    }
    return this.getDocument(name);
  }

  /** Get a revision's metadata and (optionally) rebuilt content. */
  async getRevision(
    name: string,
    revisionId: string,
    includeContent = false,
  ): Promise<{
    id: string;
    parentId: string | null;
    op: string;
    summary: string | null;
    author: string | null;
    createdAt: string;
    kind: string;
    content?: string;
  }> {
    return this.callJson("get_revision", {
      name,
      revision_id: revisionId,
      include_content: includeContent,
    });
  }

  /** Upsert a user by email. Returns {userId, name, email}. */
  async registerUser(
    name: string,
    email: string,
  ): Promise<{ userId: string; name: string; email: string }> {
    const r = await this.callJson<{ user_id: string; name: string; email: string }>(
      "register_user",
      { name, email },
    );
    return { userId: r.user_id, name: r.name, email: r.email };
  }

  /** Record a user joining the session (upsert session_participants). */
  async joinSession(
    name: string,
    userId: string,
  ): Promise<{ userId: string; name: string; joinedAt: string }> {
    const r = await this.callJson<{
      user_id: string;
      name: string;
      joined_at: string;
    }>("join_session", { name, user_id: userId });
    return { userId: r.user_id, name: r.name, joinedAt: r.joined_at };
  }
}