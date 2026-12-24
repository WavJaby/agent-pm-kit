// SPDX-License-Identifier: MIT
// What a language backend owes the hidden-notes core. The core knows symbols (qualified name, place in the file, documentation) and never a parser.
import type { Node, Parser } from "web-tree-sitter";
import type { WasmName } from "../../plugin-root.ts";

/** Symbol of the file itself. */
export const MODULE = "";

/** Symbol of `name` inside `parent`. */
export const qualify = (parent: string, name: string): string => (parent ? `${parent}.${name}` : name);

/** One documentation block. `value` = the cleaned text; `lines` = the same text, one entry per source line `line..end`, so the core finds the source line of a `@@` marker without knowing the delimiters. */
export type Doc = { value: string; line: number; end: number; lines: string[] };

/**
 * One annotatable thing. `line..end` = the whole definition with its header, 1-based and inclusive (module: 0, it is the file).
 * `bodyLine` = first line after the header, null without a body: the body digest starts there, so "same code, new name" matches exactly across a rename.
 * `members` = direct member names, read for the module's surface digest.
 */
export type Sym = { name: string; kind: "module" | "class" | "function" | "attribute" | "type alias"; line: number; end: number; bodyLine: number | null; doc: Doc | null; members: string[] };

/** One marked doc block to strip: keep `first..marker-1`, drop the rest. 1-based source lines; `marker` = the line of the first `@@`. */
export type Cut = { first: number; last: number; marker: number };

/** One language with its grammar loaded. */
export interface Backend {
  /** Every symbol by its qualified name inside the file, the module under `MODULE`. A key holds no whitespace and no backtick, so it can be cited. Throws on text it cannot read, never "no symbols". */
  parse(text: string): Map<string, Sym>;
  /** 1-based inclusive line ranges `parse` skipped because the grammar could not read them; empty for a language whose `parse` throws instead. */
  partial(text: string): [number, number][];
  /** Removes the note half of each cut block and keeps the human half verbatim; a block that was only note goes. */
  strip(text: string, cuts: readonly Cut[]): string;
  /** The code with documentation set aside, as a comparable string: equal before and after a strip that touched documentation only. */
  shape(text: string): string;
}

/** One language before its grammar is loaded: everything answerable from a path alone. */
export type Language = {
  name: string;
  suffixes: readonly string[];
  grammar: WasmName;
  open(parser: Parser): Backend;
  /** Source files that carry nothing annotatable, by base name. */
  skip?: (base: string) => boolean;
  /** Repo-relative directory `--package` defaults to, null when nothing is unambiguous. */
  defaultPackage?: (repo: string) => string | null;
  /** A trailing `Key: value` line that belongs to another tool and that a note must not swallow. */
  declared?: RegExp;
};

export const moduleSym = (doc: Doc | null, members: string[]): Sym => ({ name: MODULE, kind: "module", line: 0, end: 0, bodyLine: null, doc, members });

export const startLine = (n: Node): number => n.startPosition.row + 1;
export const endLine = (n: Node): number => n.endPosition.row + 1;
export const field = (n: Node | null | undefined, name: string): Node | null => n?.childForFieldName(name) ?? null;

/** Parses, hands the root to `use` and frees the tree: WASM memory is not garbage collected, so no node may leave `use`. */
export function withTree<T>(parser: Parser, text: string, use: (root: Node) => T): T {
  const tree = parser.parse(text);
  if (!tree) throw new Error("tree-sitter: the parser holds no language"); // the only case parse() documents besides a cancel, which nothing here requests
  try {
    return use(tree.rootNode);
  } finally {
    tree.delete();
  }
}

/** Every node in source order; `prune` nodes are left out with all below them. */
export function* nodes(root: Node, prune: (n: Node) => boolean = () => false): Generator<Node> {
  const stack = [root];
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (prune(n)) continue;
    yield n;
    const children = n.children; // the node caches this array: read it, never reverse it
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
}

/** The text of every token outside the `prune` nodes, in source order. */
export const tokens = (root: Node, prune: (n: Node) => boolean): string[] => [...nodes(root, prune)].filter((n) => !n.childCount).map((n) => n.text);
