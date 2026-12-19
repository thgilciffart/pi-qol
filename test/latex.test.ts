import { initTheme, getMarkdownTheme } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, test } from 'bun:test';
import { getCapabilities, Markdown, rgbColor, setCapabilities } from '@earendil-works/pi-tui';
import { installInlineMath } from '../src/markdown.ts';
import { installLatex } from '../src/latex.ts';
import { installCodeBlocks, uninstallCodeBlocks } from '../src/code-blocks.ts';

const original = getCapabilities();
initTheme('dark', false);
const theme = getMarkdownTheme();
const math = String.raw`\int_{-\infty}^\infty e^{-x^2}\,dx=\sqrt{\pi}`;
const block = '$$\n' + math + '\n$$';
const matrix = String.raw`\[A=\begin{pmatrix}a&b\\c&d\end{pmatrix}\]`;
const sum = String.raw`$$\sum_{n=1}^{\infty}\frac{1}{n^2}=\frac{\pi^2}{6}\qquad\lim_{n\to\infty}\left(1+\frac1n\right)^n=e$$`;
const aligned = String.raw`$$\begin{aligned}\nabla\cdot\mathbf E&=\frac{\rho}{\varepsilon_0}\\\nabla\cdot\mathbf B&=0\end{aligned}$$`;
const md = (text: string) => new Markdown(text, 0, 0, theme);
const images = (lines: string[]) => lines.filter(line => line.includes('\x1b_G'));
const current = () => ({ colors: { text: rgbColor(230, 230, 230), toolPendingBg: rgbColor(40, 40, 40) }, fg: (_name: string, text: string) => text });
let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  uninstallCodeBlocks(Markdown);
  setCapabilities(original);
});

test('typesets completed display math, preserves text, and reuses PNGs across widths', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  installCodeBlocks(Markdown, () => ({}));
  const doc = md(['Before $x^2$', block, sum, matrix, aligned, 'After'].join('\n\n'));
  let count = 0;
  const done = Promise.withResolvers<void>();
  dispose = installLatex({ theme: current, redraw: () => { if (++count === 4) done.resolve(); } });
  expect(images(doc.render(80))).toHaveLength(0);
  await done.promise;
  const lines = doc.render(80);
  expect(lines[0]).toContain('Before');
  expect(lines.at(-1)).toContain('After');
  expect(images(lines)).toHaveLength(4);
  expect(images(lines)[0]).toContain('iVBORw0KGgo');
  expect(images(doc.render(6))).toHaveLength(0);
  uninstallCodeBlocks(Markdown);
  expect(images(doc.render(60))).toHaveLength(4);
  expect(images(md(block).render(80))).toHaveLength(1);
  expect(count).toBe(4);
  dispose();
  expect(images(md(block).render(80))).toHaveLength(0);
}, 10000);

test('the image renderer leaves inline math, unfinished blocks, opt-outs and text-only terminals to Pi', () => {
  const samples = ['Inline $a^2$', '$$\\frac{1}', '```tex\n'+block+'\n```'];
  const before = samples.map(s => md(s).render(80));
  const fallback = md(block).render(80);
  setCapabilities({ ...original, images: 'kitty' });
  let lookups = 0;
  dispose = installLatex({ theme: () => { lookups++; return current(); }, redraw() {} });
  expect(samples.map(s => md(s).render(80))).toEqual(before);
  new Markdown(block, 0, 0, theme, undefined, { renderLatex: false }).render(80);
  setCapabilities({ ...original, images: null });
  expect(md(block).render(80)).toEqual(fallback);
  expect(lookups).toBe(0);
});

test('an invalid formula stays as text and the next equation renders on iTerm2', async () => {
  const bad = '$$\\notACommand{1}$$';
  const fallback = md(bad).render(80);
  setCapabilities({ ...original, images: 'iterm2' });
  const done = Promise.withResolvers<void>();
  dispose = installLatex({ theme: current, redraw: () => done.resolve() });
  const invalid = md(bad);
  const valid = md(block);
  invalid.render(80);
  valid.render(80);
  await done.promise;
  expect(invalid.render(80)).toEqual(fallback);
  expect(valid.render(80).some(row => row.includes('1337;File='))).toBe(true);
}, 10000);

test('larger presets allocate more columns and the background pads the image', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  async function render(size: 75 | 150, background: boolean) {
    const done = Promise.withResolvers<void>();
    dispose = installLatex({ settings: { size, background }, theme: current, redraw: () => done.resolve() });
    const doc = md(block);
    doc.render(120);
    await done.promise;
    const [line] = images(doc.render(120));
    dispose();
    if (!line) throw new Error('Missing equation');
    const png = Buffer.from(line.slice(line.indexOf(';') + 1).split('\x1b')[0] ?? '', 'base64');
    return { columns: Number(line.match(/,c=(\d+)/)?.[1]), pixels: png.readUInt32BE(16) };
  }
  const small = await render(75, false);
  const large = await render(150, false);
  expect(large.columns).toBeGreaterThan(small.columns);
  expect(large.pixels).toBe(small.pixels);
  expect((await render(150, true)).pixels).toBeGreaterThan(large.pixels);
}, 15000);

test('inline equations wrap as styled text and restore native rendering after shutdown', () => {
  setCapabilities({ ...original, images: null });
  const source = String.raw`Try $x^2$ and \(\alpha + \beta\) here.`;
  const native = md(source).render(80);
  const untouched = ['`$x^2$`', 'Price $5 and $10', '$x^{', '$\\unknown{x}$', 'plain text'];
  const before = untouched.map(text => md(text).render(80));
  dispose = installInlineMath(Markdown.prototype);
  const lines = md(source).render(80);
  expect(lines.join('')).toContain(theme.italic('x²'));
  expect(lines.join('')).toContain(theme.italic('α + β'));
  expect(md(source).render(12).length).toBeGreaterThan(1);
  expect(md('**Try $x^2$**').render(80).join('')).toContain(theme.italic('x²'));
  expect(untouched.map(text => md(text).render(80))).toEqual(before);
  expect(new Markdown(source, 0, 0, theme, undefined, { renderLatex: false }).render(80).join('')).toContain('$x^2$');
  dispose?.();
  expect(md(source).render(80)).toEqual(native);
});
