import { basename } from 'node:path';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { decodeKittyPrintable, Markdown, matchesKey, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { richMarkdownEnabled } from '../rich-markdown.ts';
import type { FileContent } from './files.ts';
import { ScrollBody, type BodyRow } from './scroll-body.ts';
import { formatHints } from './style.ts';
import type { SidebarTab } from './tab.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

/** One file: numbered, highlighted source, or rendered Markdown. */
export class FileTab implements SidebarTab {
  readonly body = new ScrollBody();
  private rendered = false;
  private builtFor = -1;
  private pendingLine?: number;

  constructor(private file: FileContent, private options: {
    preferRendered: () => boolean | undefined;
    onRenderedChange: (rendered: boolean) => void;
  }) { this.show(file); }

  get key(): string { return `file:${this.file.path}`; }
  get path(): string { return this.file.path; }
  get isRendered(): boolean { return this.rendered; }
  title(): string { return basename(this.file.path); }

  /** Show new content for this path, such as after reopening a link to another line. */
  show(file: FileContent): void {
    this.file = file;
    this.builtFor = -1;
    this.pendingLine = file.line;
    this.rendered = file.renderable && !file.line && (this.options.preferRendered() ?? richMarkdownEnabled());
  }

  toggleRendered(): void {
    if (!this.file.renderable) return;
    this.rendered = !this.rendered;
    this.builtFor = -1;
    this.body.scrollTo(0);
    this.options.onRenderedChange(this.rendered);
  }

  private build(width: number): void {
    if (this.builtFor === width) return;
    this.builtFor = width;
    this.body.clearSelection();
    if (this.rendered && this.file.text !== undefined) {
      const theme = agent.getMarkdownTheme?.();
      const preview = theme && new Markdown(this.file.text, 0, 0, theme);
      if (preview) {
        const invalidate = preview.invalidate.bind(preview);
        preview.invalidate = () => {
          invalidate();
          this.builtFor = -1;
        };
      }
      const lines = preview ? preview.render(width) : this.file.text.split('\n');
      this.body.setRows(lines.map(text => ({ text })));
      return;
    }
    const lines = this.file.lines ?? [];
    const digits = String(Math.max(1, lines.length)).length;
    const textWidth = Math.max(1, width - digits - 2);
    const rows: BodyRow[] = [];
    const starts: number[] = [];
    lines.forEach((line, index) => {
      starts.push(rows.length);
      const parts = line ? wrapTextWithAnsi(line, textWidth) : [''];
      parts.forEach((text, at) => rows.push(at ? { text, gutter: '', joinPrev: true } : { text, gutter: String(index + 1) }));
    });
    this.body.setRows(rows);
    if (this.pendingLine) {
      this.body.scrollTo(Math.max(0, (starts[this.pendingLine - 1] ?? 0) - 2));
      this.pendingLine = undefined;
    }
  }

  render(width: number, height: number, theme: Theme): string[] {
    const label = theme.fg('muted', this.file.label) + (this.file.renderable ? theme.fg('dim', this.rendered ? '  · preview' : '  · source') : '');
    if (!this.file.lines) return [label, '', theme.fg('muted', this.file.note ?? ''), ...Array(Math.max(0, height - 3)).fill('')].slice(0, height);
    this.build(width);
    return [label, ...this.body.render(height - 1, theme)];
  }

  bodyTop(): number { return 1; }

  handleInput(data: string): boolean {
    const key = decodeKittyPrintable(data) ?? data;
    if (key === 'p' || key === 'v' || matchesKey(data, 'ctrl+p') || matchesKey(data, 'ctrl+shift+v')) { this.toggleRendered(); return true; }
    if (matchesKey(data, 'up') || key === 'k') this.body.scroll(-1);
    else if (matchesKey(data, 'down') || key === 'j') this.body.scroll(1);
    else if (matchesKey(data, 'pageUp')) this.body.page(-1);
    else if (matchesKey(data, 'pageDown') || matchesKey(data, 'space')) this.body.page(1);
    else if (matchesKey(data, 'home')) this.body.scrollTo(0);
    else if (matchesKey(data, 'end')) this.body.scrollTo(Number.MAX_SAFE_INTEGER);
    else return false;
    return true;
  }

  hints(theme: Theme): string {
    return formatHints(theme, [
      ...(this.file.renderable ? [['p', this.rendered ? 'source' : 'preview'] as [string, string]] : []),
      ['^a', 'copy all'],
      ['^w', 'close'],
      ['^/', 'switch'],
    ]);
  }

  copyAll(): string { return this.file.text ?? ''; }
}
