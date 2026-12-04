// Builds dist/firefox and dist/chromium from one source tree.
import { build } from "esbuild";
import { Resvg } from "@resvg/resvg-js";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const base = JSON.parse(await readFile(join(root, "src", "manifest.base.json"), "utf8"));

/** @type {Record<string, string>} */
const entries = {
  background: "src/background.ts",
  content: "src/content.ts",
  offscreen: "src/offscreen.ts",
  options: "src/pages/options.ts",
  popup: "src/pages/popup.ts",
};
/** @type {Record<string, string[]>} */
const staticFiles = {
  firefox: ["options.html", "popup.html", "pages.css"],
  chromium: ["options.html", "popup.html", "pages.css", "offscreen.html"],
};
const iconSizes = [16, 32, 48, 128];

export const targets = {
  firefox: {
    ...base,
    background: { scripts: ["background.js"] },
    // Firefox's default MV3 policy adds upgrade-insecure-requests, which turns ws:// into wss:// and
    // makes a plain-HTTP Home Assistant unreachable. Same policy without that directive.
    content_security_policy: { extension_pages: "script-src 'self'" },
    browser_specific_settings: {
      gecko: {
        id: "ha-browser-control@bluscream",
        // 140 (ESR): the first release that reads data_collection_permissions, which AMO requires;
        // it also has everything else used here (MV3, scripting world "MAIN", optional_host_permissions).
        strict_min_version: "140.0",
        // Tab URLs/titles and page state go to the user's own Home Assistant, which AMO counts as
        // browsing/website activity leaving the extension.
        data_collection_permissions: { required: ["browsingActivity", "websiteActivity"] },
      },
      // Firefox for Android reads data_collection_permissions from 142.
      gecko_android: { strict_min_version: "142.0" },
    },
  },
  chromium: {
    ...base,
    permissions: [...base.permissions, "offscreen", "userScripts"],
    background: { service_worker: "background.js" },
    // 116: WebSocket traffic keeps the service worker alive.
    minimum_chrome_version: "116",
  },
};

const svg = await readFile(join(root, "assets", "logo.svg"));
const icons = new Map(
  iconSizes.map((size) => [size, new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng()]),
);

await rm(dist, { recursive: true, force: true });
for (const [name, manifest] of Object.entries(targets)) {
  const out = join(dist, name);
  await mkdir(join(out, "icons"), { recursive: true });
  const names = name === "firefox" ? Object.keys(entries).filter((entry) => entry !== "offscreen") : Object.keys(entries);
  await build({
    entryPoints: Object.fromEntries(names.map((key) => [key, join(root, entries[key] ?? "")])),
    outdir: out,
    bundle: true,
    format: "iife",
    target: name === "firefox" ? "firefox140" : "chrome116",
    minify: false,
    legalComments: "none",
    logLevel: "warning",
  });
  for (const file of staticFiles[name] ?? []) await cp(join(root, "src", "pages", file), join(out, file));
  for (const [size, png] of icons) await writeFile(join(out, "icons", `icon-${size}.png`), png);
  await writeFile(join(out, "manifest.json"), `${JSON.stringify({ ...manifest, version: pkg.version }, null, 2)}\n`);
  console.log(`built dist/${name}`);
}
