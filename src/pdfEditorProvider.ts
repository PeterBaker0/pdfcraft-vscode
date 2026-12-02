import { execFileSync } from "node:child_process";
import * as path from "node:path";
import * as vscode from "vscode";
import { loadManifest, readPdfCraftAsset } from "./assets";
import { PdfDocument } from "./pdfDocument";
import {
  asUint8Array,
  isForwardedCommand,
  isWebviewToHost,
  type HostToWebview,
  type RendererSetting,
  type ThemeKind,
  type WebviewToHost,
} from "./protocol";
import { buildWebviewHtml } from "./webviewHtml";

const VIEW_TYPE = "pdfcraft.editor";
const SAVE_TIMEOUT_MS = 20_000;

type SaveResult = { bytes: Uint8Array; name: string };

export class PdfEditorProvider implements vscode.CustomEditorProvider<PdfDocument> {
  static instance: PdfEditorProvider | undefined;

  static register(
    context: vscode.ExtensionContext,
    output: vscode.OutputChannel,
  ): vscode.Disposable {
    const provider = new PdfEditorProvider(context, output);
    PdfEditorProvider.instance = provider;
    const registration = vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    });
    return vscode.Disposable.from(registration, {
      dispose: () => {
        if (PdfEditorProvider.instance === provider) {
          PdfEditorProvider.instance = undefined;
        }
      },
    });
  }

  private readonly webviews = new WebviewCollection();
  private readonly saveWaiters = new Map<
    string,
    { resolve: (result: SaveResult) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  /** In-app tabs per Cursor PdfCraft editor. */
  private readonly sessionFiles = new WeakMap<vscode.WebviewPanel, Map<string, vscode.Uri>>();
  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<PdfDocument>
  >();
  readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {}

  async openCustomDocument(
    uri: vscode.Uri,
    openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken,
  ): Promise<PdfDocument> {
    const document = await PdfDocument.create(uri, openContext.backupId);
    const watcher = this.watchDocument(document);
    document.onDidDispose(() => watcher.dispose());
    return document;
  }

  /** Open into the focused PdfCraft instance, or a new Cursor tab if none is focused. */
  async openPdf(uri: vscode.Uri): Promise<void> {
    const panel = this.activePdfCraftPanel();
    if (panel) {
      await this.openIntoPanel(panel, uri);
      return;
    }
    await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
  }

  async resolveCustomEditor(
    document: PdfDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    this.webviews.add(document.uri, webviewPanel);
    this.filesFor(webviewPanel).set(displayName(document.uri), document.uri);
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    webviewPanel.webview.onDidReceiveMessage((message: unknown) => {
      if (!isWebviewToHost(message)) {
        this.output.appendLine(`[debug] ignored webview message: ${safePreview(message)}`);
        return;
      }
      void this.onMessage(document, webviewPanel, message);
    });

    const themeSub = vscode.window.onDidChangeActiveColorTheme((theme) => {
      this.post(webviewPanel, { type: "setTheme", kind: themeKind(theme.kind) });
    });
    webviewPanel.onDidDispose(() => themeSub.dispose());

    try {
      this.output.appendLine(`Resolving editor for ${document.uri.toString()}`);
      webviewPanel.webview.html = this.buildHtml(webviewPanel.webview);
      this.output.appendLine("Webview HTML set; waiting for host.js…");
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.output.appendLine(text);
      void vscode.window.showErrorMessage(text);
      webviewPanel.webview.html = errorPage(text);
    }
  }

  async saveCustomDocument(
    document: PdfDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    if (document.syncedToDisk) {
      document.syncedToDisk = false;
      return;
    }
    const saved = await this.requestSave(document, cancellation);
    await this.writeSavedBytes(document, this.webviews.first(document.uri), saved.name, saved.bytes, {
      notifyWorkbench: false,
    });
  }

  async saveCustomDocumentAs(
    document: PdfDocument,
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const bytes = document.syncedToDisk
      ? document.bytes
      : (await this.requestSave(document, cancellation)).bytes;
    await document.writeTo(destination, bytes);
  }

  async revertCustomDocument(
    document: PdfDocument,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const bytes = new Uint8Array(await vscode.workspace.fs.readFile(document.uri));
    document.replaceBytes(bytes);
    document.markDirty(false);
    this.reloadWebview(document);
  }

  async backupCustomDocument(
    document: PdfDocument,
    context: vscode.CustomDocumentBackupContext,
    _cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    // Last bytes we have seen (open or last save). In-app edits that have not
    // produced a pdfcraft:save event are not in this buffer.
    await vscode.workspace.fs.writeFile(context.destination, document.bytes);
    return {
      id: context.destination.toString(),
      delete: async () => {
        try {
          await vscode.workspace.fs.delete(context.destination);
        } catch {
          // Backup may already be gone.
        }
      },
    };
  }

  private async onMessage(
    document: PdfDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHost,
  ): Promise<void> {
    switch (message.type) {
      case "log":
        this.output.appendLine(`[${message.level}] ${message.message}`);
        return;
      case "ready":
        this.output.appendLine(`Ready ${displayName(document.uri)} (PdfCraft ${message.appVersion || "?"})`);
        this.post(panel, {
          type: "open",
          name: displayName(document.uri),
          bytes: document.bytes,
        });
        return;
      case "controlReady":
        this.output.appendLine(
          message.available
            ? "window.pdfcraft control API is available."
            : "window.pdfcraft control API was not installed; Ctrl+S will fall back to a message.",
        );
        return;
      case "dirty":
        this.handleDirty(document, message.dirty);
        return;
      case "save":
        await this.handleSave(document, message);
        return;
      case "failed":
        this.output.appendLine(`[error] ${message.error}`);
        void vscode.window.showErrorMessage(message.error);
        this.rejectSave(document.uri, new Error(message.error));
        return;
      case "readAsset":
        await this.handleReadAsset(panel, message);
        return;
      case "executeCommand":
        await this.handleExecuteCommand(message.command);
        return;
      case "openIntoSession":
        await this.handleOpenIntoSession(panel);
        return;
    }
  }

  private async handleOpenIntoSession(panel: vscode.WebviewPanel): Promise<void> {
    const uri = await this.pickWorkspacePdf();
    if (!uri) {
      return;
    }
    await this.openIntoPanel(panel, uri);
  }

  async pickWorkspacePdf(): Promise<vscode.Uri | undefined> {
    const files = await vscode.workspace.findFiles("**/*.pdf", "**/{node_modules,dist,.git}/**", 200);
    if (files.length === 0) {
      void vscode.window.showInformationMessage("No PDF files found in the workspace.");
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      files.map((uri) => ({
        label: vscode.workspace.asRelativePath(uri),
        description: uri.scheme === "file" ? undefined : uri.scheme,
        uri,
      })),
      { placeHolder: "Open a PDF in this PdfCraft session" },
    );
    return picked?.uri;
  }

  private async handleExecuteCommand(command: string): Promise<void> {
    if (!isForwardedCommand(command)) {
      this.output.appendLine(`[warn] ignored command from webview: ${command}`);
      return;
    }
    this.output.appendLine(`Executing ${command}`);
    try {
      await vscode.commands.executeCommand(command);
    } catch (error) {
      this.output.appendLine(
        `[error] ${command}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async handleReadAsset(
    panel: vscode.WebviewPanel,
    message: Extract<WebviewToHost, { type: "readAsset" }>,
  ): Promise<void> {
    try {
      this.output.appendLine(
        `Reading ${message.kind}${message.relativePath ? ` ${message.relativePath}` : ""}`,
      );
      const asset = readPdfCraftAsset(this.context.extensionUri, message.kind, message.relativePath);
      this.post(panel, {
        type: "asset",
        requestId: message.requestId,
        text: asset.text,
        bytes: asset.bytes,
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`[error] ${text}`);
      this.post(panel, { type: "assetFailed", requestId: message.requestId, error: text });
    }
  }

  private handleDirty(document: PdfDocument, dirty: boolean): void {
    if (dirty) {
      if (!document.dirty) {
        document.markDirty(true);
        this._onDidChangeCustomDocument.fire({ document });
      }
      return;
    }
    document.markDirty(false);
    if (document.syncedToDisk) {
      void vscode.workspace.save(document.uri);
    }
  }

  private async handleSave(
    document: PdfDocument,
    message: Extract<WebviewToHost, { type: "save" }>,
  ): Promise<void> {
    const bytes = asUint8Array(message.bytes);
    const waiter = this.saveWaiters.get(document.uri.toString());
    if (waiter) {
      this.saveWaiters.delete(document.uri.toString());
      clearTimeout(waiter.timer);
      waiter.resolve({ bytes, name: message.name });
      return;
    }

    if (message.saveAs) {
      const defaultUri = vscode.Uri.joinPath(
        document.uri,
        "..",
        message.name || siblingName(document.fileName()),
      );
      const dest = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { PDF: ["pdf"] },
      });
      if (!dest) {
        return;
      }
      await vscode.workspace.fs.writeFile(dest, bytes);
      void vscode.window.showInformationMessage(`Saved ${dest.fsPath}`);
      return;
    }

    await this.writeSavedBytes(document, this.webviews.first(document.uri), message.name, bytes, {
      notifyWorkbench: true,
    });
  }

  /**
   * `notifyWorkbench` asks VS Code to save the document so its dirty indicator clears. It must be
   * false when VS Code itself is already running `saveCustomDocument`.
   */
  private async writeSavedBytes(
    document: PdfDocument,
    panel: vscode.WebviewPanel | undefined,
    name: string,
    bytes: Uint8Array,
    { notifyWorkbench }: { notifyWorkbench: boolean },
  ): Promise<void> {
    const target = (panel ? this.uriForSaveName(panel, name) : undefined) ?? document.uri;
    if (target.toString() === document.uri.toString()) {
      await document.writeTo(document.uri, bytes);
      if (notifyWorkbench) {
        await vscode.workspace.save(document.uri);
      } else {
        document.syncedToDisk = false;
      }
      return;
    }
    await vscode.workspace.fs.writeFile(target, bytes);
    this.output.appendLine(`Wrote in-app tab ${name} → ${target.toString()}`);
  }

  private async openIntoPanel(panel: vscode.WebviewPanel, uri: vscode.Uri): Promise<void> {
    const files = this.filesFor(panel);
    const name = displayName(uri);
    const already = [...files.values()].some((tracked) => tracked.toString() === uri.toString());
    if (!already) {
      files.set(name, uri);
    }
    const bytes = new Uint8Array(await vscode.workspace.fs.readFile(uri));
    this.post(panel, { type: "open", name, bytes });
    this.output.appendLine(`Opened ${name} as an in-app PdfCraft tab`);
  }

  private filesFor(panel: vscode.WebviewPanel): Map<string, vscode.Uri> {
    let files = this.sessionFiles.get(panel);
    if (!files) {
      files = new Map();
      this.sessionFiles.set(panel, files);
    }
    return files;
  }

  private uriForSaveName(panel: vscode.WebviewPanel, name: string): vscode.Uri | undefined {
    const files = this.sessionFiles.get(panel);
    if (!files) {
      return undefined;
    }
    const exact = files.get(name);
    if (exact) {
      return exact;
    }
    const base = name.split("/").pop() ?? name;
    for (const [key, uri] of files) {
      if (key === base || key.endsWith(`/${base}`) || uri.path.endsWith(`/${base}`)) {
        return uri;
      }
    }
    return undefined;
  }

  private activePdfCraftPanel(): vscode.WebviewPanel | undefined {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!(tab?.input instanceof vscode.TabInputCustom) || tab.input.viewType !== VIEW_TYPE) {
      return undefined;
    }
    return this.webviews.first(tab.input.uri);
  }

  private async requestSave(
    document: PdfDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<SaveResult> {
    const panel = this.webviews.first(document.uri);
    if (!panel) {
      throw new Error("PdfCraft editor is not open; cannot save.");
    }
    const key = document.uri.toString();
    if (this.saveWaiters.has(key)) {
      throw new Error("A save is already in progress.");
    }

    const cancel = cancellation.onCancellationRequested(() => {
      this.rejectSave(document.uri, new Error("Save cancelled."));
    });
    try {
      return await new Promise<SaveResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.saveWaiters.delete(key);
          reject(new Error("Timed out waiting for PdfCraft to save."));
        }, SAVE_TIMEOUT_MS);
        this.saveWaiters.set(key, { resolve, reject, timer });
        this.post(panel, { type: "requestSave" });
      });
    } finally {
      cancel.dispose();
    }
  }

  private rejectSave(uri: vscode.Uri, error: Error): void {
    const waiter = this.saveWaiters.get(uri.toString());
    if (!waiter) {
      return;
    }
    this.saveWaiters.delete(uri.toString());
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }

  private watchDocument(document: PdfDocument): vscode.Disposable {
    const folder = vscode.Uri.joinPath(document.uri, "..");
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, path.basename(document.uri.fsPath)),
    );
    const reload = async () => {
      if (Date.now() < document.suppressWatcherUntil) {
        return;
      }
      if (document.dirty) {
        this.output.appendLine(`Ignored external change to dirty ${document.fileName()}`);
        return;
      }
      try {
        const bytes = new Uint8Array(await vscode.workspace.fs.readFile(document.uri));
        document.replaceBytes(bytes);
        this.reloadWebview(document);
        this.output.appendLine(`Reloaded ${document.fileName()} after external change.`);
      } catch (error) {
        this.output.appendLine(
          `Failed to reload ${document.fileName()}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    watcher.onDidChange(() => void reload());
    watcher.onDidCreate(() => void reload());
    return watcher;
  }

  private reloadWebview(document: PdfDocument): void {
    const panel = this.webviews.first(document.uri);
    if (!panel) {
      return;
    }
    try {
      panel.webview.html = this.buildHtml(panel.webview);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.output.appendLine(text);
      panel.webview.html = errorPage(text);
    }
  }

  private buildHtml(webview: vscode.Webview): string {
    // Fail early with a readable error if the fetched PdfCraft assets are missing.
    loadManifest(this.context.extensionUri);
    return buildWebviewHtml({
      extensionUri: this.context.extensionUri,
      webview,
      author: resolveAuthor(),
      renderer: resolveRenderer(),
      themeKind: themeKind(vscode.window.activeColorTheme.kind),
      isMac: process.platform === "darwin",
    });
  }

  private post(panel: vscode.WebviewPanel, message: HostToWebview): void {
    void panel.webview.postMessage(message);
  }
}

class WebviewCollection {
  private readonly entries = new Set<{ resource: string; panel: vscode.WebviewPanel }>();

  add(uri: vscode.Uri, panel: vscode.WebviewPanel): void {
    const entry = { resource: uri.toString(), panel };
    this.entries.add(entry);
    panel.onDidDispose(() => this.entries.delete(entry));
  }

  first(uri: vscode.Uri): vscode.WebviewPanel | undefined {
    const key = uri.toString();
    for (const entry of this.entries) {
      if (entry.resource === key) {
        return entry.panel;
      }
    }
    return undefined;
  }
}

function resolveAuthor(): string {
  const configured = vscode.workspace.getConfiguration("pdfcraft").get<string>("author", "");
  if (configured.trim()) {
    return configured.trim();
  }
  try {
    return execFileSync("git", ["config", "user.name"], {
      encoding: "utf8",
      timeout: 2000,
    }).trim();
  } catch {
    return "";
  }
}

function resolveRenderer(): RendererSetting {
  const value = vscode.workspace.getConfiguration("pdfcraft").get<string>("renderer", "auto");
  return value === "webgl" || value === "cpu" ? value : "auto";
}

function themeKind(kind: vscode.ColorThemeKind): ThemeKind {
  switch (kind) {
    case vscode.ColorThemeKind.Light:
    case vscode.ColorThemeKind.HighContrastLight:
      return "light";
    case vscode.ColorThemeKind.HighContrast:
      return "highContrast";
    default:
      return "dark";
  }
}

function displayName(uri: vscode.Uri): string {
  const relative = vscode.workspace.asRelativePath(uri, false);
  if (relative && relative !== uri.fsPath) {
    return relative;
  }
  const parts = uri.path.split("/");
  return parts[parts.length - 1] || "document.pdf";
}

function siblingName(fileName: string): string {
  return fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`;
}

function errorPage(message: string): string {
  const text = message.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:1.5rem;color:#f44747;white-space:pre-wrap;">${text}</body></html>`;
}

function safePreview(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
  } catch {
    return String(value);
  }
}
