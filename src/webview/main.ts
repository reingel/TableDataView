import { initGraphSave } from './graphSave';
import { ExtensionToWebviewMessage } from '../types';
import { TableBuilder, TableFile } from './tableData';
import { render as renderTable, setCrosshairRow, getCrosshairRow, scrollToRow, getData, getRowHeight, isDiff, hasDiff, setDiff, clearDiff, clearAllDiff, hasMovAvg, setMovAvg, clearMovAvg, clearAllMovAvg, getMovAvgWindowSize, getDiffValue, getMovAvgValue, getDiffColsSnapshot, getMovAvgColsSnapshot, setRowClickCallback, isHex, hasHex, setHex, clearHex, clearAllHex, getHexColsSnapshot, isScaled, applyScaleOffset, getScale, getOffset, toggleScaleOffsetRows, isScaleRowVisible, isOffsetRowVisible, resetScaleOffset, clearAllScaleOffset, hasScaleOffset, getScaleOffsetSnapshot, restoreScaleOffset, ScaleOffsetState, setScaleOffsetEditCallback } from './tableRenderer';
import { initPresets, onFormatInfo, scheduleScaleOffsetSave, onSelectionChanged } from './presets';
import { initSelectionNav, updateSelectionNav } from './selectionNav';
import { getSelected, getXAxisCol, getDefaultXAxisCol, getLastClickedCol, setXAxisCol, resetXAxis, restoreSelection, handleColumnClick, clearSelection, onSelectionEscape } from './columnSelector';
import { init as initContextMenu, show as showContextMenu } from './contextMenu';
import { getColumnStore } from './columnCache';
import { renderGraph, GraphSource, resetZoom, resetCrosshairs, hideCrosshairs, closeGraph, setLineWidth, setMarkerStyle, setLegendPosition, LegendPosition, setRowHighlightCallback, setCrosshairToRow, setHoveredColumns, updateViewport, renderFFTPaneFromGraph, isFFTPaneVisible, closeFFTPane } from './graphRenderer';

declare function acquireVsCodeApi(): {
  postMessage: (msg: object) => void;
};

const vscode = acquireVsCodeApi();
let currentData: TableFile | null = null;

type ReloadState = {
  scrollTop: number; scrollLeft: number;
  headers: string[];
  selectedCols: number[]; xAxisCol: number;
  diffCols: number[]; movAvgCols: Array<[number, number]>; hexCols: number[];
  scaleOffset: ScaleOffsetState;
};
let pendingReload: ReloadState | null = null;

function saveReloadState(): void {
  if (!currentData) return;
  const c = document.getElementById('table-container')!;
  pendingReload = {
    scrollTop: c.scrollTop, scrollLeft: c.scrollLeft,
    headers: currentData.headers.slice(),
    selectedCols: getSelected(), xAxisCol: getXAxisCol(),
    diffCols: getDiffColsSnapshot(), movAvgCols: getMovAvgColsSnapshot(), hexCols: getHexColsSnapshot(),
    scaleOffset: getScaleOffsetSnapshot(),
  };
}

// Returns whether a reload's state was put back.
function restoreReloadState(headers: string[]): boolean {
  const s = pendingReload;
  pendingReload = null;
  if (!s || s.headers.join('\0') !== headers.join('\0')) return false;
  for (const col of s.diffCols) setDiff(col);
  for (const [col, ws] of s.movAvgCols) setMovAvg(col, ws);
  for (const col of s.hexCols) setHex(col);
  restoreScaleOffset(s.scaleOffset);
  restoreSelection(s.selectedCols, s.xAxisCol);
  requestAnimationFrame(() => {
    const c = document.getElementById('table-container')!;
    c.scrollTop = s.scrollTop;
    c.scrollLeft = s.scrollLeft;
  });
  return true;
}

function updateToolbar(): void {
  const selected = getSelected();
  onSelectionChanged();
  updateSelectionNav();
  // Graph toggles the graph pane: always usable to close it, needs a selection to open it.
  const graphOpen = isGraphOpen();
  const graphBtn = document.getElementById('btn-show-graph') as HTMLButtonElement;
  graphBtn.disabled = !graphOpen && selected.length === 0;
  graphBtn.classList.toggle('active', graphOpen);
  document.getElementById('btn-scale-offset')!.classList.toggle('active', isScaleRowVisible() || isOffsetRowVisible());
  const hasCustomState = getXAxisCol() !== getDefaultXAxisCol() || hasDiff() || hasMovAvg() || hasHex()
    || hasScaleOffset();
  document.getElementById('btn-reset-all')!.classList.toggle('hidden', !hasCustomState);
  updateHeaderPanelSelection();
  const graphContainer = document.getElementById('graph-container')!;
  // Also with nothing selected (Esc), so the graph empties instead of going stale.
  if (!graphContainer.classList.contains('hidden') && currentData) {
    renderGraph(currentData.headers, graphSource(currentData), selected, getXAxisCol(), undefined, isXAxisOriginal());
    if (isFFTPaneVisible()) renderFFTPaneFromGraph();
  }
}

function navigateToRow(rowIdx: number): void {
  setCrosshairRow(rowIdx, getSelected());
  scrollToRow(rowIdx);
  const gc = document.getElementById('graph-container')!;
  if (!gc.classList.contains('hidden')) setCrosshairToRow(rowIdx);
}

// The x-axis column is "original" only when its values haven't been transformed
// (numerical diff / moving average). A transformed x-axis distorts the graph, so
// the renderer falls back to the row index in that case.
function isXAxisOriginal(): boolean {
  const xCol = getXAxisCol();
  return !isDiff(xCol) && getMovAvgWindowSize(xCol) === undefined;
}

function getEffectiveValue(rowIdx: number, colIdx: number): string {
  if (!currentData) return '';
  let val: string;
  if (isDiff(colIdx)) val = getDiffValue(rowIdx, colIdx);
  else {
    const ws = getMovAvgWindowSize(colIdx);
    val = ws !== undefined ? getMovAvgValue(rowIdx, colIdx, ws) : currentData.rows.cell(rowIdx, colIdx);
  }
  return applyScaleOffset(colIdx, val);
}

// What the graph plots: only the columns it asks for, from the per-file
// numeric cache, with this view's diff / moving average / scale+offset applied.
function graphSource(data: TableFile): GraphSource {
  return { rowCount: data.rows.length, column: col => effectiveColumn(data, col), cell: getEffectiveValue };
}

// A cell's effective value for equality checks without building its display
// string: its number, or its text when it has no number (blank -> ''). A text
// cell (e.g. a date, see cellNumber) of an untransformed column compares as
// text; once transformed the table shows its number, so that is compared.
// Numbers compare by value, so "1.50" and "1.5" count as the same.
function cellKeyFn(data: TableFile, col: number): (row: number) => number | string {
  const vals = effectiveColumn(data, col);
  const transformed = isDiff(col) || getMovAvgWindowSize(col) !== undefined || isScaled(col);
  return row => {
    const t = data.rows.text(row, col);
    if (t !== undefined && !transformed) return t;
    const v = vals[row];
    return isFinite(v) ? v : (t ?? '');
  };
}

// A column's effective values (diff / moving average / scale+offset applied)
// as numbers, cached per file. Whole-column work (stats, go to max/min/NaN,
// find change) reads this instead of formatting and re-parsing every cell.
function effectiveColumn(data: TableFile, col: number): Float64Array {
  const diff = isDiff(col);
  return getColumnStore(data).effectiveColumn(col, {
    diff, movAvg: diff ? undefined : getMovAvgWindowSize(col),
    scale: getScale(col), offset: getOffset(col),
  });
}

// The first column click in the table or Header panel opens the graph for it, so a fresh view
// needs no separate "Show graph" step. Only once per view: after the user closes
// the graph, further clicks just select.
let autoGraphDone = false;

function autoShowGraphOnFirstClick(e: MouseEvent): void {
  const cell = (e.target as HTMLElement).closest('td[data-col-index], th[data-col-index]');
  if (!cell || cell.closest('#scale-row, #offset-row')) return;
  maybeAutoShowGraph();
}

// Called after a column click (table or Header panel) updated the selection.
function maybeAutoShowGraph(): void {
  if (autoGraphDone) return;
  if (!document.getElementById('graph-container')!.classList.contains('hidden')) { autoGraphDone = true; return; }
  // The x-axis column is always kept selected; it alone gives nothing to plot.
  if (!getSelected().some(c => c !== getXAxisCol())) return;
  autoGraphDone = true;
  handleShowGraph();
}

function isGraphOpen(): boolean {
  return !document.getElementById('graph-container')!.classList.contains('hidden');
}

function closeGraphPane(): void {
  closeGraph();
  setCrosshairRow(null, []);
  document.getElementById('btn-show-fft')!.textContent = 'Show FFT';
  updateToolbar();
}

function handleShowGraph(): void {
  if (!currentData) return;
  const selected = getSelected();
  if (selected.length === 0) return;
  resetZoom();
  resetCrosshairs();
  renderGraph(currentData.headers, graphSource(currentData), selected, getXAxisCol(), undefined, isXAxisOriginal());
  syncViewport();
  document.getElementById('btn-show-graph')!.classList.add('active');
}

// The file is streamed as loadStart -> loadChunk* -> loadEnd. Accumulate rows
// until loadEnd, then render in one pass.
let loadAccum: { seq: number; table: TableBuilder } | null = null;

function setLoadingText(loaded: number, total: number): void {
  const el = document.getElementById('loading-text');
  if (!el) return;
  el.textContent = total > 0
    ? `로딩 중... ${loaded.toLocaleString()} / ${total.toLocaleString()} 행`
    : '로딩 중...';
}

function showLoading(total = 0): void {
  document.getElementById('loading-overlay')?.classList.remove('hidden');
  setLoadingText(0, total);
}

function hideLoading(): void {
  document.getElementById('loading-overlay')?.classList.add('hidden');
}

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as ExtensionToWebviewMessage;

  if (msg.type === 'loadStart' && msg.channel === 'single') {
    loadAccum = { seq: msg.seq, table: new TableBuilder(msg.meta) };
    showLoading(msg.meta.totalRows);
  } else if (msg.type === 'loadChunk' && msg.channel === 'single') {
    if (loadAccum && loadAccum.seq === msg.seq) {
      loadAccum.table.add(msg);
      setLoadingText(loadAccum.table.loaded, loadAccum.table.meta.totalRows);
    }
  } else if (msg.type === 'loadEnd' && msg.channel === 'single') {
    if (loadAccum && loadAccum.seq === msg.seq) {
      const payload = loadAccum.table.finish();
      loadAccum = null;
      onLoadData(payload);
      hideLoading();
    }
  } else if (msg.type === 'formatInfo') {
    onFormatInfo(msg, formatScaleOffsetPending);
    formatScaleOffsetPending = false;
  } else if (msg.type === 'error') {
    const container = document.getElementById('table-container')!;
    container.innerHTML = `<div class="error-message">${escapeHtml(msg.message)}</div>`;
    hideLoading();
  }
});

let formatScaleOffsetPending = false;

function onLoadData(payload: TableFile): void {
  currentData = payload;

  document.getElementById('file-name')!.textContent = payload.fileName;

  if (payload.truncated) {
    document.getElementById('truncate-notice')!.textContent =
      `Showing first ${payload.rows.length.toLocaleString()} of ${payload.totalRows.toLocaleString()} rows`;
    document.getElementById('truncate-notice')!.classList.remove('hidden');
  }

  renderTable(payload, updateToolbar);
  // The file format's saved Scale/Offset (arriving next as formatInfo) goes
  // on a fresh load, not over the values a reload just put back.
  formatScaleOffsetPending = !restoreReloadState(payload.headers);
  renderHeaderPanel();
  updateToolbar();
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Step to the next (dir = 1) or previous (dir = -1) row whose value in `col`
// differs from the value at `startRow`. Shared by the context menu and the
// shift + arrow shortcut.
function findChange(col: number, startRow: number, dir: 1 | -1): void {
  if (!currentData || col < 0 || startRow < 0) return;
  const n = currentData.rows.length;
  const key = cellKeyFn(currentData, col);
  const ref = key(startRow);
  for (let i = startRow + dir; i >= 0 && i < n; i += dir) {
    if (key(i) !== ref) {
      navigateToRow(i);
      return;
    }
  }
}

// The column single-column commands act on: the last one clicked, falling back
// to the last selected one that isn't the x-axis.
function getCommandCol(): number | null {
  const last = getLastClickedCol();
  if (last !== null) return last;
  return getSelected().filter(c => c !== getXAxisCol()).pop() ?? null;
}

function highlightTableRow(rowIdx: number): void {
  setCrosshairRow(rowIdx, getSelected());
  scrollToRow(rowIdx);
}

let lastStartRow = -1;
let lastEndRow = -1;
function syncViewport(): void {
  const graphContainer = document.getElementById('graph-container')!;
  if (graphContainer.classList.contains('hidden')) return;
  const container = document.getElementById('table-container')!;
  const rh = getRowHeight();
  const startRow = Math.floor(container.scrollTop / rh);
  const endRow = Math.ceil((container.scrollTop + container.clientHeight) / rh);
  // 가로 스크롤은 그래프 viewport와 무관하므로, 보이는 행 범위가 실제로 변했을
  // 때만 처리한다. (Windows에서 가로 스크롤 시 scrollTop 미세 변동으로 zoom이
  // 리셋되는 문제 방지. macOS와 동작 통일)
  if (startRow === lastStartRow && endRow === lastEndRow) return;
  lastStartRow = startRow;
  lastEndRow = endRow;
  updateViewport(startRow, endRow);
}

function getColSnapPositions(): number[] {
  const ths = Array.from(document.querySelectorAll<HTMLElement>('#header-row th'));
  const nonSticky = ths.filter(th => !th.classList.contains('row-num-cell') && !th.classList.contains('col-first'));
  if (nonSticky.length === 0) return [0];
  const stickyWidth = nonSticky[0].offsetLeft;
  return nonSticky.map(th => th.offsetLeft - stickyWidth);
}

document.addEventListener('keydown', (e: KeyboardEvent) => {
  const tag = (document.activeElement as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();

  // While the graph is open, shift + left/right walks the crosshair through the
  // value changes of the last selected column (same as the context menu's
  // Find prev./next change).
  const graphOpen = !document.getElementById('graph-container')!.classList.contains('hidden');
  if (graphOpen && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const col = getCommandCol();
    if (col === null || !currentData) return;
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    // With no crosshair yet, start from the end the search moves away from.
    const start = getCrosshairRow() ?? (dir === 1 ? 0 : currentData.rows.length - 1);
    findChange(col, start, dir);
    return;
  }

  const container = document.getElementById('table-container')!;
  const modifier = e.metaKey || e.ctrlKey;

  if (e.key === 'ArrowDown') {
    if (modifier) {
      container.scrollTop = container.scrollHeight;
    } else {
      const rh = getRowHeight();
      container.scrollTop = (Math.floor(container.scrollTop / rh) + 5) * rh;
    }
  } else if (e.key === 'ArrowUp') {
    if (modifier) {
      container.scrollTop = 0;
    } else {
      const rh = getRowHeight();
      container.scrollTop = Math.max(0, (Math.ceil(container.scrollTop / rh) - 5) * rh);
    }
  } else if (e.key === 'ArrowRight') {
    if (modifier) {
      container.scrollLeft = container.scrollWidth;
    } else {
      const positions = getColSnapPositions();
      const sl = container.scrollLeft;
      const next = positions.find(p => p > sl + 1);
      container.scrollLeft = next !== undefined ? next : container.scrollWidth;
    }
  } else if (e.key === 'ArrowLeft') {
    if (modifier) {
      container.scrollLeft = 0;
    } else {
      const positions = getColSnapPositions();
      const sl = container.scrollLeft;
      const prev = [...positions].reverse().find(p => p < sl - 1);
      container.scrollLeft = prev ?? 0;
    }
  }
});

// Show the full cell value in a floating overlay when the pointer rests on a
// cell whose value is clipped by the fixed column width.
let cellTipTimer: ReturnType<typeof setTimeout> | null = null;

function hideCellTooltip(): void {
  if (cellTipTimer !== null) { clearTimeout(cellTipTimer); cellTipTimer = null; }
  document.getElementById('cell-tooltip')?.classList.add('hidden');
}

function showCellTooltip(td: HTMLElement): void {
  const tip = document.getElementById('cell-tooltip')!;
  tip.textContent = td.textContent ?? '';
  tip.classList.remove('hidden');
  const cell = td.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let x = cell.left;
  let y = cell.bottom + 2;
  if (x + tw > window.innerWidth - 4) x = window.innerWidth - tw - 4;
  if (x < 4) x = 4;
  if (y + th > window.innerHeight - 4) y = cell.top - th - 2;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

// Hovering a column in the table lights up its line in the graph.
function initColumnHover(container: HTMLElement): void {
  container.addEventListener('mouseover', e => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-col-index]');
    const col = cell ? parseInt(cell.dataset.colIndex!, 10) : NaN;
    setHoveredColumns(isNaN(col) ? null : col, null);
  });
  container.addEventListener('mouseleave', () => setHoveredColumns(null, null));
}

function initCellTooltip(container: HTMLElement): void {
  container.addEventListener('mouseover', e => {
    const td = (e.target as HTMLElement).closest<HTMLElement>('td[data-col-index], th[data-col-index]');
    if (!td) { hideCellTooltip(); return; }
    // Only when the value is actually clipped.
    if (td.scrollWidth <= td.clientWidth + 1) { hideCellTooltip(); return; }
    if (cellTipTimer !== null) clearTimeout(cellTipTimer);
    cellTipTimer = setTimeout(() => { cellTipTimer = null; showCellTooltip(td); }, 400);
  });
  container.addEventListener('mouseout', hideCellTooltip);
  container.addEventListener('scroll', hideCellTooltip, { passive: true });
}

// ---- Column search (type-to-find header) ----
// Typing an alphanumeric key opens an overlay with an input + a list of headers
// matching the typed prefix; Up/Down + Enter or a click scrolls to that column.
let colSearchActive = false;
let colSearchMatches: number[] = [];
let colSearchSel = 0;

function gotoColumn(colIdx: number): void {
  const container = document.getElementById('table-container')!;
  if (colIdx === 0) {
    container.scrollLeft = 0;
  } else {
    const th = document.querySelector<HTMLElement>(`#header-row th[data-col-index="${colIdx}"]`);
    if (!th) return;
    // Center the column horizontally within the visible area.
    container.scrollLeft = Math.max(0, th.offsetLeft + th.offsetWidth / 2 - container.clientWidth / 2);
  }
  // Flash the column header so the user can spot the target.
  document.querySelectorAll('.col-flash').forEach(el => el.classList.remove('col-flash'));
  document.querySelectorAll(`#header-row th[data-col-index="${colIdx}"], #col-index-row th[data-col-index="${colIdx}"]`)
    .forEach(el => {
      el.classList.remove('col-flash');
      void (el as HTMLElement).offsetWidth; // restart animation
      el.classList.add('col-flash');
    });
}

// ---- Bring a set of columns into view ----

type Span = { start: number; end: number };

// Where to scroll a viewport of `size` so it shows `spans` (positions in
// scroll coordinates): all of them centred when they fit, else the window
// holding the most of them whole (the earliest such window on a tie).
function windowStart(spans: Span[], size: number): number {
  const s = spans.slice().sort((a, b) => a.start - b.start);
  const lo = s[0].start, hi = Math.max(...s.map(x => x.end));
  if (hi - lo <= size) return (lo + hi) / 2 - size / 2;
  let best = lo, bestCount = 0;
  for (const a of s) {
    const count = s.filter(x => x.start >= a.start && x.end <= a.start + size).length;
    if (count > bestCount) { bestCount = count; best = a.start; }
  }
  return best;
}

// Scrolls the table horizontally and the Header panel vertically so the given
// columns are in view (used after a saved selection is applied).
function revealColumns(cols: number[]): void {
  const container = document.getElementById('table-container')!;
  const cRect = container.getBoundingClientRect();
  // Columns sitting under the sticky row-number and first columns aren't visible.
  const firstTh = document.querySelector<HTMLElement>('#header-row th[data-col-index="1"]');
  const stickyW = firstTh ? firstTh.getBoundingClientRect().left - cRect.left + container.scrollLeft : 0;
  const tableSpans: Span[] = [];
  for (const c of cols) {
    if (c === 0) continue; // the first column is pinned, always visible
    const th = document.querySelector<HTMLElement>(`#header-row th[data-col-index="${c}"]`);
    if (!th) continue;
    const r = th.getBoundingClientRect();
    const start = r.left - cRect.left + container.scrollLeft;
    tableSpans.push({ start, end: start + r.width });
  }
  if (tableSpans.length > 0) {
    const size = container.clientWidth - stickyW;
    container.scrollLeft = Math.max(0, windowStart(tableSpans, size) - stickyW);
  }

  const list = document.getElementById('header-panel-list');
  if (list && list.clientHeight > 0) {
    const lRect = list.getBoundingClientRect();
    const listSpans: Span[] = [];
    for (const c of cols) {
      const li = list.querySelector<HTMLElement>(`li[data-col="${c}"]`);
      if (!li) continue;
      const r = li.getBoundingClientRect();
      const start = r.top - lRect.top + list.scrollTop;
      listSpans.push({ start, end: start + r.height });
    }
    if (listSpans.length > 0) list.scrollTop = Math.max(0, windowStart(listSpans, list.clientHeight));
  }
}

// ---- Header panel (column list) ----

let headerPanelOpen = true;

function renderHeaderPanel(): void {
  const list = document.getElementById('header-panel-list')!;
  list.innerHTML = '';
  currentData?.headers.forEach((h, i) => {
    const li = document.createElement('li');
    li.dataset.col = String(i);
    const num = document.createElement('span');
    num.className = 'col-num';
    num.textContent = String(i);
    const name = document.createElement('span');
    name.className = 'col-name';
    name.textContent = h;
    li.appendChild(num);
    li.appendChild(name);
    list.appendChild(li);
  });
  updateHeaderPanelSelection();
}

function updateHeaderPanelSelection(): void {
  const selected = getSelected();
  const xAxisCol = getXAxisCol();
  document.querySelectorAll<HTMLElement>('#header-panel-list li').forEach(li => {
    const col = parseInt(li.dataset.col!, 10);
    const isXAxis = col === xAxisCol;
    li.classList.toggle('selected', selected.includes(col) && !isXAxis);
    li.classList.toggle('x-axis', isXAxis);
  });
}

function toggleHeaderPanel(): void {
  headerPanelOpen = !headerPanelOpen;
  document.getElementById('header-panel')!.classList.toggle('hidden', !headerPanelOpen);
  document.getElementById('btn-toggle-header')!.classList.toggle('active', headerPanelOpen);
}

function showColumnContextMenu(clientX: number, clientY: number, colIndex: number, rowIndex: number): void {
  // A text column has no stats at all, so it never offers "Go to next NaN"
  // either — every cell would match.
  let colStats: { max: number; min: number; mean: number; nanCount: number } | null = null;
  if (colIndex >= 0 && currentData) {
    let maxV = -Infinity, minV = Infinity, sum = 0, count = 0, nanCount = 0;
    const vals = effectiveColumn(currentData, colIndex);
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (isFinite(v)) { maxV = Math.max(maxV, v); minV = Math.min(minV, v); sum += v; count++; }
      else nanCount++;
    }
    if (count > 0) colStats = { max: maxV, min: minV, mean: sum / count, nanCount };
  }
  showContextMenu(clientX, clientY, colIndex, rowIndex, {
    isXAxis: colIndex >= 0 && colIndex === getXAxisCol(),
    isDiff: colIndex >= 0 && isDiff(colIndex),
    movAvgWindowSize: colIndex >= 0 ? getMovAvgWindowSize(colIndex) : undefined,
    xAxisIsDefault: getXAxisCol() === getDefaultXAxisCol(),
    isHex: colIndex >= 0 && isHex(colIndex),
    isScaled: colIndex >= 0 && isScaled(colIndex),
    stats: colStats,
  });
}

function initHeaderPanel(): void {
  document.getElementById('btn-toggle-header')!.addEventListener('click', toggleHeaderPanel);
  const list = document.getElementById('header-panel-list')!;
  // Prevent native text-selection drag when shift-clicking to select a range.
  list.addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });
  list.addEventListener('click', e => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-col]');
    if (!li) return;
    const colIdx = parseInt(li.dataset.col!, 10);
    handleColumnClick(colIdx, e);
    updateToolbar();
    gotoColumn(colIdx);
    maybeAutoShowGraph();
  });
  list.addEventListener('contextmenu', e => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-col]');
    if (!li) return;
    e.preventDefault();
    showColumnContextMenu(e.clientX, e.clientY, parseInt(li.dataset.col!, 10), -1);
  });
}

function renderColSearchList(): void {
  const ul = document.getElementById('col-search-list')!;
  ul.innerHTML = '';
  if (!currentData || colSearchMatches.length === 0) {
    const empty = document.createElement('li');
    empty.id = 'col-search-empty';
    empty.textContent = 'No matching column';
    ul.appendChild(empty);
    return;
  }
  colSearchMatches.forEach((colIdx, idx) => {
    const li = document.createElement('li');
    li.dataset.matchIdx = String(idx);
    if (idx === colSearchSel) li.classList.add('selected');
    const num = document.createElement('span');
    num.className = 'col-num';
    num.textContent = String(colIdx);
    const name = document.createElement('span');
    name.textContent = currentData!.headers[colIdx];
    li.appendChild(num);
    li.appendChild(name);
    ul.appendChild(li);
  });
}

function updateColSearch(): void {
  const input = document.getElementById('col-search-input') as HTMLInputElement;
  // Space-separated terms are ANDed: "abc def" matches headers containing both.
  const tokens = input.value.trim().toLowerCase().split(/\s+/).filter(t => t.length > 0);
  colSearchMatches = [];
  if (currentData) {
    currentData.headers.forEach((h, i) => {
      const hl = h.toLowerCase();
      if (tokens.every(t => hl.includes(t))) colSearchMatches.push(i);
    });
  }
  colSearchSel = 0;
  renderColSearchList();
}

function moveColSearchSel(delta: number): void {
  if (colSearchMatches.length === 0) return;
  colSearchSel = Math.max(0, Math.min(colSearchMatches.length - 1, colSearchSel + delta));
  renderColSearchList();
  const sel = document.querySelector('#col-search-list li.selected');
  sel?.scrollIntoView({ block: 'nearest' });
}

function commitColSearch(): void {
  if (colSearchMatches.length === 0) return;
  const colIdx = colSearchMatches[colSearchSel];
  closeColSearch();
  gotoColumn(colIdx);
}

function openColSearch(initialChar: string): void {
  if (!currentData) return;
  colSearchActive = true;
  document.getElementById('col-search')!.classList.remove('hidden');
  const input = document.getElementById('col-search-input') as HTMLInputElement;
  input.value = initialChar;
  input.focus();
  updateColSearch();
}

function closeColSearch(): void {
  if (!colSearchActive) return;
  colSearchActive = false;
  document.getElementById('col-search')!.classList.add('hidden');
  const input = document.getElementById('col-search-input') as HTMLInputElement;
  input.value = '';
  input.blur();
}

function initColSearch(): void {
  const input = document.getElementById('col-search-input') as HTMLInputElement;
  const list = document.getElementById('col-search-list')!;

  input.addEventListener('input', updateColSearch);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveColSearchSel(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveColSearchSel(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); commitColSearch(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeColSearch(); }
  });
  // Keep input focus when clicking an item (mousedown would blur first).
  list.addEventListener('mousedown', e => e.preventDefault());
  list.addEventListener('click', e => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-match-idx]');
    if (!li) return;
    colSearchSel = parseInt(li.dataset.matchIdx!);
    commitColSearch();
  });

  // Open on alphanumeric keypress when not already typing somewhere.
  document.addEventListener('keydown', e => {
    if (colSearchActive) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key.length === 1 && /[a-zA-Z0-9]/.test(e.key)) {
      e.preventDefault();
      openColSearch(e.key);
    }
  });

  // Close when clicking outside the overlay.
  document.addEventListener('mousedown', e => {
    if (!colSearchActive) return;
    if (!(e.target as HTMLElement).closest('#col-search')) closeColSearch();
  });
}

function addDragScroll(container: HTMLElement): void {
  container.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return;
    // Don't hijack drags that start inside a scale/offset input — those select text.
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const startScrollLeft = container.scrollLeft;
    const startScrollTop = container.scrollTop;
    let dragging = false;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.abs(dx) + Math.abs(dy) > 5) {
        dragging = true;
        container.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }
      if (dragging) {
        container.scrollLeft = startScrollLeft - dx;
        container.scrollTop = startScrollTop - dy;
      }
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (dragging) {
        container.style.cursor = '';
        document.body.style.userSelect = '';
        const onClickCapture = (ev: MouseEvent) => {
          ev.stopPropagation();
          container.removeEventListener('click', onClickCapture, true);
        };
        container.addEventListener('click', onClickCapture, true);
        setTimeout(() => container.removeEventListener('click', onClickCapture, true), 300);
      }
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initContextMenu({
    resetXAxis: () => { resetXAxis(); updateToolbar(); },
    setXAxis: (col) => { setXAxisCol(col); updateToolbar(); },
    showDiff: (col) => { setDiff(col); updateToolbar(); },
    showOriginal: (col) => { clearDiff(col); clearMovAvg(col); clearHex(col); resetScaleOffset(col); updateToolbar(); },
    showMovAvg: (col, windowSize) => { setMovAvg(col, windowSize); updateToolbar(); },
    showHex: (col) => { setHex(col); updateToolbar(); },
    findNextChange: (col, startRow) => findChange(col, startRow, 1),
    findPrevChange: (col, startRow) => findChange(col, startRow, -1),
    gotoMax: (col) => {
      if (!currentData) return;
      let maxVal = -Infinity, maxRow = -1;
      const vals = effectiveColumn(currentData, col);
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (isFinite(v) && v > maxVal) { maxVal = v; maxRow = i; }
      }
      if (maxRow >= 0) navigateToRow(maxRow);
    },
    gotoMin: (col) => {
      if (!currentData) return;
      let minVal = Infinity, minRow = -1;
      const vals = effectiveColumn(currentData, col);
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (isFinite(v) && v < minVal) { minVal = v; minRow = i; }
      }
      if (minRow >= 0) navigateToRow(minRow);
    },
    gotoNextNaN: (col, startRow) => {
      if (!currentData) return;
      const n = currentData.rows.length;
      if (n === 0) return;
      // Wrap around so repeated invocations walk through every gap in the column.
      const from = startRow >= 0 ? startRow + 1 : 0;
      const vals = effectiveColumn(currentData, col);
      for (let k = 0; k < n; k++) {
        const i = (from + k) % n;
        if (!isFinite(vals[i])) {
          navigateToRow(i);
          return;
        }
      }
    },
    gotoPrevNaN: (col, startRow) => {
      if (!currentData) return;
      const n = currentData.rows.length;
      if (n === 0) return;
      const from = startRow >= 0 ? startRow - 1 : n - 1;
      const vals = effectiveColumn(currentData, col);
      for (let k = 0; k < n; k++) {
        const i = ((from - k) % n + n) % n;
        if (!isFinite(vals[i])) {
          navigateToRow(i);
          return;
        }
      }
    },
  });

  setRowHighlightCallback(highlightTableRow);
  setRowClickCallback((rowIdx) => {
    setCrosshairRow(rowIdx, getSelected());
    const graphContainer = document.getElementById('graph-container')!;
    if (!graphContainer.classList.contains('hidden')) setCrosshairToRow(rowIdx);
  });

  const graphContainer = document.getElementById('graph-container')!;
  document.getElementById('graph-resize-handle')!.addEventListener('mousedown', e => {
    const startY = e.clientY;
    const startHeight = graphContainer.offsetHeight;
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const newHeight = Math.max(80, Math.min(window.innerHeight - 60, startHeight + startY - ev.clientY));
      graphContainer.style.height = `${newHeight}px`;
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
    }, { once: true });
    e.preventDefault();
  });

  document.getElementById('fft-divider')!.addEventListener('mousedown', e => {
    const fftWrapper = document.getElementById('fft-canvas-wrapper')!;
    const startY = e.clientY;
    const startH = fftWrapper.offsetHeight;
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const newH = Math.max(60, Math.min(window.innerHeight - 100, startH + startY - ev.clientY));
      fftWrapper.style.height = `${newH}px`;
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
    }, { once: true });
    e.preventDefault();
  });

  document.getElementById('btn-top')!.addEventListener('click', () => scrollToRow(0));
  document.getElementById('btn-bottom')!.addEventListener('click', () => {
    const data = getData();
    if (data) scrollToRow(data.rows.length - 1);
  });
  document.getElementById('btn-left')!.addEventListener('click', () => {
    document.getElementById('table-container')!.scrollLeft = 0;
  });
  document.getElementById('btn-right')!.addEventListener('click', () => {
    const c = document.getElementById('table-container')!;
    c.scrollLeft = c.scrollWidth;
  });
  document.getElementById('btn-scale-offset')!.addEventListener('click', () => { toggleScaleOffsetRows(); updateToolbar(); });
  document.getElementById('btn-show-graph')!.addEventListener('click', () => {
    if (isGraphOpen()) closeGraphPane(); else handleShowGraph();
  });
  // Bubble phase: runs after the cell's own click handler updated the selection.
  document.getElementById('table-container')!.addEventListener('click', autoShowGraphOnFirstClick);
  document.getElementById('btn-reset-all')!.addEventListener('click', () => {
    resetXAxis();
    clearAllDiff();
    clearAllMovAvg();
    clearAllHex();
    clearAllScaleOffset();
    updateToolbar();
  });
  document.getElementById('btn-reload')!.addEventListener('click', () => {
    saveReloadState();
    showLoading();
    vscode.postMessage({ type: 'reload' });
  });
  document.getElementById('btn-hide-crosshair')!.addEventListener('click', hideCrosshairs);
  document.getElementById('btn-close-graph')!.addEventListener('click', closeGraphPane);
  document.getElementById('btn-show-fft')!.addEventListener('click', () => {
    if (isFFTPaneVisible()) {
      closeFFTPane();
      document.getElementById('btn-show-fft')!.textContent = 'Show FFT';
    } else {
      renderFFTPaneFromGraph();
      document.getElementById('btn-show-fft')!.textContent = 'Hide FFT';
    }
  });
  document.getElementById('sel-line-width')!.addEventListener('change', e => {
    setLineWidth(parseFloat((e.target as HTMLSelectElement).value));
  });
  document.getElementById('sel-marker')!.addEventListener('change', e => {
    setMarkerStyle((e.target as HTMLSelectElement).value);
  });
  document.getElementById('sel-legend')!.addEventListener('change', e => {
    setLegendPosition((e.target as HTMLSelectElement).value as LegendPosition);
  });

  addDragScroll(document.getElementById('table-container')!);
  initCellTooltip(document.getElementById('table-container')!);
  initColumnHover(document.getElementById('table-container')!);
  initColSearch();
  initHeaderPanel();
  onSelectionEscape(clearSelection);
  initSelectionNav(() => getSelected().filter(c => c !== getXAxisCol()));
  initPresets({
    post: m => vscode.postMessage(m), refresh: updateToolbar,
    afterSelectionApplied: () => {
      maybeAutoShowGraph();
      // After the layout settles: opening the graph shrinks the Header panel.
      requestAnimationFrame(() => revealColumns(getSelected().filter(c => c !== getXAxisCol())));
    },
  });
  setScaleOffsetEditCallback(scheduleScaleOffsetSave);

  document.getElementById('table-container')!.addEventListener('scroll', syncViewport, { passive: true });

  document.getElementById('table-container')!.addEventListener('contextmenu', e => {
    e.preventDefault();
    const target = e.target as HTMLElement;
    const colIndexStr = target.closest<HTMLElement>('[data-col-index]')?.dataset.colIndex;
    const colIndex = colIndexStr !== undefined ? parseInt(colIndexStr) : -1;
    const rowIndexStr = target.closest<HTMLElement>('[data-row-index]')?.dataset.rowIndex;
    const rowIndex = rowIndexStr !== undefined ? parseInt(rowIndexStr) : -1;
    showColumnContextMenu(e.clientX, e.clientY, colIndex, rowIndex);
  });

  initGraphSave(msg => vscode.postMessage(msg));
  vscode.postMessage({ type: 'ready' });
});
