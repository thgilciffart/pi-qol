import type { MarkdownTheme, TUI } from '@earendil-works/pi-tui';

const scales = ['', 's=2', 's=2:n=3:d=4', 's=2:n=5:d=8'];
const marker = '\x1b]777;pi-qol-heading;';
const pattern = /\x1b\]777;pi-qol-heading;([ab])([123]);([ -~]+)\x07( *)/g;

export function headingRows(depth: number, text: string, width: number, theme: MarkdownTheme) {
  if (!scales[depth] || !/^[ -~]+$/.test(text) || text.length * 2 > width || text.length > 200) return;
  const id = depth + ';' + text + '\x07';
  const padding = ' '.repeat(text.length);
  return [
    theme.heading(theme.bold(marker + 'a' + id + text + padding)),
    theme.heading(theme.bold(marker + 'b' + id + padding + padding)),
  ];
}

export function sizeHeadings(data: string) {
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
    if (!paired || spaces.length < text.length * 2) return spaces;
    const between = data.slice(end, offset);
    const moves = between.match(/\n|\x1b\[\d+;1H/g);
    if (moves?.length !== 1 || !between.startsWith(text)) return spaces;
    return '\x1b[A\x1b]66;' + scales[Number(depth)] + ';' + text + '\x07\x1b[B' + spaces.slice(text.length * 2);
  });
}

export function detectHeadingSize(tui: Pick<TUI, 'addInputListener' | 'invalidate' | 'requestRender'> & { terminal: Pick<TUI['terminal'], 'write'> }, enable: () => void) {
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
      enable();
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
    if (terminal.write === sizedWrite) terminal.write = write;
  };
}
