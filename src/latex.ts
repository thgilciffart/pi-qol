import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { getAgentDir, SettingsManager, type ExtensionAPI, type Theme } from '@earendil-works/pi-coding-agent';
import { colorToHex, getCapabilities, getCellDimensions, getPngDimensions, Image, type ImageDimensions, Markdown, visibleWidth } from '@earendil-works/pi-tui';
import { copyButton, copyUrlFor, isFullscreenActive } from './code-blocks.ts';
import { defaults, editLatex, loadLatexSettings, type LatexSettings } from './latex-settings.ts';
import { errorMessage } from './shared.ts';
import { installInlineMath, setBlockRenderer } from './markdown.ts';

type Formula = { png: string; dimensions: ImageDimensions };
type MathTheme = { colors: Pick<Theme['colors'], 'text' | 'toolPendingBg'>; fg: Theme['fg'] };
type Job = { source: string; color: string; background?: string; owners: Set<Pick<Markdown, 'invalidate'>> };

export function installLatex({ theme, redraw, settings = defaults, onError }: {
  theme: () => MathTheme;
  redraw: () => void;
  settings?: LatexSettings;
  onError?: (error: Error) => void;
}) {
  const cache = new Map<string, Formula | null>();
  const pending = new Map<string, Job>();
  const placements = new WeakMap<object, { key: string; formula: Formula; columns: number; image: Image }>();
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function run() {
    const next = pending.entries().next().value;
    if (!next || timer) return;
    const [key, job] = next;
    const finish = (png: unknown) => {
      const dimensions = typeof png === 'string' ? getPngDimensions(png) : null;
      const result = typeof png === 'string' && dimensions ? { png, dimensions } : null;
      clearTimeout(timer);
      timer = undefined;
      pending.delete(key);
      const oldest = cache.keys().next();
      if (cache.size >= 128 && !oldest.done) cache.delete(oldest.value);
      cache.set(key, result);
      if (result) {
        for (const owner of job.owners) owner.invalidate();
        redraw();
      }
      run();
    };
    if (!worker) {
      worker = new Worker(new URL('./latex-worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 128 } });
      worker.unref();
      const active = worker;
      worker.once('error', (error: Error) => {
        if (worker !== active) return;
        worker = undefined;
        clearTimeout(timer);
        timer = undefined;
        pending.clear();
        setBlockRenderer(Markdown, 'latexBlock');
        onError?.(error);
      });
    }
    worker.once('message', finish);
    timer = setTimeout(() => {
      worker?.removeAllListeners('message');
      void worker?.terminate();
      worker = undefined;
      finish(null);
    }, 5000);
    timer.unref();
    worker.postMessage({ source: job.source, color: job.color, background: job.background });
  }

  setBlockRenderer(Markdown, 'latexBlock', function (token, width, _next, style) {
    if (token.type !== 'latexBlock' || style || token.pending || !token.text || token.text.length > 4096 ||
        this.options?.renderLatex === false || !getCapabilities().images || width < 6) return;
    const current = theme();
    const color = colorToHex(current.colors.text);
    const background = settings.background ? colorToHex(current.colors.toolPendingBg) : undefined;
    const key = `${color}:${background}:${token.text}`;
    let placement = placements.get(token);
    const formula = placement?.key === key ? placement.formula : cache.get(key);
    if (formula === undefined) {
      let job = pending.get(key);
      if (!job) {
        if (pending.size >= 128) return;
        job = { source: token.text, color, background, owners: new Set() };
        pending.set(key, job);
      }
      job.owners.add(this);
      run();
      return;
    }
    if (!formula) return;
    const { widthPx, heightPx } = getCellDimensions();
    const pixelsPerRow = 36 * 100 / settings.size;
    const columns = Math.ceil(formula.dimensions.widthPx * heightPx / (pixelsPerRow * widthPx));
    if (columns > (width - 2) * 1.5) return;
    if (!placement || placement.formula !== formula || placement.columns !== columns) {
      const image = new Image(formula.png, 'image/png', { fallbackColor: text => text },
        { maxWidthCells: columns, maxHeightCells: Math.ceil(formula.dimensions.heightPx / pixelsPerRow) + 1 }, formula.dimensions);
      placement = { key, formula, columns, image };
      placements.set(token, placement);
    }
    const lines = [...placement.image.render(width)];
    if (isFullscreenActive()) {
      const button = copyButton(copyUrlFor(token.text), (_, text) => current.fg('muted', text));
      const gap = Math.min(columns, width - 2) - visibleWidth(button);
      if (width >= visibleWidth(button)) lines.unshift(' '.repeat(Math.max(0, gap)) + button);
    }
    return lines;
  });

  return () => {
    setBlockRenderer(Markdown, 'latexBlock');
    clearTimeout(timer);
    pending.clear();
    cache.clear();
    worker?.removeAllListeners('message');
    void worker?.terminate();
    worker = undefined;
  };
}

export default function latex(pi: ExtensionAPI): void {
  const path = join(getAgentDir(), 'pi-qol', 'latex.json');
  pi.registerCommand('latex', {
    description: 'Set display equation size and background',
    handler: (_args, ctx) => editLatex({ path, ctx }),
  });
  let dispose: (() => void) | undefined;
  let restoreInline: (() => void) | undefined;
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    restoreInline ??= installInlineMath(Markdown.prototype);
    if (!getCapabilities().images) return;
    const settings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
    if (!settings.getShowImages()) return;
    let display = defaults;
    try { display = loadLatexSettings(path); }
    catch (error) { ctx.ui.notify(`LaTeX uses defaults. ${errorMessage(error)} Open /latex to reset.`, 'warning'); }
    ctx.ui.setWidget('pi-qol-latex', tui => {
      dispose ??= installLatex({
        settings: display, theme: () => ctx.ui.theme, redraw: () => tui.requestRender(),
        onError: error => ctx.ui.notify(`LaTeX switched to text. ${errorMessage(error)}`, 'warning'),
      });
      queueMicrotask(() => ctx.ui.setWidget('pi-qol-latex', undefined));
      return { render: () => [], invalidate() {} };
    });
  });
  pi.on('session_shutdown', () => {
    restoreInline?.();
    restoreInline = undefined;
    dispose?.();
    dispose = undefined;
  });
}
