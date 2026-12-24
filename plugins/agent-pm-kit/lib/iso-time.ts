// SPDX-License-Identifier: MIT
// The one reader of a date or datetime a person types on a command line.

// date, or date + time with an optional zone (Z or +-hh:mm); a zone needs a time
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** `YYYY-MM-DD`, or a datetime with an optional zone -> epoch seconds; a datetime without zone is local time; NaN when not one of those forms. */
export function isoSeconds(s: string): number {
  const m = ISO_RE.exec(s);
  if (!m) return NaN;
  const [y, mo, d, H = "0", M = "0", S = "0", frac = "0", zone] = m.slice(1) as string[];
  const [year, month, day, hour, minute, second] = [y, mo, d, H, M, S].map(Number) as [number, number, number, number, number, number];
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);  // the wall-clock fields as if UTC
  if (new Date(wall).getUTCMonth() !== month - 1 || new Date(wall).getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return NaN;  // Feb 30, month 13 and the like
  if (zone === undefined) return new Date(year, month - 1, day, hour, minute, second, ms).getTime() / 1000;
  if (zone === "Z") return wall / 1000;
  const off = (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * 60_000;
  return (zone[0] === "+" ? wall - off : wall + off) / 1000;
}
