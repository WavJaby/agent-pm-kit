// SPDX-License-Identifier: MIT
// Platform marks of the report: one hidden <symbol> per mark, referenced by <use>. A letter in a box (logos are not publishable) unless <state>/icons/<mark>.svg holds a usable SVG.
// An SVG file is untrusted: it is parsed, and the symbol is rebuilt from allowed elements, attributes and values only.
// Reads: <state>/icons/*.svg. Writes: the same, by fetchIcons only, the one network access.
import fs from "node:fs";
import path from "node:path";
import { NAME, stateRoot } from "../../paths.ts";
import type { Platform } from "../lib.ts";

export const MARKS = ["claude", "openai", "gemini", "antigravity"] as const;
export type Mark = (typeof MARKS)[number];
const GLYPH: Readonly<Record<Mark, string>> = { claude: "C", openai: "O", gemini: "G", antigravity: "A" };
const BRANDS: readonly (readonly [Mark, RegExp])[] = [
  ["claude", /claude|opus|fable|haiku|sonnet/i],
  ["openai", /gpt|codex|openai/i],
  ["gemini", /gemini/i],
]; // as in page/page.js; a name may match several (a shared group)
export const PLATFORM_MARK: Readonly<Record<Platform, Mark>> = { claude: "claude", codex: "openai", antigravity: "antigravity" };

/** Marks of a model or group name, none for an unknown brand. */
export const brandMarks = (name: string): Mark[] => BRANDS.filter(([, rx]) => rx.test(name)).map(([mark]) => mark);
const orPlatform = (marks: Mark[], platform: Platform): Mark[] => (marks.length ? marks : [PLATFORM_MARK[platform]]);
export const modelMarks = (platform: Platform, model: string): Mark[] => orPlatform(brandMarks(model), platform);
/** A quota group shows the brands in its name, an account its platform's mark. */
export const ownerMarks = (platform: Platform, owner: string | null): Mark[] => orPlatform(platform === "antigravity" ? brandMarks(owner ?? "") : [], platform);

// ---- XML, as far as an SVG file needs it

type Element = { tag: string; attrs: Map<string, string>; children: Element[] };
const NAME_RX = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const TOKEN = new RegExp(`<!--(?:(?!--)[\\s\\S])*-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>|</(${NAME_RX})\\s*>|<(${NAME_RX})((?:\\s+${NAME_RX}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>|[^<]+`, "y");
const ATTR = new RegExp(`(${NAME_RX})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "g");
const XML_ENTITY: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
class Malformed extends Error {}

function decoded(text: string): string {
  return text.replace(/&(?:#x([\da-fA-F]+)|#(\d+)|(\w+));|&/g, (whole, hex?: string, dec?: string, name?: string) => {
    const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : null;
    if (code !== null ? code === 0 || code > 0x10ffff : !Object.hasOwn(XML_ENTITY, name ?? "")) throw new Malformed(whole);
    return code !== null ? String.fromCodePoint(code) : XML_ENTITY[name!]!;
  });
}

/** Root element of a well-formed document without a DOCTYPE; throws Malformed on anything else. A prefix must be declared; names keep it. */
function parseXml(source: string): Element {
  const text = source.replace(/^\uFEFF/, ""),
    top: Element = { tag: "", attrs: new Map(), children: [] },
    open: { el: Element; prefixes: Set<string> }[] = [{ el: top, prefixes: new Set(["xml"]) }];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < text.length; ) {
    const m = TOKEN.exec(text);
    if (!m) throw new Malformed("token");
    const [all, closed, tag, rawAttrs, selfClosed] = m,
      { el, prefixes } = open.at(-1)!;
    if (closed !== undefined) {
      if (open.length < 2 || el.tag !== closed) throw new Malformed(closed);
      open.pop();
    } else if (tag !== undefined) {
      const attrs = new Map<string, string>();
      for (const [, name, a, b] of rawAttrs!.matchAll(ATTR)) {
        if (attrs.has(name!)) throw new Malformed(name!);
        attrs.set(name!, decoded((a ?? b)!.replace(/[\t\r\n]/g, " ")));
      }
      const known = new Set([...prefixes, ...[...attrs.keys()].filter((k) => k.startsWith("xmlns:")).map((k) => k.slice(6))]);
      if ([tag, ...attrs.keys()].some((n) => n.includes(":") && !n.startsWith("xmlns:") && !known.has(n.split(":")[0]!))) throw new Malformed(tag);
      const child: Element = { tag, attrs, children: [] };
      if (open.length === 1 && top.children.length) throw new Malformed("second root");
      el.children.push(child);
      if (!selfClosed) open.push({ el: child, prefixes: known });
    } else if (!all.startsWith("<")) {
      if (open.length === 1 && all.trim()) throw new Malformed("text outside the root");
      decoded(all);
    } else if (all.startsWith("<![CDATA[") && open.length === 1) throw new Malformed("CDATA outside the root");
  }
  if (open.length !== 1 || !top.children.length) throw new Malformed("end");
  return top.children[0]!;
}

// ---- the allow-list

const NUMBERS = "[-+0-9.eE%\\s,]*";
const SHAPES = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "g"]); // anything else goes with its subtree
/** Attribute -> its allowed values: geometry only. No letter beyond the path commands and no "(" outside a transform, so no url(), script or reference. */
const SHAPE_ATTRS: Readonly<Record<string, RegExp>> = Object.fromEntries(
  Object.entries({
    ...Object.fromEntries(["cx", "cy", "r", "rx", "ry", "x", "y", "width", "height", "x1", "y1", "x2", "y2", "points", "opacity", "fill-opacity"].map((k) => [k, NUMBERS])),
    d: "[MmLlHhVvCcSsQqTtAaZz0-9.eE,+\\-\\s]*",
    "fill-rule": "(?:nonzero|evenodd)",
    "clip-rule": "(?:nonzero|evenodd)",
    transform: `(?:\\s*(?:matrix|translate|scale|rotate|skewX|skewY)\\s*\\(${NUMBERS}\\)\\s*,?)*\\s*`,
  }).map(([k, v]) => [k, new RegExp(`^${v}$`)]),
);
export const MARK_MAX = 64 << 10; // characters; a mark is a few KB
const LENGTH = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/;
/** The only attributes a raster <image> keeps beside its href. */
const IMAGE_ATTRS: Readonly<Record<string, RegExp>> = { x: LENGTH, y: LENGTH, width: LENGTH, height: LENGTH, preserveAspectRatio: /^\s*(?:defer\s+)?(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)\s*$/ };
const IMAGE_HREF = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/; // svg+xml, gif, http, relative and javascript: do not match
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAGIC: Readonly<Record<string, (b: Buffer) => boolean>> = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from("\x89PNG\r\n\x1a\n", "latin1")),
  jpeg: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  webp: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
};

const HTML_ENTITY: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => HTML_ENTITY[c]!);

/** <image> rebuilt from its parsed values, or "". Refused: an attribute beyond geometry and one href; an href that is no base64 png, jpeg or webp data URL; bytes whose magic is not the declared kind. Wrapped base64 is accepted. */
function rasterImage({ attrs }: Element, xlink: (name: string) => boolean): string {
  const isHref = (k: string): boolean => k === "href" || xlink(k),
    names = [...attrs.keys()].filter((k) => k !== "xmlns" && !k.startsWith("xmlns:")),
    hrefs = names.filter(isHref);
  if (hrefs.length !== 1 || names.some((k) => !isHref(k) && !Object.hasOwn(IMAGE_ATTRS, k))) return "";
  const m = IMAGE_HREF.exec(attrs.get(hrefs[0]!)!),
    data = m?.[2]!.replace(/\s+/g, "") ?? "";
  if (!m || !BASE64.test(data)) return "";
  const bytes = Buffer.from(data, "base64");
  if (!MAGIC[m[1]!]!(bytes)) return "";
  let geometry = "";
  for (const [k, allowed] of Object.entries(IMAGE_ATTRS)) {
    const v = attrs.get(k);
    if (v === undefined) continue;
    if (!allowed.test(v)) return "";
    geometry += ` ${k}="${escapeHtml(v.trim().split(/\s+/).join(" "))}"`;
  }
  return `<image${geometry} href="data:image/${m[1]};base64,${bytes.toString("base64")}"/>`;
}

const XLINK = "http://www.w3.org/1999/xlink";
const localName = (tag: string): string => tag.slice(tag.indexOf(":") + 1);
function shapesIn(el: Element, xlinks: ReadonlySet<string>): string {
  return el.children
    .map((c) => {
      const tag = localName(c.tag),
        bound = new Set(xlinks);
      for (const [k, v] of c.attrs)
        if (k.startsWith("xmlns:")) {
          if (v === XLINK) bound.add(k.slice(6));
          else bound.delete(k.slice(6));
        }
      if (tag === "image") return rasterImage(c, (k) => k.endsWith(":href") && bound.has(k.split(":")[0]!));
      if (!SHAPES.has(tag)) return "";
      const attrs = [...c.attrs]
        .filter(([k, v]) => Object.hasOwn(SHAPE_ATTRS, k) && SHAPE_ATTRS[k]!.test(v))
        .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
        .join("");
      if (tag !== "g") return `<${tag}${attrs}/>`;
      const inner = shapesIn(c, bound);
      return inner && `<g${attrs}>${inner}</g>`;
    })
    .join("");
}

/** SVG text -> <symbol id="ic-NAME">: its shapes in currentColor and its raster images. null: too large, a DOCTYPE or entity, not well-formed, no svg root, no usable viewBox, nothing drawable left. */
export function markSymbol(name: Mark, text: string): string | null {
  if ([...text].length > MARK_MAX || /<!\s*(DOCTYPE|ENTITY)/i.test(text)) return null;
  let root: Element;
  try {
    root = parseXml(text);
  } catch (e) {
    if (e instanceof Malformed) return null;
    throw e;
  }
  if (localName(root.tag) !== "svg") return null;
  const box = (root.attrs.get("viewBox") ?? "").replaceAll(",", " ").trim().split(/\s+/);
  if (box.length !== 4 || !box.every((v) => LENGTH.test(v)) || Number(box[2]) <= 0 || Number(box[3]) <= 0) return null;
  const body = shapesIn(root, new Set([...root.attrs].filter(([k, v]) => k.startsWith("xmlns:") && v === XLINK).map(([k]) => k.slice(6))));
  if (!body) return null;
  return `<symbol id="ic-${name}" viewBox="${box.map((v) => Number(Number(v).toPrecision(6))).join(" ")}"><g fill="currentColor">${body}</g></symbol>`;
}

const letterSymbol = (name: Mark): string =>
  `<symbol id="ic-${name}" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/><text x="8" y="12" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="currentColor">${GLYPH[name]}</text></symbol>`;

export const iconsDir = (): string => path.join(stateRoot(), "icons");

/** Usable symbol of <dir>/<name>.svg, or null. */
export function userMark(name: Mark, dir = iconsDir()): string | null {
  try {
    return markSymbol(name, new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(dir, `${name}.svg`))));
  } catch {
    return null;
  }
}

/** The page's symbols, inlined: each mark from the icons dir when usable, else its letter. */
export const iconDefs = (dir = iconsDir()): string => `<svg class="icdefs" aria-hidden="true">${MARKS.map((m) => userMark(m, dir) ?? letterSymbol(m)).join("")}</svg>`;

/** Marks for HTML; tier -> a badge drawn by CSS from data-tier, so the text of the cell stays the name. */
export function icon(marks: readonly Mark[], tier = ""): string {
  const s = marks.map((m) => `<svg class="ic" aria-hidden="true"><use href="#ic-${m}"/></svg>`).join("");
  return tier ? `<span class="icw" data-tier="${escapeHtml(tier)}">${s}</span>` : s;
}

// ---- download

export const SIMPLE_ICONS_VERSION = "16.39.0"; // pinned: this release has claude and googlegemini, no openai (removed upstream in 16.0.0) and never had antigravity
const SLUG: Readonly<Partial<Record<Mark, string>>> = { claude: "claude", gemini: "googlegemini" };
export const iconUrl = (slug: string): string => `https://cdn.jsdelivr.net/npm/simple-icons@${SIMPLE_ICONS_VERSION}/icons/${slug}.svg`;
const FETCH_MS = 30_000;

async function download(url: string): Promise<Uint8Array> {
  const r = await fetch(url, { headers: { "User-Agent": `${NAME}-quota-report` }, signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${r.statusText}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of r.body!) {
    parts.push(part);
    if ((size += part.length) > 4 * MARK_MAX) break;
  } // more bytes than a usable mark can have
  return Buffer.concat(parts);
}

/** Each mark of Simple Icons -> <dir>/<mark>.svg when usable; one line per mark, saved or missing with its reason. get: a test passes its own. */
export async function fetchIcons(dir = iconsDir(), get: (url: string) => Promise<Uint8Array> = download): Promise<{ saved: number; lines: string[] }> {
  const lines: string[] = [];
  let saved = 0;
  fs.mkdirSync(dir, { recursive: true });
  for (const mark of MARKS) {
    const slug = SLUG[mark];
    if (!slug) {
      lines.push(`missing ${mark}: no Simple Icons slug, letter mark kept`);
      continue;
    }
    const url = iconUrl(slug);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await get(url));
    } catch (e) {
      lines.push(`missing ${mark}: ${url}: ${(e as Error).message}, letter mark kept`);
      continue;
    } // the other marks still come
    if (markSymbol(mark, text) === null) {
      lines.push(`missing ${mark}: ${url}: not a usable SVG, letter mark kept`);
      continue;
    }
    const file = path.join(dir, `${mark}.svg`);
    fs.writeFileSync(file, text);
    saved++;
    lines.push(`saved ${file} (${url})`);
  }
  return { saved, lines };
}
