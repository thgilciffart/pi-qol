import { expect, test } from 'bun:test';
import { getMarkdownTheme, initTheme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth, type TUI } from '@earendil-works/pi-tui';
import { codeLabel } from '../src/code-languages.ts';
import { detectHeadingSize, headingRows, nativeSizingEnabled, sizeHeadings } from '../src/heading-size.ts';

initTheme('dark', false);
const theme = getMarkdownTheme();

test('paired headings preserve Pi text layout and scale after the second row clears', () => {
  for (const [depth, text, columns] of [
    [1, 'Hello world', 22], [2, 'Code blocks', 18], [3, 'Python', 8],
    [3, 'JavaScript', 14], [3, 'TypeScript', 14], [2, 'Getting started with Pi', 36],
  ] as const) {
    expect(headingRows(depth, text, columns - 1, theme)).toBeUndefined();
    const rows = headingRows(depth, text, columns, theme);
    if (!rows) throw new Error('Missing heading');
    expect(rows.map(visibleWidth)).toEqual([columns, columns]);
    expect(rows.map(stripTerminalSequences).join('').trim()).toBe(text);
    for (const separator of ['\r\n\x1b[2K', '\x1b[5;1H\x1b[2K']) {
      const output = sizeHeadings(rows.join(separator));
      const runs = [...output.matchAll(/\x1b\]66;([^;]+);([^\x07]+)\x07/g)];
      expect(runs.map(run => run[2]).join('')).toBe(text);
      if (depth > 1) {
        const widths = runs.map(run => Number(/:v=2:w=(\d+)/.exec(run[1])?.[1]));
        expect(widths.every(width => width > 0 && width <= 7)).toBe(true);
        expect(widths.reduce((a, b) => a + b, 0) * 2).toBe(columns);
      }
      expect(output).not.toContain('pi-qol-heading');
    }
    expect(sizeHeadings(rows[0])).toContain(text);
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
    const dispose = detectHeadingSize({
      terminal,
      addInputListener(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      invalidate() {},
      requestRender() {},
    });
    try {
      expect(writes).toEqual(['\x1b[>0q']);
      for (const listener of listeners) {
        expect(listener('x')).toBeUndefined();
        expect(listener('\x1bP>|' + name + '\x1b\\')).toEqual({ consume: true });
      }
      expect(listeners.size).toBe(0);
      expect(nativeSizingEnabled()).toBe(supported);
      expect(terminal.write !== write).toBe(supported);
      if (supported) {
        for (const label of ['go', 'c', 'js', 'ts', 'py', 'rs', 'typ', 'proto', 'pgsql']) {
          const title = codeLabel(label, 40);
          terminal.write(title);
          const output = writes.at(-1) ?? '';
          expect(output).toMatch(/\x1b\]66;w=2;.\x07 /u);
          expect(output).not.toContain('pi-qol-icon');
          expect(output).not.toMatch(/[\r\n]/);
          expect(visibleWidth(title)).toBe(visibleWidth(output) + 2);
        }
      }
    } finally { dispose(); }
    expect(terminal.write).toBe(write);
  }
});
