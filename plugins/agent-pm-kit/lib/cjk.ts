// SPDX-License-Identifier: MIT
// CJK share of a reply's prose letters; used by lib/lang-check.ts and the threshold measurement, so both count the same quantity.

/** Drops what is language-neutral: code, URLs, paths, hashes, identifiers, tags. */
export function prose(t: string): string {
  return t
    .replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, " ") // fenced; an unclosed fence runs to the end
    .replace(/(`+)[^`][\s\S]*?\1/g, " ")
    .replace(/\]\([^)]*\)/g, "] ") // link target; link text stays
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)\]]+/gi, " ")
    .replace(/\b[A-Za-z]:[\\/][^\s|)\]，。；、（）「」]*/g, " ")
    .replace(/[A-Za-z0-9_.~@-]*(?:[\\/][A-Za-z0-9_.~@*-]+)+[\\/]?/g, " ")
    .replace(/\[[a-z+]+\]/g, " ") // source tags
    .replace(/(?<![\w-])--?[A-Za-z][\w-]*/g, " ") // flags
    .replace(/[A-Za-z0-9]*[_.:#@=][A-Za-z0-9_.:#@=]*[A-Za-z0-9]/g, " ") // snake, dotted, key=value
    .replace(/\b[A-Za-z]*\d[A-Za-z0-9-]*\b/g, " ") // hashes, versions, ids
    .replace(/\b[a-zA-Z]+[A-Z][a-zA-Z]*\b/g, " "); // camelCase, ALLCAPS
}

/** {cjk, letters, share}; share is null with no letters. Han only: kana and hangul count as plain letters. */
export function cjkShare(t: string): { cjk: number; letters: number; share: number | null } {
  const p = prose(t);
  const cjk = (p.match(/\p{Script=Han}/gu) ?? []).length;
  const letters = (p.match(/\p{L}/gu) ?? []).length;
  return { cjk, letters, share: letters ? cjk / letters : null };
}
