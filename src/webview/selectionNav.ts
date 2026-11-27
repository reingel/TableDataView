// Arrow buttons that lead to selected columns scrolled out of view: ‹ / › at
// the table's left / right edge, ⌃ / ⌄ at the Header panel's top / bottom.
// An arrow is shown only while some selected column is hidden on its side;
// clicking it brings the nearest such column to the middle of the table and
// of the Header panel together.

type Dir = 'left' | 'right' | 'up' | 'down';

let getCols: () => number[] = () => [];
const buttons = {} as Record<Dir, HTMLButtonElement>;
let pending = false;

const LABEL: Record<Dir, string> = { left: '‹', right: '›', up: '⌃', down: '⌄' };
const TITLE: Record<Dir, string> = {
  left: 'Previous selected column', right: 'Next selected column',
  up: 'Previous selected column', down: 'Next selected column',
};
const SIZE = 28;
const MARGIN = 6;

function table(): HTMLElement {
  return document.getElementById('table-container')!;
}

function list(): HTMLElement | null {
  return document.getElementById('header-panel-list');
}

// Visible extent of the scrolling (non-sticky) columns, in viewport x.
function tableView(): { left: number; right: number; top: number; bottom: number } {
  const c = table();
  const r = c.getBoundingClientRect();
  const first = document.querySelector<HTMLElement>('#header-row th.col-first');
  return {
    left: first ? first.getBoundingClientRect().right : r.left,
    right: r.left + c.clientWidth,
    top: r.top,
    bottom: r.top + c.clientHeight,
  };
}

function colHeader(col: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#header-row th[data-col-index="${col}"]`);
}

function listItem(col: number): HTMLElement | null {
  return list()?.querySelector<HTMLElement>(`li[data-col="${col}"]`) ?? null;
}

// Nearest selected column hidden in `dir` (null if none). The first column is
// pinned, so never hidden in the table.
function hiddenCol(dir: Dir): number | null {
  let best: number | null = null;
  let bestPos = 0;
  if (dir === 'left' || dir === 'right') {
    const v = tableView();
    for (const c of getCols()) {
      if (c === 0) continue;
      const r = colHeader(c)?.getBoundingClientRect();
      if (!r) continue;
      if (dir === 'left' && r.left < v.left - 1 && (best === null || r.left > bestPos)) { best = c; bestPos = r.left; }
      if (dir === 'right' && r.right > v.right + 1 && (best === null || r.left < bestPos)) { best = c; bestPos = r.left; }
    }
  } else {
    const l = list();
    if (!l || l.clientHeight === 0) return null;
    const lr = l.getBoundingClientRect();
    const top = lr.top, bottom = lr.top + l.clientHeight;
    for (const c of getCols()) {
      const r = listItem(c)?.getBoundingClientRect();
      if (!r) continue;
      if (dir === 'up' && r.top < top - 1 && (best === null || r.top > bestPos)) { best = c; bestPos = r.top; }
      if (dir === 'down' && r.bottom > bottom + 1 && (best === null || r.top < bestPos)) { best = c; bestPos = r.top; }
    }
  }
  return best;
}

// Centres the column in the table and its entry in the Header panel.
function goTo(col: number): void {
  const c = table();
  const th = colHeader(col);
  if (th && col !== 0) {
    const v = tableView();
    const r = th.getBoundingClientRect();
    c.scrollLeft = Math.max(0, c.scrollLeft + (r.left + r.right) / 2 - (v.left + v.right) / 2);
  }
  const l = list();
  const li = listItem(col);
  if (l && li && l.clientHeight > 0) {
    const lr = l.getBoundingClientRect();
    const r = li.getBoundingClientRect();
    l.scrollTop = Math.max(0, l.scrollTop + (r.top + r.bottom) / 2 - (lr.top + l.clientHeight / 2));
  }
  update();
}

function place(dir: Dir, x: number, y: number): void {
  const b = buttons[dir];
  b.style.left = `${Math.round(x)}px`;
  b.style.top = `${Math.round(y)}px`;
}

function update(): void {
  const show = {} as Record<Dir, boolean>;
  for (const dir of ['left', 'right', 'up', 'down'] as Dir[]) {
    show[dir] = hiddenCol(dir) !== null;
    buttons[dir].hidden = !show[dir];
  }
  if (show.left || show.right) {
    const v = tableView();
    const y = (v.top + v.bottom) / 2 - SIZE / 2;
    place('left', v.left + MARGIN, y);
    place('right', v.right - SIZE - MARGIN, y);
  }
  const l = list();
  if (l && (show.up || show.down)) {
    const lr = l.getBoundingClientRect();
    const x = lr.left + l.clientWidth / 2 - SIZE / 2;
    place('up', x, lr.top + MARGIN);
    place('down', x, lr.top + l.clientHeight - SIZE - MARGIN);
  }
}

// Coalesced to one layout read per frame (scrolling fires many events).
export function updateSelectionNav(): void {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    update();
  });
}

// cols: the selected columns to navigate (x-axis left out).
export function initSelectionNav(cols: () => number[]): void {
  getCols = cols;
  for (const dir of ['left', 'right', 'up', 'down'] as Dir[]) {
    const b = document.createElement('button');
    b.className = 'selection-nav';
    b.textContent = LABEL[dir];
    b.title = TITLE[dir];
    b.hidden = true;
    b.addEventListener('click', e => {
      e.stopPropagation();
      const col = hiddenCol(dir);
      if (col !== null) goTo(col);
    });
    document.body.appendChild(b);
    buttons[dir] = b;
  }
  table().addEventListener('scroll', updateSelectionNav, { passive: true });
  list()?.addEventListener('scroll', updateSelectionNav, { passive: true });
  window.addEventListener('resize', updateSelectionNav);
  // Graph pane / Header panel open-close change the visible areas.
  const ro = new ResizeObserver(updateSelectionNav);
  ro.observe(table());
  const l = list();
  if (l) ro.observe(l);
}
