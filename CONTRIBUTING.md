# Contributing

## Setup

You need Node 24 and pnpm 10.

```sh
pnpm install
pnpm fetch-pdfcraft   # downloads the pinned PdfCraft web build into media/pdfcraft/
pnpm build
pnpm typecheck
```

Press F5 (**Run Extension**) to open an Extension Development Host. Use `pnpm watch` to rebuild
the extension on change. `media/host.js` and `media/host.css` are read when a webview is created,
so changes to them need only a reopened PDF tab, not a rebuild.

`media/pdfcraft/` is gitignored. Never commit the wasm.

### Updating PdfCraft

The PdfCraft version is pinned in `package.json` under `pdfcraft.version`. To update, change it,
run `pnpm fetch-pdfcraft` again, and retest opening, editing and saving. PdfCraft is alpha and
releases often, so treat every bump as a deliberate change. `pnpm fetch-pdfcraft <version>` fetches
a different version without editing `package.json`.

## Packaging

```sh
pnpm fetch-pdfcraft && pnpm build && pnpm package
code --install-extension ./pdfcraft-vscode-<version>.vsix   # or: cursor --install-extension …
```

`pnpm package` runs `vsce package --no-dependencies`. `--no-dependencies` is required because
esbuild already bundles the extension, and `vsce`'s `npm list` check doesn't understand pnpm's
`node_modules` layout. Check the contents with `unzip -l *.vsix`: it should contain
`dist/extension.js`, `media/host.*` and `media/pdfcraft/**` (including the PdfCraft licence files),
and no `src/` or `node_modules/`.

## Commits

Sign off every commit with the [DCO](https://developercertificate.org/) (`git commit -s`).

## How it works

The extension has two halves that talk through `postMessage`:

- **Extension host** (`src/`, TypeScript, bundled by esbuild into `dist/extension.js`). It
  registers a custom editor for `*.pdf`, reads and writes files with `vscode.workspace.fs`, and
  owns the save, dirty, revert and backup lifecycle.
- **Webview** (`media/host.js`, plain dependency-free JavaScript). It owns the `<canvas>`, loads
  PdfCraft, and relays PdfCraft's DOM events to and from the extension.

| File | Purpose |
|---|---|
| `src/extension.ts` | Activation and commands. |
| `src/pdfEditorProvider.ts` | `CustomEditorProvider`: webview setup, message handling, save, revert, backup, file watching. |
| `src/pdfDocument.ts` | `CustomDocument`: the last known bytes and dirty state. |
| `src/protocol.ts` | Message types between the extension and the webview. `media/host.js` mirrors them. |
| `src/webviewHtml.ts` | Webview HTML and Content Security Policy. |
| `src/assets.ts` | Reads `media/pdfcraft/manifest.json` and serves the PdfCraft files to the webview. |
| `scripts/fetch-pdfcraft.mjs` | Downloads the release zip, drops unused files, writes the manifest. |

### Loading PdfCraft

PdfCraft's release asset `pdfcraft-web-<version>.zip` contains a wasm-bindgen ES module glue file
and a wasm file, both with per-release content hashes in their names, plus a small
`snippets/eframe-<hash>/inline0.js` that the glue imports. The fetch script finds them by pattern
and records the names in `manifest.json`, so no hashes are hardcoded.

The webview doesn't load these files through `asWebviewUri` resource URLs, because those can fail
over remote connections. Instead:

1. The extension inlines `host.css` and `host.js` into the webview HTML.
2. `host.js` asks the extension for the glue (`readAsset`), then for each relative `import` in it.
   It turns each one into a `blob:` URL, rewrites the glue's `from "./…"` specifiers to point at
   those URLs, and imports the glue from a `blob:` URL.
3. `host.js` asks for the wasm bytes and calls `init({ module_or_path: bytes })`.

Only `from "…"` specifiers are rewritten. The wasm import table still refers to the original
`./snippets/…` names, and rewriting those breaks instantiation.

### PdfCraft's embedding contract

PdfCraft's "same-document host mode" is documented upstream in `packaging/web/README.md`. Put
`data-host="page"` on `<canvas id="pdfcraft">`, and PdfCraft talks to the page with non-bubbling
`CustomEvent`s dispatched on the canvas:

| Event | Direction | `detail` |
|---|---|---|
| `pdfcraft:ready` | app → page | `{ version, appVersion, file }`, fired during `init` |
| `pdfcraft:open` | page → app | `{ name, bytes }` |
| `pdfcraft:save` | app → page | `{ name, saveAs, bytes }`. In this mode saves are not browser downloads. |
| `pdfcraft:dirty` | app → page | `{ dirty }` |
| `pdfcraft:failed` | app → page | `{ error }` |

Listeners must be attached before `init` runs, because `pdfcraft:ready` fires during `init`.

PdfCraft also reads flags from `location.search`: `?control` installs the `window.pdfcraft`
command API (`execute("file.save")`, `request(method, params)`), `?author=` sets the comment
author, and `?webgl` / `?cpu` force a renderer. `host.js` adds these with `history.replaceState`
before `init`, keeping VS Code's `history.state` (passing `null` can disconnect the webview).

### Saving and dirty state

- `pdfcraft:dirty` with `dirty: true` fires `onDidChangeCustomDocument`, so the tab shows the
  unsaved dot.
- **Save from inside PdfCraft:** the extension writes the bytes from `pdfcraft:save`, marks the
  document as synced to disk, and calls `workspace.save`. Because the document is already synced,
  `saveCustomDocument` then returns straight away, and VS Code clears the dot.
- **Save from VS Code (Ctrl+S):** `saveCustomDocument` posts `requestSave`. The webview calls
  `pdfcraft.execute("file.save")`, and the extension waits (up to 20 seconds) for the resulting
  `pdfcraft:save` before writing.
- **Save As** from PdfCraft shows a save dialog. Save As from VS Code writes the latest bytes to
  the chosen file.
- **Revert** and external file changes (when not dirty) reset the webview HTML, rather than
  posting `open` again, so PdfCraft doesn't accumulate duplicate in-app tabs. The file watcher
  ignores changes for two seconds after the extension writes the file itself.
- **Backups** (hot exit) contain the last bytes read or saved, not unsaved canvas edits.

### Keyboard

PdfCraft's egui canvas captures keys, so VS Code shortcuts don't work while it has focus.
`host.js` intercepts a short list of shortcuts in the capture phase and asks the extension to run
the matching command. The extension only runs commands listed in `FORWARDED_COMMANDS` in
`src/protocol.ts`.
