// SPDX-License-Identifier: MIT
// Reads and strips /** documentation, shared by the Java, C, JavaScript and TypeScript backends.
import type { Node } from "web-tree-sitter";
import { endLine, startLine, type Cut, type Doc } from "./symbol.ts";

export function blockDoc(node: Node): Doc {
  const raw = node.text.split("\n");
  const lines = raw.map((line, i) => {
    let s = line.trim();
    if (i === 0) s = s.replace(/^\/\*\*/, "").trim();
    if (i === raw.length - 1) s = s.replace(/\*\/$/, "").trimEnd();
    return s.replace(/^\* ?/, "").trimEnd();
  });
  return { value: lines.join("\n").trim(), line: startLine(node), end: endLine(node), lines };
}

/** Cuts by comment span, not by line, so a declaration sharing its documentation's line survives. */
export function stripBlockDocs(text: string, cuts: readonly Cut[], comments: readonly Node[]): string {
  const edits = cuts
    .map((cut) => {
      const hits = comments.filter((n) => startLine(n) === cut.first && endLine(n) === cut.last);
      if (hits.length !== 1) throw new Error(`lines ${cut.first}-${cut.last}: expected one doc block, found ${hits.length}`);
      return { node: hits[0]!, cut };
    })
    .sort((a, b) => b.node.startIndex - a.node.startIndex);
  let data = text;
  for (const { node, cut } of edits) {
    let start = node.startIndex,
      end = node.endIndex;
    const lineStart = data.slice(0, start).lastIndexOf("\n") + 1;
    const newline = data.indexOf("\n", end);
    const lineEnd = newline < 0 ? data.length : newline + 1;
    const indent = data.slice(lineStart, start);
    const kept = (node.text.match(/[^\n]*\n|[^\n]+$/g) ?? []).slice(0, cut.marker - cut.first);
    while (kept.length && ["", "*"].includes(kept.at(-1)!.trim())) kept.pop();
    let replacement: string;
    if (!kept.length || (kept.length === 1 && kept[0]!.trim() === "/**")) {
      if (!indent.trim() && !data.slice(end, lineEnd).trim()) [start, end] = [lineStart, lineEnd];
      else while (data[end] === " ") end++;
      replacement = "";
    } else if (kept.length === 1) replacement = `${kept[0]!.trimEnd()} */`;
    else replacement = `${kept.join("")}${indent.trim() ? "" : indent} */`;
    data = data.slice(0, start) + replacement + data.slice(end);
  }
  return data;
}
