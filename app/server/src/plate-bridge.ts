/**
 * Headless Plate <-> Yjs <-> markdown bridge (server-side).
 *
 * The collaboration layer keeps one shared `Y.Doc` per session whose root is a
 * `Y.XmlText` (the @platejs/yjs / @slate-yjs "XmlText-everywhere" model). Plate
 * editors on the clients bind to that same root via `@platejs/yjs`, and this
 * module lets the Node backend convert between that Yjs document and the
 * markdown that CanvasMCP stores — without a DOM, React, or a provider.
 *
 * Verified headless in Node (Phase 2 spikes): markdown round-trips through
 * `createStaticEditor` + `MarkdownPlugin`, and a `Y.Doc` seeded from markdown
 * reads back correctly through `withTYjs`.
 *
 * Key API facts (see project memory for the full spike notes):
 *   - Yjs root: `ydoc.get('content', Y.XmlText)` — the @platejs/yjs default name.
 *   - Seed:     `await slateToDeterministicYjsState('content', value)` -> Uint8Array
 *               applied with `Y.applyUpdate(ydoc, update)`.
 *   - Read:     `withTYjs(editor, root, { autoConnect:false }); e.connect(); e.children`.
 *   - Serialize:`editor.api.markdown.serialize({ value })` (options form, NOT positional).
 */
import { BaseBasicBlocksPlugin, BaseBasicMarksPlugin } from '@platejs/basic-nodes';
import { BaseCodeBlockPlugin } from '@platejs/code-block';
import { BaseLinkPlugin } from '@platejs/link';
import { BaseListPlugin } from '@platejs/list';
import { MarkdownPlugin } from '@platejs/markdown';
import {
  BaseTablePlugin,
  BaseTableCellHeaderPlugin,
  BaseTableCellPlugin,
  BaseTableRowPlugin,
} from '@platejs/table';
import { slateToDeterministicYjsState, withTYjs } from '@platejs/yjs';
import { type Value } from 'platejs';
import { createStaticEditor } from 'platejs/static';
import remarkGfm from 'remark-gfm';
import * as Y from 'yjs';

/** Yjs top-level type name; must match the @platejs/yjs default the clients use. */
export const YJS_ROOT = 'content';

/**
 * Server-side plugin set: the Base (non-React) plugins for the block types that
 * round-trip through markdown, plus `MarkdownPlugin` with `remark-gfm` for GFM
 * tables. Mirrors the subset of the web `EditorKit` that has a markdown
 * equivalent; non-round-tripping blocks (columns/callout/toggle/toc) are
 * intentionally absent — same limitation as the existing editor<->canvas link.
 */
const plugins = [
  BaseBasicBlocksPlugin,
  BaseBasicMarksPlugin,
  BaseListPlugin,
  BaseCodeBlockPlugin,
  BaseLinkPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
  BaseTableCellPlugin,
  BaseTableCellHeaderPlugin,
  MarkdownPlugin.configure({ options: { remarkPlugins: [remarkGfm] } }),
];

// One headless editor for markdown <-> value conversion (no Yjs binding).
let _mdEditor: ReturnType<typeof createStaticEditor> | null = null;
function mdEditor(): ReturnType<typeof createStaticEditor> {
  return (_mdEditor ??= createStaticEditor({ plugins }));
}

/**
 * A fresh headless Plate editor with the server plugin set. Used to bind a Yjs
 * root via `withTYjs` (e.g. in tests that simulate a client editor driving the
 * shared doc). Distinct from `mdEditor`, which is a singleton for md conversion.
 */
export function createHeadlessEditor(): ReturnType<typeof createStaticEditor> {
  return createStaticEditor({ plugins });
}

/** Deserialize a markdown string into a Plate `Value`. */
export function markdownToValue(md: string): Value {
  return mdEditor().api.markdown.deserialize(md) as Value;
}

/** Serialize a Plate `Value` back to a markdown string. */
export function valueToMarkdown(value: Value): string {
  return mdEditor().api.markdown.serialize({ value });
}

/** Read the current Yjs root as a Plate `Value` (binds a throwaway editor). */
function readYjsValue(root: Y.XmlText): Value {
  const e = withTYjs(createStaticEditor({ plugins }), root, {
    autoConnect: false,
  });
  (e as unknown as { connect: () => void }).connect();
  return (e as unknown as { children: Value }).children;
}

/** Serialize the current content of a `Y.Doc` to markdown. */
export function yjsToMarkdown(ydoc: Y.Doc): string {
  const root = ydoc.get(YJS_ROOT, Y.XmlText);
  return valueToMarkdown(readYjsValue(root));
}

/** Whether the Yjs root is empty (no content seeded yet). */
export function yjsIsEmpty(ydoc: Y.Doc): boolean {
  return ydoc.get(YJS_ROOT, Y.XmlText).length === 0;
}

/**
 * Seed a `Y.Doc` from markdown. Applies the canonical initial update produced
 * from the deserialized value. Caller should guard on `yjsIsEmpty` to keep it
 * idempotent (do not overwrite a doc that already has live content).
 */
export async function seedYjsFromMarkdown(ydoc: Y.Doc, md: string): Promise<void> {
  Y.applyUpdate(ydoc, await prepareMarkdownUpdate(md));
}

/** Build the canonical initial Yjs update for a markdown string (async). */
export async function prepareMarkdownUpdate(md: string): Promise<Uint8Array> {
  return slateToDeterministicYjsState(YJS_ROOT, markdownToValue(md));
}

/**
 * Apply a prebuilt update to a `Y.Doc`, first clearing the root. Sync, so it
 * can run inside a `DirectConnection.transact` callback. Broadcasts to all
 * connected clients through the Hocuspocus server that owns the doc. The
 * optional `origin` tags the transaction so the Hocuspocus `onStoreDocument`
 * hook can distinguish agent writes (which persist explicitly) from human edits.
 */
export function applyUpdateToDoc(
  ydoc: Y.Doc,
  update: Uint8Array,
  origin?: unknown,
): void {
  const root = ydoc.get(YJS_ROOT, Y.XmlText);
  ydoc.transact(
    () => {
      root.delete(0, root.length);
    },
    origin,
  );
  Y.applyUpdate(ydoc, update, origin);
}

/**
 * Replace the entire Yjs content with new markdown (an agent write). Convenience
 * wrapper combining `prepareMarkdownUpdate` + `applyUpdateToDoc`.
 */
export async function applyMarkdownToYjs(ydoc: Y.Doc, md: string): Promise<void> {
  applyUpdateToDoc(ydoc, await prepareMarkdownUpdate(md));
}