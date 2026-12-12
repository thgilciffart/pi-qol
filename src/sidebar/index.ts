import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { HStack, type Component, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { layoutRoot } from '../thread-transcript.ts';
import { ChatTab } from './chat-tab.ts';
import { FileTab } from './file-tab.ts';
import { loadFile } from './files.ts';
import { LauncherTab } from './launcher-tab.ts';
import { LINK_GUIDELINE, mentionedFiles, parseFileLink, type FileTarget } from './links.ts';
import { clampWidth, loadSettings, saveSettings, WIDTH_STEP, type SidebarSettings } from './settings.ts';
import { listSideChats, resumeSideChat, startSideChat, type SideChatSource } from './side-chat.ts';
import { COLLAPSED_WIDTH, Sidebar } from './sidebar.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

export const SIDEBAR_SHORTCUT = 'ctrl+alt+b';

type Viewport = TUI & {
  setLayoutRoot(component: Component | undefined): void;
  getFocusedComponent?(): Component | null;
  openUrl?: (url: string) => void;
};

/** Owns the sidebar, the split layout, and the link hook for one TUI. */
class SidebarController {
  private sidebar?: Sidebar;
  private split?: { root: Component; base: Component; returnFocus: Component | null };
  private builtFor = 0;
  private originalOpenUrl?: (url: string) => void;

  constructor(private tui: Viewport, private theme: Theme, private context: () => ExtensionContext | undefined,
    private thinking: () => SideChatSource['thinkingLevel'], private settings: SidebarSettings, private save: () => void) {}

  private get cwd(): string { return this.context()?.cwd ?? process.cwd(); }
  get isOpen(): boolean { return !!this.split; }

  hookLinks(): void {
    if (this.originalOpenUrl || typeof this.tui.openUrl !== 'function') return;
    const original = this.tui.openUrl;
    this.originalOpenUrl = original;
    this.tui.openUrl = url => {
      if (!parseFileLink(url, this.cwd)) { original(url); return; }
      void this.openLink(url).then(opened => { if (!opened) original(url); }).catch(() => original(url));
    };
  }

  /** A relative link inside a previewed file points next to it; otherwise into the project. */
  private async openLink(url: string): Promise<boolean> {
    const here = parseFileLink(url, this.cwd);
    if (here && await this.openFile(here)) return true;
    const from = this.sidebar?.current instanceof FileTab ? this.sidebar.current.path : undefined;
    const nearby = from && parseFileLink(url, dirname(from));
    return nearby ? this.openFile(nearby) : false;
  }

  // Exact column widths: pi-tui splits grow space unevenly, so ratios drift.
  private layout(base: Component, sidebar: Sidebar): HStack {
    const columns = this.tui.terminal.columns;
    const width = sidebar.collapsed ? COLLAPSED_WIDTH : Math.round(columns * this.settings.width);
    this.builtFor = columns;
    return new HStack([
      { component: base, basis: columns - width, grow: 1, shrink: 1, minSize: 0 },
      { component: sidebar, basis: width, grow: 0, shrink: 0, minSize: 0 },
    ]);
  }

  private relayout(): void {
    const split = this.split, sidebar = this.sidebar;
    if (!split || !sidebar || layoutRoot(this.tui) !== split.root) return;
    split.root = this.layout(split.base, sidebar);
    this.tui.setLayoutRoot(split.root);
    this.tui.requestRender();
  }

  /** Rebuild after the terminal changes width. Called while drawing, so it waits a tick. */
  private fitToTerminal(): void {
    if (!this.split || this.tui.terminal.columns === this.builtFor) return;
    this.builtFor = this.tui.terminal.columns;
    queueMicrotask(() => this.relayout());
  }

  private resize(width: number): void {
    const next = clampWidth(width);
    if (next === this.settings.width) return;
    this.settings.width = next;
    this.relayout();
  }

  /** Create the sidebar and split the screen, unless already open. Returns false outside fullscreen mode. */
  private ensure(): Sidebar | undefined {
    if (this.sidebar && this.split && layoutRoot(this.tui) === this.split.root) return this.sidebar;
    this.close();
    const base = layoutRoot(this.tui);
    if (!base) return undefined;
    const sidebar = new Sidebar({
      theme: this.theme,
      rows: () => { this.fitToTerminal(); return this.tui.terminal.rows; },
      requestRender: () => this.tui.requestRender(),
      blur: () => this.blur(),
      closed: () => this.close(),
      setCollapsed: collapsed => {
        this.relayout();
        if (collapsed) this.blur();
      },
      launcher: () => this.launcher(),
      resizeBy: step => { this.resize(this.settings.width + step * WIDTH_STEP); this.save(); },
      dragTo: screenX => this.resize((this.tui.terminal.columns - screenX) / this.tui.terminal.columns),
      dragEnd: () => this.save(),
      copy: text => { void Promise.resolve(agent.copyToClipboard?.(text)).catch(() => {}); },
      openUrl: url => { this.tui.openUrl?.(url); },
    });
    this.sidebar = sidebar;
    this.split = { root: this.layout(base, sidebar), base, returnFocus: this.tui.getFocusedComponent?.() ?? null };
    this.tui.setLayoutRoot(this.split.root);
    return sidebar;
  }

  private focus(): void {
    if (this.sidebar) this.tui.setFocus(this.sidebar);
    this.tui.requestRender();
  }

  private blur(): void {
    if (this.split?.returnFocus) this.tui.setFocus(this.split.returnFocus);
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
    const sidebar = this.ensure();
    if (!sidebar) return false;
    const open = sidebar.find(`file:${file.path}`);
    if (open instanceof FileTab) open.show(file);
    sidebar.show(open ?? new FileTab(file, {
      preferRendered: () => this.settings.rendered,
      onRenderedChange: rendered => { this.settings.rendered = rendered; this.save(); },
    }));
    this.focus();
    return true;
  }

  openLauncher(): boolean {
    const sidebar = this.ensure();
    if (!sidebar) return false;
    sidebar.openLauncher();
    this.focus();
    return true;
  }

  private source(): SideChatSource {
    const ctx = this.context();
    if (!ctx) throw new Error('No active session.');
    return {
      cwd: ctx.cwd,
      agentDir: agent.getAgentDir?.() ?? join(homedir(), '.pi', 'agent'),
      parentFile: ctx.sessionManager.getSessionFile(),
      leafId: ctx.sessionManager.getLeafId(),
      entries: ctx.sessionManager.getEntries(),
      model: ctx.model,
      thinkingLevel: this.thinking(),
    };
  }

  private chatTab(session: Awaited<ReturnType<typeof startSideChat>>): ChatTab {
    return new ChatTab(session, { theme: this.theme, tui: this.tui, cwd: this.cwd, requestRender: () => this.tui.requestRender() });
  }

  async newSideChat(message?: string): Promise<boolean> {
    const sidebar = this.ensure();
    if (!sidebar) return false;
    const tab = this.chatTab(await startSideChat(this.source()));
    sidebar.show(tab);
    sidebar.closeKey('launcher');
    this.focus();
    if (message) void tab.send(message);
    return true;
  }

  async openSideChat(path: string): Promise<boolean> {
    const sidebar = this.ensure();
    if (!sidebar) return false;
    const open = sidebar.find(`chat:${path}`);
    sidebar.show(open ?? this.chatTab(await resumeSideChat(path, this.source())));
    sidebar.closeKey('launcher');
    this.focus();
    return true;
  }

  /** Ctrl+Alt+B: open the sidebar, focus it, or collapse it when it already has focus. */
  toggle(): boolean {
    const sidebar = this.sidebar && this.split && layoutRoot(this.tui) === this.split.root ? this.sidebar : undefined;
    if (!sidebar) return this.openLauncher();
    if (sidebar.collapsed) { sidebar.setCollapsed(false); this.focus(); }
    else if (sidebar.focused) sidebar.setCollapsed(true);
    else this.focus();
    return true;
  }

  close(): void {
    const split = this.split, sidebar = this.sidebar;
    this.split = undefined;
    this.sidebar = undefined;
    if (!split || !sidebar) return;
    if (layoutRoot(this.tui) === split.root) this.tui.setLayoutRoot(split.base);
    if (split.returnFocus) this.tui.setFocus(split.returnFocus);
    sidebar.dispose();
    this.tui.requestRender();
  }

  dispose(): void {
    this.close();
    if (this.originalOpenUrl) this.tui.openUrl = this.originalOpenUrl;
    this.originalOpenUrl = undefined;
  }
}

export interface SidebarFeatureOptions { settingsPath?: string }

export default function sidebar(pi: ExtensionAPI, options: SidebarFeatureOptions = {}): void {
  let controller: SidebarController | undefined;
  let context: ExtensionContext | undefined;
  const settingsPath = options.settingsPath ?? join(agent.getAgentDir?.() ?? join(homedir(), '.pi', 'agent'), 'pi-qol', 'sidebar.json');
  const settings = loadSettings(settingsPath);

  // Extensions get the TUI only through UI factories. An empty widget hands it over, then goes away.
  const attach = (ctx: ExtensionContext) => {
    context = ctx;
    if (controller || !ctx.hasUI || ctx.mode !== 'tui') return;
    ctx.ui.setWidget('pi-qol-sidebar', (tui, theme) => {
      if (!controller && layoutRoot(tui)) {
        controller = new SidebarController(tui as Viewport, theme, () => context, () => pi.getThinkingLevel(), settings,
          () => saveSettings(settingsPath, settings));
        controller.hookLinks();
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

  pi.on('session_start', (_event, ctx) => { attach(ctx); });
  pi.on('session_shutdown', () => { controller?.dispose(); controller = undefined; context = undefined; });
  pi.on('before_agent_start', (event, ctx) => {
    context = ctx;
    const guidelines = (event as { systemPromptOptions?: { promptGuidelines?: string[] } }).systemPromptOptions?.promptGuidelines;
    if (Array.isArray(guidelines) && !guidelines.includes(LINK_GUIDELINE)) guidelines.push(LINK_GUIDELINE);
  });

  pi.registerShortcut(SIDEBAR_SHORTCUT, {
    description: 'Show or hide the sidebar',
    handler: async (ctx) => { ready(ctx)?.toggle(); },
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
