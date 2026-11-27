import * as vscode from 'vscode';
import * as path from 'path';
import { FormatInfo, LoadChannel, WebviewToExtensionMessage } from './types';
import { StoredFormat, expandPresetFolder, findFormat, listFormats, mergeScaleOffset, newFormat, renameFormat, setXLabel, upsertPreset, writeFormat } from './presetStore';

// File formats (Scale/Offset + saved column selections + axis titles) for the
// files shown in table and compare views. One instance serves every panel:
// each panel has one file per side ('single' in a table view, 'left' / 'right'
// in a compare view), and the format messages from a webview name their side.

type SideFile = { uri: vscode.Uri; headers: string[] };
type Found = { stored: StoredFormat; ratio: number } | null;

export class FormatController {
  private readonly files = new Map<vscode.WebviewPanel, Map<LoadChannel, SideFile>>();
  // Format-file reads/writes run one at a time so quick successive saves
  // (Scale/Offset edits) don't overwrite each other.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(context: vscode.ExtensionContext) {
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('tableDataView.presetFolder')) this.postAllPanels();
    }));
    // A format file edited by hand (Open format file) shows up in the
    // pull-downs once saved. Scale/Offset isn't re-applied to open views.
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => {
      const folder = path.resolve(this.presetFolder());
      if (path.dirname(path.resolve(doc.uri.fsPath)) !== folder || !doc.uri.fsPath.toLowerCase().endsWith('.json')) return;
      this.postAllPanels();
    }));
  }

  // The file loaded on one side of a panel; posts that side's format.
  setFile(panel: vscode.WebviewPanel, side: LoadChannel, uri: vscode.Uri, headers: string[]): Promise<void> {
    let sides = this.files.get(panel);
    if (!sides) {
      sides = new Map();
      this.files.set(panel, sides);
      panel.onDidDispose(() => this.files.delete(panel));
    }
    sides.set(side, { uri, headers });
    return this.postFormatInfo(panel, side);
  }

  // Compare view swapped its files.
  swap(panel: vscode.WebviewPanel): void {
    const sides = this.files.get(panel);
    if (!sides) return;
    const l = sides.get('left'), r = sides.get('right');
    sides.delete('left');
    sides.delete('right');
    if (r) sides.set('left', r);
    if (l) sides.set('right', l);
    for (const side of sides.keys()) this.postFormatInfo(panel, side);
  }

  // Handles a format message from a webview; false if it isn't one.
  handle(panel: vscode.WebviewPanel, msg: WebviewToExtensionMessage): boolean {
    const side: LoadChannel = ('side' in msg && msg.side) || 'single';
    switch (msg.type) {
      case 'formatInfoRequest':
        this.postFormatInfo(panel, side);
        return true;
      case 'saveScaleOffset': {
        const entries = msg.entries;
        this.withFormat(panel, side, entries.some(e => e.scale !== 1 || e.offset !== 0), (stored, headers) => {
          mergeScaleOffset(stored.data, headers, entries);
          return true;
        });
        return true;
      }
      case 'saveSelection':
        this.saveSelection(panel, side, msg.columns, msg.yLabel);
        return true;
      case 'saveXLabel': {
        const { key, label } = msg;
        this.withFormat(panel, side, label !== '', stored => {
          setXLabel(stored.data, key, label);
          return true;
        });
        return true;
      }
      case 'saveYLabel': {
        const { name, label } = msg;
        this.withFormat(panel, side, false, stored => {
          const p = stored.data.presets.find(x => x.name === name);
          if (!p) return false;
          if (label) p.yLabel = label;
          else delete p.yLabel;
          return true;
        });
        return true;
      }
      case 'deletePreset':
        this.deletePreset(panel, side, msg.name);
        return true;
      case 'renamePreset':
        this.renamePreset(panel, side, msg.name);
        return true;
      case 'movePreset':
        this.movePreset(panel, side, msg.name, msg.delta);
        return true;
      case 'renameFormat':
        this.renameFormat(panel, side);
        return true;
      case 'openFormatFile':
        this.openFormatFile(panel, side);
        return true;
      default:
        return false;
    }
  }

  private presetFolder(): string {
    const raw = vscode.workspace.getConfiguration('tableDataView').get<string>('presetFolder') ?? '';
    return expandPresetFolder(raw, vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private file(panel: vscode.WebviewPanel, side: LoadChannel): SideFile | undefined {
    return this.files.get(panel)?.get(side);
  }

  private async currentFormat(panel: vscode.WebviewPanel, side: LoadChannel): Promise<Found> {
    const f = this.file(panel, side);
    if (!f) return null;
    const formats = await listFormats(this.presetFolder(), (file, why) =>
      console.warn(`TableDataView: skipped format file ${file}: ${why}`));
    return findFormat(formats, f.headers);
  }

  private postAllPanels(): void {
    for (const [panel, sides] of this.files) {
      for (const side of sides.keys()) this.postFormatInfo(panel, side);
    }
  }

  private postFormatInfo(panel: vscode.WebviewPanel, side: LoadChannel, focus?: string): Promise<void> {
    return this.enqueue(async () => {
      const found = await this.currentFormat(panel, side);
      const info: FormatInfo = {
        format: found ? { name: found.stored.data.format.name, ratio: found.ratio } : null,
        scaleOffset: found?.stored.data.scaleOffset ?? [],
        presets: found?.stored.data.presets ?? [],
        xLabels: found?.stored.data.xLabels ?? {},
      };
      panel.webview.postMessage({ type: 'formatInfo', side, ...info, ...(focus !== undefined ? { focus } : {}) });
    });
  }

  // Runs `change` on the side's format (created, named after the file, when
  // there is none yet and `create` is set) and writes it if `change` says so.
  private withFormat(
    panel: vscode.WebviewPanel, side: LoadChannel, create: boolean,
    change: (stored: StoredFormat, headers: string[]) => boolean | Promise<boolean>,
  ): Promise<void> {
    return this.enqueue(async () => {
      const f = this.file(panel, side);
      if (!f) return;
      try {
        const found = await this.currentFormat(panel, side);
        if (!found && !create) return;
        const stored = found?.stored
          ?? newFormat(this.presetFolder(), f.headers, path.basename(f.uri.fsPath, path.extname(f.uri.fsPath)));
        if (!(await change(stored, f.headers))) return;
        await writeFormat(stored);
        // A new format changes what the toolbar shows (its name).
        if (!found) this.postFormatInfo(panel, side);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`TableDataView: could not save the format file: ${message}`);
      }
    });
  }

  // yLabel: the graph y-axis title to keep with the selection (an edited
  // title is what asked for the selection to be saved).
  private async saveSelection(panel: vscode.WebviewPanel, side: LoadChannel, columns: Array<{ header: string }>, yLabel?: string): Promise<void> {
    const found = await this.enqueue(() => this.currentFormat(panel, side));
    const existing = found?.stored.data.presets ?? [];
    const name = (await vscode.window.showInputBox({
      title: 'Save column selection',
      prompt: found ? `Preset name (format: ${found.stored.data.format.name})` : 'Preset name (a new format is created for this file)',
      value: `Selection ${existing.length + 1}`,
      validateInput: v => (v.trim() ? undefined : 'Enter a name'),
    }))?.trim();
    if (!name) return;
    if (existing.some(p => p.name === name)) {
      const ok = await vscode.window.showWarningMessage(
        `A preset named "${name}" already exists. Overwrite it?`, { modal: true }, 'Overwrite');
      if (ok !== 'Overwrite') return;
    }
    await this.withFormat(panel, side, true, stored => {
      upsertPreset(stored.data, { name, savedAt: Date.now(), columns, ...(yLabel ? { yLabel } : {}) });
      return true;
    });
    await this.postFormatInfo(panel, side, name);
  }

  // name omitted: let the user pick the selection to delete.
  private async deletePreset(panel: vscode.WebviewPanel, side: LoadChannel, name?: string): Promise<void> {
    if (name === undefined) {
      const found = await this.enqueue(() => this.currentFormat(panel, side));
      const presets = found?.stored.data.presets ?? [];
      if (presets.length === 0) {
        vscode.window.showInformationMessage('TableDataView: this format has no saved selections.');
        return;
      }
      const pick = await vscode.window.showQuickPick(
        presets.map(p => ({ label: p.name, description: p.columns.map(c => c.header).join(', ') })),
        { title: `Delete a column selection (format: ${found!.stored.data.format.name})` });
      if (!pick) return;
      name = pick.label;
    }
    const target = name;
    const ok = await vscode.window.showWarningMessage(`Delete selection "${target}"?`, { modal: true }, 'Delete');
    if (ok !== 'Delete') return;
    await this.withFormat(panel, side, false, stored => {
      const before = stored.data.presets.length;
      stored.data.presets = stored.data.presets.filter(p => p.name !== target);
      return stored.data.presets.length !== before;
    });
    await this.postFormatInfo(panel, side);
  }

  private async renamePreset(panel: vscode.WebviewPanel, side: LoadChannel, name: string): Promise<void> {
    const found = await this.enqueue(() => this.currentFormat(panel, side));
    const others = (found?.stored.data.presets ?? []).map(p => p.name).filter(n => n !== name);
    const next = (await vscode.window.showInputBox({
      title: `Rename selection "${name}"`,
      value: name,
      validateInput: v => {
        const t = v.trim();
        if (!t) return 'Enter a name';
        return others.includes(t) ? `A selection named "${t}" already exists` : undefined;
      },
    }))?.trim();
    if (!next || next === name) return;
    await this.withFormat(panel, side, false, stored => {
      const p = stored.data.presets.find(x => x.name === name);
      if (!p || stored.data.presets.some(x => x.name === next)) return false;
      p.name = next;
      return true;
    });
    await this.postFormatInfo(panel, side, next);
  }

  // Renames the side's format; a file with no format yet gets one under the
  // entered name (and its .json file is written right away).
  private async renameFormat(panel: vscode.WebviewPanel, side: LoadChannel): Promise<void> {
    const f = this.file(panel, side);
    if (!f) return;
    const found = await this.enqueue(() => this.currentFormat(panel, side));
    const old = found?.stored.data.format.name;
    const next = (await vscode.window.showInputBox({
      title: old !== undefined ? `Rename format "${old}"` : 'Name the format of this file',
      prompt: old !== undefined ? undefined : 'A format file is created for files with these headers.',
      value: old ?? path.basename(f.uri.fsPath, path.extname(f.uri.fsPath)),
      validateInput: v => (v.trim() ? undefined : 'Enter a name'),
    }))?.trim();
    if (!next || next === old) return;
    await this.enqueue(async () => {
      try {
        // Re-read: the file may have changed while the input box was open.
        const cur = await this.currentFormat(panel, side);
        if (cur) await renameFormat(cur.stored, next);
        else await writeFormat(newFormat(this.presetFolder(), f.headers, next));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`TableDataView: could not rename the format: ${message}`);
      }
    });
    // Other open files of this format show its name too.
    this.postAllPanels();
  }

  private async openFormatFile(panel: vscode.WebviewPanel, side: LoadChannel): Promise<void> {
    const found = await this.enqueue(() => this.currentFormat(panel, side));
    if (!found) return;
    await vscode.window.showTextDocument(vscode.Uri.file(found.stored.file), { preview: false });
  }

  // Moves a selection one place up (-1) or down (+1) in the pull-down.
  private async movePreset(panel: vscode.WebviewPanel, side: LoadChannel, name: string, delta: -1 | 1): Promise<void> {
    await this.withFormat(panel, side, false, stored => {
      const list = stored.data.presets;
      const i = list.findIndex(p => p.name === name);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= list.length) return false;
      [list[i], list[j]] = [list[j], list[i]];
      return true;
    });
    await this.postFormatInfo(panel, side, name);
  }
}
