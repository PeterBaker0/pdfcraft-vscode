export type AssetKind = "glue" | "wasm" | "snippet";

/** Messages the webview sends to the extension host. */
export type WebviewToHost =
  | { type: "ready"; appVersion: string }
  | { type: "save"; name: string; saveAs: boolean; bytes: Uint8Array }
  | { type: "dirty"; dirty: boolean }
  | { type: "failed"; error: string }
  | { type: "log"; level: LogLevel; message: string }
  | { type: "controlReady"; available: boolean }
  | { type: "readAsset"; requestId: number; kind: AssetKind; relativePath?: string }
  | { type: "executeCommand"; command: string }
  | { type: "openIntoSession" };

/** Messages the extension host sends to the webview. */
export type HostToWebview =
  | { type: "open"; name: string; bytes: Uint8Array }
  | { type: "requestSave" }
  | { type: "setTheme"; kind: ThemeKind }
  | { type: "asset"; requestId: number; text?: string; bytes?: Uint8Array }
  | { type: "assetFailed"; requestId: number; error: string };

export type LogLevel = "info" | "warn" | "error";

export type ThemeKind = "light" | "dark" | "highContrast";

export type RendererSetting = "auto" | "webgl" | "cpu";

/** Config passed into the webview as JSON (not a postMessage). */
export interface HostConfig {
  author: string;
  renderer: RendererSetting;
  themeKind: ThemeKind;
  /** True when the UI extension is running on macOS (Cmd vs Ctrl). */
  isMac: boolean;
}

/** VS Code commands the webview is allowed to invoke from intercepted keys. */
export const FORWARDED_COMMANDS = [
  "workbench.action.showCommands",
  "workbench.action.quickOpen",
  "workbench.action.files.save",
  "workbench.action.files.saveAs",
  "workbench.action.closeActiveEditor",
  "workbench.action.toggleSidebarVisibility",
  "workbench.action.togglePanel",
  "workbench.action.terminal.toggleTerminal",
  "workbench.action.openSettings",
  "workbench.view.explorer",
  "workbench.view.search",
  "workbench.view.scm",
  "workbench.view.extensions",
  "workbench.action.splitEditor",
  "workbench.action.nextEditor",
  "workbench.action.previousEditor",
] as const;

export type ForwardedCommand = (typeof FORWARDED_COMMANDS)[number];

export function isForwardedCommand(value: string): value is ForwardedCommand {
  return (FORWARDED_COMMANDS as readonly string[]).includes(value);
}

export function asUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error("Expected a binary PDF payload");
}

export function isWebviewToHost(value: unknown): value is WebviewToHost {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  const type = (value as { type: unknown }).type;
  return (
    type === "ready" ||
    type === "save" ||
    type === "dirty" ||
    type === "failed" ||
    type === "log" ||
    type === "controlReady" ||
    type === "readAsset" ||
    type === "executeCommand" ||
    type === "openIntoSession"
  );
}
