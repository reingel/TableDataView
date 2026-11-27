import { FormatInfo, LoadChannel, ScaleOffsetEntry, SelectionPreset } from '../types';
import { matchHeader, isUniqueHeader } from '../presetMatch';
import { refreshAxisTitles, setAxisTitleEditHandler, setAxisTitleResolver } from './graphRenderer';

// File formats in a table or compare view: when the extension recognises a
// loaded file's format (by its headers), the format's Scale/Offset is applied
// right away and every Scale/Offset edit is saved back to it; the toolbar
// pull-down offers the format's named column selections and the graph's axis
// titles come from it.
//
// Each file has a side ('single' in a table view, 'left' / 'right' in a
// compare view). Scale/Offset is per side; the pull-down, selections and axis
// titles follow one side (menuSide: the left file in a compare view).

type Post = (msg: object) => void;

// What a view provides to the format logic.
export interface PresetHost {
  post: Post;
  menuSide: LoadChannel;
  headers(side: LoadChannel): string[];
  scaleOffset(side: LoadChannel): { scales: number[]; offsets: number[] };
  // Puts the values on the side's columns, with the Scale/Offset rows shown.
  setScaleOffset(side: LoadChannel, scales: number[], offsets: number[]): void;
  // menuSide's selected data columns (x-axis left out).
  selectedCols(): number[];
  // Selects these menuSide columns (a compare view adds their matches).
  applySelection(cols: number[]): void;
  // Redraw what depends on Scale/Offset (toolbar, graph).
  refresh(): void;
  // A saved selection was put on the table.
  afterSelectionApplied(): void;
}

const EMPTY: FormatInfo = { format: null, scaleOffset: [], presets: [], xLabels: {} };

let host: PresetHost | null = null;
const infos = new Map<LoadChannel, FormatInfo>();
// The saved selection shown as current in the pull-down, and the columns it
// put on the table: it stays shown until the column selection changes.
let activeName: string | null = null;
let activeCols = '';
// While a saved selection is being put on the table (its own change
// notifications aren't a user change).
let applying = false;
const saveTimers = new Map<LoadChannel, ReturnType<typeof setTimeout>>();

const SAVE_DELAY_MS = 300;

function post(msg: object): void {
  host?.post(msg);
}

// A format request about the menu side's file.
function postMenu(msg: object): void {
  post({ ...msg, side: host!.menuSide });
}

function notify(message: string, level: 'info' | 'warning' = 'info'): void {
  post({ type: 'notify', level, message });
}

function info(side?: LoadChannel): FormatInfo {
  return infos.get(side ?? host!.menuSide) ?? EMPTY;
}

// "no matching column: a, b; header not unique: c" for whatever didn't resolve.
function unresolvedText(missing: string[], ambiguous: string[]): string {
  const parts: string[] = [];
  if (missing.length) parts.push(`no matching column: ${missing.join(', ')}`);
  if (ambiguous.length) parts.push(`header matches several columns: ${ambiguous.join(', ')}`);
  return parts.join('; ');
}

export function initPresets(h: PresetHost): void {
  host = h;
  const sel = document.getElementById('sel-preset') as HTMLSelectElement;
  sel.addEventListener('change', () => {
    const v = sel.value;
    const name = activeName;
    if (v.startsWith('p:')) applySelection(info().presets[Number(v.slice(2))]);
    else if (v === 'save') saveSelection();
    else if (v === 'delete') postMenu(name !== null ? { type: 'deletePreset', name } : { type: 'deletePreset' });
    else if (v === 'rename' && name !== null) postMenu({ type: 'renamePreset', name });
    else if (v === 'up' && name !== null) postMenu({ type: 'movePreset', name, delta: -1 });
    else if (v === 'down' && name !== null) postMenu({ type: 'movePreset', name, delta: 1 });
    else if (v === 'renameFormat') postMenu({ type: 'renameFormat' });
    else if (v === 'openFormatFile') postMenu({ type: 'openFormatFile' });
    // Actions aren't a state to show; go back to the current selection.
    renderMenu();
  });
  setAxisTitleResolver((axis, def) => (axis === 'x' ? info().xLabels[def] : activePreset()?.yLabel));
  setAxisTitleEditHandler(onAxisTitleEdit);
  renderMenu();
}

function activePreset(): SelectionPreset | undefined {
  return activeName === null ? undefined : info().presets.find(p => p.name === activeName);
}

// A graph axis title was edited (double-click). x titles belong to the format
// (keyed by the default title, i.e. the x-axis column); y titles to the shown
// selection — with none shown, the current columns are saved as a selection
// first (named by the user) and the title goes with it. '' = default title.
function onAxisTitleEdit(axis: 'x' | 'y', def: string, text: string): void {
  if (!host) return;
  const label = text === def ? '' : text;
  if (axis === 'x') {
    const cur = info();
    if ((cur.xLabels[def] ?? '') === label) return;
    const xLabels = { ...cur.xLabels };
    if (label) xLabels[def] = label;
    else delete xLabels[def];
    infos.set(host.menuSide, { ...cur, xLabels });
    refreshAxisTitles();
    postMenu({ type: 'saveXLabel', key: def, label });
    return;
  }
  const preset = activePreset();
  if (preset) {
    if ((preset.yLabel ?? '') === label) return;
    if (label) preset.yLabel = label;
    else delete preset.yLabel;
    refreshAxisTitles();
    postMenu({ type: 'saveYLabel', name: preset.name, label });
  } else if (label) {
    saveSelection(label);
  }
}

// A format update from the extension for one side. applyScaleOffset: the
// first one for a freshly loaded file (not a reload that restored its own
// state), so the format's saved Scale/Offset goes onto that side.
// focus: a selection just saved / renamed / moved, which is what the table
// currently shows, so it becomes the pull-down's current item.
export function onFormatInfo(next: FormatInfo & { side?: LoadChannel; focus?: string }, applyScaleOffset: boolean): void {
  if (!host) return;
  const side = next.side ?? 'single';
  infos.set(side, { ...next, xLabels: next.xLabels ?? {} });
  if (side === host.menuSide) {
    if (next.focus !== undefined && next.presets.some(p => p.name === next.focus)) {
      activeName = next.focus;
      activeCols = selectionKey();
    } else if (activeName !== null && !next.presets.some(p => p.name === activeName)) {
      activeName = null;
    }
    renderMenu();
  }
  if (applyScaleOffset && next.format && next.scaleOffset.length > 0) applyFormatScaleOffset(side, next.format.name, next.scaleOffset);
}

function applyFormatScaleOffset(side: LoadChannel, formatName: string, entries: ScaleOffsetEntry[]): void {
  const hs = host!.headers(side);
  const cur = host!.scaleOffset(side);
  const scales = cur.scales.slice();
  const offsets = cur.offsets.slice();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const e of entries) {
    const col = matchHeader(e.header, hs);
    if (col === 'missing') missing.push(e.header);
    else if (col === 'ambiguous') ambiguous.push(e.header);
    else { scales[col] = e.scale; offsets[col] = e.offset; }
  }
  host!.setScaleOffset(side, scales, offsets);
  host!.refresh();
  const text = unresolvedText(missing, ambiguous);
  if (text) notify(`Format "${formatName}" Scale/Offset not applied — ${text}`);
}

// A Scale/Offset edit on one side. Debounced: typing through several cells
// saves once.
export function scheduleScaleOffsetSave(side: LoadChannel = 'single'): void {
  const t = saveTimers.get(side);
  if (t !== undefined) clearTimeout(t);
  saveTimers.set(side, setTimeout(() => {
    saveTimers.delete(side);
    saveScaleOffset(side);
  }, SAVE_DELAY_MS));
}

function saveScaleOffset(side: LoadChannel): void {
  if (!host) return;
  const hs = host.headers(side);
  if (hs.length === 0) return;
  const cur = host.scaleOffset(side);
  const entries: ScaleOffsetEntry[] = [];
  const skipped: string[] = [];
  hs.forEach((h, c) => {
    const scale = cur.scales[c] ?? 1, offset = cur.offsets[c] ?? 0;
    if (isUniqueHeader(h, hs)) entries.push({ header: h, scale, offset });
    else if (scale !== 1 || offset !== 0) skipped.push(h);
  });
  post({ type: 'saveScaleOffset', side, entries });
  if (skipped.length) notify(`Scale/Offset not saved for duplicate column names: ${[...new Set(skipped)].join(', ')}`, 'warning');
}

// yLabel: an edited graph y title to keep with the new selection.
function saveSelection(yLabel?: string): void {
  if (!host) return;
  const hs = host.headers(host.menuSide);
  const cols = host.selectedCols().slice().sort((a, b) => a - b);
  if (cols.length === 0) {
    notify('Select the columns to save first.');
    return;
  }
  const unique = cols.filter(c => isUniqueHeader(hs[c], hs));
  const dup = cols.filter(c => !isUniqueHeader(hs[c], hs)).map(c => hs[c]);
  if (unique.length === 0) {
    notify(`Nothing to save — duplicate column names: ${[...new Set(dup)].join(', ')}`, 'warning');
    return;
  }
  if (dup.length) notify(`Not saved in the selection (duplicate column names): ${[...new Set(dup)].join(', ')}`, 'warning');
  postMenu({ type: 'saveSelection', columns: unique.map(c => ({ header: hs[c] })), ...(yLabel ? { yLabel } : {}) });
}

function applySelection(preset: SelectionPreset | undefined): void {
  if (!preset || !host) return;
  const hs = host.headers(host.menuSide);
  const cols: number[] = [];
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const { header } of preset.columns) {
    const col = matchHeader(header, hs);
    if (col === 'missing') missing.push(header);
    else if (col === 'ambiguous') ambiguous.push(header);
    else cols.push(col);
  }
  activeName = preset.name;
  applying = true;
  try {
    host.applySelection(cols);
  } finally {
    applying = false;
  }
  // What the view actually selected (it leaves out e.g. the x-axis column).
  activeCols = selectionKey();
  renderMenu();
  host.afterSelectionApplied();
  const text = unresolvedText(missing, ambiguous);
  if (text) notify(`"${preset.name}": ${text}`);
}

// The selected data columns, comparable across calls.
function selectionKey(): string {
  return host ? host.selectedCols().slice().sort((a, b) => a - b).join(',') : '';
}

// Called on every column selection change: once the table no longer shows the
// applied saved selection, the pull-down stops naming it.
export function onSelectionChanged(): void {
  if (applying || activeName === null || selectionKey() === activeCols) return;
  activeName = null;
  renderMenu();
}

function matchedCount(preset: SelectionPreset, hs: string[]): number {
  return preset.columns.filter(c => typeof matchHeader(c.header, hs) === 'number').length;
}

function renderMenu(): void {
  const sel = document.getElementById('sel-preset') as HTMLSelectElement | null;
  if (!sel || !host) return;
  const cur = info();
  const hs = host.headers(host.menuSide);
  const opt = (value: string, label: string, disabled = false): HTMLOptionElement => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    o.disabled = disabled;
    return o;
  };
  sel.innerHTML = '';
  sel.appendChild(opt('', cur.format ? `Format: ${cur.format.name}` : 'Format: none'));
  cur.presets.forEach((p, i) => sel.appendChild(opt(`p:${i}`, `${p.name}  (${matchedCount(p, hs)}/${p.columns.length})`)));
  const active = activeName === null ? -1 : cur.presets.findIndex(p => p.name === activeName);
  sel.appendChild(opt('sep', '──────────', true));
  sel.appendChild(opt('save', 'Save current selection…'));
  if (active >= 0) {
    const n = activeName;
    sel.appendChild(opt('rename', `Rename "${n}"…`));
    sel.appendChild(opt('up', `Move "${n}" up`, active === 0));
    sel.appendChild(opt('down', `Move "${n}" down`, active === cur.presets.length - 1));
    sel.appendChild(opt('delete', `Delete "${n}"…`));
  } else {
    // Rename / move act on the selection shown here, so pick one first.
    sel.appendChild(opt('rename', 'Rename selection… (choose one first)', true));
    sel.appendChild(opt('delete', 'Delete selection…', cur.presets.length === 0));
  }
  sel.appendChild(opt('sep2', '──────────', true));
  sel.appendChild(opt('renameFormat', cur.format ? `Rename format "${cur.format.name}"…` : 'Name this format…'));
  sel.appendChild(opt('openFormatFile', 'Open format file (.json)', !cur.format));
  sel.value = active >= 0 ? `p:${active}` : '';
  // The y title follows the shown selection, the x titles the format.
  refreshAxisTitles();
  const whose = host.menuSide === 'left' ? 'the left file' : 'this file';
  sel.title = cur.format
    ? `Format "${cur.format.name}" of ${whose} (${Math.round(cur.format.ratio * 100)}% of columns match). Scale/Offset edits are saved to it.`
    : `No saved format matches ${whose}. Saving a selection or editing Scale/Offset creates one.`;
}
