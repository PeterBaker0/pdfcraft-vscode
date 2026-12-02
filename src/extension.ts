import * as vscode from "vscode";
import { PdfEditorProvider } from "./pdfEditorProvider";

const VIEW_TYPE = "pdfcraft.editor";

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("PdfCraft");
  context.subscriptions.push(output);
  context.subscriptions.push(PdfEditorProvider.register(context, output));

  context.subscriptions.push(
    vscode.commands.registerCommand("pdfcraft.openWith", async (uri?: vscode.Uri) => {
      const target = uri ?? activeTabUri();
      if (!target) {
        void vscode.window.showErrorMessage("No PDF selected.");
        return;
      }
      await vscode.commands.executeCommand("vscode.openWith", target, VIEW_TYPE);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("pdfcraft.showOutput", () => {
      output.show();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("pdfcraft.openFromWorkspace", async () => {
      const provider = PdfEditorProvider.instance;
      if (!provider) {
        return;
      }
      const uri = await provider.pickWorkspacePdf();
      if (!uri) {
        return;
      }
      await provider.openPdf(uri);
    }),
  );
}

export function deactivate(): void {}

/** URI of the active tab, including binary editors such as the built-in PDF preview. */
function activeTabUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) {
    return input.uri;
  }
  return vscode.window.activeTextEditor?.document.uri;
}
