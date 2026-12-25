// SPDX-License-Identifier: MIT
import fs from "node:fs";
import os from "node:os";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\\/-]/g, (c) => (c === "-" ? "\\x2d" : "\\" + c));
const word = "[\\p{L}\\p{N}_]";

export function nameRe(n: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${esc(n)}(?![\\p{L}\\p{N}_-])`, "giu");
}

export function redactor(opts: { home?: string; env?: NodeJS.ProcessEnv; host?: string } = {}): (text: string) => string {
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  const host = opts.host ?? os.hostname();
  const homes = new Set([home]);
  try {
    homes.add(fs.realpathSync.native(home));
  } catch {
    /* Home may not exist. */
  }
  const subs = new Set<string>();
  for (const h of homes) for (const v of [h, h.replace(/\\/g, "/"), h.replace(/\\/g, "\\\\"), h.replace(/\\/g, "/").toLowerCase(), h.toLowerCase()]) if (v.length > 3) subs.add(v);
  const accounts = new Set(
    [
      home
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop(),
      env.USERNAME,
      env.USER,
    ].filter((v): v is string => v !== undefined && v.length >= 3),
  );
  const hosts = new Set([host, host.split(".")[0] ?? ""].filter((v) => v.length >= 3));
  const alt = [...accounts]
    .sort((a, b) => b.length - a.length)
    .map(esc)
    .join("|");
  const boundary = `(?<!${word})`;
  const end = `(?!${word})`;
  const patterns: [RegExp, string][] = [
    [new RegExp(`${boundary}[\\p{L}\\p{N}_.+-]+@[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}${end}`, "giu"), "<email>"],
    [new RegExp(`${boundary}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${end}`, "giu"), "<uuid>"],
    [/(?<![\p{L}\p{N}_-])[0-9a-f]{12,64}(?![\p{L}\p{N}_-])/gu, "<hex>"],
    [new RegExp(`${boundary}(?:sk-ant-|ghp_|github_pat_|xox[bp]-)[\\p{L}\\p{N}_-]{10,}`, "gu"), "<token>"],
    [new RegExp(`(?:${boundary}[a-z]:[\\\\/]{1,4}users|(?<![\\p{L}\\p{N}_.])/(?:home|Users))[\\\\/]{1,4}(?!public${end})[\\p{L}\\p{N}_.-]+`, "giu"), "~"],
  ];
  const segment = alt ? new RegExp(`(?:(?<=[\\\\/])(?:${alt})(?![\\p{L}\\p{N}_.-])|(?<![\\p{L}\\p{N}_.-])(?:${alt})(?=[\\\\/]))`, "giu") : null;
  const identity = alt ? new RegExp(`(${boundary}(?:user|username|logname|login|account)${end}["']?\\s*[=:]\\s*["\x60]?)(?:${alt})(?![\\p{L}\\p{N}_.-])`, "giu") : null;
  return (input) => {
    let text = input;
    for (const s of [...subs].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(esc(s), "giu"), () => "~");
    for (const [pattern, replacement] of patterns) text = text.replace(pattern, () => replacement);
    if (segment) text = text.replace(segment, () => "<name>");
    if (identity) text = text.replace(identity, (_m, g1: string) => g1 + "<name>");
    for (const name of hosts) text = text.replace(nameRe(name), () => "<name>");
    return text;
  };
}
