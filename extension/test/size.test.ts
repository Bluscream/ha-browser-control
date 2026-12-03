import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const MAX_LINES = 1000;

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(join(ROOT, dir), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|mjs|js|html|css)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("file size limit", () => {
  it(`no source file is over ${String(MAX_LINES)} lines`, async () => {
    const files = [...(await sources("src")), ...(await sources("scripts")), ...(await sources("test"))];
    expect(files.length).toBeGreaterThan(10);
    const tooLong: string[] = [];
    for (const file of files) {
      const lines = (await readFile(file, "utf8")).split("\n").length;
      if (lines > MAX_LINES) tooLong.push(`${file}: ${String(lines)}`);
    }
    expect(tooLong).toEqual([]);
  });
});
