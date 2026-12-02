// Surface a file's hidden notes at the moment they can still change what happens:
// PreToolUse on Edit/Write (before the change is written) and PostToolUse on Read.
//
// Reads only docs/hidden-note/.notes-index.json -- no uv, no Python, no griffe. This runs on every
// Read and every Edit, so anything slower than a small JSON read would cost more than the
// notes are worth. The index is rebuilt by notes.py on every write, so it cannot go stale
// relative to the stubs.
//
// Fail-safe: any error exits 0 with no output, which is indistinguishable from "no notes".
// A broken hook must never block an edit.
//
// Importable: hiddenContext(files, event) for other agent adapters.
// The stdin entry runs only when this file is the process entry point.

import { readFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { addContext } from "../../../hooks/sticky.mjs";
import { hookError } from "../../../lib/hook-errors.mjs";

// Same marker list, same order, as notes.py's ROOT_MARKERS -- all three walkers have to agree
// on where a project starts or a file resolves to notes in one place and not the other. Git is
// the weakest marker, not a requirement: a non-git checkout holding the notes tree is a
// hidden-notes project and used to be refused outright.
const ROOT_MARKERS = ["docs/hidden-note", "pyproject.toml", ".git"];

function repoRoot(from) {
  let dir = resolve(from);
  for (let i = 0; i < 40; i++) {
    if (ROOT_MARKERS.some((m) => existsSync(join(dir, ...m.split("/"))))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

// One entry per language backend in tools/_lang.py -- the hooks cannot import it, so this list is repeated here and in notes-stop.mjs and has to stay the same.
const SOURCE_SUFFIXES = [".py", ".java"];

// Notes section for one file; "" when it has none. Throws on a broken index: hiddenContext drops that file only.
function section(file, event) {
  if (!SOURCE_SUFFIXES.some((s) => file.endsWith(s))) return "";
  const root = repoRoot(dirname(file));
  if (!root) return "";

  const indexPath = join(root, "docs", "hidden-note", ".notes-index.json");
  if (!existsSync(indexPath)) return "";
  const index = JSON.parse(readFileSync(indexPath, "utf8"));

  const key = relative(root, file).split(sep).join("/");
  const notes = index[key];
  if (!notes) return "";

  const body = Object.entries(notes)
    .map(([name, text]) => `--- ${name}\n${text.trim()}`)
    .join("\n\n");

  const lede =
    event === "PreToolUse"
      ? `Hidden notes for ${key} -- read before changing it; one may record why the obvious change was already tried and reverted.`
      : `Hidden notes for ${key}.`;
  return `${lede}\n\n${body}`;
}

// Sections of the given files in order, joined by a blank line; "" when none. One file's failure drops only that file.
export function hiddenContext(files, event) {
  const out = [];
  for (const file of files) {
    try {
      const s = section(file, event);
      if (s) out.push(s);
    } catch {
      /* silent by design */
    }
  }
  return out.join("\n\n");
}

// Direct entry only (Claude hook): stdin JSON -> one file -> one envelope. Importing runs nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    try {
      const ev = JSON.parse(raw);
      const file = ev?.tool_input?.file_path;
      const text = file ? hiddenContext([file], ev.hook_event_name) : "";
      if (text) addContext(ev.hook_event_name, text);
    } catch (e) {
      hookError("notes-context", e); // silent to the turn, logged
    }
    process.exit(0);
  });
}
