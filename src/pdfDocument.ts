import * as vscode from "vscode";

/**
 * Binary PDF held by the custom editor.
 *
 * `bytes` is the last copy we read from disk or received from a PdfCraft save.
 * In-app edits that have not been saved yet are not in this buffer, so hot-exit
 * backups of `bytes` can be stale relative to the canvas.
 */
export class PdfDocument implements vscode.CustomDocument {
  static async create(uri: vscode.Uri, backupId: string | undefined): Promise<PdfDocument> {
    const source = backupId ? vscode.Uri.parse(backupId) : uri;
    const bytes = await readBytes(source);
    return new PdfDocument(uri, bytes);
  }

  private _bytes: Uint8Array;
  private _dirty = false;
  /**
   * True when the file on disk already matches PdfCraft's state (it saved, or its edits were
   * undone), so VS Code's next save can no-op and just clear the dirty indicator.
   */
  syncedToDisk = false;
  /** Ignore FileSystemWatcher events until this timestamp (ms since epoch). */
  suppressWatcherUntil = 0;

  private readonly _onDidDispose = new vscode.EventEmitter<void>();
  readonly onDidDispose = this._onDidDispose.event;

  private constructor(
    readonly uri: vscode.Uri,
    bytes: Uint8Array,
  ) {
    this._bytes = bytes;
  }

  get bytes(): Uint8Array {
    return this._bytes;
  }

  get dirty(): boolean {
    return this._dirty;
  }

  replaceBytes(bytes: Uint8Array): void {
    this._bytes = bytes;
  }

  markDirty(dirty: boolean): void {
    this._dirty = dirty;
    this.syncedToDisk = !dirty;
  }

  fileName(): string {
    const parts = this.uri.path.split("/");
    return parts[parts.length - 1] || "document.pdf";
  }

  async writeTo(uri: vscode.Uri, bytes: Uint8Array): Promise<void> {
    this.suppressWatcherUntil = Date.now() + 2000;
    await vscode.workspace.fs.writeFile(uri, bytes);
    this._bytes = bytes;
    this._dirty = false;
    this.syncedToDisk = true;
  }

  dispose(): void {
    this._onDidDispose.fire();
    this._onDidDispose.dispose();
  }
}

async function readBytes(uri: vscode.Uri): Promise<Uint8Array> {
  if (uri.scheme === "untitled") {
    return new Uint8Array();
  }
  return new Uint8Array(await vscode.workspace.fs.readFile(uri));
}
