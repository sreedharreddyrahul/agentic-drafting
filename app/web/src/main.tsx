import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { App } from "./App";
import "./globals.css";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

// NOTE: no <StrictMode>. React StrictMode double-invokes effects (mount →
// unmount → remount) in dev, and @platejs/yjs's yjs.init()/yjs.destroy() are not
// idempotent against that synthetic remount: destroy() fires mid-init (the
// "[yjs] Tried to remove event handler that doesn't exist" warning), corrupting
// the Yjs binding so the second init() fails silently and the editor renders
// blank (no toolbar, can't type). Single-mount is required for the live doc.
createRoot(root).render(
  <ThemeProvider
    attribute="class"
    defaultTheme="system"
    enableSystem
    disableTransitionOnChange
  >
    <App />
  </ThemeProvider>,
);