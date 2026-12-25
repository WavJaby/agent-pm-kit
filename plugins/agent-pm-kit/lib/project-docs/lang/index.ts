// SPDX-License-Identifier: MIT
// The language boundary of the hidden-notes tools: which backend owns a source file, and the note key form.
//
// Everything that depends on how a language spells a definition or a doc comment lives in one `Backend` per language (symbol.ts), so a note on a Java method and one on a Python function share one index, one marker grammar and one report.
// A new language = one row in LANGUAGES and its file. A grammar (0.4-1.4 MB of WASM) is loaded when a file of its language is first asked for, never at import.
import fs from "node:fs";
import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import { wasmPath } from "../../plugin-root.ts";
import { C } from "./c.ts";
import { JAVA } from "./java.ts";
import { JS } from "./js.ts";
import { PYTHON } from "./python.ts";
import { RUST } from "./rust.ts";
import { withTree, type Backend, type Language } from "./symbol.ts";
import { TS, TSX } from "./ts.ts";

export { MODULE, qualify, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

/** Registration order = the order `defaultPackage` asks in. */
export const LANGUAGES: readonly Language[] = [PYTHON, JAVA, RUST, C, JS, TS, TSX];
export const sourceSuffixes: readonly string[] = LANGUAGES.flatMap((l) => l.suffixes);

/** The key of a symbol's note: the grammar of a doc's code citation, `src/pkg/mod.py#K.g`; the file's own note is the bare path. */
export const noteKey = (file: string, symbol: string): string => (symbol ? `${file}#${symbol}` : file);
/** False for the retired dotted form (`src.a.f`): the part before `#` of a note key is a source file's path. */
export const isNoteKey = (name: string): boolean => sourceSuffixes.some((s) => name.split("#", 1)[0]!.endsWith(s));

/** The language owning a source file, by suffix; null for anything else. Loads nothing. */
export const languageFor = (file: string): Language | null => LANGUAGES.find((l) => l.suffixes.includes(path.extname(file))) ?? null;

/** The repo-relative directory `--package` defaults to: the first language with an unambiguous answer. */
export function defaultPackage(repo: string): string | null {
  for (const l of LANGUAGES) {
    const dir = l.defaultPackage?.(repo);
    if (dir) return dir;
  }
  return null;
}

let runtime: Promise<typeof import("web-tree-sitter")> | undefined;
const parsers = new Map<Language, Promise<Parser>>();
const opened = new Map<Language, Backend>();

async function newParser(language: Language): Promise<Parser> {
  // locateFile: the runtime would otherwise look for its .wasm beside its own module, which is a chunk in the release.
  runtime ??= import("web-tree-sitter").then(async (ts) => {
    await ts.Parser.init({ locateFile: () => wasmPath("web-tree-sitter.wasm") });
    return ts;
  });
  const { Language: Grammar, Parser } = await runtime;
  return new Parser().setLanguage(await Grammar.load(await fs.promises.readFile(wasmPath(language.grammar))));
}

/** The parser of a language, its grammar loaded once per process. */
function parserOf(language: Language): Promise<Parser> {
  let parser = parsers.get(language);
  if (!parser) parsers.set(language, (parser = newParser(language)));
  return parser;
}

/** The backend of the language owning `file`; null when no language owns it. Rejects when the grammar does not load: a caller must refuse, never read on without that language. */
export async function backendFor(file: string): Promise<Backend | null> {
  const language = languageFor(file);
  if (!language) return null;
  const parser = await parserOf(language);
  let backend = opened.get(language);
  if (!backend) opened.set(language, (backend = language.open(parser)));
  return backend;
}

/** What `use` reads off the syntax tree of `text`, for a question no Backend answers; no node may leave `use`. Null and rejections as backendFor. */
export async function readTree<T>(file: string, text: string, use: (root: Node) => T): Promise<T | null> {
  const language = languageFor(file);
  return language && withTree(await parserOf(language), text, use);
}
