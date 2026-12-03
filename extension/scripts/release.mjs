// Packs a release from dist/ (run `npm run build` first): one zip per browser, the Firefox zip
// again as an unsigned .xpi, the sources for AMO's review, a signed .crx when CRX_KEY_PATH names
// a private key, and SHA256SUMS. The zips are reproducible: a checkout of the same commit built
// with the same lockfile gives byte-identical zips. Every entry is stamped with SOURCE_DATE_EPOCH,
// else the commit's time. (A .crx carries a signature, so it is only reproducible with the same key.)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import crx3 from "crx3";
import { zipFiles } from "./zip.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "release");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const version = String(pkg.version);
const name = "ha-browser-control";

/** @param {string[]} args */
function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

if (git(["status", "--porcelain", "--", "."]).trim() !== "") {
  throw new Error("extension/ has uncommitted changes: commit them first, a release is built from a commit.");
}
const epoch = process.env.SOURCE_DATE_EPOCH ?? git(["log", "-1", "--format=%ct"]).trim();
const at = new Date(Number(epoch) * 1000);
if (Number.isNaN(at.getTime())) throw new Error(`Not a timestamp: ${epoch}`);

/** @param {string} dir */
async function filesUnder(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const full = join(entry.parentPath, entry.name);
        return { path: relative(dir, full).split(sep).join("/"), data: await readFile(full) };
      }),
  );
}

// The source zip holds the extension's tracked files (paths relative to extension/).
const sources = await Promise.all(
  git(["ls-files", "-z", "--", "."])
    .split("\0")
    .filter((path) => path !== "")
    .map(async (path) => ({ path, data: await readFile(join(root, path)) })),
);

const firefox = await filesUnder(join(root, "dist", "firefox"));
const archives = {
  [`${name}-firefox-${version}.zip`]: firefox,
  // Same bytes as the Firefox zip: an unsigned .xpi for about:debugging or Developer Edition.
  [`${name}-firefox-${version}.xpi`]: firefox,
  [`${name}-chromium-${version}.zip`]: await filesUnder(join(root, "dist", "chromium")),
  [`${name}-source-${version}.zip`]: sources,
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const sums = [];
for (const [file, files] of Object.entries(archives)) {
  if (files.length === 0) throw new Error(`Nothing to pack for ${file}: run npm run build first.`);
  const zip = zipFiles(files, at);
  await writeFile(join(out, file), zip);
  sums.push(`${createHash("sha256").update(zip).digest("hex")}  ${file}`);
  console.log(`release/${file}`);
}

const keyPath = process.env.CRX_KEY_PATH;
if (keyPath === undefined || keyPath === "") {
  console.log("CRX_KEY_PATH is not set: skipping the signed .crx (set it to a PEM private key to build one).");
} else {
  // crx3 would create a new key at a missing path; a release must never sign with a stray key.
  await access(keyPath).catch(() => {
    throw new Error(`CRX_KEY_PATH=${keyPath} does not exist; not creating a new key.`);
  });
  const crxFile = `${name}-chromium-${version}.crx`;
  await crx3([join(root, "dist", "chromium", "manifest.json")], { keyPath, crxPath: join(out, crxFile) });
  const crx = await readFile(join(out, crxFile));
  sums.push(`${createHash("sha256").update(crx).digest("hex")}  ${crxFile}`);
  console.log(`release/${crxFile}`);
}

await writeFile(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
console.log("release/SHA256SUMS");
