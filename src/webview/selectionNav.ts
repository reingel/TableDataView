// Getting selected columns into view, shared by the table and compare views:
//  - arrow buttons that lead to selected columns scrolled out of view: ‹ / ›
//    at the table's left / right edge, ⌃ / ⌄ at the Header panel's top /
//    bottom. An arrow is shown only while some selected column is hidden on
//    its side; clicking it brings the nearest such column to the middle of the
//    table and of the Header panel together;
//  - revealTargets: scroll so a whole set of columns is in view (after a saved
//    selection is applied).

// One selected column: its header cell in the scrolling pane that holds it,
// and its entry in the Header panel. pinned: the sticky first column, always
// in view horizontally.
export type NavTarget = { th: HTMLElement | null; pane: HTMLElement; li: HTMLElement | null; pinned: boolean };

export interface NavHost {
  targets(): NavTarget[];
  // The pane whose edges carry ‹ / › (a compare view's left pane).
  arrowPane(): HTMLElement;
  list(): HTMLElement | null;
}

type Dir = 'left' | 'right' | 'up' | 'down';

let host: NavHost | null = null;
const buttons = {} as Record<Dir, HTMLButtonElement>;
let pending = false;

const LABEL: Record<Dir, string> = { left: '‹', right: '›', up: '⌃', down: '⌄' };
const TITLE: Record<Dir, string> = {
  left: 'Previous selected column', right: 'Next selected column',
  up: 'Previous selected column', down: 'Next selected column',
};
const SIZE = 28;
const MARGIN = 6;

// Visible extent of a pane's scrolling (non-sticky) columns, in viewport coords.
function paneView(pane: HTMLElement): { left: number; right: number; top: number; bottom: number } {
  const r = pane.getBoundingClientRect();
  const first = pane.querySelector<HTMLElement>('thead th.col-first');
  return {
    left: first ? first.getBoundingClientRect().right : r.left,
    right: r.left + pane.clientWidth,
    top: r.top,
    bottom: r.top + pane.clientHeight,
  };
}

function listView(l: HTMLElement): { top: number; bottom: number } {
  const r = l.getBoundingClientRect();
  return { top: r.top, bottom: r.top + l.clientHeight };
}

// Nearest selected column hidden in `dir` (null if none).
function hiddenTarget(dir: Dir): NavTarget | null {
  if (!host) return null;
  let best: NavTarget | null = null;
  let bestPos = 0;
  if (dir === 'left' || dir === 'right') {
    for (const t of host.targets()) {
      if (t.pinned || !t.th) continue;
      const v = paneView(t.pane);
      const r = t.th.getBoundingClientRect();
      if (dir === 'left' && r.left < v.left - 1 && (best === null || r.left > bestPos)) { best = t; bestPos = r.left; }
      if (dir === 'right' && r.right > v.right + 1 && (best === null || r.left < bestPos)) { best = t; bestPos = r.left; }
    }
  } else {
    const l = host.list();
    if (!l || l.clientHeight === 0) return null;
    const v = listView(l);
    for (const t of host.targets()) {
      const r = t.li?.getBoundingClientRect();
      if (!r) continue;
      if (dir === 'up' && r.top < v.top - 1 && (best === null || r.top > bestPos)) { best = t; bestPos = r.top; }
      if (dir === 'down' && r.bottom > v.bottom + 1 && (best === null || r.top < bestPos)) { best = t; bestPos = r.top; }
    }
  }
  return best;
}

// Centres the column in its pane and its entry in the Header panel.
function goTo(t: NavTarget): void {
  if (t.th && !t.pinned) {
    const v = paneView(t.pane);
    const r = t.th.getBoundingClientRect();
    t.pane.scrollLeft = Math.max(0, t.pane.scrollLeft + (r.left + r.right) / 2 - (v.left + v.right) / 2);
  }
  const l = host?.list();
  if (l && t.li && l.clientHeight > 0) {
    const v = listView(l);
    const r = t.li.getBoundingClientRect();
    l.scrollTop = Math.max(0, l.scrollTop + (r.top + r.bottom) / 2 - (v.top + v.bottom) / 2);
  }
  update();
}

function place(dir: Dir, x: number, y: number): void {
  const b = buttons[dir];
  b.style.left = `${Math.round(x)}px`;
  b.style.top = `${Math.round(y)}px`;
}

function update(): void {
  if (!host) return;
  const show = {} as Record<Dir, boolean>;
  for (const dir of ['left', 'right', 'up', 'down'] as Dir[]) {
    show[dir] = hiddenTarget(dir) !== null;
    buttons[dir].hidden = !show[dir];
  }
  if (show.left || show.right) {
    const v = paneView(host.arrowPane());
    const y = (v.top + v.bottom) / 2 - SIZE / 2;
    place('left', v.left + MARGIN, y);
    place('right', v.right - SIZE - MARGIN, y);
  }
  const l = host.list();
  if (l && (show.up || show.down)) {
    const lr = l.getBoundingClientRect();
    const x = lr.left + l.clientWidth / 2 - SIZE / 2;
    place('up', x, lr.top + MARGIN);
    place('down', x, lr.top + l.clientHeight - SIZE - MARGIN);
  }
}

// Coalesced to one layout read per frame (scrolling fires many events).
export function updateSelectionNav(): void {
  if (pending || !host) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    update();
  });
}

// panes: every scrolling table pane (their scrolling moves columns).
export function initSelectionNav(h: NavHost, panes: HTMLElement[]): void {
  host = h;
  for (const dir of ['left', 'right', 'up', 'down'] as Dir[]) {
    const b = document.createElement('button');
    b.className = 'selection-nav';
    b.textContent = LABEL[dir];
    b.title = TITLE[dir];
    b.hidden = true;
    b.addEventListener('click', e => {
      e.stopPropagation();
      const t = hiddenTarget(dir);
      if (t) goTo(t);
    });
    document.body.appendChild(b);
    buttons[dir] = b;
  }
  // Graph pane / Header panel open-close change the visible areas.
  const ro = new ResizeObserver(updateSelectionNav);
  for (const p of panes) {
    p.addEventListener('scroll', updateSelectionNav, { passive: true });
    ro.observe(p);
  }
  const l = h.list();
  if (l) {
    l.addEventListener('scroll', updateSelectionNav, { passive: true });
    ro.observe(l);
  }
  window.addEventListener('resize', updateSelectionNav);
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

// Scrolls the arrow pane horizontally (other panes follow their own sync) and
// the Header panel vertically so the targets are in view; targets in another
// pane are only used when the arrow pane has none.
export function revealTargets(targets: NavTarget[]): void {
  if (!host) return;
  const scrollable = targets.filter(t => t.th && !t.pinned);
  const main = host.arrowPane();
  const inMain = scrollable.filter(t => t.pane === main);
  const forPane = inMain.length > 0 ? inMain : scrollable;
  if (forPane.length > 0) {
    const pane = forPane[0].pane;
    const pr = pane.getBoundingClientRect();
    const v = paneView(pane);
    const stickyW = v.left - pr.left;
    const spans = forPane.map(t => {
      const r = t.th!.getBoundingClientRect();
      const start = r.left - pr.left + pane.scrollLeft;
      return { start, end: start + r.width };
    });
    pane.scrollLeft = Math.max(0, windowStart(spans, pane.clientWidth - stickyW) - stickyW);
  }
  const l = host.list();
  if (l && l.clientHeight > 0) {
    const lr = l.getBoundingClientRect();
    const spans: Span[] = [];
    for (const t of targets) {
      if (!t.li) continue;
      const r = t.li.getBoundingClientRect();
      const start = r.top - lr.top + l.scrollTop;
      spans.push({ start, end: start + r.height });
    }
    if (spans.length > 0) l.scrollTop = Math.max(0, windowStart(spans, l.clientHeight));
  }
  updateSelectionNav();
}
