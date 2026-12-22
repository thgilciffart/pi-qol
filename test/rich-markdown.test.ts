import { afterEach, expect, test } from 'bun:test';
import { AssistantMessageComponent, initTheme, getMarkdownTheme } from '@earendil-works/pi-coding-agent';
import { getCapabilities, Markdown, setCapabilities, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { installInlineMath } from '../src/markdown.ts';
import { installRichMarkdown, richMarkdownEnabled } from '../src/rich-markdown.ts';

initTheme('dark', false);
const caps = getCapabilities();
const cleanup: Array<() => void> = [];
function enable() {
  const dispose = installRichMarkdown();
  cleanup.push(dispose);
  return dispose;
}
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  setCapabilities(caps);
});

function render(text: string, width = 80) {
  const rows = new Markdown(text, 0, 0, getMarkdownTheme()).render(width);
  for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
  return rows.map(row => stripTerminalSequences(row).trimEnd()).join('\n');
}

test('inline HTML and entities render without interpreting literal code or creating terminal controls', () => {
  enable();
  expect(render('Press <kbd>Ctrl</kbd> &amp; <b>go</b><br/>next')).toBe('Press Ctrl & go\nnext');
  expect(render('`&amp; <br>`')).toContain('&amp; <br>');
  expect(render('&#27;[2J &lt;')).toContain('[2J <');
  expect(render('open <b>partial')).toContain('<b>partial');
});

test('image links use the terminal capability and preserve the outer target of linked badges', () => {
  enable();
  setCapabilities({ ...caps, hyperlinks: false });
  expect(render('![Map](map.png)')).toBe('[Image: Map] (map.png)');
  expect(render('[![Build](badge.png)](https://example.com)')).toBe('Build (https://example.com)');
  expect(render('![Map](data:image/png;base64,AAAA)')).toBe('[Image: Map]');
  setCapabilities({ ...caps, hyperlinks: true });
  const rows = new Markdown('![Map](map.png)', 0, 0, getMarkdownTheme()).render(40);
  expect(rows.join('')).toContain('\x1b]8;;map.png');
  expect(render('![Map](map.png)')).toBe('[Image: Map]');
});

test('compact tables retain headers, values and formatting across resizes', () => {
  enable();
  const table = '| Name | Rank | Note |\n|---|---|---|\n| **猫** | 1 | yay |\n| dog | 2 | ok |';
  expect(render(table, 16)).toBe('Name: 猫\nRank: 1\nNote: yay\n\nName: dog\nRank: 2\nNote: ok');
  expect(render(table, 80)).toContain('│');
  expect(render(table, 8)).toContain('dog');
});

test('overlapping sessions and LaTeX hooks can shut down independently', () => {
  const before = render('A&amp;B');
  const math = installInlineMath(Markdown.prototype);
  if (math) cleanup.push(math);
  const first = enable();
  const second = enable();
  first();
  first();
  math?.();
  expect(richMarkdownEnabled()).toBe(true);
  expect(render('A&amp;B')).toBe('A&B');
  second();
  expect(richMarkdownEnabled()).toBe(false);
  expect(render('A&amp;B')).toBe(before);
});

test('assistant chat shows six distinct heading levels without Markdown prefixes', () => {
  const text = [1, 2, 3, 4, 5, 6].map(level => '#'.repeat(level) + ' Heading').join('\n\n');
  const theme = {
    ...getMarkdownTheme(),
    bold: (value: string) => `\x1b[1m${value}\x1b[22m`,
    italic: (value: string) => `\x1b[3m${value}\x1b[23m`,
    underline: (value: string) => `\x1b[4m${value}\x1b[24m`,
  };
  const chat = () => new AssistantMessageComponent({
    role: 'assistant', content: [{ type: 'text', text }], api: 'openai-responses', provider: 'openai', model: 'test',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop', timestamp: 0,
  }, false, theme).render(40).filter(row => row.includes('Heading'));
  const before = chat();
  const disable = enable();
  const rows = chat();
  expect(rows.map(row => stripTerminalSequences(row).trim())).toEqual(Array(6).fill('Heading'));
  expect(new Set(rows).size).toBe(6);
  expect(render('### **Build** `#42`')).toBe('Build #42');
  expect(render('> #### Nested')).toContain('│ Nested');
  expect(render('    ### literal')).toContain('### literal');
  disable();
  expect(chat()).toEqual(before);
});

test('image headings scale down by level and fall back for interactive, wide or unsupported text', () => {
  setCapabilities({ ...caps, images: 'kitty' });
  cleanup.push(installRichMarkdown(() => '#edb84a'));
  const columns = [1, 2, 3, 4, 5].map(depth => {
    const doc = new Markdown('#'.repeat(depth) + ' Heading', 1, 0, getMarkdownTheme());
    const rows = doc.render(60);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toStartWith(' \x1b_G');
    expect(rows[0]).toContain('r=2,');
    expect(rows[0]).toContain('iVBORw0KGgo');
    expect(doc.render(8).join('')).not.toContain('\x1b_G');
    expect(doc.render(60)[0]).toEqual(rows[0]);
    return Number(/,c=(\d+)/.exec(rows[0])?.[1]);
  });
  for (let index = 1; index < columns.length; index++) expect(columns[index]).toBeLessThan(columns[index - 1]);
  expect(render('###### Heading')).toBe('Heading');
  expect(render('# [Heading](https://example.com)')).toContain('Heading');
  expect(render('## 日本語')).toBe('日本語');
  setCapabilities({ ...caps, images: 'iterm2' });
  expect(new Markdown('## Heading', 0, 0, getMarkdownTheme()).render(60).join('')).toContain('\x1b]1337;File=');
  setCapabilities({ ...caps, images: null });
  expect(render('# Heading')).toBe('Heading');
});

test('inline controls cannot clear the terminal and keyboard keys decode entities', () => {
  enable();
  expect(render('Use <kbd>&amp;</kbd>')).toBe('Use &');
  for (const source of ['A\x1b[2JB', '<kbd>A\x1b[2JB</kbd>', '![A\x1b[2JB](file.png)']) {
    expect(new Markdown(source, 0, 0, getMarkdownTheme()).render(50).join('')).not.toContain('\x1b[2J');
  }
});
