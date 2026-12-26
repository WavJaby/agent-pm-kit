// Builds the report page: <out>/index.html, one file holding its script, styles and licence notices.
// One file: written atomically, and its parts cannot be of different versions. A classic script, since browsers block module scripts on file://.
// Default: mutating
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin, type Rollup } from "vite";
import solidBeer from "solid-beer/vite";
import solid from "vite-plugin-solid";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(ROOT, "plugins", "agent-pm-kit", "lib", "quota", "report", "page", "app");

// solid-beer's stylesheet names three whole icon fonts (~1.4 MB) and a CDN fallback per font. The page draws its icons as inline SVG; BeerCSS's own glyphs stay in its small embedded subset font.
const offlineCss = (): Plugin => ({
  name: "offline-css",
  enforce: "pre",
  transform(code, id) {
    if (!/solid-beer[\\/]dist[\\/]styles\.css/.test(id)) return null;
    return code.replace(/@font-face\s*\{[^}]*assets\/material-symbols[^}]*\}/g, "").replace(/,\s*url\(https:\/\/[^)]*\)\s*format\("woff2"\)/g, "");
  },
});

// Packages whose shipped file holds another package's code, with no notice for it there.
// BeerCSS's embedded subset font is Material Symbols (Apache-2.0): the same licence text covers it.
const VENDORED: Record<string, string> = { "material-dynamic-colors": "@material/material-color-utilities", "solid-beer": "beercss" };

// Notices of every package with code in the output, from the module list of the bundle, so a new import cannot be missed.
function notices(modules: string[]): string {
  const dirs = new Set<string>();
  for (const id of modules) {
    const hit = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id.replace(/^\0/, "").split("?")[0]!);
    if (hit) dirs.add(path.normalize(hit[1]!));
  }
  // Found from the host's own directory, as the bundler resolves it: a path built from ROOT can spell the same directory differently (another drive mapping).
  for (const dir of [...dirs]) {
    const inner = VENDORED[path.basename(dir)];
    if (inner) dirs.add([path.join(dir, "node_modules", inner), path.join(dir, "..", inner)].find((d) => fs.existsSync(d))!);
  }
  const texts = [...dirs].map((dir) => {
    const { name, version } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { name: string; version: string };
    const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
    if (!file) throw new Error(`no licence file in ${name}`);
    return `${name} ${version}\n\n${fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").trim()}`;
  });
  return texts.sort().join("\n\n----\n\n");
}

export async function buildPage(out: string): Promise<string> {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production"; // picks the packages' production builds whatever the caller's environment says
  let result: Rollup.RollupOutput;
  try {
    const built = await build({
      configFile: false,
      envFile: false,
      root: APP,
      logLevel: "silent",
      plugins: [offlineCss(), solidBeer(), solid()],
      build: {
        write: false,
        modulePreload: false,
        cssCodeSplit: false,
        assetsInlineLimit: () => true,
        rollupOptions: { input: path.join(APP, "main.tsx"), output: { format: "iife" } },
      },
    });
    result = (Array.isArray(built) ? built[0]! : built) as Rollup.RollupOutput;
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
  const chunks = result.output.filter((o) => o.type === "chunk");
  const assets = result.output.filter((o) => o.type === "asset");
  const css = assets.filter((a) => a.fileName.endsWith(".css"));
  if (chunks.length !== 1 || css.length !== 1 || assets.length !== 1) throw new Error(`page build: expected one script and one stylesheet, got ${result.output.map((o) => o.fileName).join(", ")}`);
  const script = chunks[0]!.code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  const style = String(css[0]!.source);
  if (/url\(\s*(?!["']?(?:data:|#))/.test(style)) throw new Error("page build: the stylesheet names a file or address outside the page");
  const licences = notices(Object.keys(chunks[0]!.modules));
  const html = [
    "<!doctype html>",
    `<!--\n${licences.replace(/--/g, "- -")}\n\n----\n\nMaterial Symbols subset font, Google, Apache-2.0 (text above)\n-->`,
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<link rel="icon" href="data:,"><title>Quota report</title>',
    `<style>${style}</style></head>`,
    `<body><script>${script}</script></body></html>`,
    "",
  ].join("\n");
  const file = path.join(out, "index.html");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(file, html);
  return file;
}
