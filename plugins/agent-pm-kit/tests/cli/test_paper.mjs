// SPDX-License-Identifier: MIT
// paper: fetch of hostile and plain e-prints (no network: a preloaded module answers fetch), the LaTeX reports, figures with and without PDF tools, a sparse corpus member. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { PLUGIN } from "../harness.mjs";
import { cases, has, lacks, PRIVATE } from "../repo.mjs";
import { tool } from "../tool.mjs";

const NT = process.platform === "win32";
const PAPERS = `proj/${PRIVATE}/papers`;
const refused = (c, pattern) => {
  assert.equal(c.rc, 1, c.all);
  assert.match(c.err, pattern);
  lacks(c.err, "    at ");
};

/** One tar member, header checksum included. */
function member(name, data = "", { type = "0", link = "", prefix = "", size } = {}) {
  const body = Buffer.from(data),
    h = Buffer.alloc(512);
  const octal = (n, at, width) => h.write(`${n.toString(8).padStart(width - 1, "0")}\0`, at);
  h.write(name, 0, 100);
  octal(0o644, 100, 8);
  octal(size ?? body.length, 124, 12);
  h.write(type, 156);
  h.write(link, 157);
  h.write("ustar\x0000", 257, "latin1");
  h.write(prefix, 345);
  h.fill(" ", 148, 156);
  octal(
    h.reduce((a, b) => a + b, 0),
    148,
    8,
  );
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const tar = (...members) => Buffer.concat([...members, Buffer.alloc(1024)]);
const pax = (key, value) => {
  let n = 0;
  const rest = ` ${key}=${value}\n`;
  const bytes = () => Buffer.byteLength(rest) + String(n).length;
  while (n !== bytes()) n = bytes();
  return member("pax", n + rest, { type: "x" });
};

/** `paper fetch` with the reply arXiv would give -> run result. */
async function get(r, payload, args = ["2606.22417"], { status = 200 } = {}) {
  r.put("reply.bin", payload);
  r.put("net.mjs", `import fs from "node:fs";\nglobalThis.fetch = async (url, init) => { fs.writeFileSync(${JSON.stringify(r.at("asked"))}, url + " " + init.headers["User-Agent"]); return new Response(fs.readFileSync(${JSON.stringify(r.at("reply.bin"))}), { status: ${status} }); };\n`);
  const [cmd, ...pre] = tool("paper");
  return r.exec(cmd, [...pre, "fetch", ...args], { cwd: "proj", extraEnv: { NODE_OPTIONS: `--import=${pathToFileURL(r.at("net.mjs")).href}` } });
}
/** run with PATH = git's directory + dir. */
const runOn = (r, dir, ...args) => {
  const [cmd, ...pre] = tool("paper");
  const bare = (process.env.PATH ?? "").split(path.delimiter).filter((d) => !["pdftotext", "pdftoppm"].some((t) => [t, `${t}.exe`, `${t}.cmd`].some((f) => fs.existsSync(path.join(d, f)))));
  return r.exec(cmd, [...pre, ...args], { cwd: "proj", extraEnv: { PATH: [r.at(dir), ...bare].join(path.delimiter) } });
};
const MAIN = "\\documentclass{a}\n\\begin{document}\n\\section{One}\\end{document}\n";

cases("paper", {
  "fetch: a tar.gz with directories, long and prefixed names lands whole; --force replaces it, without it nothing is asked": async (r) => {
    await r.repo("proj");
    const deep = `${"d".repeat(60)}/${"e".repeat(60)}`;
    const got = await get(
      r,
      gzipSync(
        tar(
          member("./"),
          member("figs/", "", { type: "5" }),
          member("main.tex", MAIN),
          member("sub/a.tex", "\\section{Deep}\n"),
          member("p.tex", "p", { prefix: "pre" }),
          member("././@LongLink", `${deep}/gnu.tex\0`, { type: "L" }),
          member("short", "gnu"),
          pax("path", `${deep}/päx.tex`),
          member("short", "pax"),
          member("g", "", { type: "g" }),
          member("last.txt", "x"),
        ),
      ),
      ["https://arxiv.org/abs/2606.22417v2", "--slug", "my-paper"],
    );
    assert.equal(got.rc, 0, got.all);
    assert.equal(r.read("asked"), "https://arxiv.org/e-print/2606.22417v2 project-docs-paper/1.0 (agent tooling; one e-print per invocation)");
    has(got.out, `${PRIVATE}/papers/my-paper_2606.22417v2/source (`, "my-paper_2606.22417v2: 5 tex, 0 floats, 0 inline plot envs, 0 includegraphics, 0 figure files");
    const src = `${PAPERS}/my-paper_2606.22417v2/source`;
    assert.deepEqual(
      ["main.tex", "pre/p.tex", `${deep}/gnu.tex`, `${deep}/päx.tex`, "last.txt"].map((f) => r.read(`${src}/${f}`)),
      [MAIN, "p", "gnu", "pax", "x"],
    );
    assert.ok(fs.statSync(r.at(`${src}/figs`)).isDirectory());
    fs.rmSync(r.at("asked"));
    const again = ["2606.22417v2", "--slug", "my-paper"];
    has((await get(r, "", again)).out, "already fetched; --force to replace");
    assert.ok(!r.exists("asked"));
    assert.equal((await get(r, tar(member("only.tex", "x")), [...again, "--force"])).rc, 0); // a tar without gzip
    assert.deepEqual(fs.readdirSync(r.at(src)), ["only.tex"]);
  },

  "fetch: one gzipped .tex becomes main.tex; an old-style id is one directory": async (r) => {
    await r.repo("proj");
    assert.equal((await get(r, gzipSync(MAIN), ["hep-th/9901001"])).rc, 0);
    assert.equal(r.read(`${PAPERS}/hep-th_9901001/source/main.tex`), MAIN);
    has(await r.ok("paper", "proj", "outline", "hep-th"), "main.tex", "One");
  },

  "fetch: an unsafe or damaged archive is refused whole, an existing source stays, nothing lands outside": async (r) => {
    await r.repo("proj");
    assert.equal((await get(r, gzipSync(MAIN))).rc, 0);
    const good = member("good.tex", "x");
    const hostile = {
      "symbolic link": [member("l", "", { type: "2", link: "../../../../../out" }), /a symbolic link/],
      "hard link": [member("l", "", { type: "1", link: "good.tex" }), /a hard link/],
      "device": [member("c", "", { type: "3" }), /a character device/],
      "FIFO": [member("f", "", { type: "6" }), /a FIFO/],
      "unknown type": [member("s", "", { type: "S" }), /unknown type "S"/],
      "..": [member("a/../../evil.tex", "x"), /`\.\.`/],
      "pax ..": [Buffer.concat([pax("path", "../evil.tex"), member("ok.tex", "x")]), /`\.\.`/],
      "GNU ..": [Buffer.concat([member("L", "../evil.tex\0", { type: "L" }), member("ok.tex", "x")]), /`\.\.`/],
      "prefix ..": [member("evil.tex", "x", { prefix: ".." }), /`\.\.`/],
      "absolute": [member("/evil.tex", "x"), /an absolute path/],
      "drive": [member("C:evil.tex", "x"), /an absolute path/],
      "backslash": [member("a\\..\\..\\evil.tex", "x"), /a backslash/],
      "sparse": [Buffer.concat([pax("GNU.sparse.major", "1"), member("ok.tex", "x")]), /a sparse file/],
      "past the end": [member("big.tex", "x", { size: 1e6 }), /runs past its end/],
      "bad header": [Buffer.alloc(512, 7), /no valid header/],
      ...(NT ? { stream: [member("a.tex:s", "x"), /Windows cannot store/] } : {}),
    };
    const before = fs
      .readdirSync(r.at("."), { recursive: true })
      .filter((f) => !f.includes(".git"))
      .sort();
    for (const [name, [bad, pattern]] of Object.entries(hostile)) {
      const c = await get(r, gzipSync(tar(good, bad)), ["2606.22417", "--force"]);
      assert.match(c.err, pattern, name);
      refused(c, pattern);
    }
    refused(await get(r, gzipSync(tar(member("a", "x"), member("a/b.tex", "x"))), ["2606.22417", "--force"]), /cannot be stored/); // fails half-way through the writes
    refused(await get(r, "%PDF-1.7 ...", ["2606.22417", "--force"]), /published no LaTeX source/);
    refused(await get(r, "<html>", ["2606.22417", "--force"]), /neither a tar archive nor/);
    refused(await get(r, gzipSync(Buffer.from([1, 0, 2])), ["2606.22417", "--force"]), /neither a tar archive nor/);
    refused(await get(r, gzipSync(MAIN).subarray(0, 30), ["2606.22417", "--force"]), /does not unpack/);
    refused(await get(r, "", ["2606.22417", "--force"], { status: 403 }), /HTTP 403\. No e-print available/);
    refused(await get(r, "", ["an-abstract"]), /no arXiv id in 'an-abstract'/);
    assert.equal((await get(r, "", ["2606.22417", "--slug", "../x"])).rc, 2);
    assert.deepEqual(
      fs
        .readdirSync(r.at("."), { recursive: true })
        .filter((f) => !f.includes(".git"))
        .sort(),
      before,
    );
    assert.equal(r.read(`${PAPERS}/2606.22417/source/main.tex`), MAIN);
  },

  "status, outline and tables read the source in \\input order, never a file outside it": async (r) => {
    const src = `${PRIVATE}/papers/demo_1/source`;
    await r.repo("proj", {
      "docs/secret.tex": "\\section{Secret}\n",
      [`${src}/a_main.tex`]: "\\titleformat{\\section}{x}\n\\begin{document}\n% \\input{never}\n\\input{sec/z}\n\\input{../../../../secret}\n\\appendix\n\\section*{End}\n",
      [`${src}/never.tex`]: "\\subsection{Unused}\n",
      [`${src}/sec/z.tex`]: Buffer.from("\\section{A {nested} title}\r\n\\label{sec:z}\r\ncaf\xe9 \\begin{table*}\r\n\\caption{Scores \\textbf{of}\r\n all}\\label{tab:s}\r\n\\end{table*}\r\n\\begin{figure}\\begin{tikzpicture}\\end{figure}\r\n", "latin1"),
    });
    assert.equal(await r.ok("paper", "proj", "outline", "demo"), "\na_main.tex\n      6  (appendix)\n      7  End\n\nsec/z.tex\n      1  A {nested} title  [sec:z]\n\nnever.tex\n        1  Unused\n");
    assert.equal(await r.ok("paper", "proj", "tables", "demo", "--captions"), `table*    ${"tab:s".padEnd(28)} sec/z.tex:3\n    Scores \\textbf{of} all\nfigure    ${"(no label)".padEnd(28)} sec/z.tex:7\n    \n`);
    assert.equal(await r.ok("paper", "proj", "status", "demo_1"), "demo_1: 3 tex, 2 floats, 1 inline plot envs, 0 includegraphics, 0 figure files\n  tier 1 -- every figure is inline TikZ/pgfplots; coordinates are in the source\n");
  },

  "figures: the PDF tools on PATH read and render; without them a uv command is printed": async (r) => {
    const dir = `${PRIVATE}/papers/demo_1`,
      src = `${dir}/source`;
    await r.repo("proj", { [`${src}/m.tex`]: "\\includegraphics[width=1cm]{figs/chart}\n\\includegraphics{photo.png}\n", [`${src}/figs/chart.pdf`]: "Accuracy 93.25 Baseline 81.50", [`${src}/figs/glyphs.pdf`]: "A c c u r a c y", [`${src}/photo.png`]: "png", [`${src}/old.eps`]: "eps" });
    // Fakes: text = the file's bytes; a render = the resolution. As installed on Windows by a package manager: a .cmd shim.
    for (const [name, code] of [
      ["pdftotext", "process.stdout.write(fs.readFileSync(a.at(-2)))"],
      ["pdftoppm", "fs.writeFileSync(a.at(-1) + '.png', a[a.indexOf('-r') + 1])"],
    ]) {
      r.put(`bin/${name}.mjs`, `import fs from "node:fs";\nconst a = process.argv.slice(2);\n${code};\n`);
      const shim = r.at(`bin/${name}${NT ? ".cmd" : ""}`);
      fs.writeFileSync(shim, NT ? `@"${process.execPath}" "${r.at(`bin/${name}.mjs`)}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${r.at(`bin/${name}.mjs`)}" "$@"\n`, { mode: 0o755 });
    }
    const plain = await runOn(r, "bin", "figures", "demo");
    assert.equal(plain.rc, 0, plain.all);
    has(plain.out, "figs/chart.pdf  [m.tex]\n    tier 2  text layer readable\n", "figs/glyphs.pdf  [(not cited)]\n    tier 3  text layer shattered", "old.eps  [(not cited)]\n    tier 3  EPS", "photo.png  [m.tex]\n    tier 3  no text layer");
    assert.ok(!r.exists(`proj/${dir}/render`));
    const drawn = await runOn(r, "bin", "figures", "demo", "--extract", "--dpi", "90");
    has(drawn.out, "      Accuracy 93.25 Baseline 81.50\n", `rendered -> ${dir}/render/figs_glyphs.pdf.png`);
    assert.deepEqual(
      ["figs_glyphs.pdf.png", "photo.png.png"].map((f) => r.read(`proj/${dir}/render/${f}`)),
      ["90", "png"],
    );
    const none = await runOn(r, "empty", "figures", "demo", "--extract", "--match", "glyphs");
    assert.equal(none.rc, 0, none.all);
    has(none.out, "no pdftotext on PATH", "no pdftoppm on PATH", "uv run --no-project --with pymupdf python -c", "glyphs.pdf", "dpi=150");
    lacks(none.out, "chart.pdf");
    has((await runOn(r, "empty", "figures", "demo", "--match", "nothing")).out, "no figure files under");
    assert.equal((await runOn(r, "empty", "figures", "demo", "--dpi", "x")).rc, 2);
  },

  "paper in a sparse corpus member: outline checks out the one paper it names, by partial name, absolute or relative path": async ({ repo, put, exec, run, ok, exists, at }) => {
    const [one, two, gone, studied] = ["trap_2508.21433", "trap_2508.30000", "gone_2603.3", "studied_2601.1"]; // source/ only, but studied: in the member their dir does not exist
    await repo("proj", { ".gitignore": `/${PRIVATE}/\n` }, { commit: true });
    await repo(
      `proj/${PRIVATE}`,
      { [`papers/${one}/source/main.tex`]: "\\section{Sparse intro}\n", [`papers/${two}/source/main.tex`]: "\\section{Two}\n", [`papers/${gone}/source/a.tex`]: "\\section{Moved}\n", [`papers/${studied}/README.md`]: "study\n", [`papers/${studied}/source/main.tex`]: "\\section{Studied}\n" },
      { commit: true },
    );
    const made = await exec(process.execPath, [path.join(PLUGIN, "tools", "worktree_set.mjs"), "create", "s1", "--project", at("proj")]);
    assert.equal(made.rc, 0, made.all);
    const wt = path.relative(at("."), made.out.trim().split("\n").at(-1));
    const member = `${wt}/${PRIVATE}`;
    const out = (...names) => names.filter((n) => exists(`${member}/papers/${n}/source`));
    assert.ok(exists(`${member}/papers/${studied}/README.md`));
    assert.deepEqual(out(one, two, gone, studied), []);
    const ambiguous = await run("paper", wt, "outline", "trap");
    assert.equal(ambiguous.rc, 1);
    assert.ok(ambiguous.err.includes(one) && ambiguous.err.includes(two), ambiguous.err);
    const unknown = await run("paper", wt, "outline", "nope");
    assert.equal(unknown.rc, 1);
    for (const name of [one, two, gone, studied]) assert.ok(unknown.err.includes(name), unknown.err);
    assert.deepEqual(out(one, two, gone, studied), []);
    assert.match(await ok("paper", wt, "outline", "2508.21433"), /Sparse intro/);
    assert.deepEqual(out(one, two, gone, studied), [one]);
    await ok("paper", wt, "outline", at(`${member}/papers/${two}`));
    await ok("paper", `${wt}/docs`, "outline", `.agent/papers/${studied}`);
    assert.deepEqual(out(one, two, gone, studied), [one, two, studied]);
  },
});
