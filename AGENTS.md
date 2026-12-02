# AGENTS.md

This repo is a VS Code / Cursor extension that opens PDFs in a custom editor running the
PdfCraft WebAssembly web build. Read `CONTRIBUTING.md` first: it covers setup, packaging and how
the extension works.

- pnpm 10 and Node 24. Never put a bare `--` before arguments in pnpm commands.
- Run `pnpm typecheck` and `pnpm build` before committing.
- Keep `media/host.js` dependency-free. It runs in the webview, not through the bundler, and
  mirrors the message types in `src/protocol.ts`.
- Sign off commits with DCO (`git commit -s`). Don't add an AI co-author trailer.
- `media/pdfcraft/` is fetched by `pnpm fetch-pdfcraft` and is gitignored. Never commit the wasm.
