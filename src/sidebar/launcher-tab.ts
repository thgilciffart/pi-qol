import { execFile } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { Input, matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { labelFor } from './files.ts';
import type { SideChatInfo } from './side-chat.ts';
import type { SidebarTab } from './tab.ts';

const run = promisify(execFile);
const SEARCH_LIMIT = 50;

type Entry =
  | { kind: 'header'; text: string }
  | { kind: 'new' }
  | { kind: 'chat'; chat: SideChatInfo }
  | { kind: 'file'; path: string };

/** Files tracked by git in the project, or none outside a repository. */
export async function projectFiles(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd, maxBuffer: 32 * 1024 * 1024 });
    return stdout.split('\n').filter(Boolean).map(path => join(cwd, path));
  } catch { return []; }
}

/** "Open in sidebar": start a side chat, reopen one, or open a file mentioned in the chat or found by search. */
export class LauncherTab implements SidebarTab {
  readonly key = 'launcher';
  private search = new Input();
  private selected = 1;
  private chats: SideChatInfo[] = [];
  private project?: string[];
  private top = 0;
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
    const entries: Entry[] = [{ kind: 'header', text: '' }, { kind: 'new' }];
    const chats = this.chats.filter(chat => matches(chat.title));
    if (chats.length) entries.push({ kind: 'header', text: `Side chats  ${chats.length}` }, ...chats.map(chat => ({ kind: 'chat' as const, chat })));
    const mentioned = this.options.mentioned().filter(path => matches(labelFor(path, this.options.cwd)));
    if (mentioned.length) entries.push({ kind: 'header', text: `Files  ${mentioned.length}` }, ...mentioned.map(path => ({ kind: 'file' as const, path })));
    if (query) {
      if (!this.project) {
        this.project = [];
        void projectFiles(this.options.cwd).then(files => { this.project = files; this.options.requestRender(); });
      }
      const seen = new Set(mentioned);
      const found = this.project.filter(path => !seen.has(path) && matches(labelFor(path, this.options.cwd))).slice(0, SEARCH_LIMIT);
      if (found.length) entries.push({ kind: 'header', text: 'Project' }, ...found.map(path => ({ kind: 'file' as const, path })));
    }
    return entries;
  }

  private move(direction: 1 | -1): void {
    const entries = this.entries();
    let index = this.selected;
    do index += direction; while (entries[index]?.kind === 'header');
    if (entries[index]) this.selected = index;
  }

  private activate(entry: Entry | undefined): void {
    if (!entry) return;
    if (entry.kind === 'new') this.options.newChat();
    else if (entry.kind === 'chat') this.options.openChat(entry.chat.path);
    else if (entry.kind === 'file') this.options.openFile(entry.path);
  }

  render(width: number, height: number, theme: Theme): string[] {
    const entries = this.entries();
    if (entries[this.selected]?.kind === 'header' || !entries[this.selected]) this.selected = 1;
    const listHeight = Math.max(1, height - 3);
    if (this.selected < this.top) this.top = this.selected;
    if (this.selected >= this.top + listHeight) this.top = this.selected - listHeight + 1;
    this.visible = entries.slice(this.top, this.top + listHeight);
    const rows = this.visible.map((entry, at) => {
      const index = this.top + at;
      if (entry.kind === 'header') return entry.text ? theme.fg('muted', entry.text) : '';
      let left: string, right = '';
      if (entry.kind === 'new') { left = '+ New side chat'; right = 'Start from this conversation'; }
      else if (entry.kind === 'chat') { left = `· ${entry.chat.title}`; right = entry.chat.modified.toLocaleString(); }
      else { left = `· ${basename(entry.path)}`; right = labelFor(dirname(entry.path), this.options.cwd); }
      const prefix = index === this.selected ? '› ' : '  ';
      const gap = ' '.repeat(Math.max(2, width - visibleWidth(prefix + left + right)));
      if (index !== this.selected) return truncateToWidth(prefix + left + gap + theme.fg('dim', right), width);
      const line = truncateToWidth(prefix + left + gap + right, width);
      return theme.bg('selectedBg', theme.fg('text', line + ' '.repeat(Math.max(0, width - visibleWidth(line)))));
    });
    while (rows.length < listHeight) rows.push('');
    return [theme.bold('Open in sidebar'), this.search.render(width)[0] ?? '', '', ...rows].slice(0, height);
  }

  bodyTop(): number { return 3; }

  click(_x: number, y: number): void {
    const entry = this.visible[y - 3];
    if (!entry || entry.kind === 'header') return;
    this.activate(entry);
  }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'escape') || matchesKey(data, 'tab') || matchesKey(data, 'ctrl+w')
      || matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'ctrl+pageDown')
      || matchesKey(data, 'alt+[') || matchesKey(data, 'alt+]')) return false;
    if (matchesKey(data, 'up')) this.move(-1);
    else if (matchesKey(data, 'down')) this.move(1);
    else if (matchesKey(data, 'enter')) this.activate(this.entries()[this.selected]);
    else { this.search.handleInput(data); this.selected = 1; this.top = 0; }
    return true;
  }

  hints(): string { return 'Enter open · ↑↓ move · type to search · Esc back'; }
}
