const errorEl = document.getElementById("error");
const canvas = document.getElementById("pdfcraft");
let vscode;
let assetRequestId = 1;
const assetWaiters = new Map();

try {
  vscode = acquireVsCodeApi();
} catch (err) {
  fail("acquireVsCodeApi failed: " + (err instanceof Error ? err.message : String(err)));
}

try {
  const config = window.pdfcraftConfig;
  if (!config) {
    throw new Error("Missing pdfcraftConfig.");
  }
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error("PdfCraft canvas was not found.");
  }
  log("info", "host.js started");
  start(canvas, config).catch((err) => {
    fail(err instanceof Error ? err.message : String(err));
  });
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

async function start(canvas, config) {
  installKeyForwarding(Boolean(config.isMac));
  installRemoteOpenHooks();
  applyQueryFlags(config);

  canvas.addEventListener("pdfcraft:ready", (event) => {
    hideStatus();
    const detail = event.detail || {};
    log("info", `PdfCraft ready (app ${detail.appVersion ?? "unknown"})`);
    post({ type: "ready", appVersion: String(detail.appVersion ?? "") });
    void waitForControl().then((available) => {
      post({ type: "controlReady", available });
      log("info", available ? "Control API is available." : "Control API did not appear.");
    });
  });

  canvas.addEventListener("pdfcraft:save", (event) => {
    const detail = event.detail || {};
    post({
      type: "save",
      name: String(detail.name ?? ""),
      saveAs: Boolean(detail.saveAs),
      bytes: detail.bytes,
    });
  });

  canvas.addEventListener("pdfcraft:dirty", (event) => {
    post({ type: "dirty", dirty: Boolean(event.detail?.dirty) });
  });

  canvas.addEventListener("pdfcraft:failed", (event) => {
    fail(String(event.detail?.error ?? "PdfCraft failed to start."));
  });

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") {
      return;
    }
    if (msg.type === "asset" || msg.type === "assetFailed") {
      const waiter = assetWaiters.get(msg.requestId);
      if (!waiter) {
        return;
      }
      assetWaiters.delete(msg.requestId);
      clearTimeout(waiter.timer);
      if (msg.type === "assetFailed") {
        waiter.reject(new Error(msg.error));
        return;
      }
      waiter.resolve(msg);
      return;
    }
    if (msg.type === "open") {
      canvas.dispatchEvent(
        new CustomEvent("pdfcraft:open", {
          detail: { name: msg.name, bytes: msg.bytes },
        }),
      );
      return;
    }
    if (msg.type === "requestSave") {
      const api = window.pdfcraft;
      if (typeof api?.execute !== "function") {
        post({
          type: "failed",
          error: "PdfCraft's control API is not available. Save from PdfCraft's own File → Save.",
        });
        return;
      }
      Promise.resolve(api.execute("file.save")).catch((err) => {
        fail(err instanceof Error ? err.message : String(err));
      });
      return;
    }
    if (msg.type === "setTheme") {
      void applyTheme(msg.kind);
    }
  });

  banner("Loading PdfCraft glue…");
  const glue = await importGlueModule();
  const init = glue.default;
  if (typeof init !== "function") {
    throw new Error("PdfCraft glue did not export init().");
  }
  banner("Loading PdfCraft engine (this can take a few seconds)…");
  const wasm = await requestAsset("wasm");
  const wasmBytes = wasm.bytes;
  if (!wasmBytes) {
    throw new Error("Extension did not send wasm bytes.");
  }
  log("info", `Initialising wasm (${wasmBytes.byteLength} bytes)`);
  banner("Initialising PdfCraft…");
  await init({ module_or_path: wasmBytes });
}

async function importGlueModule() {
  const glue = await requestAsset("glue");
  if (typeof glue.text !== "string") {
    throw new Error("Extension did not send glue source.");
  }
  const specifiers = new Set();
  const re = /(?:from|import)\s+['"](\.[^'"]+)['"]/g;
  let match = re.exec(glue.text);
  while (match) {
    specifiers.add(match[1]);
    match = re.exec(glue.text);
  }
  // Only rewrite ES `from "..."` specifiers. The wasm import table still uses
  // the original "./snippets/..." keys; replacing those makes instantiate see
  // undefined ("module is not an object or function").
  const blobs = new Map();
  for (const spec of specifiers) {
    log("info", `Loading snippet ${spec}`);
    const snippet = await requestAsset("snippet", spec);
    if (typeof snippet.text !== "string") {
      throw new Error(`Extension did not send snippet ${spec}`);
    }
    blobs.set(spec, URL.createObjectURL(new Blob([snippet.text], { type: "text/javascript" })));
  }
  const rewritten = glue.text.replace(
    /(\bfrom\s+)(['"])(\.[^'"]+)\2/g,
    (whole, from, quote, spec) => {
      const blobUrl = blobs.get(spec);
      return blobUrl ? `${from}${quote}${blobUrl}${quote}` : whole;
    },
  );
  const glueBlob = URL.createObjectURL(new Blob([rewritten], { type: "text/javascript" }));
  return import(glueBlob);
}

function requestAsset(kind, relativePath) {
  const requestId = assetRequestId++;
  const timeoutMs = kind === "wasm" ? 180_000 : 20_000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      assetWaiters.delete(requestId);
      reject(new Error(`Timed out waiting for ${kind}`));
    }, timeoutMs);
    assetWaiters.set(requestId, { resolve, reject, timer });
    post({ type: "readAsset", requestId, kind, relativePath });
  });
}

function installRemoteOpenHooks() {
  const openIntoSession = () => {
      log("info", "File Open intercepted; picking a workspace PDF");
    post({ type: "openIntoSession" });
  };
  if (typeof window.showOpenFilePicker === "function") {
    window.showOpenFilePicker = async () => {
      openIntoSession();
      throw new DOMException("The user aborted a request.", "AbortError");
    };
  }
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file") {
        event.preventDefault();
        event.stopImmediatePropagation();
        openIntoSession();
      }
    },
    true,
  );
}

function installKeyForwarding(isMac) {
  window.addEventListener(
    "keydown",
    (event) => {
      const command = matchVsCodeShortcut(event, isMac);
      if (!command) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      log("info", `Forwarding ${describeKey(event, isMac)} → ${command}`);
      if (command === "openIntoSession") {
        post({ type: "openIntoSession" });
        return;
      }
      post({ type: "executeCommand", command });
    },
    true,
  );
}

function matchVsCodeShortcut(event, isMac) {
  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const { shiftKey, altKey, code } = event;

  // Ctrl+Tab always uses Control, even on macOS.
  if (event.ctrlKey && !event.metaKey && !altKey && code === "Tab") {
    return shiftKey ? "workbench.action.previousEditor" : "workbench.action.nextEditor";
  }

  if (code === "F1" && !mod && !shiftKey && !altKey && !event.ctrlKey && !event.metaKey) {
    return "workbench.action.showCommands";
  }

  if (!mod || altKey) {
    return undefined;
  }

  if (code === "KeyP" && shiftKey) {
    return "workbench.action.showCommands";
  }
  if (code === "KeyP" && !shiftKey) {
    return "workbench.action.quickOpen";
  }
  if (code === "KeyO" && !shiftKey) {
    return "openIntoSession";
  }
  if (code === "KeyS" && shiftKey) {
    return "workbench.action.files.saveAs";
  }
  if (code === "KeyS" && !shiftKey) {
    return "workbench.action.files.save";
  }
  if (code === "KeyW" && !shiftKey) {
    return "workbench.action.closeActiveEditor";
  }
  if (code === "Comma" && !shiftKey) {
    return "workbench.action.openSettings";
  }
  if (code === "KeyB" && !shiftKey) {
    return "workbench.action.toggleSidebarVisibility";
  }
  if (code === "KeyJ" && !shiftKey) {
    return "workbench.action.togglePanel";
  }
  if (code === "Backquote" && !shiftKey) {
    return "workbench.action.terminal.toggleTerminal";
  }
  if (code === "Backslash" && !shiftKey) {
    return "workbench.action.splitEditor";
  }
  if (code === "KeyE" && shiftKey) {
    return "workbench.view.explorer";
  }
  if (code === "KeyF" && shiftKey) {
    return "workbench.view.search";
  }
  if (code === "KeyG" && shiftKey) {
    return "workbench.view.scm";
  }
  if (code === "KeyX" && shiftKey) {
    return "workbench.view.extensions";
  }
  return undefined;
}

function describeKey(event, isMac) {
  const parts = [];
  if (event.ctrlKey) {
    parts.push("Ctrl");
  }
  if (event.metaKey) {
    parts.push(isMac ? "Cmd" : "Meta");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }
  parts.push(event.code);
  return parts.join("+");
}

function applyQueryFlags(cfg) {
  // Keep VS Code's history.state. replaceState(null, ...) can disconnect the webview.
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("control", "");
    if (cfg.author) {
      url.searchParams.set("author", cfg.author);
    }
    if (cfg.renderer === "webgl" || cfg.renderer === "cpu") {
      url.searchParams.set(cfg.renderer, "");
    }
    history.replaceState(history.state, "", url);
    log("info", `Query flags applied: ${url.search}`);
  } catch (err) {
    log("warn", "Could not apply query flags: " + (err instanceof Error ? err.message : String(err)));
  }
}

function waitForControl(timeoutMs = 4000) {
  const startAt = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (typeof window.pdfcraft?.request === "function") {
        resolve(true);
        return;
      }
      if (Date.now() - startAt > timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function applyTheme(kind) {
  const api = window.pdfcraft;
  if (typeof api?.request !== "function") {
    return;
  }
  const dark = kind !== "light";
  for (const [key, value] of [
    ["theme", dark ? "dark" : "light"],
    ["color_theme", dark ? "dark" : "light"],
    ["dark_mode", dark ? "true" : "false"],
  ]) {
    try {
      await api.request("ui.set", { key, value });
      log("info", `Set ui.${key}=${value}`);
      return;
    } catch {
      // Try the next key. PdfCraft may not expose a theme setter.
    }
  }
}

function banner(message) {
  if (!errorEl) {
    return;
  }
  errorEl.hidden = false;
  errorEl.classList.remove("fatal");
  errorEl.textContent = message;
}

function hideStatus() {
  if (!errorEl || errorEl.classList.contains("fatal")) {
    return;
  }
  errorEl.hidden = true;
  errorEl.textContent = "";
}

function fail(message) {
  log("error", message);
  post({ type: "failed", error: message });
  if (errorEl) {
    errorEl.hidden = false;
    errorEl.classList.add("fatal");
    errorEl.textContent = message;
  }
}

function post(message) {
  vscode?.postMessage(message);
}

function log(level, message) {
  post({ type: "log", level, message });
  if (level === "error") {
    console.error(message);
  } else if (level === "warn") {
    console.warn(message);
  } else {
    console.log(message);
  }
}
