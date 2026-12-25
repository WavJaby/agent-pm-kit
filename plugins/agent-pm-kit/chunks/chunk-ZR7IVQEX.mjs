// plugins/agent-pm-kit/lib/iso-time.ts
var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
function isoSeconds(s) {
  const m = ISO_RE.exec(s);
  if (!m) return NaN;
  const [y, mo, d, H = "0", M = "0", S = "0", frac = "0", zone] = m.slice(1);
  const [year, month, day, hour, minute, second] = [y, mo, d, H, M, S].map(Number);
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (new Date(wall).getUTCMonth() !== month - 1 || new Date(wall).getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return NaN;
  if (zone === void 0) return new Date(year, month - 1, day, hour, minute, second, ms).getTime() / 1e3;
  if (zone === "Z") return wall / 1e3;
  const off = (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * 6e4;
  return (zone[0] === "+" ? wall - off : wall + off) / 1e3;
}

export {
  isoSeconds
};
//# sourceMappingURL=chunk-ZR7IVQEX.mjs.map
