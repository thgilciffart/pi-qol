import { execFile } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { Input, matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { labelFor } from './files.ts';
import type { SideChatInfo } from './side-chat.ts';
import { formatHints, paintBg } from './style.ts';
import type { SidebarTab } from './tab.ts';

const run = promisify(execFile);
const SEARCH_LIMIT = 50;

type Entry =
  | { kind: 'header'; text: string }
  | { kind: 'new' }
  | { kind: 'chat'; chat: SideChatInfo }
  | { kind: 'chatPreview'; chat: SideChatInfo }
  | { kind: 'file'; path: string };

const isSelectable = (entry: Entry | undefined): boolean =>
  !!entry && entry.kind !== 'header' && entry.kind !== 'chatPreview';

/** Files tracked by git in the project, or none outside a repository. */
export async function projectFiles(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd, maxBuffer: 32 * 1024 * 1024 });
    return stdout.split('\n').filter(Boolean).map(path => join(cwd, path));
  } catch { return []; }
}

/** Codex-style "Open in sidebar": start a side chat, reopen one, or open a mentioned/project file. */
export class LauncherTab implements SidebarTab {
  readonly key = 'launcher';
  private search = new Input();
  private selected = 0;
  private hovered = -1;
  private chats: SideChatInfo[] = [];
  private project?: string[];
  private top = 0;
  private headerRows = 2;
  private visible: Entry[] = [];

  constructor(private options: {
    cwd: string;
    mentioned: () => string[];
    sideChats: () => Promise<SideChatInfo[]>;
    newChat: () => void;
    openChat: (path: string) => void;
    openFile: (path: string) => void;
    requestRender: () => void;
  }) {
    this.refresh();
  }

  refresh(): void {
    void this.options.sideChats().then(chats => { this.chats = chats; this.options.requestRender(); }).catch(() => {});
  }

  title(): string { return 'Open'; }
  setFocused(focused: boolean): void { this.search.focused = focused; }

  private entries(): Entry[] {
    const query = this.search.getValue().trim().toLowerCase();
    const matches = (text: string) => !query || text.toLowerCase().includes(query);
    const entries: Entry[] = [{ kind: 'new' }];
    const chats = this.chats.filter(chat => matches(chat.title) || (chat.preview ? matches(chat.preview) : false));
    if (chats.length) {
      entries.push({ kind: 'header', text: '' }, { kind: 'header', text: `Side chats  ${chats.length}` }, { kind: 'header', text: '' });
      for (let i = 0; i < chats.length; i++) {
        const chat = chats[i]!;
        if (i > 0) entries.push({ kind: 'header', text: '' });
        entries.push({ kind: 'chat', chat });
        if (chat.preview) entries.push({ kind: 'chatPreview', chat });
      }
    }
    const mentioned = this.options.mentioned().filter(path => matches(labelFor(path, this.options.cwd)));
    if (mentioned.length) {
      entries.push({ kind: 'header', text: '' }, { kind: 'header', text: `Files  ${mentioned.length}` }, { kind: 'header', text: '' });
      entries.push(...mentioned.map(path => ({ kind: 'file' as const, path })));
    }
    if (query) {
      if (!this.project) {
        this.project = [];
        void projectFiles(this.options.cwd).then(files => { this.project = files; this.options.requestRender(); });
      }
      const seen = new Set(mentioned);
      const found = this.project.filter(path => !seen.has(path) && matches(labelFor(path, this.options.cwd))).slice(0, SEARCH_LIMIT);
      if (found.length) {
        entries.push({ kind: 'header', text: '' }, { kind: 'header', text: 'Project' }, { kind: 'header', text: '' });
        entries.push(...found.map(path => ({ kind: 'file' as const, path })));
      }
    }
    return entries;
  }

  private move(direction: 1 | -1): void {
    const entries = this.entries();
    let index = this.selected;
    do index += direction; while (index >= 0 && index < entries.length && !isSelectable(entries[index]));
    if (isSelectable(entries[index])) this.selected = index;
  }

  private activate(entry: Entry | undefined): void {
    if (!entry || entry.kind === 'header') return;
    if (entry.kind === 'new') this.options.newChat();
    else if (entry.kind === 'chat' || entry.kind === 'chatPreview') this.options.openChat(entry.chat.path);
    else if (entry.kind === 'file') this.options.openFile(entry.path);
  }

  private fullBar(line: string, width: number, bg: 'selectedBg' | 'userMessageBg', theme: Theme): string {
    const clipped = truncateToWidth(line, width);
    const padded = clipped + ' '.repeat(Math.max(0, width - visibleWidth(clipped)));
    return paintBg(theme, bg, padded);
  }

  render(width: number, height: number, theme: Theme): string[] {
    const entries = this.entries();
    if (!isSelectable(entries[this.selected])) this.selected = 0;
    const hasQuery = this.search.getValue().length > 0;
    const header = hasQuery
      ? [theme.bold('Open in sidebar'), this.search.render(width)[0] ?? '', '']
      : [theme.bold('Open in sidebar'), ''];
    this.headerRows = header.length;
    const listHeight = Math.max(1, height - this.headerRows);
    if (this.selected < this.top) this.top = this.selected;
    if (this.selected >= this.top + listHeight) this.top = this.selected - listHeight + 1;
    this.visible = entries.slice(this.top, this.top + listHeight);

    const rows = this.visible.map((entry, at) => {
      const index = this.top + at;
      if (entry.kind === 'header') return entry.text ? theme.fg('dim', entry.text) : '';
      if (entry.kind === 'chatPreview') {
        const parent = index - 1;
        const selected = parent === this.selected;
        const hovered = !selected && parent === this.hovered;
        const line = `    ${entry.chat.preview ?? ''}`;
        if (selected) return this.fullBar(theme.fg('text', line), width, 'selectedBg', theme);
        if (hovered) return this.fullBar(theme.fg('muted', line), width, 'userMessageBg', theme);
        return truncateToWidth(theme.fg('dim', line), width);
      }
      const selected = index === this.selected;
      const hovered = !selected && index === this.hovered;
      const prefix = selected ? '› ' : '  ';
      if (entry.kind === 'new') {
        const left = '+ New side chat';
        const right = 'Start from this conversation';
        const gap = ' '.repeat(Math.max(2, width - visibleWidth(prefix + left + right) - 1));
        if (selected) return this.fullBar(theme.fg('text', prefix + left + gap + right), width, 'selectedBg', theme);
        const content = theme.fg('text', prefix + left) + gap + theme.fg('dim', right);
        return hovered ? this.fullBar(content, width, 'userMessageBg', theme) : truncateToWidth(content, width);
      }
      if (entry.kind === 'chat') {
        const line = `${prefix}○ ${entry.chat.title}`;
        if (selected) return this.fullBar(theme.fg('text', line), width, 'selectedBg', theme);
        const content = `${prefix}${theme.fg('muted', '○')} ${theme.fg('warning', entry.chat.title)}`;
        return hovered ? this.fullBar(content, width, 'userMessageBg', theme) : truncateToWidth(content, width);
      }
      const name = basename(entry.path);
      const dir = dirname(entry.path) === this.options.cwd ? '' : labelFor(dirname(entry.path), this.options.cwd);
      const dirText = dir ? `  ${dir}` : '';
      if (selected) return this.fullBar(theme.fg('text', `${prefix}· ${name}${dirText}`), width, 'selectedBg', theme);
      const content = theme.fg('text', `${prefix}· ${name}`) + theme.fg('dim', dirText);
      return hovered ? this.fullBar(content, width, 'userMessageBg', theme) : truncateToWidth(content, width);
    });
    while (rows.length < listHeight) rows.push('');
    return [...header, ...rows].slice(0, height);
  }

  bodyTop(): number { return this.headerRows; }

  private indexAt(y: number): number {
    const at = y - this.headerRows;
    const entry = this.visible[at];
    if (!entry || entry.kind === 'header') return -1;
    if (entry.kind === 'chatPreview') return Math.max(0, this.top + at - 1);
    return this.top + at;
  }

  hover(_x: number, y: number): boolean {
    const next = this.indexAt(y);
    if (next === this.hovered) return false;
    this.hovered = next;
    return true;
  }

  clearHover(): boolean {
    if (this.hovered < 0) return false;
    this.hovered = -1;
    return true;
  }

  click(_x: number, y: number): void {
    const entry = this.visible[y - this.headerRows];
    if (!entry || entry.kind === 'header') return;
    this.activate(entry);
  }

  wheel(delta: number): void {
    if (delta !== 0) this.move(delta > 0 ? 1 : -1);
  }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'escape') || matchesKey(data, 'tab') || matchesKey(data, 'ctrl+w')
      || matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'ctrl+pageDown')
      || matchesKey(data, 'alt+[') || matchesKey(data, 'alt+]')) return false;
    if (matchesKey(data, 'up')) this.move(-1);
    else if (matchesKey(data, 'down')) this.move(1);
    else if (matchesKey(data, 'enter')) this.activate(this.entries()[this.selected]);
    else { this.search.handleInput(data); this.selected = 0; this.top = 0; }
    return true;
  }

  hints(theme: Theme): string {
    return formatHints(theme, [['enter', 'open'], ['esc', 'back'], ['↑/↓', 'move'], ['^/', 'switch']]);
  }
}
