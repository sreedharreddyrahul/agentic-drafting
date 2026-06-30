"use client";

import { useEffect, useState } from "react";
import { YjsPlugin } from "@platejs/yjs/react";
import { usePluginOption } from "platejs/react";
import * as Y from "yjs";
import { Check, Loader2, CloudOff } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Save indicator + manual Save button, shown on top of the editor. The server
 * stamps a `__save` Y.Map on the shared doc after every successful Canvas persist
 * (autosave debounce, agent write, or manual save). We observe that map to flip
 * to "Saved ✓ <time>", and observe the bound content (sharedType) to flip to
 * "Saving…" the moment the user (or a remote peer / the agent) edits.
 *
 * "Saved" is Canvas-persist-confirmed, not just Yjs-synced: the stamp only
 * appears once a Canvas revision was actually written.
 */
export function SaveBar({ sessionId }: { sessionId: string }) {
  const ydoc = usePluginOption(YjsPlugin, "ydoc") as Y.Doc | null;
  // The bound content (Y.XmlText). Observing it (not the whole doc) means the
  // __save marker — a separate Y.Map — never trips the "edited" path.
  const sharedType = usePluginOption(YjsPlugin, "sharedType") as
    | Y.XmlText
    | null;
  const synced = usePluginOption(YjsPlugin, "_isSynced") as boolean | null;

  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mark "saving" on any content edit — but only once the doc has synced, so the
  // initial remote seed (the loaded document) isn't mistaken for an edit.
  useEffect(() => {
    if (!synced || !sharedType) return;
    const onContent = () => setDirty(true);
    sharedType.observe(onContent);
    return () => sharedType.unobserve(onContent);
  }, [synced, sharedType]);

  // The server's persist-confirmation marker. Clears "saving" and records time.
  useEffect(() => {
    if (!ydoc) return;
    const meta = ydoc.getMap<number | string>("__save");
    const onSave = () => {
      const at = meta.get("at");
      if (typeof at === "number") {
        setSavedAt(at);
        setDirty(false);
        setError(null);
      }
    };
    meta.observe(onSave);
    return () => meta.unobserve(onSave);
  }, [ydoc]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: sessionId }),
      });
      if (!res.ok) throw new Error(`save failed: ${res.status}`);
      // The server's flush() stamps __save, so the observer above flips to
      // "Saved ✓ <time>" — but set it here too so the UI updates even if the
      // marker is somehow delayed.
      setDirty(false);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || dirty;
  const label = !synced
    ? "Connecting…"
    : error
      ? "Save failed"
      : busy
        ? "Saving…"
        : "Last Saved at";
  const savedTime = savedAt ? new Date(savedAt).toLocaleTimeString() : null;

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        {!synced ? (
          <CloudOff className="size-3.5" />
        ) : error ? (
          <CloudOff className="size-3.5 text-destructive" />
        ) : busy ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Check className="size-3.5 text-emerald-600" />
        )}
        <span className={error ? "text-destructive" : undefined}>
          {label}
          {!busy && !error && savedTime ? ` ${savedTime}` : ""}
        </span>
      </span>
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={save}
        disabled={saving || !synced || !dirty}
        title="Force-save a Canvas revision now"
      >
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}