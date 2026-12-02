#!/usr/bin/env node
// Downloads the PdfCraft web release pinned in package.json (or the version given as the first
// argument) into media/pdfcraft/ and writes media/pdfcraft/manifest.json.
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import extract from "extract-zip";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const versionArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const version = versionArg ?? pkg.pdfcraft?.version;
if (!version) {
  throw new Error("No PdfCraft version given and package.json has no pdfcraft.version");
}

const outDir = join(root, "media", "pdfcraft");
const manifestPath = join(outDir, "manifest.json");

if (isCurrent(manifestPath, version)) {
  console.log(`PdfCraft ${version} is already in ${outDir}; skipping download.`);
  process.exit(0);
}

const zipName = `pdfcraft-web-${version}.zip`;
const url = `https://github.com/storytold/pdfcraft/releases/download/v${version}/${zipName}`;
const staging = join(root, "media", ".pdfcraft-download");
const zipPath = join(staging, zipName);
const unpackDir = join(staging, "unpacked");

rmSync(staging, { recursive: true, force: true });
mkdirSync(unpackDir, { recursive: true });

console.log(`Downloading ${url}`);
const response = await fetch(url);
if (!response.ok || !response.body) {
  throw new Error(`Download failed: ${response.status} ${response.statusText} (${url})`);
}
await pipeline(Readable.fromWeb(response.body), createWriteStream(zipPath));
console.log(`Unzipping ${zipPath}`);
await extract(zipPath, { dir: unpackDir });

const unpacked = findUnpackedRoot(unpackDir);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(root, "media"), { recursive: true });
renameDir(unpacked, outDir);

// Hosting files are only for serving the app standalone. OCR needs a module worker, which the
// webview host does not set up, so its worker and models are dropped too.
const drop = new Set(["index.html", "_headers", ".htaccess", "README.md", "HOSTING.md", "models"]);
for (const name of readdirSync(outDir)) {
  if (drop.has(name) || name.startsWith("pdfcraft-ocr-worker-")) {
    rmSync(join(outDir, name), { recursive: true, force: true });
  }
}

const manifest = {
  version,
  glue: findOne(outDir, /^pdfcraft-web-[0-9a-f]+\.js$/i),
  wasm: findOne(outDir, /^pdfcraft-web-[0-9a-f]+_bg\.wasm$/i),
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
rmSync(staging, { recursive: true, force: true });
console.log(`Wrote ${manifestPath}`);
console.log(manifest);

function isCurrent(path, expectedVersion) {
  try {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    if (manifest.version !== expectedVersion) {
      return false;
    }
    const dir = dirname(path);
    return existsSync(join(dir, manifest.glue)) && existsSync(join(dir, manifest.wasm));
  } catch {
    return false;
  }
}

function findUnpackedRoot(dir) {
  const entries = readdirSync(dir);
  const dirs = entries.filter((name) => statSync(join(dir, name)).isDirectory());
  if (dirs.length === 1 && !entries.some((name) => name.endsWith(".wasm"))) {
    return join(dir, dirs[0]);
  }
  if (entries.some((name) => name.endsWith(".wasm") || name.endsWith(".js"))) {
    return dir;
  }
  throw new Error(`Could not find unpacked PdfCraft web build in ${dir}`);
}

function findOne(dir, pattern) {
  const hits = readdirSync(dir).filter((name) => pattern.test(name));
  if (hits.length !== 1) {
    throw new Error(`Expected exactly one file matching ${pattern} in ${dir}, found: ${hits.join(", ") || "(none)"}`);
  }
  return hits[0];
}

function renameDir(from, to) {
  try {
    renameSync(from, to);
  } catch {
    // Cross-device rename can fail; copy instead.
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}
