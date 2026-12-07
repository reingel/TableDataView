# Changelog

## 3.6.0
- CP949 (EUC-KR) files are read correctly: a file that isn't valid UTF-8 is decoded as CP949; a UTF-8 BOM is dropped
- Korean headers count as an index / time axis for the default x-axis (시간, 시각, 날짜, 일시, 일자, 초, 번호, 순번, 인덱스, 샘플, 스텝, 프레임)
- Files over 512 MB open: files are read in chunks instead of as one string (which failed with "Invalid string length" / "Cannot create a string longer than …")
- Hovering a column in the Header panel highlights its line in the graph, like hovering it in the table (compare view: only the hovered side's line)

## 3.5.0
### Table / compare view
- Arrow buttons jump to selected columns scrolled out of view: ‹ › at the table's left / right edge, ⌃ ⌄ at the Header panel's top / bottom; the table and the Header panel move together
- Compare view gets the file-format features: per-side Scale/Offset auto-apply / auto-save (Sync's time offsets aren't saved); the selection pull-down, saved selections and axis titles follow the left file's format; applying a selection selects the matched right columns too and scrolls to them; the ‹ › ⌃ ⌄ arrows
- Compare tab right-click: Reveal Left File / Right File / Both Files in Explorer
- Compare view: Swap is remembered by the extension, so Reload, Reveal and formats follow the swapped order
- Compare view: the pinned first column stays opaque on cells marked as different

### Graph
- Crosshairs can be dragged left / right (↔ cursor near a line), snapping to rows; the FFT pane's crosshair too, snapping to frequency points
- The yellow (second) crosshair also scrolls the table, when placed or dragged
- Crosshair values are shown as a table over the plot's bottom-right corner (one crosshair: its values; two: both values and the deltas), headed by the crosshairs' colour dots
- Save: 10 × 5 in (150 dpi) size option, now the default; the saved PNG includes placed crosshairs and their value table
- Legend defaults to the right

## 3.4.0
- Applying a saved selection scrolls the table and the Header panel to the selected columns (to where most of them are, when they don't all fit)
- Graph toolbar: Legend position pull-down (top / right / bottom / left) next to Marker; Save uses it (its own legend option removed)
- Table view tab right-click menu: Reveal in Explorer
- "Name this format…" in the pull-down creates and saves a format for a file that has none yet
- "Open format file (.json)" in the pull-down opens the format file in an editor; saved edits refresh the pull-down
- Double-click a graph axis title to edit it: x title saved with the format (per x-axis column), y title saved with the shown selection (asks for a selection name when none is shown)

## 3.3.0
- File formats: files whose headers match ≥ 80% share a format, saved as a `.json` file in `tableDataView.presetFolder` (new setting, default `~/.tabledataview/presets`)
- A format's Scale/Offset is applied when a file of that format is opened, and Scale/Offset edits are saved to it automatically
- Toolbar pull-down to save, load, rename, reorder (move up/down) and delete named column selections per format; the applied selection stays shown in the pull-down until the column selection changes
- Rename format from the pull-down (the `.json` file is renamed too when the name is free)

## 3.2.0
- Alt/Option+click selects only that column; Esc clears the selection (x-axis stays)
- Fix: Shift+click range could start from column 0 after clicking a cell of the x-axis (time) column
- Graph is empty, instead of plotting the x-axis against itself, when only the x-axis is selected
- Fix: compare view right pane showed empty cells after scrolling horizontally

## 3.1.0
- Column selection: a click (table or Header panel) toggles the column instead of replacing the selection; Shift+click adds a range. A new view starts with only the x-axis selected

## 3.0.0
- Large files: much faster response to column clicks, graph zoom/pan and table scrolling (numeric column cache, graph decimation, only visible columns rendered)
- Large files: about half the memory; numbers are sent to the view as binary columns and only the rows on screen are split into cells
- Large files: column context menu (stats), Go to max/min/NaN, Find next change and compare diff stats / Sync work on cached numeric columns
- Graph: columns with many blank/NaN cells no longer freeze the view (a gap is a break in one line, not a separate series)
- Compare: cells that differ only in number formatting (e.g. `1.50` vs `1.5`) are no longer marked as different; hex-displayed columns are no longer always marked as different

## 2.9.0
- Compare: files with different row counts show every row (shorter side padded with blank rows)
- Compare: scale / offset are independent per file
- Compare: "Sync with left/right data" aligns time by cross-correlation over the visible graph range; "Reset sync" undoes it
- Compare: Header panel shows differently named matched columns as `left ↔ right`
- Single Scale/Offset toggle button; Scale/Offset rows shown by default
- Header panel open by default
- First column click (table or Header panel) opens the graph automatically
- Toolbar "Graph" button toggles the graph; graph close button shows only ✕
- Graph "Save" button: export PNG (current view or 8 × 6 in, legend position, optional minimap)
- Opening a table / compare view closes the file's plain-text editor tab

## 2.8.1 — 2026-10-21
- Column index shown 0-based

## 2.8.0 — 2026-08-20
- TODO.md excluded from the package

## 2.7.0 — 2026-08-19
- Scale / Offset rows: show columns as value × scale + offset in table and graph
- Fix hovered-column glow alignment in compare view

## 2.6.0 — 2026-08-16
- Hovering a column highlights its line in the graph

## 2.5.0 — 2026-08-16
- Go to prev./next NaN and NaN count in column stats
- Find prev. change; Shift + ←/→ steps through value changes on an open graph
- Compare file picker opens in the right-clicked file's folder
- Marker style defaults to "."
- Fix graph click on data containing NaN

## 2.3.0 — 2026-07-21
- Compare: manual column matching (Match with… / Clear match)

## 2.2.0 — 2026-07-13
- Column width always fits the header text

## 2.1.0 — 2026-07-13
- Compare: "Select as left file" picker when only one file is selected
- Colored Header panel items

## 2.0.1 — 2026-07-04
- `npm run publish` support

## 2.0.0 — 2026-07-04
- Header column list panel (table and compare views)
- Redesigned toolbar buttons
- Compare: Swap button exchanges left / right files
- Fix phantom series in compare graph for right-only columns

## 1.9.1 — 2026-06-19
- Use row index as x-axis when the time column is transformed

## 1.9.0 — 2026-06-13
- Version bump

## 1.8.0 — 2026-06-13
- Zoom minimap on graph and FFT charts
- Column header search (space-separated terms are ANDed)
- FFT computed from the visible graph region only
- Header width as minimum column width; stable column widths while scrolling

## 1.7.0 — 2026-06-11
- Stream large files to the webview with a loading indicator

## 1.6.0 — 2026-06-04
- Use row index as x-axis when there is no time column

## 1.5.0 — 2026-05-23
- Show in hex
- Compare graph: plot L − R / R − L / |L − R|
- Color and bug fixes

## 1.3.0 — 2026-05-21
- Go to max. / min. value

## 1.2.0 — 2026-05-19
- Clicking the table places the graph crosshair
- Double-click resets graph zoom

## 1.1.0 — 2026-05-18
- Second crosshair with delta values

## 1.0.1 — 2026-05-18
- Fix graph y-axis autoscale

## 1.0.0 — 2026-05-17
- FFT pane
- Reload button

## 0.4.0 — 2026-05-15
- Compare view for two files

## 0.3.7 — 2026-05-14
- Graph follows table scrolling
- Moving average n=1000
- Fix zoom range

## 0.3.6 — 2026-05-13
- Graph zoom and pan
- Fix numerical difference direction

## 0.3.5 — 2026-05-11
- Right-click column menu
- Moving averages

## 0.3.0 — 2026-05-10
- Table viewport region shown in graph
- Keyboard scrolling shortcuts
- Column index row; Left / Right buttons
- "Table view" in the editor tab context menu
- Graph updates instantly on column selection

## 0.2.4 — 2026-05-10
- Horizontal scrollbar visible while the graph is open

## 0.2.3 — 2026-05-07
- Sticky first column and header row alignment

## 0.2.1 — 2026-05-04
- Bundled Chart.js for offline use

## 0.2.0 — 2026-05-04
- Extension icon

## 0.1.5 — 2026-05-02
- Time column always selected
- Top / Bottom buttons
- No row count limit

## 0.1.3 — 2026-05-02
- Faster rendering; opaque table header

## 0.1.1 — 2026-05-02
- Initial release: table view with column selection and graph
