import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initTheme, Theme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences } from '@earendil-works/pi-tui';

import { installRichMarkdown } from '../src/rich-markdown.ts';
import { FileTab } from '../src/sidebar/file-tab.ts';
import { loadFile } from '../src/sidebar/files.ts';
import { loadSettings } from '../src/sidebar/settings.ts';
let dispose: (() => void) | undefined;

initTheme('dark', false);
const theme: Theme = Object.create(Theme.prototype);
theme.fg = (_color, text) => text;
theme.bg = (_color, text) => text;
theme.bold = text => text;
const plain = (rows: string[]) => rows.map(stripTerminalSequences);

afterEach(() => { dispose?.(); dispose = undefined; });

test('rich Markdown opens rendered, keeps line links and plain files as source, and leaves disabled behavior alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-rich-'));
  try {
    await writeFile(join(dir, 'doc.md'), '# Title\n\nSome **bold** text.');
    await writeFile(join(dir, 'notes.txt'), 'plain');
    const doc = (await loadFile({ path: join(dir, 'doc.md') }, dir))!;
    const notes = (await loadFile({ path: join(dir, 'notes.txt') }, dir))!;
    expect(new FileTab(doc, { preferRendered: () => undefined, onRenderedChange: () => {} }).isRendered).toBe(false);
    dispose = installRichMarkdown();
    const preview = new FileTab(doc, { preferRendered: () => undefined, onRenderedChange: () => {} });
    expect(preview.isRendered).toBe(true);
    const rows = plain(preview.render(40, 10, theme)).join('\n');
    expect(rows).toContain('preview');
    expect(rows).not.toContain('# Title');
    expect(rows).toContain('Some bold text.');
    expect(new FileTab({ ...doc, line: 1 }, { preferRendered: () => undefined, onRenderedChange: () => {} }).isRendered).toBe(false);
    expect(new FileTab(notes, { preferRendered: () => undefined, onRenderedChange: () => {} }).isRendered).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('rich Markdown keeps the manual source toggle and manual source preference', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-rich-toggle-'));
  try {
    await writeFile(join(dir, 'doc.md'), '# Title\n\nSome **bold** text.');
    const doc = (await loadFile({ path: join(dir, 'doc.md') }, dir))!;
    dispose = installRichMarkdown();
    const changes: boolean[] = [];
    const tab = new FileTab(doc, { preferRendered: () => undefined, onRenderedChange: value => changes.push(value) });
    expect(tab.isRendered).toBe(true);
    tab.handleInput('p');
    expect(tab.isRendered).toBe(false);
    tab.handleInput('p');
    expect(tab.isRendered).toBe(true);
    expect(changes).toEqual([false, true]);
    const manual = new FileTab(doc, { preferRendered: () => false, onRenderedChange: () => {} });
    expect(manual.isRendered).toBe(false);
    manual.handleInput('p');
    expect(manual.isRendered).toBe(true);
    expect(new FileTab(doc, { preferRendered: () => true, onRenderedChange: () => {} }).isRendered).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('settings keep an explicit rendered choice and omit it when unset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-rich-settings-'));
  try {
    expect(loadSettings(join(dir, 'missing.json'))).toEqual({ width: 0.3, rendered: false });
    await writeFile(join(dir, 'a.json'), JSON.stringify({ width: 0.5, rendered: false, renderedChosen: true }));
    expect(loadSettings(join(dir, 'a.json'))).toEqual({ width: 0.5, rendered: false, renderedChosen: true });
    await writeFile(join(dir, 'b.json'), JSON.stringify({ width: 0.5, rendered: true, renderedChosen: 'yes' }));
    expect(loadSettings(join(dir, 'b.json'))).toEqual({ width: 0.5, rendered: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
