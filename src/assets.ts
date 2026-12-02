import * as fs from "node:fs";
import * as path from "node:path";
import type * as vscode from "vscode";
import type { AssetKind } from "./protocol";

/** Written by `scripts/fetch-pdfcraft.mjs`; file names carry a per-release content hash. */
export interface PdfCraftManifest {
  version: string;
  glue: string;
  wasm: string;
}

export function loadManifest(extensionUri: vscode.Uri): PdfCraftManifest {
  const manifestPath = path.join(extensionUri.fsPath, "media", "pdfcraft", "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      "PdfCraft web assets are missing. Run `pnpm fetch-pdfcraft` and reload the window.",
    );
  }
  const raw: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!isManifest(raw)) {
    throw new Error(`Invalid PdfCraft manifest at ${manifestPath}`);
  }
  const dir = path.dirname(manifestPath);
  for (const file of [raw.glue, raw.wasm]) {
    if (!fs.existsSync(path.join(dir, file))) {
      throw new Error(`PdfCraft asset ${file} is listed in the manifest but missing from disk.`);
    }
  }
  return raw;
}

export function readPdfCraftAsset(
  extensionUri: vscode.Uri,
  kind: AssetKind,
  relativePath?: string,
): { text?: string; bytes?: Uint8Array } {
  const root = path.resolve(path.join(extensionUri.fsPath, "media", "pdfcraft"));
  const manifest = loadManifest(extensionUri);
  let file: string;
  if (kind === "glue") {
    file = path.join(root, manifest.glue);
  } else if (kind === "wasm") {
    file = path.join(root, manifest.wasm);
  } else {
    if (!relativePath) {
      throw new Error("Snippet path is required.");
    }
    file = path.resolve(root, relativePath);
  }
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Refusing to read asset outside media/pdfcraft: ${relativePath ?? kind}`);
  }
  if (!fs.existsSync(file)) {
    throw new Error(`PdfCraft asset not found: ${relative}`);
  }
  if (kind === "wasm") {
    return { bytes: new Uint8Array(fs.readFileSync(file)) };
  }
  return { text: fs.readFileSync(file, "utf8") };
}

function isManifest(value: unknown): value is PdfCraftManifest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.version === "string" &&
    typeof record.glue === "string" &&
    typeof record.wasm === "string"
  );
}
