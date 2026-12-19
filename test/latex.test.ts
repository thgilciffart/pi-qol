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
  expect(images(doc.render(1))).toHaveLength(0);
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

test('formulas with a raw < in the source still render', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  const errors: Error[] = [];
  let count = 0;
  const done = Promise.withResolvers<void>();
  dispose = installLatex({
    settings: { size: 100, background: true, inline: 'typeset', inlineHeight: 'auto' },
    theme: current,
    redraw: () => { if (++count === 2) done.resolve(); },
    onError: error => errors.push(error),
  });
  const display = md('$$a < b$$');
  const restoreInline = installInlineMath(Markdown.prototype);
  const inline = md('$x < y$');
  display.render(80);
  inline.render(80);
  await done.promise;
  expect(errors).toEqual([]);
  expect(images(display.render(80))).toHaveLength(1);
  restoreInline();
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

test('typesets inline math with room for limits and fractions, then restores text', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  const restoreInline = installInlineMath(Markdown.prototype);
  let redraws = 0;
  const done = Promise.withResolvers<void>();
  const disposeLatex = installLatex({
    settings: { size: 100, background: false, inline: 'typeset', inlineHeight: 'auto' },
    theme: current,
    redraw: () => { if (++redraws === 3) done.resolve(); },
  });
  dispose = () => { disposeLatex(); restoreInline(); };
  const source = String.raw`Since $x^2$ and $\frac{\sin x}{x}$ near zero, consider $\int_0^{\pi/2}\ln x\,dx$ here.`;
  const doc = md(source);
  expect(images(doc.render(80))).toHaveLength(0);
  await done.promise;
  const lines = doc.render(80);
  expect(lines.join('').match(/\x1b_Ga=T/g)).toHaveLength(3);
  expect(lines.join('').replace(/\x1b_G[^\x1b]*\x1b\\/g, '')).toContain('Since');
  expect(lines.join('').replace(/\x1b_G[^\x1b]*\x1b\\/g, '')).toContain('here.');
  expect(lines.join('')).toContain('r=3');
  expect(lines.join('')).toContain('r=1');
  expect(lines.join('')).not.toMatch(/[\uE000-\uF8FF]/);
  expect(images(doc.render(1))).toHaveLength(0);
  expect(md(String.raw`Invalid $\notACommand{1}$`).render(80).join('')).toContain('notACommand');
}, 15000);

test('compact inline math constrains equations to one row', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  const restoreInline = installInlineMath(Markdown.prototype);
  const done = Promise.withResolvers<void>();
  const disposeLatex = installLatex({
    settings: { size: 100, background: false, inline: 'compact', inlineHeight: 'auto' },
    theme: current,
    redraw: () => done.resolve(),
  });
  dispose = () => { disposeLatex(); restoreInline(); };
  const doc = md(String.raw`Value $\frac{\sin x}{x}$ here.`);
  doc.render(80);
  await done.promise;
  const lines = doc.render(80);
  expect(images(lines)).toHaveLength(1);
  expect(lines.join('')).toContain('r=1');
  expect(lines).toHaveLength(1);
}, 10000);

test('inline height setting fixes the room for fractions and integrals', async () => {
  setCapabilities({ ...original, images: 'kitty' });
  async function rows(setting: 1 | 2 | 3) {
    const restoreInline = installInlineMath(Markdown.prototype);
    const done = Promise.withResolvers<void>();
    const disposeLatex = installLatex({
      settings: { size: 100, background: false, inline: 'typeset', inlineHeight: setting },
      theme: current,
      redraw: () => done.resolve(),
    });
    try {
      const doc = md(String.raw`Value $\frac{\sin x}{x}$ here.`);
      doc.render(80);
      await done.promise;
      const lines = doc.render(80);
      expect(images(lines)).toHaveLength(1);
      expect(lines.join('')).toContain(`r=${setting}`);
      return lines.length;
    } finally {
      disposeLatex();
      restoreInline();
    }
  }
  expect(await rows(1)).toBeLessThan(await rows(2));
  expect(await rows(2)).toBeLessThan(await rows(3));
}, 15000);
