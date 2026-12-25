// SPDX-License-Identifier: MIT
// The report page around its data: page/{page.html,page.css,page.js} and the uPlot copy, inlined into one file that opens offline.
// Reads: page/* of the plugin and skills/delegation-orchestrator/scripts/vendor/uplot.
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT } from "../../plugin-root.ts";
import { REPORT_DIR } from "./text.ts";

export const UPLOT_VERSION = "1.6.32"; // the page script uses this build's focus.dist, focus.alpha, paths.stepped / bars, sync
const UPLOT_DIR = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts", "vendor", "uplot");
export const TOK_MAX = 24; // models per pool the token-type switch has rules for; one past it shows under "all" only
const TOK_CSS = Array.from({ length: TOK_MAX }, (_, i) => `.tokpick>input[data-i="${i}"]:checked~.ptok[data-i="${i}"]{display:block}`).join(""); // one attribute more than the hide rule, so it wins
const HIDE_TOK = '.tokpick>input:checked:not([data-i="all"])~.ptok{display:none}';

const inScript = (text: string): string => text.replaceAll("</", "<\\/"); // cannot close the script element
const asset = (name: string): string => fs.readFileSync(path.join(REPORT_DIR, "page", name), "utf8").replaceAll("\r\n", "\n");

/** A uPlot file; throws on another build than UPLOT_VERSION. */
export function uplot(name: "uplot.min.js" | "uplot.min.css", dir = UPLOT_DIR): string {
  const text = fs.readFileSync(path.join(dir, name), "utf8");
  if (name.endsWith(".js") && !text.slice(0, 200).includes(`v${UPLOT_VERSION})`)) throw new Error(`vendor/uplot/${name} is not uPlot ${UPLOT_VERSION}`);
  return text.replaceAll("</script", "<\\/script");
}

/** HTML of each place; title and lang are inserted raw. mode: the radios before main; tabCss: the rules of those tabs; qdata: the page script's data. */
export type PageParts = { lang: string; title: string; gen: string; icons: string; mode: string; tabs: string; tabCss: string; controls: string; body: string; qdata: unknown };

/** One pass over the frame, so an inserted text is never searched for placeholders. */
export function pageHtml(p: PageParts): string {
  const places: Record<string, string> = {
    LANG: p.lang,
    TITLE: p.title,
    GEN: p.gen,
    ICONS: p.icons,
    MODE: p.mode,
    TABS: p.tabs,
    TABCSS: p.tabCss,
    CONTROLS: p.controls,
    BODY: p.body,
    DATA: inScript(JSON.stringify(p.qdata)),
    CSS: asset("page.css") + HIDE_TOK + TOK_CSS,
    JS: asset("page.js"),
    ULIBCSS: uplot("uplot.min.css"),
    ULIBJS: uplot("uplot.min.js"),
  };
  return asset("page.html").replace(/%([A-Z]+)%/g, (whole, name: string) => places[name] ?? whole);
}
