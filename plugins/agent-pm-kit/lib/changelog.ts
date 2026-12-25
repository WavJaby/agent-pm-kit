// SPDX-License-Identifier: MIT
// Reads the CHANGELOG.md shipped in the plugin root for the update notice. Sections: `## [X.Y.Z] - date`; the bullets under `### Action needed` are the items (`None.` or no bullet: none).
// tools/version_check.ts enforces the headings and the three fixed subsections; this is the only CHANGELOG (the release body and README read it too).

const HEAD = /^## \[(\d+(?:\.\d+)*)\]/;

/** Dotted numeric versions, part by part: 0.1.10 > 0.1.9. */
export function cmpVersion(a: string, b: string): number {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Action needed items of every version v with recorded < v <= installed, in file order (newest first): ["0.1.5: item", ...]. */
export function actionSince(text: string, recorded: string, installed: string): string[] {
  const out = [];
  let version: string | null = null,
    action = false;
  for (const line of text.split(/\r?\n/)) {
    const h = HEAD.exec(line);
    if (h) {
      version = h[1] as string;
      action = false;
      continue;
    }
    if (line.startsWith("## ")) {
      version = null;
      continue;
    } // [Unreleased] and other headings: not a release
    if (line.startsWith("### ")) {
      action = line === "### Action needed";
      continue;
    }
    if (version && action && line.startsWith("- ") && cmpVersion(version, recorded) > 0 && cmpVersion(version, installed) <= 0) out.push(`${version}: ${line.slice(2)}`);
  }
  return out;
}
