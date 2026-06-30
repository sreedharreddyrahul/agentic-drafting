import { useCallback, useEffect, useState } from "react";

/**
 * Identity for the live session. Collected once on first join (name + email),
 * persisted to localStorage, and sent to the backend (POST /api/register_user)
 * so CanvasMCP records a `users` row. The returned `id` is the CanvasMCP user_id;
 * `color` is a stable hex derived from the id (used for the caret + presence chip).
 *
 * The editor + collaboration provider are gated on `hasIdentity` — we don't open
 * the Yjs room until we know who the user is, so every connection carries a name.
 */
export interface Identity {
  id: string;
  name: string;
  email: string;
  color: string;
}

const STORAGE_KEY = "agenticdrafting.identity";

// Distinct, readable hex colors for presence/caret labels (the remote-cursor
// overlay appends an alpha channel to a hex string, so these must be 6-digit hex).
const PALETTE = [
  "#e11d48",
  "#2563eb",
  "#16a34a",
  "#ca8a04",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#ea580c",
  "#4f46e5",
  "#0d9488",
];

function colorForId(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function load(): Identity | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Identity>;
    if (!parsed.id || !parsed.name || !parsed.email) return null;
    return {
      id: parsed.id,
      name: parsed.name,
      email: parsed.email,
      color: parsed.color ?? colorForId(parsed.id),
    };
  } catch {
    return null;
  }
}

function store(identity: Identity): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
}

export function useIdentity() {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setIdentity(load());
    setReady(true);
  }, []);

  const join = useCallback(async (name: string, email: string) => {
    const res = await fetch("/api/register_user", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    if (!res.ok) throw new Error(`register failed: ${res.status}`);
    const data = (await res.json()) as { user_id: string; name: string; email: string };
    const next: Identity = {
      id: data.user_id,
      name: data.name,
      email: data.email,
      color: colorForId(data.user_id),
    };
    store(next);
    setIdentity(next);
    return next;
  }, []);

  // Leave the session: drop the stored identity so App re-renders into the
  // identity modal. The enclosing <Session> unmounts and CollabSync's cleanup
  // runs yjs.destroy(), disconnecting the provider (leaves the Yjs room). The
  // `?s=` session id stays in the URL, so re-entering details rejoins the SAME
  // shared session.
  const logout = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setIdentity(null);
  }, []);

  return { identity, hasIdentity: identity !== null, ready, join, logout };
}