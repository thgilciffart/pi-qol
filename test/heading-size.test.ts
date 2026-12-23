import { expect, test } from 'bun:test';
import { getMarkdownTheme, initTheme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth, type TUI } from '@earendil-works/pi-tui';
import { detectHeadingSize, headingRows, sizeHeadings } from '../src/heading-size.ts';

initTheme('dark', false);
const theme = getMarkdownTheme();

test('paired headings preserve Pi text layout and scale after the second row clears', () => {
  for (const [index, scale] of ['s=2', 's=2:n=3:d=4', 's=2:n=5:d=8'].entries()) {
    const rows = headingRows(index + 1, 'Hello world', 22, theme);
    if (!rows) throw new Error('Missing heading');
    expect(rows.map(visibleWidth)).toEqual([22, 22]);
    expect(rows.map(stripTerminalSequences).join('').trim()).toBe('Hello world');
    for (const separator of ['\r\n\x1b[2K', '\x1b[5;1H\x1b[2K']) {
      const output = sizeHeadings(rows.join(separator));
      expect(output).toContain('\x1b[A\x1b]66;' + scale + ';Hello world\x07\x1b[B');
      expect(output).not.toContain('pi-qol-heading');
    }
    expect(sizeHeadings(rows[0])).toContain('Hello world');
    expect(sizeHeadings(rows[1])).not.toContain('\x1b[A');
    expect(sizeHeadings(rows.join('\r\n\r\n'))).not.toContain('\x1b[A');
  }
});

test('headings fall back for small panes, control sequences, Unicode and lower levels', () => {
  expect(headingRows(1, 'Title', 9, theme)).toBeUndefined();
  expect(headingRows(1, 'a\x07b', 40, theme)).toBeUndefined();
  expect(headingRows(1, '日本語', 40, theme)).toBeUndefined();
  expect(headingRows(4, 'Title', 40, theme)).toBeUndefined();
});

test('only a supported Kitty version enables sizing and shutdown restores terminal output', () => {
  for (const name of ['ghostty 1.2.0', 'kitty(0.39.1)', 'kitty(0.40.0)', 'kitty(0.51.1)']) {
    const supported = name === 'kitty(0.40.0)' || name === 'kitty(0.51.1)';
    const writes: string[] = [];
    const write = (data: string) => { writes.push(data); };
    const terminal = { write };
    const listeners = new Set<Parameters<TUI['addInputListener']>[0]>();
    let enabled = false;
    const dispose = detectHeadingSize({
      terminal,
      addInputListener(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      invalidate() {},
      requestRender() {},
    }, () => { enabled = true; });
    try {
      expect(writes).toEqual(['\x1b[>0q']);
      for (const listener of listeners) {
        expect(listener('x')).toBeUndefined();
        expect(listener('\x1bP>|' + name + '\x1b\\')).toEqual({ consume: true });
      }
      expect(listeners.size).toBe(0);
      expect(enabled).toBe(supported);
      expect(terminal.write !== write).toBe(supported);
    } finally { dispose(); }
    expect(terminal.write).toBe(write);
  }
});
