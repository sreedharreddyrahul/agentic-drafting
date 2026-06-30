"use client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { Editor, EditorContainer } from "@/components/ui/editor";
import { SaveBar } from "./SaveBar";

// Presentational editor for the live session. The editor value is owned by the
// shared Yjs doc (bound via the CollaborationPlugin in the enclosing <Plate>),
// so there is no local autosave — the backend persists Yjs -> markdown -> Canvas
// (single writer), and <SaveBar /> reflects that persist-confirmation on top of
// the editor. This component only renders the save bar + the editable surface +
// its toolbars (via EditorKit, registered on the editor in App).
export function EditorPane({ sessionId }: { sessionId: string }) {
  return (
    <TooltipProvider>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background">
        <div className="border-b border-border">
          <SaveBar sessionId={sessionId} />
        </div>
        <EditorContainer className="min-h-0 flex-1 overflow-y-auto">
          <Editor
            variant="default"
            placeholder="Start writing, or ask the agent to draft for you…"
          />
        </EditorContainer>
      </div>
    </TooltipProvider>
  );
}