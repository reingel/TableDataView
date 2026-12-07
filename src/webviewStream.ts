import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { LoadChannel, ParsedMeta, TextCells } from './types';
import { detectDelimiter, splitLine, detectHeader, cellNumber } from './csvSplit';

// Target cells per chunk. ~2M cells ≈ ~18 MiB serialized, comfortably under any
// webview message size limit. Chunk size is computed from the column count so a
// WIDE file (many columns) does not produce an oversized chunk: a fixed
// rows-per-chunk would, on a file with thousands of columns, serialize a single
// message larger than V8's max string length (~512 MiB), which throws during
// VS Code's serialization and drops the message — leaving the table empty.
const CELLS_PER_CHUNK = 2_000_000;

// Yield control back to the event loop so the extension host can answer
// VS Code's health pings (otherwise a large synchronous parse marks the host
// "unresponsive" and the panel never finishes loading).
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

// Bytes per read. Large enough that per-chunk overhead is negligible, small
// enough to keep the extension host's memory flat.
const READ_CHUNK_BYTES = 4 * 1024 * 1024;

// Lines sampled for delimiter / header detection (detectDelimiter looks at 20).
const DETECT_LINES = 20;

// One pass over the raw bytes: counts newlines (an upper bound on the row
// count that loadStart announces, so the webview can size its columns and show
// progress) and checks whether the file is valid UTF-8. A file that is not is
// read as CP949 (EUC-KR superset; Korean Windows' default), which is what such
// files almost always are here. 0x0A never occurs inside a CP949 character, so
// the newline count holds for both.
async function scanFile(filePath: string): Promise<{ lineCount: number; encoding: string }> {
  let count = 0;
  let lastByte = 0x0a;
  let utf8: InstanceType<typeof TextDecoder> | null = new TextDecoder('utf-8', { fatal: true });
  for await (const buf of fs.createReadStream(filePath, { highWaterMark: READ_CHUNK_BYTES }) as AsyncIterable<Buffer>) {
    let i = -1;
    while ((i = buf.indexOf(0x0a, i + 1)) !== -1) count++;
    if (buf.length > 0) lastByte = buf[buf.length - 1];
    if (utf8) {
      try { utf8.decode(buf, { stream: true }); } catch { utf8 = null; }
    }
  }
  if (utf8) {
    try { utf8.decode(); } catch { utf8 = null; }
  }
  return { lineCount: lastByte === 0x0a ? count : count + 1, encoding: utf8 ? 'utf-8' : 'euc-kr' };
}

// Non-blank lines of a file, read and decoded in chunks (a leading BOM is
// dropped). The whole file is never held as one string: a single string over
// V8's max length (~512 MiB) throws "Cannot create a string longer than ...".
async function* readLines(filePath: string, encoding: string): AsyncGenerator<string> {
  const decoder = new TextDecoder(encoding);
  let rest = '';
  for await (const buf of fs.createReadStream(filePath, { highWaterMark: READ_CHUNK_BYTES }) as AsyncIterable<Buffer>) {
    const parts = (rest + decoder.decode(buf, { stream: true })).split(/\r?\n/);
    rest = parts.pop()!;
    for (const line of parts) if (line.trim() !== '') yield line;
  }
  rest += decoder.decode();
  if (rest.trim() !== '') yield rest;
}

// Read, parse and stream a (possibly very large, >512 MB) file to the webview
// as loadStart -> chunk* -> end. The extension side never holds more than one
// read chunk plus one parsed chunk, and yields to the event loop between
// chunks, so the host stays responsive. Resolves to the file's headers.
export async function streamParseAndSend(
  panel: vscode.WebviewPanel,
  filePath: string,
  channel: LoadChannel,
  seq: number
): Promise<string[]> {
  const fileName = path.basename(filePath);
  const { lineCount, encoding } = await scanFile(filePath);
  const source = readLines(filePath, encoding);

  // The first lines decide the delimiter and whether there is a header.
  const lines: string[] = [];
  while (lines.length < DETECT_LINES) {
    const next = await source.next();
    if (next.done) break;
    lines.push(next.value);
  }

  if (lines.length === 0) {
    const meta: ParsedMeta = {
      fileName, filePath, headers: [], hasHeader: false,
      delimiter: ',', truncated: false, totalRows: 0,
    };
    panel.webview.postMessage({ type: 'loadStart', channel, seq, meta });
    panel.webview.postMessage({ type: 'loadEnd', channel, seq });
    return [];
  }

  const delimiter = detectDelimiter(lines);
  const firstRow = splitLine(lines[0], delimiter);
  const hasHeader = detectHeader(firstRow);
  const headers = hasHeader
    ? firstRow.map((h, i) => h || `Col${i + 1}`)
    : firstRow.map((_, i) => `Col${i + 1}`);
  const colCount = headers.length;
  const dataStart = hasHeader ? 1 : 0;

  const meta: ParsedMeta = {
    fileName, filePath, headers, hasHeader, delimiter,
    // Upper bound (blank lines are skipped); the webview trims to what arrives.
    truncated: false, totalRows: Math.max(0, lineCount - dataStart),
  };
  panel.webview.postMessage({ type: 'loadStart', channel, seq, meta });

  const chunkRows = Math.max(1, Math.floor(CELLS_PER_CHUNK / Math.max(1, colCount)));
  let batchLines: string[] = [];
  let values = new Float64Array(chunkRows * colCount);
  let texts: TextCells = { rows: [], cols: [], vals: [] };
  const send = () => {
    panel.webview.postMessage({ type: 'loadChunk', channel, seq, lines: batchLines, values, stride: chunkRows, texts });
    batchLines = [];
    values = new Float64Array(chunkRows * colCount);
    texts = { rows: [], cols: [], vals: [] };
  };
  const addLine = async (line: string) => {
    const r = batchLines.length;
    const cells = splitLine(line, delimiter);
    for (let c = 0; c < colCount; c++) {
      const cell = cells[c] ?? '';
      const num = cellNumber(cell);
      values[c * chunkRows + r] = num.value;
      if (num.isText) { texts.rows.push(r); texts.cols.push(c); texts.vals.push(cell); }
    }
    batchLines.push(line);
    if (batchLines.length >= chunkRows) {
      send();
      await yieldToEventLoop();
    }
  };
  for (let i = dataStart; i < lines.length; i++) await addLine(lines[i]);
  for await (const line of source) await addLine(line);
  if (batchLines.length > 0) send();
  panel.webview.postMessage({ type: 'loadEnd', channel, seq });
  return headers;
}
