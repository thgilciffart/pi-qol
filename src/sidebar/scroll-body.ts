import type { Theme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { highlightRow } from '../thread-transcript.ts';

/** One display row. `gutter` (line numbers) is never selected or copied. `joinPrev` marks a wrapped continuation. */
export interface BodyRow { text: string; gutter?: string; joinPrev?: boolean }

interface Point { row: number; col: number }

const SELECT_ON = '\x1b[7m', SELECT_OFF = '\x1b[27m';
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[P^_X][^\x1b]*(?:\x1b\\)?|[@-Z\\-_])|\x9b[0-?]*[ -/]*[@-~]/y;
const OSC8 = /^\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)$/;
const plain = (text: string) => stripTerminalSequences(text);

/** A scrolling list of rows with mouse selection over the text column. */
export class ScrollBody {
  private rows: BodyRow[] = [];
  private gutterWidth = 0;
  private offset = 0;
  private height = 1;
  private anchor?: Point;
  private focus?: Point;
  /** Keep the newest rows in view as rows are added, until the user scrolls up. */
  following: boolean;

  constructor(options: { follow?: boolean } = {}) { this.following = !!options.follow; }

  get maxOffset(): number { return Math.max(0, this.rows.length - this.height); }
  get top(): number { return this.offset; }
  get size(): number { return this.rows.length; }
  get viewportHeight(): number { return this.height; }

  setRows(rows: BodyRow[]): void {
    this.rows = rows;
    this.gutterWidth = rows.reduce((max, row) => Math.max(max, row.gutter ? visibleWidth(row.gutter) : 0), 0);
    if (this.following) this.offset = this.maxOffset;
    else this.offset = Math.min(this.offset, this.maxOffset);
  }

  scroll(lines: number): void {
    this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + lines));
    this.following = this.offset >= this.maxOffset;
  }

  scrollTo(row: number): void { this.scroll(row - this.offset); }
  page(direction: 1 | -1): void { this.scroll(direction * Math.max(1, this.height - 1)); }

  /** Columns before the text: the gutter and its two-space gap. */
  get textColumn(): number { return this.gutterWidth ? this.gutterWidth + 2 : 0; }

  private point(x: number, y: number): Point {
    const row = Math.max(0, Math.min(this.rows.length - 1, this.offset + y));
    return { row, col: Math.max(0, x - this.textColumn) };
  }

  private ordered(): [Point, Point] | undefined {
    if (!this.anchor || !this.focus) return undefined;
    const before = this.anchor.row < this.focus.row || (this.anchor.row === this.focus.row && this.anchor.col <= this.focus.col);
    return before ? [this.anchor, this.focus] : [this.focus, this.anchor];
  }

  press(x: number, y: number): void {
    if (!this.rows.length) return;
    this.anchor = this.focus = this.point(x, y);
  }

  /** OSC 8 hyperlink URL at viewport cell (x, y), if any. */
  linkAt(x: number, y: number): string | undefined {
    const col = x - this.textColumn;
    if (col < 0 || y < 0 || y >= this.height) return undefined;
    const text = this.rows[this.offset + y]?.text;
    if (!text || !text.includes('\x1b]8;')) return undefined;
    let url: string | undefined;
    let vis = 0, index = 0;
    while (index < text.length) {
      ESCAPES.lastIndex = index;
      const code = ESCAPES.exec(text);
      if (code) {
        const osc = OSC8.exec(code[0]);
        if (osc) url = osc[1] || undefined;
        index += code[0].length;
        continue;
      }
      const ch = String.fromCodePoint(text.codePointAt(index)!);
      const width = visibleWidth(ch);
      if (col >= vis && col < vis + Math.max(1, width)) return url;
      vis += width;
      index += ch.length;
    }
    return undefined;
  }

  /** Extend the selection. Dragging past the top or bottom scrolls. */
  drag(x: number, y: number): void {
    if (!this.anchor) return;
    if (y < 0) this.scroll(-1);
    else if (y >= this.height) this.scroll(1);
    this.focus = this.point(x, Math.max(0, Math.min(this.height - 1, y)));
  }

  /** End a drag. Returns the selected text, or undefined for a plain click (which clears the selection). */
  release(): string | undefined {
    const text = this.selectedText();
    if (!text) this.clearSelection();
    return text || undefined;
  }

  clearSelection(): void { this.anchor = this.focus = undefined; }

  selectedText(): string {
    const range = this.ordered();
    if (!range) return '';
    const [start, end] = range;
    if (start.row === end.row && start.col === end.col) return '';
    return this.join(start.row, end.row, (row, text) => text.slice(row === start.row ? start.col : 0, row === end.row ? end.col : undefined));
  }

  allText(): string { return this.join(0, this.rows.length - 1, (_row, text) => text); }

  private join(from: number, to: number, slice: (row: number, text: string) => string): string {
    let out = '';
    for (let row = from; row <= to; row++) {
      const part = slice(row, plain(this.rows[row]?.text ?? ''));
      if (row > from && !this.rows[row]!.joinPrev) out = out.trimEnd() + '\n';
      out += part;
    }
    return out.trimEnd();
  }

  /** Exactly `height` rows: gutter, gap, then text with the selection shown in reverse video. */
  render(height: number, theme: Theme): string[] {
    this.height = Math.max(1, height);
    if (this.following) this.offset = this.maxOffset;
    this.offset = Math.min(this.offset, this.maxOffset);
    const range = this.ordered();
    const out: string[] = [];
    for (let y = 0; y < this.height; y++) {
      const index = this.offset + y;
      const row = this.rows[index];
      if (!row) { out.push(''); continue; }
      let text = row.text;
      if (range && index >= range[0].row && index <= range[1].row) {
        const start = index === range[0].row ? range[0].col : 0;
        const end = index === range[1].row ? range[1].col : plain(text).length;
        if (end > start) text = highlightRow(text, [{ start, end, on: SELECT_ON, off: SELECT_OFF }]);
      }
      const gutter = this.gutterWidth ? theme.fg('dim', (row.gutter ?? '').padStart(this.gutterWidth)) + '  ' : '';
      out.push(gutter + text);
    }
    return out;
  }
}
