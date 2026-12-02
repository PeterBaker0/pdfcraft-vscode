import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { HostConfig, RendererSetting, ThemeKind } from "./protocol";

export interface WebviewHtmlOptions {
  extensionUri: vscode.Uri;
  webview: vscode.Webview;
  author: string;
  renderer: RendererSetting;
  themeKind: ThemeKind;
  isMac: boolean;
}

export function buildWebviewHtml(options: WebviewHtmlOptions): string {
  const { extensionUri, webview, author, renderer, themeKind, isMac } = options;
  const nonce = getNonce();
  const cspSource = webview.cspSource;
  const mediaRoot = path.join(extensionUri.fsPath, "media");
  const config: HostConfig = { author, renderer, themeKind, isMac };
  const configJson = JSON.stringify(config).replace(/</g, "\\u003c");
  const hostCss = fs.readFileSync(path.join(mediaRoot, "host.css"), "utf8");
  const hostJs = fs
    .readFileSync(path.join(mediaRoot, "host.js"), "utf8")
    .replace(/<\/script/gi, "<\\/script");

  // Inline CSS and host.js so the webview never hits vscode-resource URLs
  // (those 401 over Remote-SSH). Glue/wasm are sent later via postMessage.
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; script-src 'nonce-${nonce}' blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src ${cspSource} blob:; worker-src blob:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style nonce="${nonce}">${hostCss}</style>
  <title>PdfCraft</title>
</head>
<body>
  <div id="error">Loading PdfCraft…</div>
  <canvas id="pdfcraft" data-host="page" tabindex="0"></canvas>
  <script nonce="${nonce}">window.pdfcraftConfig = ${configJson};</script>
  <script nonce="${nonce}">${hostJs}</script>
</body>
</html>`;
}

export function getNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";
  for (let i = 0; i < 32; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}
