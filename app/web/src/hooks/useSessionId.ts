import { useState } from "react";

/**
 * The session id from the URL's `?s=` query param — also the Yjs room name and
 * the Canvas document name. On first visit (no `?s=`) we generate one and
 * `replaceState` it into the URL so the address bar is immediately shareable:
 * anyone opening that exact URL joins the *same* session (after entering their
 * details). Stable for the lifetime of the tab (lazy initial state — never
 * re-reads), so it survives re-renders (e.g. logout/login on the same URL).
 */
/**
 * RFC 4122 v4 UUID. `crypto.randomUUID` only exists in secure contexts (HTTPS or
 * localhost); the app is also reached over plain HTTP via its container IP
 * (insecure context), so fall back to a `getRandomValues`-based v4 there.
 * `getRandomValues` is available in all contexts.
 */
function uuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0"));
  return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h
    .slice(6, 8)
    .join("")}-${h.slice(8, 10).join("")}-${h.slice(10, 16).join("")}`;
}

export function useSessionId(): string {
  const [id] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    const existing = params.get("s");
    if (existing) return existing;
    const fresh = uuid();
    params.set("s", fresh);
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
    return fresh;
  });
  return id;
}