import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plate, usePlateEditor, usePluginOption } from "platejs/react";
import { YjsPlugin } from "@platejs/yjs/react";

import { ChatPanel, type ChatEntry } from "./components/ChatPanel";
import { EditorPane } from "./components/EditorPane";
import { IdentityModal } from "./components/IdentityModal";
import { ModeToggle } from "./components/ModeToggle";
import { PanelRight, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Presence, setPresenceUser, type AwarenessLike } from "./components/Presence";
import { EditorKit } from "@/components/editor/editor-kit";
import {
  createCollaborationPlugin,
} from "@/components/editor/plugins/collaboration-kit";
import { useIdentity, type Identity } from "./hooks/useIdentity";
import { useAgentRun } from "./hooks/useAgentRun";
import { useSessionId } from "./hooks/useSessionId";
import type { Action } from "./types";

export function App() {
  const { identity, hasIdentity, ready, join, logout } = useIdentity();
  // The session id from `?s=` (auto-created on first visit). It's the Yjs room
  // name + Canvas doc name, so everyone on the same URL joins the same session.
  const sessionId = useSessionId();

  // One chronological transcript for the right-side chat panel. Streaming
  // deltas (thinking / assistant text) fold into a single entry per turn.
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const turnRef = useRef(0);
  const idRef = useRef(0);
  const nextId = () => ++idRef.current;

  const onAction = useCallback((a: Action) => {
    setEntries((prev) => {
      const now = Date.now();
      const turn = turnRef.current;
      // When a non-thinking event arrives, close any still-open thinking entry
      // so its "Thought for Ns" elapsed time is finalized (ChatGPT pattern).
      const closeOpenThinking = (arr: ChatEntry[]): ChatEntry[] => {
        const last = arr[arr.length - 1];
        if (last && last.kind === "thinking" && last.endedAt == null) {
          const next = arr.slice();
          next[next.length - 1] = { ...last, endedAt: now };
          return next;
        }
        return arr;
      };

      switch (a.type) {
        case "thinking": {
          const last = prev[prev.length - 1];
          if (
            last &&
            last.turn === turn &&
            last.kind === "thinking" &&
            last.endedAt == null
          ) {
            const next = prev.slice();
            next[next.length - 1] = {
              ...last,
              text: (last.text ?? "") + a.text,
            };
            return next;
          }
          return [
            ...prev,
            { id: nextId(), turn, kind: "thinking", text: a.text, startedAt: now },
          ];
        }
        case "text_delta": {
          const base = closeOpenThinking(prev);
          const last = base[base.length - 1];
          if (last && last.turn === turn && last.kind === "assistant") {
            const next = base.slice();
            next[next.length - 1] = {
              ...last,
              text: (last.text ?? "") + a.text,
            };
            return next;
          }
          return [
            ...base,
            { id: nextId(), turn, kind: "assistant", text: a.text },
          ];
        }
        case "tool_use": {
          const base = closeOpenThinking(prev);
          return [
            ...base,
            {
              id: nextId(),
              turn,
              kind: "tool",
              toolUseId: a.id,
              name: a.name,
              input: a.input,
              pending: true,
              approval: a.requiresApproval ? "required" : undefined,
            },
          ];
        }
        case "tool_result": {
          const base = closeOpenThinking(prev);
          // Match the result to its tool_use by id (results arrive in order).
          let realIdx = -1;
          for (let i = base.length - 1; i >= 0; i--) {
            const e = base[i];
            if (e.kind === "tool" && e.toolUseId === a.id && e.pending) {
              realIdx = i;
              break;
            }
          }
          if (realIdx === -1) return base;
          const next = base.slice();
          next[realIdx] = {
            ...next[realIdx],
            result: a.content,
            isError: a.isError,
            pending: false,
            rejected: a.rejected,
          };
          return next;
        }
        case "summarized": {
          const base = closeOpenThinking(prev);
          return [
            ...base,
            {
              id: nextId(),
              turn,
              kind: "summarized",
              summary: a.summary,
              tokensBefore: a.tokensBefore,
            },
          ];
        }
        case "done": {
          const base = closeOpenThinking(prev);
          return [
            ...base,
            {
              id: nextId(),
              turn,
              kind: "done",
              stopReason: a.stopReason,
              usage: a.usage,
            },
          ];
        }
        case "error": {
          const base = closeOpenThinking(prev);
          return [
            ...base,
            { id: nextId(), turn, kind: "error", message: a.message },
          ];
        }
        default:
          // step_start / step_end are implicit (visible via tool/thinking rows).
          return prev;
      }
    });
  }, []);

  // No onDone reload: agent edits land live via the shared Yjs doc.
  const { running, run, stop, decideTool } = useAgentRun(onAction, sessionId);

  // Optimistically settle the matching tool entry's approval state so the
  // Accept/Reject buttons disappear instantly, then tell the server to unblock
  // the paused loop. The subsequent tool_result event fills in result/rejected.
  const decide = useCallback(
    (id: string, decision: "accept" | "reject") => {
      setEntries((prev) =>
        prev.map((e) =>
          e.kind === "tool" && e.toolUseId === id && e.approval === "required"
            ? { ...e, approval: decision }
            : e,
        ),
      );
      decideTool(id, decision);
    },
    [decideTool],
  );

  const submit = useCallback(
    (message: string) => {
      turnRef.current += 1;
      const turn = turnRef.current;
      setEntries((prev) => [
        ...prev,
        { id: nextId(), turn, kind: "user", text: message },
      ]);
      void run(message);
    },
    [run],
  );

  if (!ready) {
    return <div className="p-4 text-sm text-muted-foreground">Loading…</div>;
  }

  if (!hasIdentity || !identity) {
    return (
      <IdentityModal
        open
        onJoin={async (name, email) => {
          await join(name, email);
        }}
      />
    );
  }

  return (
    <Session
      identity={identity}
      sessionId={sessionId}
      entries={entries}
      running={running}
      submit={submit}
      onStop={stop}
      onDecideTool={decide}
      onLogout={logout}
    />
  );
}

/**
 * Runs INSIDE <Plate> so it can read the Yjs plugin's awareness via
 * usePluginOption (a Plate store hook that requires the Plate context — calling
 * it in the Session body, outside <Plate>, throws "Plate hooks must be used
 * inside a Plate"). Boots the Yjs doc against the session room (the server
 * seeds it from Canvas; value:null so we never clobber the server doc on a slow
 * sync) and publishes this user's presence once connected. Renders nothing —
 * the presence UI is drawn by <Presence /> in the header.
 */
function CollabSync({
  editor,
  identity,
  sessionId,
}: {
  editor: ReturnType<typeof usePlateEditor>;
  identity: Identity;
  sessionId: string;
}) {
  const awareness = usePluginOption(YjsPlugin, "awareness") as
    | AwarenessLike
    | null;

  // Init the Yjs doc against the session room ONCE. value:null so we never
  // clobber the server-seeded doc on a slow sync. Critically, this effect must
  // NOT depend on `awareness`: awareness transitions null→object once the
  // provider connects, and re-running init would call yjs.destroy() on the
  // just-bound editor then yjs.init() again on the destroyed API — corrupting
  // the binding so the editor can't render its toolbar or accept input (and
  // emitting the "[yjs] Tried to remove event handler that doesn't exist"
  // warning). destroy() must run only on a real unmount. sessionId is stable for
  // the tab (from useSessionId), so listing it is safe — it won't re-trigger.
  useEffect(() => {
    if (!editor) return;
    const yjs = editor.getApi(YjsPlugin).yjs;
    yjs
      .init({ id: sessionId, value: null })
      .catch(() => {
        /* connection errors surface via Presence/connect state, not fatal */
      });
    return () => {
      try {
        yjs.destroy();
      } catch {
        /* best effort */
      }
    };
  }, [editor, identity, sessionId]);

  // Publish this user's presence once the awareness object is available.
  // Idempotent — setPresenceUser just writes local state on the awareness.
  useEffect(() => {
    if (!awareness) return;
    setPresenceUser(awareness, {
      name: identity.name,
      color: identity.color,
      id: identity.id,
    });
  }, [awareness, identity]);

  return null;
}

/**
 * The live session: creates the Plate editor with the collaboration plugin and
 * wraps the whole layout in <Plate> so both the header (Presence) and the editor
 * share the Yjs plugin context. The Yjs doc is initialized against the session
 * room; the server seeds it from Canvas markdown and persists edits back.
 */
function Session({
  identity,
  sessionId,
  entries,
  running,
  submit,
  onStop,
  onDecideTool,
  onLogout,
}: {
  identity: Identity;
  sessionId: string;
  entries: ChatEntry[];
  running: boolean;
  submit: (message: string) => void;
  onStop: () => void;
  onDecideTool: (id: string, decision: "accept" | "reject") => void;
  onLogout: () => void;
}) {
  const collabPlugin = useMemo(
    () => createCollaborationPlugin(identity, sessionId),
    [identity, sessionId],
  );
  const editor = usePlateEditor({
    plugins: [...EditorKit, collabPlugin],
    skipInitialization: true,
  });

  // The right-side chat panel. Open by the toolbar Wand (show-ai-input event)
  // or toggled by the header PanelRight button. Replaces the old floating
  // bottom-center input + separate action timeline — the panel now shows the
  // full conversation (user prompts + assistant replies) with thinking / tool
  // calls interleaved chronologically.
  const [chatOpen, setChatOpen] = useState(false);

  // Wand button dispatches `show-ai-input`; open the chat panel (preserve the
  // existing event flow — only this reaction changes).
  useEffect(() => {
    const handleShowAiInput = () => setChatOpen(true);
    window.addEventListener("show-ai-input", handleShowAiInput);
    return () => window.removeEventListener("show-ai-input", handleShowAiInput);
  }, []);

  // skipInitialization leaves editor.children = [] (Slate's createEditor default),
  // which throws on PlateContent's first paint ("Cannot find a descendant") and
  // unmounts the editor subtree — toolbar and typing both vanish. Seed a valid
  // minimal document for first paint. yjs.init() (in <CollabSync>) connects the
  // Yjs binding, which syncs the server doc and replaces this placeholder
  // (value:null → never clobbers the remote doc). Guarded so it only runs while
  // children is empty — never overwrites already-synced content.
  if (editor.children.length === 0) {
    editor.children = editor.api.create.value();
  }

  return (
    <Plate editor={editor}>
      <CollabSync editor={editor} identity={identity} sessionId={sessionId} />
      <div className="flex h-screen flex-col">
        <header className="app__header flex items-center justify-between gap-3 px-4 py-2">
          <div>
            <h1>AgenticDrafting</h1>
            <p className="app__subtitle">
              A live Plate session — you, others, and the agent edit the same
              versioned markdown.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant={chatOpen ? "secondary" : "ghost"}
              size="icon"
              aria-label={chatOpen ? "Hide chat" : "Show chat"}
              onClick={() => setChatOpen((v) => !v)}
            >
              <PanelRight />
            </Button>
            <Presence />
            <ModeToggle />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Leave session"
              onClick={onLogout}
            >
              <LogOut />
            </Button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1 gap-3 p-3">
          <main className="relative flex min-w-0 flex-1 flex-col">
            <EditorPane sessionId={sessionId} />
          </main>

          {chatOpen && (
            <aside className="flex w-[380px] shrink-0 flex-col overflow-hidden">
              <ChatPanel
                entries={entries}
                running={running}
                onSubmit={submit}
                onStop={onStop}
                onDecideTool={onDecideTool}
                onClose={() => setChatOpen(false)}
              />
            </aside>
          )}
        </div>
      </div>
    </Plate>
  );
}