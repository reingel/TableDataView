import * as path from 'path';
import * as vscode from 'vscode';
import { TableViewProvider } from './tableViewProvider';
import { CompareViewProvider } from './compareViewProvider';
import { FormatController } from './formatController';

const DATA_EXTS = ['.csv', '.tsv', '.txt', '.dat'];

// Selecting a file in the Explorer opens it as a text editor, so opening the
// table / compare view usually leaves those raw-text tabs behind. Close them once
// the view takes over. Tabs with unsaved edits are kept so nothing is lost.
async function closeTextTabs(uris: vscode.Uri[]): Promise<void> {
  const targets = new Set(uris.map(u => u.toString()));
  const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t =>
    t.input instanceof vscode.TabInputText && !t.isDirty && targets.has(t.input.uri.toString())
  );
  if (tabs.length > 0) await vscode.window.tabGroups.close(tabs);
}

// Selects the files in the Explorer (the last one keeps the focus).
async function revealInExplorer(targets: vscode.Uri[]): Promise<void> {
  // The Explorer only shows files inside the open workspace folders.
  const outside = targets.filter(t => !vscode.workspace.getWorkspaceFolder(t));
  if (outside.length > 0) {
    const names = outside.map(t => path.basename(t.fsPath)).join(', ');
    const pick = await vscode.window.showInformationMessage(
      `TableDataView: ${names} ${outside.length > 1 ? 'are' : 'is'} outside the workspace, so the Explorer can't show ${outside.length > 1 ? 'them' : 'it'}.`,
      'Reveal in OS');
    if (pick) for (const t of outside) await vscode.commands.executeCommand('revealFileInOS', t);
  }
  const inside = targets.filter(t => vscode.workspace.getWorkspaceFolder(t));
  if (inside.length === 0) return;
  // Run after the tab's context menu has closed and handed focus back to
  // the webview; revealing right away lost the focus to it again.
  await new Promise(resolve => setTimeout(resolve, 100));
  await vscode.commands.executeCommand('workbench.view.explorer');
  for (const t of inside) await vscode.commands.executeCommand('revealInExplorer', t);
}

export function activate(context: vscode.ExtensionContext): void {
  const formats = new FormatController(context);
  const provider = new TableViewProvider(context, formats);
  const compareProvider = new CompareViewProvider(context, formats);

  context.subscriptions.push(
    vscode.commands.registerCommand('tableDataView.openTableView', async (uri?: vscode.Uri) => {
      if (!uri) {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          vscode.window.showErrorMessage('No file selected.');
          return;
        }
        uri = editor.document.uri;
      }
      await closeTextTabs([uri]);
      provider.createOrShowPanel(uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('tableDataView.revealInExplorer', async (uri?: vscode.Uri) => {
      // A table view tab passes its webview's own URI (webview-panel:…), not the
      // data file's, so only a file URI is taken as is.
      const target = uri instanceof vscode.Uri && uri.scheme === 'file' ? uri : provider.activeFileUri();
      if (!target) {
        vscode.window.showInformationMessage('TableDataView: no table view to reveal.');
        return;
      }
      await revealInExplorer([target]);
    })
  );

  // Compare view tab: the left, right or both files.
  const revealCompare = (pick: (f: { left: vscode.Uri; right: vscode.Uri }) => vscode.Uri[]) => async () => {
    const files = compareProvider.activeFiles();
    if (!files) {
      vscode.window.showInformationMessage('TableDataView: no compare view to reveal.');
      return;
    }
    await revealInExplorer(pick(files));
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('tableDataView.revealLeftInExplorer', revealCompare(f => [f.left])),
    vscode.commands.registerCommand('tableDataView.revealRightInExplorer', revealCompare(f => [f.right])),
    vscode.commands.registerCommand('tableDataView.revealBothInExplorer', revealCompare(f => [f.left, f.right])),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('tableDataView.compareFiles', async (clicked?: vscode.Uri, all?: vscode.Uri[]) => {
      const files = (all ?? (clicked ? [clicked] : [])).filter(u =>
        DATA_EXTS.includes(path.extname(u.fsPath).toLowerCase())
      );
      if (files.length === 1) {
        const picked = await vscode.window.showOpenDialog({
          // Open the dialog in the folder of the file that was right-clicked —
          // the other file is usually a sibling.
          defaultUri: vscode.Uri.joinPath(files[0], '..'),
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: 'Select as Left File',
          title: 'Select the left file to compare against',
          filters: { 'Data files': DATA_EXTS.map(ext => ext.slice(1)) },
        });
        if (!picked || picked.length === 0) {
          return;
        }
        await closeTextTabs([picked[0], files[0]]);
        compareProvider.createOrShowPanel(picked[0], files[0]);
        return;
      }
      if (files.length === 0) {
        vscode.window.showInformationMessage('TableDataView: select a data file, then right-click to compare.');
        return;
      }
      if (files.length > 2) {
        vscode.window.showErrorMessage('TableDataView: Select exactly 2 data files to compare.');
        return;
      }
      await closeTextTabs(files);
      compareProvider.createOrShowPanel(files[0], files[1]);
    })
  );
}

export function deactivate(): void {}
