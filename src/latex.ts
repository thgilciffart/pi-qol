import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { getAgentDir, SettingsManager, type ExtensionAPI, type Theme } from '@earendil-works/pi-coding-agent';
import { allocateImageId, colorToHex, getCapabilities, getCellDimensions, getPngDimensions, Image, Markdown, renderImage, visibleWidth, type ImageDimensions } from '@earendil-works/pi-tui';
import { copyButton, copyUrlFor, isFullscreenActive } from './code-blocks.ts';
import { defaults, editLatex, loadLatexSettings, type LatexSettings } from './latex-settings.ts';
import { errorMessage } from './shared.ts';
import { installInlineMath, setBlockRenderer, setInlineMathResolver } from './markdown.ts';

type Formula = { png: string; dimensions: ImageDimensions };
type InlineFormula = Formula & { columns: number; rows: number; above: number };
type MathTheme = { colors: Pick<Theme['colors'], 'text' | 'toolPendingBg'>; fg: Theme['fg'] };
type Owner = Pick<Markdown, 'invalidate'>;
type DisplayJob = { kind: 'display'; source: string; color: string; background?: string; owners: Set<Owner> };
type InlineJob = {
  kind: 'inline';
  source: string;
  color: string;
  rows: LatexSettings['inlineHeight'];
  cellWidthPx: number;
  cellHeightPx: number;
  owners: Set<Owner>;
};
type Job = DisplayJob | InlineJob;
type RenderPrototype = { render: (this: Markdown, width: number) => string[] };

function isRenderPrototype(value: unknown): value is RenderPrototype {
  return typeof value === 'object' && value !== null && 'render' in value && typeof value.render === 'function';
}

function parseDisplayResult(reply: unknown): Formula | null {
  if (typeof reply !== 'object' || reply === null) return null;
  if (!('png' in reply) || typeof reply.png !== 'string') return null;
  if (!getPngDimensions(reply.png)) return null;
  const widthPx = 'widthPx' in reply && typeof reply.widthPx === 'number' ? reply.widthPx : NaN;
  const heightPx = 'heightPx' in reply && typeof reply.heightPx === 'number' ? reply.heightPx : NaN;
  if (!(widthPx > 0 && heightPx > 0)) return null;
  return { png: reply.png, dimensions: { widthPx, heightPx } };
}

function parseInlineResult(reply: unknown): InlineFormula | null {
  if (typeof reply !== 'object' || reply === null) return null;
  if (!('png' in reply) || typeof reply.png !== 'string') return null;
  const dimensions = getPngDimensions(reply.png);
  if (!dimensions) return null;
  const columns = 'columns' in reply && typeof reply.columns === 'number' ? reply.columns : NaN;
  const rows = 'rows' in reply && typeof reply.rows === 'number' ? reply.rows : NaN;
  const above = 'above' in reply && typeof reply.above === 'number' ? reply.above : NaN;
  if (!Number.isInteger(columns) || columns < 1 || !Number.isInteger(rows) || rows < 1 ||
      !Number.isInteger(above) || above < 0 || above >= rows) return null;
  return { png: reply.png, dimensions, columns, rows, above };
}

function store(cache: Map<string, unknown>, key: string, value: unknown, limit: number) {
  if (!cache.has(key) && cache.size >= limit) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

function paddingX(owner: object): number {
  const value = Reflect.get(owner, 'paddingX');
  return typeof value === 'number' ? value : 0;
}

function blankLine(owner: object, width: number): string {
  const style = Reflect.get(owner, 'defaultTextStyle');
  if (typeof style === 'object' && style !== null) {
    const bg = Reflect.get(style, 'bgColor');
    if (typeof bg === 'function') {
      const styled: unknown = bg(' '.repeat(width));
      if (typeof styled === 'string') return styled;
    }
  }
  return ' '.repeat(width);
}

export function installLatex({ theme, redraw, settings = defaults, onError }: {
  theme: () => MathTheme;
  redraw: () => void;
  settings?: Omit<LatexSettings, 'images'>;
  onError?: (error: Error) => void;
}) {
  const displayCache = new Map<string, Formula | null>();
  const inlineCache = new Map<string, InlineFormula | null>();
  const pending = new Map<string, Job>();
  const placements = new WeakMap<object, { key: string; formula: Formula; columns: number; image: Image }>();
  const placeholderByKey = new Map<string, string>();
  const infoByChar = new Map<string, { key: string; source: string; formula: InlineFormula }>();
  const transformedLines = new WeakMap<object, { width: number; lines: string[] }>();
  let nextPlaceholder = 0;
  let activeContentWidth = Infinity;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disabled = false;

  function run() {
    if (disabled) return;
    const next = pending.entries().next().value;
    if (!next || timer) return;
    const [key, job] = next;
    const finish = (reply: unknown) => {
      clearTimeout(timer);
      timer = undefined;
      pending.delete(key);
      if (job.kind === 'display') {
        const result = parseDisplayResult(reply);
        store(displayCache, key, result, 128);
        if (result) {
          for (const owner of job.owners) owner.invalidate();
          redraw();
        }
      } else {
        const result = parseInlineResult(reply);
        store(inlineCache, key, result, 128);
        if (result) {
          for (const owner of job.owners) owner.invalidate();
          redraw();
        }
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
        disabled = true;
        setBlockRenderer(Markdown, 'latexBlock');
        setInlineMathResolver(undefined);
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
    worker.postMessage(job.kind === 'display'
      ? { kind: 'display', source: job.source, color: job.color, background: job.background }
      : { kind: 'inline', source: job.source, color: job.color, rows: job.rows, cellWidthPx: job.cellWidthPx, cellHeightPx: job.cellHeightPx });
  }

  setBlockRenderer(Markdown, 'latexBlock', function (token, width, _next, style) {
    if (token.type !== 'latexBlock' || style || token.pending || !token.text || token.text.length > 4096 ||
        this.options?.renderLatex === false || !getCapabilities().images || width < 6) return;
    const current = theme();
    const color = colorToHex(current.colors.text);
    const background = settings.background ? colorToHex(current.colors.toolPendingBg) : undefined;
    const key = `d:${color}:${background ?? ''}:${token.text}`;
    let placement = placements.get(token);
    const formula = placement?.key === key ? placement.formula : displayCache.get(key);
    if (formula === undefined) {
      let job = pending.get(key);
      if (!job) {
        if (pending.size >= 256) return;
        job = { kind: 'display', source: token.text, color, background, owners: new Set() };
        pending.set(key, job);
      }
      if (job.kind === 'display') job.owners.add(this);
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
    const pad = ' '.repeat(paddingX(this));
    const lines = placement.image.render(width).map(line =>
      line.includes('\x1b_G') || line.includes('\x1b]1337;File=') ? pad + line : line);
    if (isFullscreenActive()) {
      const button = copyButton(copyUrlFor(token.text), (_, text) => current.fg('muted', text));
      if (width >= visibleWidth(button)) lines.unshift(button);
    }
    return lines;
  });

  function resolveInline(source: string, owner: Owner): string | undefined {
    if (disabled || settings.inline === 'unicode' || getCapabilities().images !== 'kitty') return undefined;
    if (!source || source.length > 4096) return undefined;
    const current = theme();
    const color = colorToHex(current.colors.text);
    const { widthPx: cellWidthPx, heightPx: cellHeightPx } = getCellDimensions();
    const rows = settings.inline === 'compact' ? 1 : settings.inlineHeight;
    const key = `i:${color}:${cellWidthPx}:${cellHeightPx}:${rows}:${source}`;
    const formula = inlineCache.get(key);
    if (formula === undefined) {
      let job = pending.get(key);
      if (!job) {
        if (pending.size >= 256) return undefined;
        job = {
          kind: 'inline', source, color, rows, cellWidthPx, cellHeightPx, owners: new Set(),
        };
        pending.set(key, job);
      }
      if (job.kind === 'inline') job.owners.add(owner);
      run();
      return undefined;
    }
    if (!formula || formula.columns > activeContentWidth) return undefined;
    let char = placeholderByKey.get(key);
    if (!char) {
      if (nextPlaceholder >= 6400) return undefined;
      char = String.fromCodePoint(0xE000 + nextPlaceholder++);
      placeholderByKey.set(key, char);
    }
    infoByChar.set(char, { key, source, formula });
    return char.repeat(formula.columns);
  }

  function inlineSequence(formula: InlineFormula): string {
    const rendered = renderImage(formula.png, formula.dimensions, {
      maxWidthCells: formula.columns,
      maxHeightCells: formula.rows,
      imageId: allocateImageId(),
      moveCursor: false,
    });
    if (!rendered || rendered.columns !== formula.columns || rendered.rows !== formula.rows) return '';
    return rendered.sequence;
  }

  function spacerLine(owner: object, width: number, placementsOnRow: { col: number; sequence: string }[]): string {
    let line = '';
    let col = 0;
    for (const placement of placementsOnRow.sort((a, b) => a.col - b.col)) {
      const target = Math.max(col, Math.min(width, placement.col));
      line += ' '.repeat(target - col);
      line += placement.sequence;
      col = target;
    }
    line += ' '.repeat(Math.max(0, width - col));
    const style = Reflect.get(owner, 'defaultTextStyle');
    if (typeof style === 'object' && style !== null) {
      const bg = Reflect.get(style, 'bgColor');
      if (typeof bg === 'function') {
        const styled: unknown = bg(line);
        if (typeof styled === 'string') return styled;
      }
    }
    return line;
  }

  function transformLines(owner: Markdown, lines: string[], width: number): string[] {
    if (settings.inline === 'unicode' || getCapabilities().images !== 'kitty') return lines;
    if (!infoByChar.size) return lines;
    const result: string[] = [];
    for (const line of lines) {
      type Run = { start: number; end: number; char: string; formula: InlineFormula; source: string };
      const runs: Run[] = [];
      for (let index = 0; index < line.length; index++) {
        const char = line[index]!;
        const info = infoByChar.get(char);
        if (!info) continue;
        let end = index + 1;
        while (end < line.length && line[end] === char) end++;
        runs.push({ start: index, end, char, formula: info.formula, source: info.source });
        index = end - 1;
      }
      if (!runs.length) {
        result.push(line);
        continue;
      }
      let maxAbove = 0;
      let maxAfter = 0;
      for (const run of runs) {
        maxAbove = Math.max(maxAbove, run.formula.above);
        maxAfter = Math.max(maxAfter, run.formula.rows - run.formula.above - 1);
      }
      const textRow = maxAbove;
      const block: string[] = [];
      const byRow = new Map<number, { col: number; sequence: string }[]>();
      let built = '';
      let cursor = 0;
      let col = 0;
      for (const run of runs) {
        const before = line.slice(cursor, run.start);
        built += before;
        col += visibleWidth(before);
        const sequence = inlineSequence(run.formula);
        const row = maxAbove - run.formula.above;
        if (sequence) {
          const list = byRow.get(row) ?? [];
          list.push({ col, sequence });
          byRow.set(row, list);
          if (row === textRow) built += sequence;
        }
        built += ' '.repeat(run.formula.columns);
        col += run.formula.columns;
        cursor = run.end;
      }
      built += line.slice(cursor);
      for (let row = 0; row <= maxAbove + maxAfter; row++) {
        if (row === textRow) block.push(built);
        else {
          const rowPlacements = byRow.get(row);
          block.push(rowPlacements?.length ? spacerLine(owner, width, rowPlacements) : blankLine(owner, width));
        }
      }
      result.push(...block);
    }
    return result;
  }

  const proto: unknown = Markdown.prototype;
  let restoreRender: (() => void) | undefined;
  if (isRenderPrototype(proto)) {
    const original = proto.render;
    proto.render = function (width: number) {
      activeContentWidth = Math.max(1, width - paddingX(this) * 2);
      let lines: string[];
      try {
        lines = original.call(this, width);
      } finally {
        activeContentWidth = Infinity;
      }
      const cached = transformedLines.get(lines);
      if (cached?.width === width) return cached.lines;
      const transformed = transformLines(this, lines, width);
      transformedLines.set(lines, { width, lines: transformed });
      return transformed;
    };
    restoreRender = () => { proto.render = original; };
  }
  setInlineMathResolver(resolveInline);

  return () => {
    restoreRender?.();
    setInlineMathResolver(undefined);
    setBlockRenderer(Markdown, 'latexBlock');
    clearTimeout(timer);
    pending.clear();
    displayCache.clear();
    inlineCache.clear();
    placeholderByKey.clear();
    infoByChar.clear();
    worker?.removeAllListeners('message');
    void worker?.terminate();
    worker = undefined;
  };
}

export default function latex(pi: ExtensionAPI): void {
  const path = join(getAgentDir(), 'pi-qol', 'latex.json');
  pi.registerCommand('latex', {
    description: 'Set LaTeX display and inline settings',
    handler: (_args, ctx) => editLatex({ path, ctx }),
  });
  let dispose: (() => void) | undefined;
  let restoreInline: (() => void) | undefined;
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    restoreInline ??= installInlineMath(Markdown.prototype);
    if (!getCapabilities().images) return;
    let display = defaults;
    try { display = loadLatexSettings(path); }
    catch (error) { ctx.ui.notify(`LaTeX uses defaults. ${errorMessage(error)} Open /latex to reset.`, 'warning'); }
    if (!display.images) return;
    const settings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
    if (!settings.getShowImages()) return;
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
