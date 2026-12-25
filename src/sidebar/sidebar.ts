import type { Theme } from '@earendil-works/pi-coding-agent';
import { decodeKittyPrintable, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth,
  type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from '@earendil-works/pi-tui';
import { dimLine, paintActivePill, paintBg, paintCloseHover } from './style.ts';
import type { SidebarTab } from './tab.ts';

/** Width of the collapsed sidebar: a centered top-right expand chevron (` ‹ `), with no divider line. */
export const COLLAPSED_WIDTH = 3;

const CONTROLS_WIDTH = 7; // ' + ' (3) + ' ' (1) + ' › ' (3)
const MIN_PILL_WIDTH = 12;
const MAX_PILL_WIDTH = 26;

type Action = { kind: 'tab'; index: number } | { kind: 'close'; index: number } | { kind: 'new' } | { kind: 'collapse' };
type Region = { from: number; to: number; action: Action };
type HoverTarget = 'border' | 'chevron' | 'plus' | { kind: 'tab'; index: number } | { kind: 'close'; index: number };

function sameHover(a: HoverTarget | undefined, b: HoverTarget | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a === 'string' || typeof b === 'string') return false;
  return a.kind === b.kind && a.index === b.index;
}

export interface SidebarOptions {
  theme: Theme;
  rows: () => number;
  requestRender: () => void;
  /** Return keyboard focus to the main chat. */
  blur: () => void;
  /** Called when the last tab closes (optional; sidebar collapses back to the chevron). */
  closed?: () => void;
  setCollapsed: (collapsed: boolean) => void;
  launcher: () => SidebarTab;
  resizeBy: (step: number) => void;
  dragTo: (screenX: number) => void;
  dragEnd: () => void;
  copy: (text: string) => void;
  openUrl?: (url: string) => void;
  /** Called when the pointer moves inside this sidebar, so opposite-side peers can clear stale hover. */
  onHover?: () => void;
  /** Start collapsed with only the top-right chevron visible. */
  initialCollapsed?: boolean;
}

/** Codex-style right-hand sidebar: wider tab pills, + launcher toggle, always-present top-right chevron, hover states, and inactive dimming. */
export class Sidebar implements Component, Focusable {
  private tabs: SidebarTab[] = [];
  private active = -1;
  private launcherTab?: SidebarTab;
  private showingLauncher = false;
  private hasFocus = false;
  private collapsedState: boolean;
  private regions: Region[] = [];
  private hover?: HoverTarget;
  private gesture?: 'resize' | 'select';
  private notice?: string;

  constructor(private options: SidebarOptions) {
    this.collapsedState = !!options.initialCollapsed;
  }

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) {
    this.hasFocus = value;
    this.current?.setFocused?.(value);
  }
  get capturesViewportInput(): boolean { return this.hasFocus && !this.collapsedState; }
  get collapsed(): boolean { return this.collapsedState; }
  get isLauncherOpen(): boolean { return this.showingLauncher; }
  get current(): SidebarTab | undefined { return this.showingLauncher ? this.launcherTab : this.tabs[this.active]; }
  get tabCount(): number { return this.tabs.length; }
  get openTabs(): readonly SidebarTab[] { return this.tabs; }

  find(key: string): SidebarTab | undefined { return this.tabs.find(tab => tab.key === key); }

  /** Show a tab, adding it unless one with the same key is open. */
  show(tab: SidebarTab): void {
    this.launcherTab?.setFocused?.(false);
    this.showingLauncher = false;
    let index = this.tabs.findIndex(open => open.key === tab.key);
    if (index < 0) { this.tabs.push(tab); index = this.tabs.length - 1; }
    this.activate(index);
    this.setCollapsed(false);
  }

  private activate(index: number): void {
    this.current?.setFocused?.(false);
    this.showingLauncher = false;
    this.active = Math.max(0, Math.min(this.tabs.length - 1, index));
    this.current?.setFocused?.(this.hasFocus);
    this.notice = undefined;
    this.options.requestRender();
  }

  closeTab(index = this.active): void {
    if (index < 0 || index >= this.tabs.length) return;
    const [tab] = this.tabs.splice(index, 1);
    tab?.dispose?.();
    if (!this.tabs.length) {
      this.active = -1;
      if (!this.showingLauncher) {
        this.setCollapsed(true);
        this.options.closed?.();
      } else {
        this.options.requestRender();
      }
      return;
    }
    if (this.showingLauncher) {
      if (index < this.active || this.active >= this.tabs.length) this.active = Math.max(0, this.active - 1);
      this.options.requestRender();
      return;
    }
    this.activate(index < this.active || this.active >= this.tabs.length ? this.active - 1 : this.active);
  }

  closeKey(key: string): void {
    const index = this.tabs.findIndex(tab => tab.key === key);
    if (index >= 0) this.closeTab(index);
  }

  setCollapsed(collapsed: boolean): void {
    if (collapsed === this.collapsedState) return;
    this.collapsedState = collapsed;
    this.hover = undefined;
    this.current?.clearHover?.();
    if (collapsed) this.current?.setFocused?.(false);
    else this.current?.setFocused?.(this.hasFocus);
    this.options.setCollapsed(collapsed);
  }

  /** Expand the sidebar: show the active tab if one exists, otherwise open the launcher. */
  expand(): void {
    if (!this.tabs.length) this.openLauncher();
    else this.setCollapsed(false);
  }

  openLauncher(): void {
    this.current?.setFocused?.(false);
    if (!this.launcherTab) this.launcherTab = this.options.launcher();
    else this.launcherTab.refresh?.();
    this.showingLauncher = true;
    this.launcherTab.setFocused?.(this.hasFocus);
    this.notice = undefined;
    this.setCollapsed(false);
    this.options.requestRender();
  }

  hideLauncher(): void {
    if (!this.showingLauncher) return;
    this.launcherTab?.setFocused?.(false);
    this.launcherTab?.clearHover?.();
    this.showingLauncher = false;
    if (!this.tabs.length) {
      this.setCollapsed(true);
      this.options.closed?.();
    } else {
      this.tabs[this.active]?.setFocused?.(this.hasFocus);
      this.options.requestRender();
    }
  }

  clearHover(): boolean {
    const hadSidebar = this.hover !== undefined;
    this.hover = undefined;
    const hadTab = this.current?.clearHover?.() ?? false;
    return hadSidebar || hadTab;
  }

  dispose(): void {
    for (const tab of this.tabs) tab.dispose?.();
    this.launcherTab?.dispose?.();
    this.tabs = [];
    this.launcherTab = undefined;
    this.showingLauncher = false;
  }

  private flash(text: string): void {
    this.notice = text;
    this.options.requestRender();
  }

  private run(action: Action): void {
    if (action.kind === 'tab') this.activate(action.index);
    else if (action.kind === 'close') this.closeTab(action.index);
    else if (action.kind === 'new') {
      if (this.showingLauncher && this.tabs.length) this.hideLauncher();
      else this.openLauncher();
    } else this.setCollapsed(true);
  }

  handleInput(data: string): void {
    this.notice = undefined;
    if (matchesKey(data, 'ctrl+alt+b')) { this.setCollapsed(true); this.options.requestRender(); return; }
    if (matchesKey(data, 'ctrl+/') || data === '\x1f') { this.options.blur(); return; }
    if (matchesKey(data, 'ctrl+t')) {
      if (this.showingLauncher && this.tabs.length) this.hideLauncher();
      else this.openLauncher();
      return;
    }
    const tab = this.current;
    if (tab?.handleInput(data)) { this.options.requestRender(); return; }
    const key = decodeKittyPrintable(data) ?? data;
    if (matchesKey(data, 'tab')) { this.options.blur(); return; }
    if (matchesKey(data, 'ctrl+w')) {
      if (this.showingLauncher) this.hideLauncher();
      else this.closeTab();
    } else if ((matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'alt+[')) && this.tabs.length) {
      this.activate((this.active - 1 + this.tabs.length) % this.tabs.length);
    } else if ((matchesKey(data, 'ctrl+pageDown') || matchesKey(data, 'alt+]')) && this.tabs.length) {
      this.activate((this.active + 1) % this.tabs.length);
    } else if (matchesKey(data, 'ctrl+a')) {
      const text = tab?.copyAll?.() ?? '';
      if (text) { this.options.copy(text); this.flash(`Copied ${text.length} characters`); }
    } else if (key === '+' || key === '=') this.options.resizeBy(1);
    else if (key === '-' || key === '_') this.options.resizeBy(-1);
    else if (matchesKey(data, 'escape')) {
      if (this.showingLauncher) this.hideLauncher();
      else if (tab?.key.startsWith('chat:')) this.options.blur();
      else this.closeTab();
    } else return;
    this.options.requestRender();
  }

  private hoverAt(x: number, y: number): HoverTarget | undefined {
    if (x === 0) return 'border';
    if (y !== 0) return undefined;
    const region = this.regions.find(candidate => x >= candidate.from && x < candidate.to);
    if (!region) return undefined;
    if (region.action.kind === 'new') return 'plus';
    if (region.action.kind === 'collapse') return 'chevron';
    return region.action;
  }

  private get headerRows(): number {
    return this.options.rows() >= 5 ? 2 : 1;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const tab = this.current;
    const headerHeight = this.headerRows;
    if (this.collapsedState) {
      const onChevron = event.y === 0;
      if (event.type === 'move') {
        this.options.onHover?.();
        const next: HoverTarget | undefined = onChevron ? 'chevron' : undefined;
        const changed = !sameHover(this.hover, next);
        this.hover = next;
        return { handled: true, render: changed };
      }
      if (event.type === 'press' && event.button === 'left' && onChevron) return { focus: true, capture: true };
      if (event.type === 'click' && event.button === 'left' && onChevron) { this.expand(); return { handled: true, focus: true }; }
      return undefined;
    }
    const tabY = event.y - headerHeight;
    const bodyY = tabY - (tab?.bodyTop?.() ?? 0);
    const bodyX = event.x - 2;
    const inBody = tabY >= 0 && bodyY >= 0 && !!tab?.body && bodyY < tab.body.viewportHeight;
    switch (event.type) {
      case 'move': {
        this.options.onHover?.();
        const next = this.hoverAt(event.x, event.y);
        const barChanged = !sameHover(this.hover, next);
        this.hover = next;
        const tabChanged = tabY >= 0 && event.x > 0
          ? (tab?.hover?.(bodyX, tabY) ?? false)
          : (tab?.clearHover?.() ?? false);
        return { handled: true, render: barChanged || tabChanged };
      }
      case 'wheel':
        if (!event.wheelDelta) return undefined;
        if (tab?.wheel) tab.wheel(event.wheelDelta);
        else if (tab?.body) tab.body.scroll(event.wheelDelta);
        return { handled: true, render: true };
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
          else if (event.x > 0) tab?.click?.(bodyX, tabY);
        } else if (event.x > 0 && tabY >= 0) tab?.click?.(bodyX, tabY);
        return { handled: true };
      }
      default: return undefined;
    }
  }

  private tabBar(width: number): string {
    const { theme } = this.options;
    this.regions = [];
    const plusAt = Math.max(1, width - CONTROLS_WIDTH);
    // Column 0 is the border, column 1 is a leading space; tabs sit in [2, plusAt - 1).
    const room = Math.max(0, plusAt - 3);
    const count = Math.max(1, this.tabs.length);
    const gaps = Math.max(0, this.tabs.length - 1);
    const pillWidth = Math.max(MIN_PILL_WIDTH, Math.min(MAX_PILL_WIDTH, Math.floor((room - gaps) / count)));
    const maxTitle = Math.max(1, pillWidth - 5);
    const items = this.tabs.map((tab, index) => {
      const name = stripTerminalSequences(truncateToWidth(tab.title(), maxTitle, '…'));
      const pad = ' '.repeat(Math.max(1, pillWidth - 4 - visibleWidth(name)));
      const label = ` ${name}${pad}`;
      const close = ' × ';
      return { index, label, close, width: visibleWidth(label) + visibleWidth(close) };
    });
    // Keep the active tab in view when many tabs are open.
    let start = 0;
    const focus = Math.max(0, this.active);
    const rangeWidth = (from: number, to: number) =>
      items.slice(from, to + 1).reduce((sum, item, at) => sum + item.width + (at ? 1 : 0), 0);
    while (start < focus && rangeWidth(start, focus) > room) start++;
    let x = 2;
    let bar = ' ';
    for (let i = start; i < items.length; i++) {
      const { index, label, close, width: itemWidth } = items[i]!;
      const gap = i > start ? 1 : 0;
      if (x - 2 + gap + itemWidth > room) break;
      if (gap) { bar += ' '; x += 1; }
      const active = !this.showingLauncher && index === this.active;
      const hoveredTab = typeof this.hover === 'object' && this.hover.kind === 'tab' && this.hover.index === index;
      const hoveredClose = typeof this.hover === 'object' && this.hover.kind === 'close' && this.hover.index === index;
      const labelStyled = active
        ? paintActivePill(theme, label)
        : paintBg(theme, 'userMessageBg', theme.fg(hoveredTab || hoveredClose ? 'text' : 'muted', label));
      const closeStyled = hoveredClose
        ? paintCloseHover(theme, close, active)
        : active
          ? paintActivePill(theme, close)
          : paintBg(theme, 'userMessageBg', theme.fg('muted', close));
      bar += labelStyled + closeStyled;
      const labelWidth = visibleWidth(label);
      this.regions.push({ from: x, to: x + labelWidth, action: { kind: 'tab', index } });
      this.regions.push({ from: x + labelWidth, to: x + itemWidth, action: { kind: 'close', index } });
      x += itemWidth;
    }
    const spacer = ' '.repeat(Math.max(0, plusAt - x));
    const plusText = ' + ';
    const plusStyled = this.showingLauncher || this.hover === 'plus'
      ? paintBg(theme, 'userMessageBg', theme.fg('text', plusText))
      : theme.fg('muted', plusText);
    const chevText = ' › ';
    const chevStyled = this.hover === 'chevron'
      ? paintBg(theme, 'userMessageBg', theme.fg('text', chevText))
      : theme.fg('muted', chevText);
    this.regions.push(
      { from: plusAt, to: plusAt + 3, action: { kind: 'new' } },
      { from: plusAt + 4, to: width, action: { kind: 'collapse' } },
    );
    return bar + spacer + plusStyled + ' ' + chevStyled;
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const height = Math.max(1, this.options.rows());
    // During collapse slide animation, keep drawing the shrinking panel until it hits COLLAPSED_WIDTH.
    if (this.collapsedState && width <= COLLAPSED_WIDTH) {
      const hovered = this.hover === 'chevron';
      const chevron = hovered ? paintBg(theme, 'userMessageBg', theme.fg('text', ' ‹ ')) : theme.fg('muted', ' ‹ ');
      return [chevron, ...Array(height - 1).fill('   ')];
    }
    const border = theme.fg(this.hover === 'border' || this.gesture === 'resize' ? 'borderAccent' : 'borderMuted', '│');
    const inner = Math.max(1, width - 2);
    const headerHeight = this.headerRows;
    const line = (text: string) => `${border} ${truncateToWidth(text, inner)}`;
    const topRows = [border + truncateToWidth(this.tabBar(width), width - 1)];
    if (headerHeight > 1) topRows.push(line(''));
    const tab = this.current;
    const bodyHeight = Math.max(1, height - topRows.length - 1);
    const body = tab ? tab.render(inner, bodyHeight, theme) : [];
    const hint = this.notice ? theme.fg('accent', this.notice) : (tab?.hints(theme) ?? '');
    const rows = [...topRows, ...body.map(line)];
    while (rows.length < height - 1) rows.push(line(''));
    rows.length = height - 1;
    rows.push(line(hint));
    return this.hasFocus ? rows : rows.map(dimLine);
  }

  invalidate(): void {}
}
