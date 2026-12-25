import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { HStack, type Component, type Focusable, type TUI, type TuiMouseEvent } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { defaultConfig, validateConfig, type StatusLineConfig } from '../status-line/config.ts';
import { layoutRoot, ThreadTranscript, type TranscriptSpot } from '../thread-transcript.ts';
import { collectSideChats, createReadSideChatTool, resolveSideMentions, wrapWithSideAutocomplete, type OpenSideChatHandle } from './bridge.ts';
import { ChatTab } from './chat-tab.ts';
import { FileTab } from './file-tab.ts';
import { loadFile } from './files.ts';
import { LauncherTab } from './launcher-tab.ts';
import { createOrphanSweeper } from './orphan-sweep.ts';
import { fileLinkTargets, LINK_GUIDELINE, mentionedFiles, parseFileLink, type FileTarget } from './links.ts';
import { clampWidth, loadSettings, saveSettings, WIDTH_STEP, type SidebarSettings } from './settings.ts';
import { listSideChats, readSessionFileBranch, resumeSideChat, sideEntries, startSideChat,
  type MainSendMode, type MainSendResult, type MainThreadSnapshot, type SideChatSource } from './side-chat.ts';
import { COLLAPSED_WIDTH, Sidebar } from './sidebar.ts';
import { dimSpan } from './style.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

export const SIDEBAR_SHORTCUT = 'ctrl+alt+b';
export const SIDEBAR_SWITCH_SHORTCUT = 'ctrl+/';

type Viewport = TUI & {
  setLayoutRoot(component: Component | undefined): void;
  getFocusedComponent?(): Component | null;
  openUrl?: (url: string) => void;
  resolveFakeCursors?: (lines: string[]) => string[];
};

const LAYOUT_NODE_SYMBOL = Symbol.for('@earendil-works/pi-tui/layout-node');
export const SIDEBAR_DOCK_SYMBOL = Symbol.for('pi-plugins:sidebar-dock:v1');
const MIN_CENTER_COLS = 20;

export interface SidebarDockPeer {
  readonly side: 'left' | 'right';
  visibleCols(): number;
  reservedCols(): number;
  baseWidth?(): number;
  isFocused(): boolean;
  isOpen(): boolean;
  sidebarComponent(): Component | undefined;
  splitRoot(): Component | undefined;
  getBase?(): Component | undefined;
  setBase?(next: Component): void;
  onPeerChange(): void;
  clearHover(): boolean;
}

export interface SidebarDockRegistry {
  left?: SidebarDockPeer;
  right?: SidebarDockPeer;
}

/**
 * Column geometry of the split. `sidebar` is where the sidebar edge is drawn; `base` and `pane` are the widths the
 * main chat and the sidebar are laid out at. They differ only while the edge moves: re-wrapping a long chat costs
 * a full render of every message, so it happens once when the motion settles instead of on every frame.
 */
export interface SplitGeometry { columns: number; sidebar: number; base: number; pane: number }

/** Root HStack that places the sidebar at its edge over a fixed-width main chat, clears sidebar hover on left-pane movement, and restores focus on left-pane clicks. */
export class SplitRoot extends HStack {
  constructor(
    private base: Component,
    private sidebar: Sidebar,
    private geometry: () => SplitGeometry,
    private onLeftMove: () => boolean,
    private onLeftPress: () => void,
    private onLayout: () => void,
    private peerLeftCols: () => number = () => 0,
  ) {
    super([
      { component: base, grow: 0, shrink: 0, minSize: 0 },
      { component: sidebar, grow: 0, shrink: 0, minSize: 0 },
    ]);
  }

  getBase(): Component {
    return this.base;
  }

  setBase(next: Component): void {
    this.base = next;
    const entries = Reflect.get(this, 'entries') as Array<{ component: Component }> | undefined;
    if (entries?.[0]) entries[0].component = next;
  }

  private get leftWidth(): number {
    const { columns, sidebar } = this.geometry();
    return columns - sidebar;
  }

  /** The gap puts the sidebar at its edge: negative while it covers the chat, positive while it leaves blank space. */
  [LAYOUT_NODE_SYMBOL](): { type: 'hstack'; entries: object[]; gap: number; align: 'stretch' } {
    this.onLayout();
    const { base, pane } = this.geometry();
    return {
      type: 'hstack',
      entries: [
        { component: this.base, basis: base, grow: 0, shrink: 0, minSize: 0 },
        { component: this.sidebar, basis: pane, grow: 0, shrink: 0, minSize: 0 },
      ],
      gap: this.leftWidth - base,
      align: 'stretch',
    };
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<HStack['handleMouse']> {
    if (event.screenX < this.leftWidth) {
      if (event.type === 'move') {
        if (this.onLeftMove()) {
          return {
            handled: true,
            render: true,
            target: { component: this, originX: 0, originY: 0, width: event.width, height: event.height },
          };
        }
        return undefined;
      }
      if (event.type === 'press' && event.button === 'left' && event.screenX >= this.peerLeftCols()) {
        this.onLeftPress();
        return undefined;
      }
    }
    return undefined;
  }
}


function findFocusable(root: Component, exclude?: Component): Component | null {
  if (exclude && root === exclude) return null;
  const getter = (root as unknown as Record<symbol, unknown>)[LAYOUT_NODE_SYMBOL];
  const node = typeof getter === 'function'
    ? (getter as () => { type?: string; component?: Component; entries?: { component: Component }[] })()
    : undefined;
  if (node) {
    if (node.type === 'scroll' && node.component) return findFocusable(node.component, exclude);
    if (Array.isArray(node.entries)) {
      // Walk in reverse so the editor (below the scroll view) is found first.
      for (let i = node.entries.length - 1; i >= 0; i--) {
        const found = findFocusable(node.entries[i]!.component, exclude);
        if (found) return found;
      }
    }
    return null;
  }
  const children = (root as { children?: Component[] }).children;
  if (Array.isArray(children)) {
    for (let i = children.length - 1; i >= 0; i--) {
      const found = findFocusable(children[i]!, exclude);
      if (found) return found;
    }
  }
  return typeof (root as Partial<Focusable>).focused === 'boolean' && typeof root.handleInput === 'function' ? root : null;
}

function gitBranchFor(cwd: string): string | null {
  try {
    let dir = cwd;
    for (let i = 0; i < 8; i++) {
      try {
        const head = readFileSync(join(dir, '.git', 'HEAD'), 'utf8').trim();
        const ref = /^ref:\s+refs\/heads\/(.+)$/.exec(head);
        return ref ? ref[1]! : head.slice(0, 7) || null;
      } catch {}
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {}
  return null;
}

function loadStatusConfig(agentDir: string): StatusLineConfig {
  try {
    const raw = JSON.parse(readFileSync(join(agentDir, 'pi-qol', 'status-line.json'), 'utf8'));
    return validateConfig(raw);
  } catch {
    return defaultConfig();
  }
}

const ANIM_DURATION_MS = 110;
const ANIM_STEP_MS = 16;
/** Frames slower than this even without re-wrapping the chat make a slide pointless; jump instead. */
const SLOW_FRAME_MS = 40;
/** Re-wrap the chat on every drag step only while doing so fits in a frame. */
const LIVE_REFLOW_MS = 12;
/** A heavy chat re-wraps once the pointer rests this long, and always on release. */
const DRAG_SETTLE_MS = 140;
const CACHE_TTL_MS = 5000;

/** Owns the sidebar, the always-mounted split layout, smooth resize/slide animation, dimming of the inactive pane, and the link hook for one TUI. */
class SidebarController {
  private sidebar?: Sidebar;
  private split?: { root: SplitRoot; base: Component; returnFocus: Component | null; geometry: SplitGeometry };
  private originalOpenUrl?: (url: string) => void;
  private originalResolveFakeCursors?: (lines: string[]) => string[];
  private wrappedResolveFakeCursors?: (lines: string[]) => string[];
  private disposed = false;
  private animTimer?: ReturnType<typeof setTimeout>;
  private settleTimer?: ReturnType<typeof setTimeout>;
  /** Frame timing: set when the split is laid out, read once the frame's lines are resolved. */
  private frame?: { start: number; base: number };
  private renderedBase?: number;
  /** Cost of the last frame that re-wrapped the main chat, and of the last one that did not. */
  private reflowMs = Number.POSITIVE_INFINITY;
  private frameMs = 0;
  private dimmed?: { leftCols: number; splitX: number; columns: number; rows: Map<string, string> };
  private cachedStatus?: { at: number; config: StatusLineConfig };
  private cachedBranch?: { at: number; cwd: string; branch: string | null };

  private readonly peer: SidebarDockPeer = {
    side: 'right',
    visibleCols: () => this.split ? this.split.geometry.sidebar : 0,
    reservedCols: () => {
      if (!this.split || !this.sidebar) return 0;
      if (this.sidebar.collapsed) return COLLAPSED_WIDTH;
      const columns = this.tui.terminal.columns;
      if (this.split.geometry.columns === columns) return Math.min(this.split.geometry.sidebar, columns - 1);
      return Math.max(COLLAPSED_WIDTH + 1, Math.min(Math.floor(columns * 0.8), Math.round(columns * this.settings.width)));
    },
    baseWidth: () => this.split?.geometry.base ?? this.tui.terminal.columns,
    isFocused: () => !!this.sidebar?.focused,
    isOpen: () => this.isOpen,
    sidebarComponent: () => this.sidebar,
    splitRoot: () => this.split?.root,
    getBase: () => this.split?.root.getBase(),
    setBase: next => {
      if (!this.split) return;
      this.split.base = next;
      this.split.root.setBase(next);
      this.tui.requestRender();
    },
    onPeerChange: () => {
      if (!this.split || !this.sidebar) return;
      if (!this.sidebar.collapsed) {
        const max = this.maxSidebarCols(this.tui.terminal.columns);
        if (this.split.geometry.sidebar > max) {
          this.cancelMotion();
          this.applyCols(max);
          return;
        }
      }
      this.tui.requestRender();
    },
    clearHover: () => this.sidebar?.clearHover() ?? false,
  };

  private dock(): SidebarDockRegistry {
    const holder = this.tui as unknown as Record<symbol, SidebarDockRegistry | undefined>;
    let registry = holder[SIDEBAR_DOCK_SYMBOL];
    if (!registry) {
      registry = {};
      holder[SIDEBAR_DOCK_SYMBOL] = registry;
    }
    return registry;
  }

  private leftPeer(): SidebarDockPeer | undefined {
    return this.dock().left;
  }

  constructor(
    private tui: Viewport,
    private theme: Theme,
    private context: () => ExtensionContext | undefined,
    private thinking: () => SideChatSource['thinkingLevel'],
    private sendUserMessage: ExtensionAPI['sendUserMessage'],
    private settings: SidebarSettings,
    private save: () => void,
  ) {}

  private get cwd(): string { return this.context()?.cwd ?? process.cwd(); }
  private get agentDir(): string { return agent.getAgentDir?.() ?? join(homedir(), '.pi', 'agent'); }
  get isOpen(): boolean { return !!this.split && !this.sidebar?.collapsed; }

  openChatHandles(): OpenSideChatHandle[] {
    if (!this.sidebar) return [];
    const out: OpenSideChatHandle[] = [];
    for (const tab of this.sidebar.openTabs) {
      if (!(tab instanceof ChatTab)) continue;
      const mgr = tab.session.sessionManager;
      out.push({
        id: mgr.getSessionId(),
        title: tab.title(),
        path: mgr.getSessionFile(),
        streaming: tab.session.isStreaming,
        entries: () => sideEntries(mgr),
      });
    }
    return out;
  }

  private statusConfig(): StatusLineConfig {
    const now = Date.now();
    if (!this.cachedStatus || now - this.cachedStatus.at > CACHE_TTL_MS) {
      this.cachedStatus = { at: now, config: loadStatusConfig(this.agentDir) };
    }
    return this.cachedStatus.config;
  }

  private gitBranch(): string | null {
    const now = Date.now();
    const cwd = this.cwd;
    if (!this.cachedBranch || this.cachedBranch.cwd !== cwd || now - this.cachedBranch.at > CACHE_TTL_MS) {
      this.cachedBranch = { at: now, cwd, branch: gitBranchFor(cwd) };
    }
    return this.cachedBranch.branch;
  }

  hookLinks(): void {
    if (this.originalOpenUrl || typeof this.tui.openUrl !== 'function') return;
    const original = this.tui.openUrl;
    this.originalOpenUrl = original;
    this.tui.openUrl = url => this.openLink(url);
  }

  /** Dim the center main-chat pane whenever the sidebar is expanded and focused, and time each frame of the split. */
  hookDimming(): void {
    if (this.originalResolveFakeCursors || typeof this.tui.resolveFakeCursors !== 'function') return;
    const original = this.tui.resolveFakeCursors.bind(this.tui);
    this.originalResolveFakeCursors = this.tui.resolveFakeCursors;
    const wrapper = (lines: string[]) => {
      const resolved = original(lines);
      if (this.disposed) return resolved;
      const split = this.split, sidebar = this.sidebar;
      let out = resolved;
      if (split && sidebar && !sidebar.collapsed && sidebar.focused && layoutRoot(this.tui) === split.root) {
        const { columns, sidebar: sidebarCols } = split.geometry;
        const splitX = columns - sidebarCols;
        const leftPeer = this.leftPeer();
        const leftCols = leftPeer?.isOpen() ? Math.max(0, Math.min(splitX, leftPeer.visibleCols())) : 0;
        // Most rows repeat from the last frame, so reuse their dimmed form instead of re-slicing them.
        const previous = this.dimmed?.leftCols === leftCols && this.dimmed.splitX === splitX && this.dimmed.columns === columns
          ? this.dimmed.rows : undefined;
        const rows = new Map<string, string>();
        out = resolved.map(line => {
          let dim = previous?.get(line) ?? rows.get(line);
          if (dim === undefined) dim = dimSpan(line, leftCols, splitX, columns);
          rows.set(line, dim);
          return dim;
        });
        this.dimmed = { leftCols, splitX, columns, rows };
      } else {
        this.dimmed = undefined;
      }
      const frame = this.frame;
      if (frame) {
        this.frame = undefined;
        const ms = performance.now() - frame.start;
        if (frame.base !== this.renderedBase) this.reflowMs = ms;
        else this.frameMs = ms;
        this.renderedBase = frame.base;
      }
      return out;
    };
    this.wrappedResolveFakeCursors = wrapper;
    this.tui.resolveFakeCursors = wrapper;
  }

  private openLink(href: string, from?: string): void {
    const targets = fileLinkTargets({ href, cwd: this.cwd, from });
    const fallback = this.originalOpenUrl;
    if (!targets.length) { fallback?.(href); return; }
    const open = async () => {
      for (const target of targets) if (await this.openFile(target)) return true;
      return false;
    };
    void open().catch(() => false).then(opened => { if (!opened) fallback?.(href); });
  }

  private maxSidebarCols(columns: number): number {
    const leftReserved = this.leftPeer()?.reservedCols() ?? 0;
    const byRatio = Math.floor(columns * 0.8);
    const byPeer = leftReserved > 0 ? Math.max(COLLAPSED_WIDTH + 1, columns - leftReserved - MIN_CENTER_COLS) : columns - 1;
    return Math.max(COLLAPSED_WIDTH + 1, Math.min(byRatio, byPeer, columns - 1));
  }

  private targetCols(collapsed: boolean): number {
    if (collapsed) return COLLAPSED_WIDTH;
    const columns = this.tui.terminal.columns;
    const wanted = Math.max(COLLAPSED_WIDTH + 1, Math.round(columns * this.settings.width));
    return Math.min(wanted, this.maxSidebarCols(columns));
  }

  /** The resting geometry for a sidebar `cols` wide: both panes laid out at the widths they occupy. */
  private settled(cols: number): SplitGeometry {
    const columns = this.tui.terminal.columns;
    const sidebar = Math.max(COLLAPSED_WIDTH, Math.min(columns - 1, Math.round(cols)));
    return { columns, sidebar, base: Math.max(1, columns - sidebar), pane: sidebar };
  }

  /** Read while laying out a frame; a terminal resize settles at the new width right away. */
  private geometry(): SplitGeometry {
    const split = this.split!;
    if (split.geometry.columns !== this.tui.terminal.columns) {
      this.cancelMotion();
      split.geometry = this.settled(this.targetCols(!!this.sidebar?.collapsed));
    }
    return split.geometry;
  }

  // Exact column widths: pi-tui splits grow space unevenly, so ratios drift.
  private layout(base: Component, sidebar: Sidebar): { root: SplitRoot; geometry: SplitGeometry } {
    const geometry = this.settled(this.targetCols(sidebar.collapsed));
    const root = new SplitRoot(
      base,
      sidebar,
      () => this.geometry(),
      () => sidebar.clearHover(),
      () => { if (!sidebar.collapsed && sidebar.focused) this.blur(); },
      () => { if (this.split) this.frame = { start: performance.now(), base: this.split.geometry.base }; },
      () => this.leftPeer()?.visibleCols() ?? 0,
    );
    return { root, geometry };
  }

  private cancelAnimation(): void {
    if (this.animTimer) { clearTimeout(this.animTimer); this.animTimer = undefined; }
  }

  private cancelSettle(): void {
    if (this.settleTimer) { clearTimeout(this.settleTimer); this.settleTimer = undefined; }
  }

  private cancelMotion(): void {
    this.cancelAnimation();
    this.cancelSettle();
  }

  private setGeometry(next: SplitGeometry): void {
    const split = this.split;
    if (!split || layoutRoot(this.tui) !== split.root) return;
    const g = split.geometry;
    if (g.columns === next.columns && g.sidebar === next.sidebar && g.base === next.base && g.pane === next.pane) return;
    const notifyPeer = g.base !== next.base || g.sidebar !== next.sidebar;
    split.geometry = next;
    if (notifyPeer) this.leftPeer()?.onPeerChange();
    this.tui.requestRender();
  }

  /** Put the sidebar edge at `cols` and lay both panes out at their final widths. */
  private applyCols(cols: number): void {
    this.setGeometry(this.settled(cols));
  }

  private relayout(): void {
    const sidebar = this.sidebar;
    if (!sidebar) return;
    this.cancelMotion();
    this.applyCols(this.targetCols(sidebar.collapsed));
  }

  /**
   * Ease-out cubic slide of the sidebar edge. Only the edge moves on each step; the main chat is re-wrapped once,
   * at the start when it grows (so the sidebar slides off finished text) and at the end when it shrinks (so the
   * sidebar slides over it). Opening and closing draw the expanded sidebar at its full width, clipped by the screen.
   */
  private animateTo(toCols: number): void {
    this.cancelMotion();
    const split = this.split;
    if (!split || layoutRoot(this.tui) !== split.root) return;
    const from = split.geometry;
    const to = this.settled(toCols);
    if (Math.abs(to.sidebar - from.sidebar) <= 2 || from.columns !== to.columns || this.frameMs > SLOW_FRAME_MS) {
      this.applyCols(toCols);
      return;
    }
    const sliding = from.sidebar === COLLAPSED_WIDTH || to.sidebar === COLLAPSED_WIDTH;
    const fullPane = Math.max(from.sidebar, to.sidebar);
    const base = to.base > from.base ? to.base : from.base;
    const at = (cols: number): SplitGeometry => ({ columns: to.columns, sidebar: cols, base, pane: sliding ? fullPane : cols });
    this.setGeometry(at(from.sidebar));
    // A growing chat re-wraps in the first frame; start the clock once it is on screen so the slide skips no steps.
    let started: number | undefined;
    let waits = 0;
    const step = () => {
      this.animTimer = undefined;
      if (!this.split || layoutRoot(this.tui) !== this.split.root) return;
      if (started === undefined) {
        if (this.renderedBase !== base && this.originalResolveFakeCursors && waits++ < 30) {
          this.animTimer = setTimeout(step, ANIM_STEP_MS / 2);
          return;
        }
        started = performance.now() - ANIM_STEP_MS;
      }
      const t = Math.min(1, (performance.now() - started) / ANIM_DURATION_MS);
      // Ease-out cubic: quick start, smooth settle.
      const eased = 1 - Math.pow(1 - t, 3);
      if (t >= 1 || this.frameMs > SLOW_FRAME_MS) { this.applyCols(toCols); return; }
      this.setGeometry(at(Math.round(from.sidebar + (to.sidebar - from.sidebar) * eased)));
      this.animTimer = setTimeout(step, ANIM_STEP_MS);
    };
    this.animTimer = setTimeout(step, 0);
  }

  private resize(width: number): void {
    const next = clampWidth(width);
    if (next === this.settings.width) return;
    this.settings.width = next;
    const sidebar = this.sidebar;
    if (sidebar && !sidebar.collapsed) this.animateTo(this.targetCols(false));
  }

  /**
   * Follow the pointer with the sidebar edge on every step. The sidebar re-wraps live; the main chat does too while
   * that is cheap, and otherwise keeps its width (covered or edged by blank space) until the pointer rests or lets go.
   */
  private dragTo(screenX: number): void {
    const split = this.split;
    if (!split) return;
    this.cancelAnimation();
    const columns = this.tui.terminal.columns;
    const max = this.maxSidebarCols(columns);
    const min = Math.min(max, Math.max(COLLAPSED_WIDTH + 1, Math.ceil(columns * 0.2)));
    const cols = Math.max(min, Math.min(max, columns - screenX));
    this.settings.width = clampWidth(cols / columns);
    const live = this.reflowMs <= LIVE_REFLOW_MS || split.geometry.columns !== columns;
    if (live) { this.cancelSettle(); this.applyCols(cols); return; }
    this.setGeometry({ columns, sidebar: cols, base: split.geometry.base, pane: cols });
    this.cancelSettle();
    this.settleTimer = setTimeout(() => { this.settleTimer = undefined; this.applyCols(cols); }, DRAG_SETTLE_MS);
  }

  private dragEnd(): void {
    this.cancelSettle();
    if (this.split) this.applyCols(this.split.geometry.sidebar);
    this.save();
  }

  /** Mount the sidebar (initially collapsed so the top-right chevron is always present). */
  mount(initialCollapsed = true): Sidebar | undefined {
    if (this.sidebar && this.split && layoutRoot(this.tui) === this.split.root) return this.sidebar;
    this.teardown();
    const base = layoutRoot(this.tui);
    if (!base) return undefined;
    const sidebar = new Sidebar({
      theme: this.theme,
      rows: () => this.tui.terminal.rows,
      requestRender: () => this.tui.requestRender(),
      blur: () => this.blur(),
      setCollapsed: collapsed => {
        if (collapsed) this.blur();
        this.animateTo(this.targetCols(collapsed));
      },
      launcher: () => this.launcher(),
      resizeBy: step => { this.resize(this.settings.width + step * WIDTH_STEP); this.save(); },
      dragTo: screenX => this.dragTo(screenX),
      dragEnd: () => this.dragEnd(),
      copy: text => { void Promise.resolve(agent.copyToClipboard?.(text)).catch(() => {}); },
      openUrl: url => this.openLink(url, sidebar.current instanceof FileTab ? sidebar.current.path : undefined),
      onHover: () => { if (this.leftPeer()?.clearHover()) this.tui.requestRender(); },
      initialCollapsed,
    });
    this.sidebar = sidebar;
    const built = this.layout(base, sidebar);
    const focused = this.tui.getFocusedComponent?.() ?? null;
    const leftSidebar = this.leftPeer()?.sidebarComponent();
    this.split = {
      root: built.root,
      base,
      returnFocus: focused && focused !== sidebar && focused !== leftSidebar ? focused : null,
      geometry: built.geometry,
    };
    this.dock().right = this.peer;
    this.tui.setLayoutRoot(this.split.root);
    this.leftPeer()?.onPeerChange();
    this.tui.requestRender();
    return sidebar;
  }

  private focus(): void {
    if (!this.sidebar) return;
    const current = this.tui.getFocusedComponent?.() ?? null;
    const leftSidebar = this.leftPeer()?.sidebarComponent();
    if (current && current !== this.sidebar && current !== leftSidebar && this.split) this.split.returnFocus = current;
    this.tui.setFocus(this.sidebar);
    this.tui.requestRender();
  }

  private blur(): void {
    const leftSidebar = this.leftPeer()?.sidebarComponent();
    const saved = this.split?.returnFocus;
    const target = (saved && saved !== this.sidebar && saved !== leftSidebar ? saved : null)
      ?? (this.split ? findFocusable(this.split.root.getBase(), leftSidebar) : null);
    if (target) this.tui.setFocus(target);
    else if (this.sidebar) this.sidebar.focused = false;
    this.tui.requestRender();
  }

  private launcher(): LauncherTab {
    const notify = (label: string, error: unknown) => { this.context()?.ui.notify(`${label}: ${errorMessage(error)}`, 'error'); };
    return new LauncherTab({
      cwd: this.cwd,
      mentioned: () => mentionedFiles(this.context()?.sessionManager.getBranch() ?? [], this.cwd),
      sideChats: () => listSideChats(this.context()?.sessionManager.getSessionFile()),
      newChat: () => { void this.newSideChat().catch(error => notify('Could not start a side chat', error)); },
      openChat: path => { void this.openSideChat(path).catch(error => notify('Could not open side chat', error)); },
      openFile: path => {
        void this.openFile({ path }).then(opened => {
          if (!opened) this.context()?.ui.notify(`Not a file: ${path}`, 'error');
        }).catch(error => notify('Could not preview', error));
      },
      requestRender: () => this.tui.requestRender(),
    });
  }

  async openFile(target: FileTarget): Promise<boolean> {
    const file = await loadFile(target, this.cwd);
    if (!file) return false;
    const sidebar = this.mount(false);
    if (!sidebar) return false;
    const open = sidebar.find(`file:${file.path}`);
    if (open instanceof FileTab) open.show(file);
    sidebar.show(open ?? new FileTab(file, {
      preferRendered: () => (this.settings.renderedChosen || this.settings.rendered) ? this.settings.rendered : undefined,
      onRenderedChange: rendered => { this.settings.rendered = rendered; this.settings.renderedChosen = true; this.save(); },
    }));
    this.focus();
    return true;
  }

  openLauncher(): boolean {
    const sidebar = this.mount(false);
    if (!sidebar) return false;
    sidebar.openLauncher();
    this.focus();
    return true;
  }

  private mainBridge(parentSessionId: string, parentFile: string | undefined): {
    readMain: () => MainThreadSnapshot;
    sendToMain: (content: string, mode: MainSendMode) => MainSendResult;
  } {
    const isParentActive = (ctx: ExtensionContext | undefined): ctx is ExtensionContext => {
      if (!ctx) return false;
      if (ctx.sessionManager.getSessionId() === parentSessionId) return true;
      return !!parentFile && ctx.sessionManager.getSessionFile() === parentFile;
    };
    const readMain = (): MainThreadSnapshot => {
      const ctx = this.context();
      if (isParentActive(ctx)) {
        return { entries: ctx.sessionManager.getBranch(), status: ctx.isIdle() ? 'idle' : 'working' };
      }
      return { entries: parentFile ? readSessionFileBranch(parentFile) : [], status: 'inactive' };
    };
    const sendToMain = (content: string, mode: MainSendMode): MainSendResult => {
      const ctx = this.context();
      if (!isParentActive(ctx)) {
        return { ok: false, delivered: 'error', message: 'The main pane is on a different session; switch back to the parent thread to send.' };
      }
      const busy = !ctx.isIdle();
      const deliverAs = mode === 'steer' ? 'steer' : 'followUp';
      try {
        this.sendUserMessage(content, { deliverAs });
      } catch (error) {
        return { ok: false, delivered: 'error', message: `Could not send to main thread: ${errorMessage(error)}` };
      }
      if (!busy) return { ok: true, delivered: 'sent', message: 'Sent to main thread.' };
      return mode === 'steer'
        ? { ok: true, delivered: 'steering', message: 'Sent to main thread (steering active turn).' }
        : { ok: true, delivered: 'queued', message: 'Queued for main thread after current turn.' };
    };
    return { readMain, sendToMain };
  }

  private source(): SideChatSource & { sendToMain: (content: string, mode: MainSendMode) => MainSendResult } {
    const ctx = this.context();
    if (!ctx) throw new Error('No active session.');
    const parentFile = ctx.sessionManager.getSessionFile();
    const parentSessionId = ctx.sessionManager.getSessionId();
    const { readMain, sendToMain } = this.mainBridge(parentSessionId, parentFile);
    return {
      cwd: ctx.cwd,
      agentDir: this.agentDir,
      parentFile,
      parentSessionId,
      leafId: ctx.sessionManager.getLeafId(),
      entries: ctx.sessionManager.getEntries(),
      readMain,
      sendToMain,
      model: ctx.model,
      thinkingLevel: this.thinking(),
    };
  }

  private chatTab(
    session: Awaited<ReturnType<typeof startSideChat>>,
    sendToMain: (content: string, mode: MainSendMode) => MainSendResult,
  ): ChatTab {
    const tab = new ChatTab(session, {
      theme: this.theme,
      tui: this.tui,
      cwd: this.cwd,
      requestRender: () => this.tui.requestRender(),
      statusConfig: () => this.statusConfig(),
      gitBranch: () => this.gitBranch(),
      copy: text => { void Promise.resolve(agent.copyToClipboard?.(text)).catch(() => {}); },
      sendToMain,
      onArchive: () => { this.sidebar?.closeKey(tab.key); },
      openFind: (chat, query) => { void this.findInSideChat(chat, query); },
      blur: () => { if (this.sidebar?.focused && this.sidebar.current === tab) this.blur(); },
    });
    return tab;
  }

  /** Put the split layout back and give the sidebar focus, after a fullscreen view used the screen. */
  private restoreSplit(): void {
    const split = this.split, sidebar = this.sidebar;
    if (!split || !sidebar) return;
    if (layoutRoot(this.tui) !== split.root) this.tui.setLayoutRoot(split.root);
    if (this.tui.getFocusedComponent?.() !== sidebar) this.tui.setFocus(sidebar);
    this.tui.requestRender();
  }

  /**
   * Show a view over the whole screen from the sidebar, the way the main chat's fullscreen viewers do, then put the
   * split layout and sidebar focus back however it closed. Views that can, take over the layout root while open.
   */
  async fullscreen<T>(
    create: (tui: TUI, theme: Theme, done: (result: T) => void) => Component & { takeOverScreen?(tui: TUI): boolean },
  ): Promise<T | undefined> {
    const ctx = this.context();
    if (!ctx?.hasUI || !layoutRoot(this.tui)) throw new Error('This needs fullscreen mode.');
    try {
      return await ctx.ui.custom<T>((tui, theme, _keybindings, done) => {
        const view = create(tui, theme, done);
        view.takeOverScreen?.(tui);
        return view;
      }, { overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left', margin: 0 } });
    } finally {
      this.restoreSplit();
    }
  }

  /**
   * Ctrl+F or `/find` in a side chat: the main chat's search viewer over this side chat's own messages.
   * Esc returns to the side chat; Enter also scrolls the side chat to where the viewer was.
   */
  async findInSideChat(tab: ChatTab, query?: string): Promise<void> {
    const transcript = tab.findTranscript();
    const users = transcript.items.filter(item => item.kind === 'user').length;
    let stay: { spot: TranscriptSpot | undefined; width: number } | undefined;
    try {
      await this.fullscreen<void>((tui, theme, done) => new ThreadTranscript({
        title: tab.title(), transcript, theme, tui, cwd: this.cwd, done: () => done(), rows: () => tui.terminal.rows,
        heading: 'Side chat', startAtEnd: true, search: query, toggleThinkingOnCtrlT: true,
        description: `${users} user message${users === 1 ? '' : 's'} · read-only`,
        onStay: spot => { stay = { spot, width: tui.terminal.columns }; },
      }));
    } catch (error) {
      this.context()?.ui.notify(`Could not open search: ${errorMessage(error)}`, 'error');
      return;
    }
    if (stay && this.sidebar?.find(tab.key) === tab) tab.stayAt(stay.spot, stay.width);
  }

  async newSideChat(message?: string): Promise<boolean> {
    const sidebar = this.mount(false);
    if (!sidebar) return false;
    const src = this.source();
    const tab = this.chatTab(await startSideChat(src), src.sendToMain);
    sidebar.show(tab);
    this.focus();
    if (message) void tab.send(message);
    return true;
  }

  async openSideChat(path: string): Promise<boolean> {
    const sidebar = this.mount(false);
    if (!sidebar) return false;
    const open = sidebar.find(`chat:${path}`);
    if (open) {
      sidebar.show(open);
    } else {
      const src = this.source();
      sidebar.show(this.chatTab(await resumeSideChat(path, src), src.sendToMain));
    }
    this.focus();
    return true;
  }

  /** Ctrl+Alt+B: expand & focus the sidebar, focus it, or collapse it when it already has focus. */
  toggle(): boolean {
    const sidebar = this.mount(true);
    if (!sidebar) return false;
    if (sidebar.collapsed) { sidebar.expand(); this.focus(); }
    else if (sidebar.focused) sidebar.setCollapsed(true);
    else this.focus();
    return true;
  }

  /** Ctrl+/: switch focus between the main chat and the sidebar (expanding if collapsed). */
  switchPane(): boolean {
    const sidebar = this.mount(true);
    if (!sidebar) return false;
    if (sidebar.collapsed) { sidebar.expand(); this.focus(); }
    else if (sidebar.focused) this.blur();
    else this.focus();
    return true;
  }

  private teardown(): void {
    this.cancelMotion();
    this.frame = undefined;
    this.renderedBase = undefined;
    this.dimmed = undefined;
    const split = this.split, sidebar = this.sidebar;
    this.split = undefined;
    this.sidebar = undefined;
    const dock = this.dock();
    if (dock.right === this.peer) dock.right = undefined;
    if (!split || !sidebar) return;
    const currentBase = split.root.getBase();
    if (layoutRoot(this.tui) === split.root) this.tui.setLayoutRoot(currentBase);
    if (this.tui.getFocusedComponent?.() === sidebar || sidebar.focused) {
      const leftSidebar = dock.left?.sidebarComponent();
      const target = (split.returnFocus && split.returnFocus !== leftSidebar ? split.returnFocus : null)
        ?? findFocusable(currentBase, leftSidebar);
      if (target) this.tui.setFocus(target);
    }
    sidebar.dispose();
    dock.left?.onPeerChange();
    this.tui.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    this.teardown();
    if (this.originalOpenUrl) this.tui.openUrl = this.originalOpenUrl;
    this.originalOpenUrl = undefined;
    if (this.originalResolveFakeCursors && this.tui.resolveFakeCursors === this.wrappedResolveFakeCursors) {
      this.tui.resolveFakeCursors = this.originalResolveFakeCursors;
    }
    this.originalResolveFakeCursors = undefined;
    this.wrappedResolveFakeCursors = undefined;
  }
}

export interface SidebarFeatureOptions { settingsPath?: string; sessionsDir?: string }

export default function sidebar(pi: ExtensionAPI, options: SidebarFeatureOptions = {}): void {
  let controller: SidebarController | undefined;
  let context: ExtensionContext | undefined;
  const agentDir = agent.getAgentDir?.() ?? join(homedir(), '.pi', 'agent');
  const settingsPath = options.settingsPath ?? join(agentDir, 'pi-qol', 'sidebar.json');
  const sessionsRoot = options.sessionsDir ?? (options.settingsPath ? undefined : join(agentDir, 'sessions'));
  const settings = loadSettings(settingsPath);
  const orphanSweeper = createOrphanSweeper({ sessionsRoot });

  let autocompleteWired = false;
  const getSideChats = () => collectSideChats(
    controller?.openChatHandles() ?? [],
    context?.sessionManager.getSessionFile(),
  );

  // Extensions get the TUI only through UI factories. An empty widget hands it over, then goes away.
  const attach = (ctx: ExtensionContext) => {
    context = ctx;
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    if (!autocompleteWired && typeof ctx.ui.addAutocompleteProvider === 'function') {
      autocompleteWired = true;
      ctx.ui.addAutocompleteProvider(base => wrapWithSideAutocomplete(base, getSideChats));
    }
    if (controller) return;
    ctx.ui.setWidget('pi-qol-sidebar', (tui, theme) => {
      if (!controller && layoutRoot(tui)) {
        controller = new SidebarController(
          tui as Viewport,
          theme,
          () => context,
          () => pi.getThinkingLevel(),
          (content, opts) => pi.sendUserMessage(content, opts),
          settings,
          () => saveSettings(settingsPath, settings),
        );
        controller.hookLinks();
        controller.hookDimming();
        controller.mount(true);
      }
      queueMicrotask(() => ctx.ui.setWidget('pi-qol-sidebar', undefined));
      return { render: () => [], invalidate() {} };
    });
  };

  const ready = (ctx: ExtensionContext): SidebarController | undefined => {
    attach(ctx);
    if (!controller) ctx.ui.notify('The sidebar needs fullscreen mode.', 'error');
    return controller;
  };

  pi.registerTool(createReadSideChatTool(getSideChats));

  pi.on('session_start', (_event, ctx) => {
    orphanSweeper.schedule(ctx.sessionManager.getSessionFile());
    attach(ctx);
  });
  pi.on('session_shutdown', () => {
    orphanSweeper.cancel();
    controller?.dispose();
    controller = undefined;
    context = undefined;
    autocompleteWired = false;
  });
  pi.on('before_agent_start', async (event, ctx) => {
    context = ctx;
    const guidelines = (event as { systemPromptOptions?: { promptGuidelines?: string[] } }).systemPromptOptions?.promptGuidelines;
    if (Array.isArray(guidelines) && !guidelines.includes(LINK_GUIDELINE)) guidelines.push(LINK_GUIDELINE);
    if ('prompt' in event && typeof event.prompt === 'string' && event.prompt.includes('@side:')) {
      const mentioned = resolveSideMentions(event.prompt, await getSideChats());
      if (mentioned.length) {
        const refs = mentioned.map(c => JSON.stringify(c.id)).join(', ');
        return {
          message: {
            customType: 'pi-qol-side-mention',
            content: `Before answering, call read_side_chat for each side_chat in [${refs}].`,
            display: false,
          },
        };
      }
    }
  });

  pi.registerShortcut(SIDEBAR_SHORTCUT, {
    description: 'Show or hide the sidebar',
    handler: async (ctx) => { ready(ctx)?.toggle(); },
  });

  pi.registerShortcut(SIDEBAR_SWITCH_SHORTCUT, {
    description: 'Switch focus between chat and sidebar',
    handler: async (ctx) => { ready(ctx)?.switchPane(); },
  });

  pi.registerCommand('preview', {
    description: 'Show a file in the sidebar',
    handler: async (args, ctx) => {
      const text = args.trim();
      const sidebar = ready(ctx);
      if (!sidebar) return;
      if (!text) { sidebar.openLauncher(); return; }
      const target = parseFileLink(text, ctx.cwd);
      try {
        if (!target || !await sidebar.openFile(target)) ctx.ui.notify(`Not a file: ${text}`, 'error');
      } catch (error) {
        ctx.ui.notify(`Could not preview: ${errorMessage(error)}`, 'error');
      }
    },
  });

  pi.registerCommand('side', {
    description: 'Start a side chat in the sidebar',
    handler: async (args, ctx) => {
      const sidebar = ready(ctx);
      if (!sidebar) return;
      try { await sidebar.newSideChat(args.trim() || undefined); } catch (error) {
        ctx.ui.notify(`Could not start a side chat: ${errorMessage(error)}`, 'error');
      }
    },
  });
}
