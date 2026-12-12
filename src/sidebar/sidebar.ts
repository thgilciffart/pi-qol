import type { Theme } from '@earendil-works/pi-coding-agent';
import { decodeKittyPrintable, matchesKey, truncateToWidth, visibleWidth,
  type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from '@earendil-works/pi-tui';
import type { SidebarTab } from './tab.ts';

/** Width of the collapsed sidebar: the border, a space, and the expand chevron. */
export const COLLAPSED_WIDTH = 3;

type Action = { kind: 'tab'; index: number } | { kind: 'close'; index: number } | { kind: 'new' } | { kind: 'collapse' };
type Region = { from: number; to: number; action: Action };

export interface SidebarOptions {
  theme: Theme;
  rows: () => number;
  requestRender: () => void;
  /** Return keyboard focus to the main chat. */
  blur: () => void;
  /** The last tab closed: remove the sidebar. */
  closed: () => void;
  setCollapsed: (collapsed: boolean) => void;
  launcher: () => SidebarTab;
  resizeBy: (step: number) => void;
  dragTo: (screenX: number) => void;
  dragEnd: () => void;
  copy: (text: string) => void;
  openUrl?: (url: string) => void;
}

/** The right-hand sidebar: a tab bar with + and a collapse chevron, the active tab, and a key hint line. */
export class Sidebar implements Component, Focusable {
  private tabs: SidebarTab[] = [];
  private active = -1;
  private hasFocus = false;
  private collapsedState = false;
  private regions: Region[] = [];
  private gesture?: 'resize' | 'select';
  private notice?: string;

  constructor(private options: SidebarOptions) {}

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) {
    this.hasFocus = value;
    this.current?.setFocused?.(value);
  }
  get capturesViewportInput(): boolean { return this.hasFocus; }
  get collapsed(): boolean { return this.collapsedState; }
  get current(): SidebarTab | undefined { return this.tabs[this.active]; }
  get tabCount(): number { return this.tabs.length; }

  find(key: string): SidebarTab | undefined { return this.tabs.find(tab => tab.key === key); }

  /** Show a tab, adding it unless one with the same key is open. */
  show(tab: SidebarTab): void {
    let index = this.tabs.findIndex(open => open.key === tab.key);
    if (index < 0) { this.tabs.push(tab); index = this.tabs.length - 1; }
    this.activate(index);
    this.setCollapsed(false);
  }

  private activate(index: number): void {
    this.current?.setFocused?.(false);
    this.active = Math.max(0, Math.min(this.tabs.length - 1, index));
    this.current?.setFocused?.(this.hasFocus);
    this.notice = undefined;
    this.options.requestRender();
  }

  closeTab(index = this.active): void {
    const [tab] = this.tabs.splice(index, 1);
    tab?.dispose?.();
    if (!this.tabs.length) { this.active = -1; this.options.closed(); return; }
    this.activate(index < this.active || this.active >= this.tabs.length ? this.active - 1 : this.active);
  }

  /** Close the tab with this key, if open and not the only tab. */
  closeKey(key: string): void {
    const index = this.tabs.findIndex(tab => tab.key === key);
    if (index >= 0 && this.tabs.length > 1) this.closeTab(index);
  }

  setCollapsed(collapsed: boolean): void {
    if (collapsed === this.collapsedState) return;
    this.collapsedState = collapsed;
    this.options.setCollapsed(collapsed);
  }

  openLauncher(): void {
    const open = this.tabs.findIndex(tab => tab.key === 'launcher');
    if (open >= 0) { this.tabs[open]?.refresh?.(); this.activate(open); }
    else this.show(this.options.launcher());
    this.setCollapsed(false);
  }

  dispose(): void {
    for (const tab of this.tabs) tab.dispose?.();
    this.tabs = [];
  }

  private flash(text: string): void {
    this.notice = text;
    this.options.requestRender();
  }

  private run(action: Action): void {
    if (action.kind === 'tab') this.activate(action.index);
    else if (action.kind === 'close') this.closeTab(action.index);
    else if (action.kind === 'new') this.openLauncher();
    else this.setCollapsed(true);
  }

  handleInput(data: string): void {
    this.notice = undefined;
    if (matchesKey(data, 'ctrl+alt+b')) { this.setCollapsed(true); this.options.requestRender(); return; }
    const tab = this.current;
    if (tab?.handleInput(data)) { this.options.requestRender(); return; }
    const key = decodeKittyPrintable(data) ?? data;
    if (matchesKey(data, 'tab')) { this.options.blur(); return; }
    if (matchesKey(data, 'ctrl+w')) this.closeTab();
    else if (matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'alt+[')) this.activate((this.active - 1 + this.tabs.length) % this.tabs.length);
    else if (matchesKey(data, 'ctrl+pageDown') || matchesKey(data, 'alt+]')) this.activate((this.active + 1) % this.tabs.length);
    else if (matchesKey(data, 'ctrl+a')) {
      const text = tab?.copyAll?.() ?? '';
      if (text) { this.options.copy(text); this.flash(`Copied ${text.length} characters`); }
    } else if (key === '+' || key === '=') this.options.resizeBy(1);
    else if (key === '-' || key === '_') this.options.resizeBy(-1);
    else if (matchesKey(data, 'escape')) {
      // Esc closes a file or the launcher. In a side chat it goes back to the main chat.
      if (tab?.key.startsWith('chat:')) this.options.blur();
      else this.closeTab();
    } else return;
    this.options.requestRender();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const tab = this.current;
    if (this.collapsedState) {
      if (event.type === 'press' && event.button === 'left') return { focus: true, capture: true };
      if (event.type === 'click' && event.button === 'left') this.setCollapsed(false);
      return event.type === 'wheel' || event.button !== 'left' ? undefined : { handled: true };
    }
    const bodyY = event.y - 1 - (tab?.bodyTop?.() ?? 0);
    const bodyX = event.x - 2;
    const inBody = event.y > 0 && bodyY >= 0 && !!tab?.body && bodyY < tab.body.viewportHeight;
    switch (event.type) {
      case 'wheel':
        if (!event.wheelDelta || !tab?.body) return undefined;
        tab.body.scroll(event.wheelDelta);
        return { handled: true };
      case 'press':
        if (event.button !== 'left') return undefined;
        this.notice = undefined;
        if (event.x === 0) this.gesture = 'resize';
        else if (inBody) { tab.body!.press(bodyX, bodyY); this.gesture = 'select'; }
        else this.gesture = undefined;
        return { focus: true, capture: true };
      case 'drag':
        if (this.gesture === 'resize') this.options.dragTo(event.screenX);
        else if (this.gesture === 'select') tab?.body?.drag(bodyX, bodyY);
        return { handled: true };
      case 'release': {
        if (this.gesture === 'resize') this.options.dragEnd();
        else if (this.gesture === 'select') {
          const text = tab?.body?.release();
          if (text) { this.options.copy(text); this.flash(`Copied ${text.length} characters`); }
        }
        this.gesture = undefined;
        return { handled: true };
      }
      case 'click': {
        if (event.button !== 'left') return undefined;
        if (event.y === 0) {
          const region = this.regions.find(candidate => event.x >= candidate.from && event.x < candidate.to);
          if (region) this.run(region.action);
        } else if (inBody) {
          const url = tab.body!.linkAt(bodyX, bodyY);
          if (url && this.options.openUrl) this.options.openUrl(url);
          else if (event.x > 0) tab?.click?.(bodyX, event.y - 1);
        } else if (event.x > 0) tab?.click?.(bodyX, event.y - 1);
        return { handled: true };
      }
      default: return undefined;
    }
  }

  private tabBar(width: number): string {
    const { theme } = this.options;
    this.regions = [];
    const controls = ' + › ';
    const room = Math.max(0, width - 1 - visibleWidth(controls));
    const count = Math.max(1, this.tabs.length);
    const longest = Math.max(4, Math.floor(room / count) - 4);
    const items = this.tabs.map((tab, index) => {
      const label = ` ${truncateToWidth(tab.title(), longest, '…')} `;
      const close = '× ';
      return { index, label, close, width: visibleWidth(label) + visibleWidth(close) };
    });
    // Keep the active tab in view when many tabs are open.
    let start = 0;
    const focus = Math.max(0, this.active);
    const rangeWidth = (from: number, to: number) => items.slice(from, to + 1).reduce((sum, item) => sum + item.width, 0);
    while (start < focus && rangeWidth(start, focus) > room) start++;
    // Column 0 is the border, so tabs start at column 1.
    let x = 1, bar = '';
    for (let i = start; i < items.length; i++) {
      const { index, label, close, width: itemWidth } = items[i]!;
      if (x - 1 + itemWidth > room) break;
      const active = index === this.active;
      bar += active ? theme.bg('selectedBg', theme.fg('text', label + close)) : theme.fg('muted', label + close);
      this.regions.push({ from: x, to: x + visibleWidth(label), action: { kind: 'tab', index } });
      this.regions.push({ from: x + visibleWidth(label), to: x + itemWidth, action: { kind: 'close', index } });
      x += itemWidth;
    }
    const plusAt = width - visibleWidth(controls);
    this.regions.push({ from: plusAt, to: plusAt + 2, action: { kind: 'new' } }, { from: plusAt + 2, to: width, action: { kind: 'collapse' } });
    return bar + ' '.repeat(Math.max(0, plusAt - x)) + theme.fg('accent', ' +') + theme.fg('muted', ' › ');
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const height = Math.max(1, this.options.rows());
    const border = theme.fg('borderMuted', '│');
    if (this.collapsedState) return [border + ' ' + theme.fg('muted', '‹'), ...Array(height - 1).fill(border)];
    const inner = Math.max(1, width - 2);
    const tab = this.current;
    const body = tab ? tab.render(inner, Math.max(1, height - 2), theme) : [];
    const hint = this.notice ? theme.fg('accent', this.notice)
      : theme.fg('dim', this.hasFocus ? tab?.hints() ?? '' : 'Click to focus · Ctrl+Alt+B hide · drag edge to resize');
    const line = (text: string) => `${border} ${truncateToWidth(text, inner)}`;
    const rows = [border + truncateToWidth(this.tabBar(width), width - 1), ...body.map(line)];
    while (rows.length < height - 1) rows.push(line(''));
    rows.length = height - 1;
    rows.push(line(hint));
    return rows;
  }

  invalidate(): void {}
}
