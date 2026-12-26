// SPDX-License-Identifier: MIT
// Installs the built quota report index.html into <state>/reports/quota/ when content differs.
// Shipped plugin: copies lib/quota/report/web/index.html. Source checkout: builds once via tools/build_page.ts and rebuilds only when a page source is newer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeFileAtomic } from "../../lockfile.ts";
import { stateRoot } from "../../paths.ts";
import { PLUGIN_ROOT } from "../../plugin-root.ts";

/** Default report directory: <state>/reports/quota. */
export const reportDir = (root: string = stateRoot()): string => path.join(root, "reports", "quota");

const SHIPPED_REL = path.join("lib", "quota", "report", "web", "index.html");

function maxMtime(p: string): number {
  const st = fs.statSync(p, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  let hi = st.mtimeMs;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const m = maxMtime(path.join(p, e.name));
    if (m > hi) hi = m;
  }
  return hi;
}

function newestPageSource(pluginRoot: string, buildTool: string): number {
  const report = path.join(pluginRoot, "lib", "quota", "report");
  return Math.max(maxMtime(path.join(report, "page", "app")), maxMtime(path.join(report, "strings")), maxMtime(path.join(report, "text.ts")), maxMtime(path.join(report, "data-files.ts")), maxMtime(buildTool));
}

export type InstallOptions = {
  /** Target directory for index.html (default <state>/reports/quota). */
  reportDir?: string;
  /** Override plugin root (tests). */
  pluginRoot?: string;
  /** Override tools/build_page.ts path (tests). */
  buildTool?: string;
};

export type InstallResult = {
  file: string;
  installed: boolean;
  source: "shipped" | "built" | "cached";
};

/** Installs index.html into reportDir when absent or content differs; returns its path. Throws a clear one-line error when neither the shipped page nor tools/build_page.ts is present. */
export async function installReportPage(opts: InstallOptions = {}): Promise<InstallResult> {
  const dir = opts.reportDir ?? reportDir(),
    pluginRoot = opts.pluginRoot ?? PLUGIN_ROOT,
    target = path.join(dir, "index.html"),
    shipped = path.join(pluginRoot, SHIPPED_REL);

  if (fs.existsSync(shipped)) {
    const next = fs.readFileSync(shipped),
      same = fs.existsSync(target) && fs.readFileSync(target).equals(next);
    if (!same) {
      fs.mkdirSync(dir, { recursive: true });
      writeFileAtomic(target, next);
    }
    return { file: target, installed: !same, source: "shipped" };
  }

  const buildTool = opts.buildTool ?? path.resolve(pluginRoot, "..", "..", "tools", "build_page.ts");
  if (!fs.existsSync(buildTool)) throw new Error(`built report page not found at ${shipped} and no tools/build_page.ts to build it`);

  const targetStat = fs.statSync(target, { throwIfNoEntry: false });
  if (targetStat && targetStat.mtimeMs >= newestPageSource(pluginRoot, buildTool)) return { file: target, installed: false, source: "cached" };

  const mod = (await import(pathToFileURL(buildTool).href)) as { buildPage: (out: string) => Promise<string> };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quota-page-"));
  try {
    const built = await mod.buildPage(tmp),
      next = fs.readFileSync(built),
      same = fs.existsSync(target) && fs.readFileSync(target).equals(next);
    if (!same) {
      fs.mkdirSync(dir, { recursive: true });
      writeFileAtomic(target, next);
    } else {
      const now = new Date();
      fs.utimesSync(target, now, now);
    }
    return { file: target, installed: !same, source: "built" };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
