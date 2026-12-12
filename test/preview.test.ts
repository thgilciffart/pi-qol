import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { initTheme, type Theme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences } from '@earendil-works/pi-tui';
import { loadPreview, parseFileLink, PreviewPane, type PreviewFile } from '../src/preview.ts';

initTheme('dark', false);
const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme;

test('file links resolve to paths and lines; web links do not', () => {
  expect(parseFileLink('src/a.ts', '/repo')).toEqual({ path: '/repo/src/a.ts' });
  expect(parseFileLink('src/a.ts:42', '/repo')).toEqual({ path: '/repo/src/a.ts', line: 42 });
  expect(parseFileLink('src/a.ts:42:7', '/repo')).toEqual({ path: '/repo/src/a.ts', line: 42 });
  expect(parseFileLink('README.md#L10-L20', '/repo')).toEqual({ path: '/repo/README.md', line: 10 });
  expect(parseFileLink('file:///tmp/x%20y.md#L3', '/repo')).toEqual({ path: '/tmp/x y.md', line: 3 });
  expect(parseFileLink('~/notes.md', '/repo')).toEqual({ path: join(homedir(), 'notes.md') });
  expect(parseFileLink('/abs/package.json', '/repo')).toEqual({ path: '/abs/package.json' });
  expect(parseFileLink('https://example.com/a.ts', '/repo')).toBeUndefined();
  expect(parseFileLink('mailto:me@example.com', '/repo')).toBeUndefined();
});

test('loading shows text files, refuses binaries and folders, and labels paths relative to the project', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preview-'));
  try {
    await writeFile(join(dir, 'notes.txt'), 'one\ntwo\x1b[31m\n');
    await writeFile(join(dir, 'blob.bin'), Buffer.from([1, 0, 2]));
    const text = await loadPreview({ path: join(dir, 'notes.txt'), line: 2 }, dir);
    expect(text).toMatchObject({ label: 'notes.txt', lines: ['one', 'two'], line: 2 });
    expect((await loadPreview({ path: join(dir, 'blob.bin') }, dir))?.note).toBe('Binary file.');
    expect(await loadPreview({ path: dir }, dir)).toBeUndefined();
    expect(await loadPreview({ path: join(dir, 'missing') }, dir)).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function pane(file: PreviewFile, rows = 10) {
  const calls: string[] = [];
  const view = new PreviewPane(file, { theme, rows: () => rows, requestRender() {}, close: () => calls.push('close'),
    blur: () => calls.push('blur'), copy: text => calls.push(`copy ${text}`) });
  return { view, calls, text: (width = 40) => view.render(width).map(stripTerminalSequences) };
}

test('the pane shows numbered lines, opens near the requested line, and scrolls', () => {
  const lines = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`);
  const { view, text } = pane({ path: '/repo/a.txt', label: 'a.txt', lines, line: 30 });
  let rows = text();
  expect(rows).toHaveLength(10);
  expect(rows[0]).toContain('← back  a.txt');
  expect(rows[3]).toContain('28  line 28');
  expect(rows.join('\n')).toContain('30  line 30');
  view.handleInput('\x1b[B');
  expect(text()[3]).toContain('29  line 29');
  view.handleInput('\x1b[H');
  expect(text()[3]).toContain(' 1  line 1');
});

test('the pane keys close, return to the chat, and copy the path; clicking back closes', () => {
  const { view, calls } = pane({ path: '/repo/a.txt', label: 'a.txt', lines: ['x'] });
  view.render(40);
  view.handleInput('c');
  view.handleInput('\t');
  view.handleInput('\x1b');
  expect(calls).toEqual(['copy /repo/a.txt', 'blur', 'close']);
  const click = { type: 'click', button: 'left', x: 3, y: 0, screenX: 3, screenY: 0, width: 40, height: 10, shift: false, alt: false, ctrl: false } as const;
  view.handleMouse(click);
  expect(calls.at(-1)).toBe('close');
});

test('a file that cannot be shown says why', () => {
  const { text } = pane({ path: '/repo/big.bin', label: 'big.bin', note: 'Binary file.' });
  expect(text().join('\n')).toContain('Binary file.');
});
