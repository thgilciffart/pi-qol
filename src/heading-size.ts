import type { MarkdownTheme, TUI } from '@earendil-works/pi-tui';

let sizing = false;
export function nativeSizingEnabled() { return sizing; }

const scales = [0, 1, 3 / 4, 5 / 8];

function columnsFor(depth: number, text: string): number {
  return 2 * Math.ceil(text.length * scales[depth]);
}

function scaledText(depth: number, text: string): string {
  if (depth === 1) return '\x1b]66;s=2;' + text + '\x07';
  const scale = scales[depth];
  const prefix = '\x1b]66;s=2:n=' + scale * 8 + ':d=8:v=2:w=';
  let result = '';
  for (let i = 0; i < text.length; i += 8) {
    const part = text.slice(i, i + 8);
    result += prefix + Math.ceil(part.length * scale) + ';' + part + '\x07';
  }
  return result;
}
const marker = '\x1b]777;pi-qol-heading;';
const pattern = /\x1b\]777;pi-qol-heading;([ab])([123]);([ -~]+)\x07( *)/g;
const iconMarker = '\x1b]777;pi-qol-icon\x07';
const iconPattern = /\x1b\]777;pi-qol-icon\x07([\uE000-\uF8FF\u{F0000}-\u{FFFFD}]) /gu;

export function wideIcon(icon: string) {
  return iconMarker + icon + ' ';
}

export function headingRows(depth: number, text: string, width: number, theme: MarkdownTheme) {
  if (!scales[depth] || text.length > 200 || !/^[ -~]+$/.test(text)) return;
  const columns = columnsFor(depth, text);
  if (columns > width) return;
  const id = depth + ';' + text + '\x07';
  return [
    theme.heading(theme.bold(marker + 'a' + id + text.padEnd(columns))),
    theme.heading(theme.bold(marker + 'b' + id + ' '.repeat(columns))),
  ];
}

export function sizeHeadings(data: string) {
  if (data.includes(iconMarker)) data = data.replace(iconPattern, '\x1b]66;w=2;$1\x07');
  if (!data.includes(marker)) return data;
  let previous = '';
  let end = 0;
  return data.replace(pattern, (match, row: string, depth: string, text: string, spaces: string, offset: number) => {
    const id = depth + text;
    if (row === 'a') {
      previous = id;
      end = offset + match.length;
      return spaces;
    }
    const paired = previous === id;
    previous = '';
    const columns = columnsFor(Number(depth), text);
    if (!paired || spaces.length < columns) return spaces;
    const between = data.slice(end, offset);
    const moves = between.match(/\n|\x1b\[\d+;1H/g);
    if (moves?.length !== 1 || !between.startsWith(text)) return spaces;
    return '\x1b[A' + scaledText(Number(depth), text) + '\x1b[B' + spaces.slice(columns);
  });
}

export function detectHeadingSize(tui: Pick<TUI, 'addInputListener' | 'invalidate' | 'requestRender'> & { terminal: Pick<TUI['terminal'], 'write'> }) {
  const terminal = tui.terminal;
  const write = terminal.write;
  const sizedWrite = (data: string) => write.call(terminal, sizeHeadings(data));
  const stop = tui.addInputListener(data => {
    if (!data.startsWith('\x1bP>|')) return;
    stop();
    clearTimeout(timeout);
    const version = /^\x1bP>\|kitty[ (](\d+)\.(\d+)\./i.exec(data);
    if (version && (Number(version[1]) > 0 || Number(version[2]) >= 40)) {
      terminal.write = sizedWrite;
      sizing = true;
      tui.invalidate();
      tui.requestRender(true);
    }
    return { consume: true };
  });
  const timeout = setTimeout(stop, 1500);
  terminal.write('\x1b[>0q');
  return () => {
    clearTimeout(timeout);
    stop();
    if (terminal.write === sizedWrite) {
      sizing = false;
      terminal.write = write;
    }
  };
}
