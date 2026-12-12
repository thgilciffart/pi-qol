import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { HStack, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi,
  type Component, type Focusable, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from '@earendil-works/pi-tui';
import { errorMessage } from './shared.ts';
import { cleanText, layoutRoot } from './thread-transcript.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HIGHLIGHT_BYTES = 512 * 1024;
const BACK = '← back';
export const LINK_GUIDELINE = 'When you mention a file the user may want to open, write it as a markdown link to its path, '
  + 'for example [README.md](README.md) or [src/app.ts:42](src/app.ts:42).';

export interface PreviewTarget { path: string; line?: number }

/** Read a link target as a local file path. Web links and other schemes return undefined. */
export function parseFileLink(href: string, cwd: string): PreviewTarget | undefined {
  let value = href.trim();
  let hash = '';
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      hash = url.hash;
      url.hash = '';
      value = fileURLToPath(url);
    } catch { return undefined; }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(mailto|tel|data|javascript|about|vscode):/i.test(value)) {
    return undefined;
  } else {
    const at = value.indexOf('#');
    if (at >= 0) { hash = value.slice(at); value = value.slice(0, at); }
  }
  let line: number | undefined;
  const anchor = /^#L(\d+)/i.exec(hash);
  if (anchor) line = Number(anchor[1]);
  const suffix = /:(\d+)(?::\d+)?$/.exec(value);
  if (suffix) { line ??= Number(suffix[1]); value = value.slice(0, suffix.index); }
  if (!value) return undefined;
  if (value === '~' || value.startsWith('~/')) value = join(homedir(), value.slice(2));
  return { path: resolve(cwd, value), ...(line ? { line } : {}) };
}

export interface PreviewFile {
  path: string;
  /** Path shown under the title: relative to the working directory when inside it. */
  label: string;
  /** Display lines, or undefined with a note when the file cannot be shown. */
  lines?: string[];
  note?: string;
  line?: number;
}

export async function loadPreview(target: PreviewTarget, cwd: string): Promise<PreviewFile | undefined> {
  let info;
  try { info = await stat(target.path); } catch { return undefined; }
  if (!info.isFile()) return undefined;
  const inside = relative(cwd, target.path);
  const label = inside && !inside.startsWith('..') ? inside : target.path;
  const base = { path: target.path, label, ...(target.line ? { line: target.line } : {}) };
  if (info.size > MAX_BYTES) return { ...base, note: `Too large to preview (${(info.size / 1024 / 1024).toFixed(1)} MB).` };
  const buffer = await readFile(target.path);
  if (buffer.subarray(0, 8000).includes(0)) return { ...base, note: 'Binary file.' };
  const text = cleanText(buffer.toString('utf8')).replace(/\n$/, '');
  const language = agent.getLanguageFromPath?.(target.path);
  let lines: string[] | undefined;
  if (language && info.size <= MAX_HIGHLIGHT_BYTES && agent.highlightCode) {
    try { lines = agent.highlightCode(text, language); } catch { lines = undefined; }
  }
  return { ...base, lines: lines ?? text.split('\n') };
}

type Row = { gutter: string; text: string };

/** The right-hand pane: one file with line numbers. */
export class PreviewPane implements Component, Focusable {
  private hasFocus = false;
  private offset = 0;
  private viewport = 1;
  private layout?: { width: number; rows: Row[]; starts: number[] };
  private pendingLine?: number;

  constructor(private file: PreviewFile, private options: {
    theme: Theme;
    rows: () => number;
    requestRender: () => void;
    close: () => void;
    blur: () => void;
    copy: (text: string) => void;
  }) { this.pendingLine = file.line; }

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) { this.hasFocus = value; }
  get capturesViewportInput(): boolean { return this.hasFocus; }
  get path(): string { return this.file.path; }

  show(file: PreviewFile): void {
    this.file = file;
    this.layout = undefined;
    this.offset = 0;
    this.pendingLine = file.line;
  }

  private scroll(lines: number): void {
    const max = Math.max(0, (this.layout?.rows.length ?? 0) - this.viewport);
    this.offset = Math.max(0, Math.min(max, this.offset + lines));
  }

  handleInput(data: string): void {
    const page = Math.max(1, this.viewport - 1);
    if (matchesKey(data, 'escape') || data === 'q') { this.options.close(); return; }
    if (matchesKey(data, 'tab')) { this.options.blur(); return; }
    if (data === 'c') this.options.copy(this.file.path);
    else if (matchesKey(data, 'up') || data === 'k') this.scroll(-1);
    else if (matchesKey(data, 'down') || data === 'j') this.scroll(1);
    else if (matchesKey(data, 'pageUp')) this.scroll(-page);
    else if (matchesKey(data, 'pageDown') || matchesKey(data, 'space')) this.scroll(page);
    else if (matchesKey(data, 'home')) this.offset = 0;
    else if (matchesKey(data, 'end')) this.scroll(Number.MAX_SAFE_INTEGER);
    else return;
    this.options.requestRender();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'wheel' && event.wheelDelta) { this.scroll(event.wheelDelta); return { handled: true }; }
    if (event.type === 'press') return { focus: true, capture: true };
    if (event.type === 'click' && event.y === 0 && event.x >= 2 && event.x < 2 + visibleWidth(BACK)) {
      this.options.close();
      return { handled: true };
    }
    return event.type === 'release' || event.type === 'drag' || event.type === 'click' ? { handled: true } : undefined;
  }

  private rows(width: number): Row[] {
    if (this.layout?.width === width) return this.layout.rows;
    const lines = this.file.lines ?? [];
    const digits = String(Math.max(1, lines.length)).length;
    const textWidth = Math.max(1, width - digits - 2);
    const rows: Row[] = [];
    const starts: number[] = [];
    lines.forEach((line, index) => {
      starts.push(rows.length);
      const parts = line ? wrapTextWithAnsi(line, textWidth) : [''];
      parts.forEach((part, at) => rows.push({ gutter: at ? ' '.repeat(digits) : String(index + 1).padStart(digits), text: part }));
    });
    this.layout = { width, rows, starts };
    if (this.pendingLine) {
      this.offset = Math.max(0, (starts[this.pendingLine - 1] ?? 0) - 2);
      this.pendingLine = undefined;
    }
    return rows;
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const height = Math.max(1, this.options.rows());
    const inner = Math.max(1, width - 2);
    const border = theme.fg('borderMuted', '│');
    const line = (text: string) => `${border} ${truncateToWidth(text, inner)}`;
    const head = [
      line(theme.fg('accent', BACK) + '  ' + theme.bold(basename(this.file.path))),
      line(theme.fg('muted', this.file.label)),
      line(''),
    ];
    const hints = this.hasFocus ? 'Esc close · c copy path · Tab chat' : 'Click to focus · wheel scroll';
    const foot = [line(theme.fg('dim', hints))];
    this.viewport = Math.max(1, height - head.length - foot.length);
    let body: string[];
    if (this.file.lines) {
      const rows = this.rows(inner);
      this.offset = Math.min(this.offset, Math.max(0, rows.length - this.viewport));
      body = rows.slice(this.offset, this.offset + this.viewport)
        .map(row => line(`${theme.fg('dim', row.gutter)}  ${row.text}`));
    } else {
      body = [line(theme.fg('muted', this.file.note ?? ''))];
    }
    while (body.length < this.viewport) body.push(line(''));
    return [...head, ...body, ...foot].slice(0, height);
  }

  invalidate(): void { this.layout = undefined; }
}

type Viewport = TUI & {
  setLayoutRoot(component: Component | undefined): void;
  getFocusedComponent?(): Component | null;
  openUrl?: (url: string) => void;
};

/** Owns the split layout and the link hook for one TUI. */
class Previewer {
  private split?: { root: Component; base: Component; pane: PreviewPane; returnFocus: Component | null };
  private originalOpenUrl?: (url: string) => void;

  constructor(private tui: Viewport, private theme: Theme, private cwd: () => string) {}

  /** Route clicks on file links in the chat to the pane. Other links keep Pi's behavior. */
  hookLinks(): void {
    if (this.originalOpenUrl || typeof this.tui.openUrl !== 'function') return;
    const original = this.tui.openUrl;
    this.originalOpenUrl = original;
    this.tui.openUrl = (url: string) => {
      const target = parseFileLink(url, this.cwd());
      if (!target) { original(url); return; }
      void this.open(target).then(opened => { if (!opened) original(url); }).catch(() => original(url));
    };
  }

  async open(target: PreviewTarget): Promise<boolean> {
    const file = await loadPreview(target, this.cwd());
    if (!file) return false;
    if (this.split && layoutRoot(this.tui) === this.split.root) {
      this.split.pane.show(file);
    } else {
      const base = layoutRoot(this.tui);
      if (!base) return false;
      const pane = new PreviewPane(file, {
        theme: this.theme,
        rows: () => this.tui.terminal.rows,
        requestRender: () => this.tui.requestRender(),
        close: () => this.close(),
        blur: () => this.blur(),
        copy: text => { void Promise.resolve(agent.copyToClipboard?.(text)).catch(() => {}); },
      });
      const root = new HStack([
        { component: base, basis: 0, grow: 11, shrink: 1, minSize: 20 },
        { component: pane, basis: 0, grow: 9, shrink: 1, minSize: 30 },
      ]);
      this.split = { root, base, pane, returnFocus: this.tui.getFocusedComponent?.() ?? null };
      this.tui.setLayoutRoot(root);
    }
    this.tui.setFocus(this.split.pane);
    this.tui.requestRender();
    return true;
  }

  get isOpen(): boolean { return !!this.split; }

  private blur(): void {
    if (this.split?.returnFocus) this.tui.setFocus(this.split.returnFocus);
    this.tui.requestRender();
  }

  close(): void {
    const split = this.split;
    if (!split) return;
    this.split = undefined;
    // Pi may have swapped the layout meanwhile; only undo our own.
    if (layoutRoot(this.tui) === split.root) this.tui.setLayoutRoot(split.base);
    if (split.pane.focused && split.returnFocus) this.tui.setFocus(split.returnFocus);
    this.tui.requestRender();
  }

  dispose(): void {
    this.close();
    if (this.originalOpenUrl) this.tui.openUrl = this.originalOpenUrl;
    this.originalOpenUrl = undefined;
  }
}

export default function preview(pi: ExtensionAPI): void {
  let previewer: Previewer | undefined;
  let cwd = process.cwd();

  // Extensions get the TUI only through UI factories. An empty widget hands it over, then goes away.
  const attach = (ctx: ExtensionContext) => {
    cwd = ctx.cwd;
    if (previewer || !ctx.hasUI || ctx.mode !== 'tui') return;
    ctx.ui.setWidget('pi-qol-preview', (tui, theme) => {
      if (!previewer && layoutRoot(tui)) {
        previewer = new Previewer(tui as Viewport, theme, () => cwd);
        previewer.hookLinks();
      }
      queueMicrotask(() => ctx.ui.setWidget('pi-qol-preview', undefined));
      return { render: () => [], invalidate() {} };
    });
  };

  pi.on('session_start', (_event, ctx) => { attach(ctx); });
  pi.on('session_shutdown', () => { previewer?.dispose(); previewer = undefined; });
  pi.on('before_agent_start', (event) => {
    const guidelines = (event as { systemPromptOptions?: { promptGuidelines?: string[] } }).systemPromptOptions?.promptGuidelines;
    if (Array.isArray(guidelines) && !guidelines.includes(LINK_GUIDELINE)) guidelines.push(LINK_GUIDELINE);
  });

  pi.registerCommand('preview', {
    description: 'Show a file beside the chat',
    handler: async (args, ctx) => {
      attach(ctx);
      const text = args.trim();
      if (!text) {
        if (previewer?.isOpen) previewer.close();
        else ctx.ui.notify('Usage: /preview <path>', 'info');
        return;
      }
      if (!previewer) { ctx.ui.notify('Preview needs fullscreen mode.', 'error'); return; }
      const target = parseFileLink(text, ctx.cwd);
      try {
        if (!target || !await previewer.open(target)) ctx.ui.notify(`Not a file: ${text}`, 'error');
      } catch (error) {
        ctx.ui.notify(`Could not preview: ${errorMessage(error)}`, 'error');
      }
    },
  });
}
