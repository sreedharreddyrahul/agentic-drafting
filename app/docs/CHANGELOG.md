# AgenticDrafting — Changelog

All notable changes to this project's spec and implementation. Versions are
spec/implementation milestones, not strict semver.

## Spec 0.1 — 2026-06-26

Initial spec. Forks resolved pre-build (see `REQUIREMENTS.md` §7):

- Agent drives CanvasMCP over stdio (MCP client); TS full-stack; manual streaming
  agentic tool-use loop; chat + action-timeline UI; native `node:http` backend.
- FR-1..10, NFR-1..6 laid out.

## Iteration 0.2 — 2026-06-26

Plate editor front-and-center, two-way linked to CanvasMCP.

- UI rewritten to a two-column layout: a **Plate.js rich-text editor** as the
  main pane (shadcn/ui + Tailwind v4, `@plate/editor-basic` registry) and the
  agent chat + action timeline in a right sidebar.
- A single markdown document (`session.md`, overridable via `SESSION_DOC`) is
  the shared workspace. `GET /api/document` auto-creates it on session load;
  `POST /api/document` saves (each save = one CanvasMCP revision).
- Two-way link: Plate ↔ markdown ↔ CanvasMCP. The editor autosaves (debounced
  ~1.5s) and has a manual **Save** button; after each agent run the editor
  reloads so the agent's edits appear live. CanvasMCP stays the source of truth.
- Backend: typed `CanvasClient` helpers (`getDocument`/`updateDocument`/
  `createDocument`/`listDocuments`/`ensureDocument`); the agent's system prompt
  is told the session doc name. Note: FastMCP serializes list returns as one
  text content per row, so `listDocuments` parses rows per-element.
- Editor scope = the basic nodes kit (headings, blockquote, hr, bold/italic/
  underline/strikethrough/code/highlight/kbd) with markdown autoformat and
  keyboard shortcuts. Lists/code-blocks are not in the basic kit (future).
- Verified: both workspaces typecheck; web build (Vite + Tailwind + Plate);
  `/api/document` round-trip; a real agent run edited `session.md` and
  revisions accumulated on the canvas.

## Iteration 0.3 — 2026-06-26

Full Plate editor (the `@plate/editor-ai` registry block), keeping the agent
sidebar and the CanvasMCP markdown bridge.

- Replaced the basic-nodes editor with the complete Plate editor via
  `npx shadcn@latest add @plate/editor-ai` (same file structure as the
  platejs.org block): `EditorKit` (`editor-kit.tsx`) + the kit/plugin/UI tree
  under `src/components/{editor,ui}`, all `@platejs/*` v53.
- Kept every editing feature: lists, links, code-block, tables, toggle, toc,
  callout, columns, math, date, mention, emoji, font, align, line-height, slash
  command, autoformat, drag-and-drop, cursor-overlay, block-menu, exit-break,
  markdown (remark-gfm/math/emoji), and fixed + floating toolbars (auto-rendered
  by `FixedToolbarKit`/`FloatingToolbarKit`). Export keeps HTML/PDF/PNG/Markdown;
  import keeps HTML/Markdown.
- Trimmed the backend-dependent / non-round-tripping pieces: `AIKit` +
  `CopilotKit` (inline AI needs `/api/ai/command` — omitted; the sidebar agent
  still drives CanvasMCP), `DiscussionKit`/`CommentKit`/`SuggestionKit`
  (annotations don't round-trip through markdown), the `AIToolbarButton` +
  `CommentToolbarButton` from the fixed and floating toolbars, and the "Ask AI"
  items from the slash menu and block context menu. Deleted the generated
  Next.js `src/app/api/{ai,uploadthing}` routes (we're Vite + `node:http`).
- Dropped **docx import/export** (`DocxKit` + the `@platejs/docx-io` Word
  menu items): `@platejs/docx` imports Node `node:fs`/`node:path`/`node:crypto`
  at module load and `@platejs/docx-io` (mammoth/jszip) pulls Node builtins —
  no browser polyfill for `fs`, so docx belongs on a backend (like the deleted
  Next.js routes), not in a pure Vite client. Removing it eliminated the Vite
  "Module `path`/`events` has been externalized for browser compatibility"
  warnings. Re-add via a server route later if needed.
- Cut `@uploadthing/react` out of the live graph: `media-placeholder-node.tsx`
  now uses a local object-URL "upload" (in-session blob URLs) instead of
  `useUploadFile`, since media is URL/embed-only with no upload route. This
  removed the other source of the `path`/`events` externalization warnings.
- `EditorPane.tsx` now drives `usePlateEditor({ plugins: EditorKit })` +
  `<Plate editor onChange>` + `<Editor variant="default">`. The CanvasMCP
  bridge is unchanged: imperative `reload(content)` (deserialize → setValue,
  with a skip-next-change guard), debounced ~1.5s autosave via
  `editor.api.markdown.serialize()`, and a manual Save bar. `MarkdownKit`
  wires remark-gfm/math/emoji so tables, lists, code blocks, math, and emoji
  survive the markdown round-trip to the canvas.
- Media is URL/embed-only (`MediaKit` sets `disableUploadInsert: true`); no
  upload route.
- Fixed `Tooltip must be used within TooltipProvider`: `EditorPane` now wraps
  the editor in `<TooltipProvider>` (the fixed/floating toolbar buttons render
  Tooltips and need the provider ancestor).
- Fixed registry/installed drift: react-day-picker v10 renamed
  `initialFocus` → `autoFocus` (`date-node.tsx`); added `@types/lodash` +
  `@types/node` (`types: ["vite/client","node"]`) for the lodash/per-package
  imports and `NodeJS.Timeout`.
- Note: the agent's isolated canvas store lives at `server/.canvasmcp/store.db`
  (the server runs from the `server/` workspace, so CanvasMCP's cwd-relative
  default lands there), not `AgenticDrafting/.canvasmcp/store.db`.
- Verified: both workspaces typecheck; web build; `/api/document` round-trips
  a heading + bullet/ordered lists + fenced code + link + GFM table; a real
  agent run added a `## Glossary` section and a new revision landed on the
  canvas. Not committed.

## Iteration 0.4 — 2026-06-26

Light theme by default with a manual mode toggle.

- Added `next-themes` and wrapped the app in `ThemeProvider` (`main.tsx`):
  `attribute="class"`, `defaultTheme="system"`, `enableSystem`,
  `disableTransitionOnChange`. **Default mode is Auto** — the app follows the
  OS `prefers-color-scheme`.
- Split the palette in `globals.css`: `:root` is now the **light** palette
  (the base), `.dark` holds the full dark palette (blue-purple brand identity
  kept; light uses a darker primary for contrast on white, dark keeps the
  original bright primary on near-black). shadcn's `@custom-variant dark
  (&:is(.dark *))` + `@theme inline` mapping are unchanged, so all `@plate`
  editor UI and shadcn components follow the mode.
- Rewrote `styles.css` to alias its custom vars onto the theme vars
  (`--bg`→`--background`, `--panel`→`--card`, `--panel-2`→`--muted`,
  `--text`→`--foreground`, `--muted`→`--muted-foreground`, `--accent`→`--primary`,
  `--border`→`--border`) so the sidebar/timeline/header follow light/dark
  instead of the old hardcoded dark hex. The chat submit button text now uses
  `--primary-foreground` (was a hardcoded near-black that was unreadable on the
  light-mode primary). `--green`/`--red` stay as fixed semantic status colors.
- Added a 3-way **ModeToggle** (`components/ModeToggle.tsx`) in the app header:
  Light / Dark / Auto, with a checkmark on the active mode and a Sun/Moon
  trigger icon that reflects the resolved theme (guards against first-paint
  mismatch with a `mounted` flag).
- Verified: both workspaces typecheck; web build; `dev:local` starts clean
  (server `:3000` + vite `:5173`), `/` → 200, `/api/document` round-trips, and
  the dev log shows no `events`/`path` externalization or Tooltip warnings.
  Not committed.
- Follow-up fix: toolbar tool icons were grayed-out on hover in both modes.
  `toolbar.tsx`'s `toolbarButtonVariants` base (and the dropdown-arrow variant)
  used `hover:text-muted-foreground`, which dimmed the icon to a desaturated
  gray against the muted hover bg. Changed to `hover:text-foreground` so the
  icon keeps a readable color on hover (muted bg highlight remains) in both
  light and dark. Same `ToolbarButton` covers the fixed and floating toolbars.
- Re-skinned to match **platejs.org** exactly: replaced the custom blue-purple
  oklch palette with the platejs.org "neutral" tokens, extracted verbatim from
  its compiled CSS (both `:root` light and `.dark`). Light: `--background #fff`,
  `--foreground #0a0a0a`, `--primary #171717`, `--border #e5e5e5`, `--ring #a1a1a1`,
  `--brand #3080ff`, `--highlight #fac800`, `--destructive #e40014`. Dark:
  `--background #0a0a0a`, `--card #171717`, `--primary #e5e5e5`, `--border #ffffff1a`
  (white 10%), `--ring #737373`, `--brand #54a2ff`, `--highlight #fac800`,
  `--destructive #ff6568`. `--brand` (the plate `registry:style` value) drives
  selection/cursor/focus; `--highlight` drives the text-highlight marker. Since
  every editor + shadcn component consumes these via `@theme inline`, the
  editor colors, borders, and the 3-way mode dropdown now render identically to
  platejs.org in both modes. Adjusted `styles.css` (sidebar) to the neutral
  tokens: chat submit button → `bg-primary text-primary-foreground` (was
  `bg-accent`, which is now a light gray), input focus border → `--ring`, and
  the "running" status text → `--brand`. Verified: web build; `dev:local` clean;
  `/` → 200, `/api/document` → 200. Not committed.