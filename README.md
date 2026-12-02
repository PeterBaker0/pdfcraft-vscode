# PDF Workbench (PdfCraft)

Unofficial [VS Code](https://code.visualstudio.com/) and [Cursor](https://cursor.com/) extension
that opens `.pdf` files in [PdfCraft](https://github.com/storytold/pdfcraft), a pure-Rust PDF
reader and editor, through its WebAssembly web build. Saves made inside PdfCraft write back to
the file on disk.

This extension embeds the upstream PdfCraft web build unmodified. It is not affiliated with
ArtCraft or the PdfCraft project, and does not use their names or logos as branding.

## Usage

1. Right-click a `.pdf` in the Explorer and choose **Open With… → PdfCraft**, or run
   **PdfCraft: Open in PdfCraft** from the Command Palette while a PDF is active.
2. Edit in PdfCraft (rotate pages, add comments, and so on).
3. Save with Ctrl+S / Cmd+S, or with PdfCraft's own **File → Save**.

To make PdfCraft the default PDF editor, add this to your settings:

```json
"workbench.editorAssociations": {
  "*.pdf": "pdfcraft.editor"
}
```

### Commands

| Command | Effect |
|---|---|
| **PdfCraft: Open in PdfCraft** | Opens the selected or active PDF in a PdfCraft editor tab. |
| **PdfCraft: Open PDF from Workspace** | Picks a workspace PDF and opens it as an in-app tab of the focused PdfCraft editor (or a new editor tab if none is focused). Ctrl+O / Cmd+O inside PdfCraft does the same. |
| **PdfCraft: Show Output** | Shows the `PdfCraft` output channel, which logs startup, control-API detection and save errors. |

### Settings

| Setting | Default | Effect |
|---|---|---|
| `pdfcraft.author` | empty (falls back to `git config user.name`) | Name used to sign comments. |
| `pdfcraft.renderer` | `auto` | `auto` (WebGPU, then WebGL2), `webgl`, or `cpu`. Try `webgl` or `cpu` if rendering misbehaves. |

## Known limitations

- **Memory.** Each PdfCraft editor tab runs its own copy of the PdfCraft WebAssembly app (about
  70 MB). Hidden tabs are kept alive so they don't reload when you switch back. PDFs opened from
  inside PdfCraft (Ctrl+O / Cmd+O or **Open PDF from Workspace**) become in-app tabs that share
  one instance; closing the editor tab closes them too.
- **Control API.** PdfCraft reads options such as `?control` and `?author=` from the page URL.
  Webview URLs can't be set directly, so the extension rewrites the URL with
  `history.replaceState` before PdfCraft starts. If that ever stops working, Ctrl+S can't drive
  PdfCraft and you'll get a message asking you to use PdfCraft's own Save.
- **Dirty indicator.** When you save from inside PdfCraft, the extension writes the file and then
  asks the editor to save so the unsaved dot clears. If that step fails, the dot may stay until
  the next save or revert.
- **Revert and external changes.** Reverting, or a change on disk while the tab has no unsaved
  edits, reloads the editor. If the tab has unsaved edits, external changes are ignored.
- **Keyboard.** PdfCraft captures most keys while it has focus. The extension forwards a small set
  of editor shortcuts: Command Palette (Ctrl/Cmd+Shift+P, F1), Quick Open (Ctrl/Cmd+P), Save,
  Save As, Close Editor, Settings, toggling the sidebar, panel and terminal, the Explorer, Search,
  Source Control and Extensions views, Split Editor, and Ctrl+Tab. PdfCraft keeps Find, undo,
  copy/paste and zoom.
- **Hot exit.** Backups hold the last bytes read from disk or saved by PdfCraft, not unsaved edits
  that are only in the canvas.
- **Theme.** PdfCraft follows `prefers-color-scheme`. Live theme switches may need the tab to be
  reopened.
- **OCR** is not supported. It needs a module Web Worker, which the webview host doesn't set up.
- **Remote development.** This is a UI extension (`extensionKind: ui`). Over Remote-SSH, WSL or
  containers it runs on your local machine, and only the PDF bytes go over the connection.
- PdfCraft is alpha software. This extension pins a specific PdfCraft release.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for building from source, packaging a VSIX, and how the
extension works.

## Licence

The extension code is licensed under either of [Apache License 2.0](LICENSE-APACHE) or
[MIT](LICENSE-MIT), at your option.

PdfCraft is also `MIT OR Apache-2.0`. Its `LICENSE-*`, `NOTICE`, `ATTRIBUTION.md` and `licenses/`
files ship inside the VSIX under `media/pdfcraft/`.
