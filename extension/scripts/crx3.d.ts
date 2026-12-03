/** The part of the untyped `crx3` package used by release.mjs. */
declare module "crx3" {
  interface Crx3Options {
    keyPath?: string;
    crxPath?: string;
    zipPath?: string;
    xmlPath?: string;
    crxURL?: string;
  }
  export default function crx3(files: string[], options: Crx3Options): Promise<unknown>;
}
