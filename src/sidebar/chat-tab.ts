import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { AgentSession, ExtensionCommandContext, SessionTreeNode, Theme } from '@earendil-works/pi-coding-agent';
import { Editor, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi,
  type Component, type EditorTheme, type Focusable, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { defaultConfig, type StatusLineConfig } from '../status-line/config.ts';
import { computeUsage } from '../status-line/data.ts';
import { renderStatusLine, type StatusSnapshot } from '../status-line/render.ts';
import { ItemRenderer, transcriptFromEntries, type Transcript, type TranscriptItem, type TranscriptSpot } from '../thread-transcript.ts';
import { planTrim, trimSession, type TrimEntry, type TrimMode } from '../trim.ts';
import { buildSideAutocomplete, handleSideCommand } from './chat-commands.ts';
import { ScrollBody } from './scroll-body.ts';
import { archiveSideChat, discardIfEmpty, SIDE_CHAT_ENTRY, sideEntries, type MainSendMode, type MainSendResult } from './side-chat.ts';
import { formatHints, paintBg } from './style.ts';
import type { SidebarTab } from './tab.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

const TITLE_LENGTH = 24;
const CANCEL_LABEL = ' Cancel ';
const ARCHIVE_LABEL = ' Archive ';
const ARCHIVE_BTN_START = CANCEL_LABEL.length + 2;
const BOTTOM_SENTINEL = '\x00PI_QOL_SIDE_EDITOR_BOTTOM\x00';
/** Pi's interactive mode treats two Esc presses this close together as a double Esc. */
export const DOUBLE_ESCAPE_MS = 500;

type TreeSelector = InstanceType<typeof PiAgent.TreeSelectorComponent>;
type TreeFilterMode = ReturnType<AgentSession['settingsManager']['getTreeFilterMode']>;
type DoubleEscapeAction = ReturnType<AgentSession['settingsManager']['getDoubleEscapeAction']>;

/**
 * Anything drawn over the side chat body that takes keys until it closes: Pi's tree selector, a choice list, and
 * whatever comes next. Panels stack; the top one gets input, and closing it (Esc, by convention) uncovers the one below.
 */
export interface SidePanel {
  /** Names the panel for callers and tests, such as 'tree' or 'trim'. */
  readonly kind: string;
  /** Exactly `height` rows of at most `width` columns. */
  render(width: number, height: number, theme: Theme): string[];
  handleInput(data: string): void;
  hints(theme: Theme): string;
  setFocused?(focused: boolean): void;
  wheel?(delta: number): void;
  dispose?(): void;
}

const fill = (rows: string[], width: number, height: number) => {
  const out = rows.slice(0, height).map(line => truncateToWidth(line, width));
  while (out.length < height) out.push('');
  return out;
};

/** A titled vertical list: ↑/↓ (or Tab) choose, Enter picks, Esc or Ctrl+C cancels. */
export class ChoicePanel implements SidePanel {
  private index = 0;
  constructor(readonly kind: string, private options: {
    title: string;
    choices: string[];
    onPick: (index: number) => void;
    onCancel: () => void;
    pickLabel?: string;
    cancelLabel?: string;
  }) {}

  get selected(): number { return this.index; }

  private move(step: number): void {
    const count = this.options.choices.length;
    if (count) this.index = (this.index + step + count) % count;
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) this.options.onCancel();
    else if (matchesKey(data, 'up') || matchesKey(data, 'shift+tab')) this.move(-1);
    else if (matchesKey(data, 'down') || matchesKey(data, 'tab')) this.move(1);
    else if (matchesKey(data, 'enter') && this.options.choices.length) this.options.onPick(this.index);
  }

  wheel(delta: number): void { this.move(Math.sign(delta)); }

  render(width: number, height: number, theme: Theme): string[] {
    const rows = [...wrapTextWithAnsi(theme.fg('text', this.options.title), width), ''];
    this.options.choices.forEach((choice, at) => {
      const line = `${at === this.index ? '› ' : '  '}${choice}`;
      rows.push(at === this.index ? paintBg(theme, 'selectedBg', theme.fg('text', line)) : theme.fg('muted', line));
    });
    return fill(rows, width, height);
  }

  hints(theme: Theme): string {
    return formatHints(theme, [['↑/↓', 'choose'], ['enter', this.options.pickLabel ?? 'pick'], ['esc', this.options.cancelLabel ?? 'cancel']]);
  }
}

/**
 * Hosts a Pi TUI component (such as `TreeSelectorComponent`) in the side chat body. `intercept` sees keys first;
 * `rows` exposes the component's flexible height so the panel can fit it to the rows it is given.
 */
export class ComponentPanel implements SidePanel {
  constructor(readonly kind: string, readonly component: Component & Partial<Focusable>, private options: {
    hints: [string, string][];
    intercept?: (data: string) => boolean;
    rows?: { get(): number; set(rows: number): void };
    /** Turn the mouse wheel into these keys (for list components). */
    wheelKeys?: [up: string, down: string];
  }) {}

  handleInput(data: string): void {
    if (this.options.intercept?.(data)) return;
    this.component.handleInput?.(data);
  }

  setFocused(focused: boolean): void {
    if ('focused' in this.component) this.component.focused = focused;
  }

  wheel(delta: number): void {
    const keys = this.options.wheelKeys;
    if (!keys) return;
    for (let i = 0; i < Math.min(5, Math.abs(delta)); i++) this.handleInput(delta < 0 ? keys[0] : keys[1]);
  }

  render(width: number, height: number): string[] {
    let rows = this.component.render(width);
    const flex = this.options.rows;
    if (flex && rows.length !== height) {
      const next = Math.max(1, flex.get() + height - rows.length);
      if (next !== flex.get()) { flex.set(next); rows = this.component.render(width); }
    }
    return fill(rows, width, height);
  }

  hints(theme: Theme): string { return formatHints(theme, this.options.hints); }

  dispose(): void { this.setFocused(false); }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The side chat's own part of the session tree: the subtree under its start marker, so /tree cannot leave the side chat. */
export function sideTree(roots: SessionTreeNode[]): SessionTreeNode[] {
  const stack = [...roots];
  let marker: SessionTreeNode | undefined;
  while (stack.length) {
    const node = stack.pop()!;
    if (node.entry.type === 'custom' && (node.entry as { customType?: string }).customType === SIDE_CHAT_ENTRY) marker = node;
    stack.push(...node.children);
  }
  return marker ? [marker] : roots;
}

/** Where Pi's tree navigation leaves the leaf: user and custom messages go back to their parent (and into the editor). */
function navigationLeaf(entry: { type: string; id: string; parentId: string | null }): string | null {
  return entry.type === 'custom_message' || (entry.type === 'message' && (entry as { message?: { role?: string } }).message?.role === 'user')
    ? entry.parentId : entry.id;
}

function entryPreview(entry: TrimEntry & Record<string, unknown>): string {
  const message = entry.message as { role?: string; content?: unknown } | undefined;
  const content = message?.content ?? entry.content ?? entry.summary;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(block => (block as { text?: unknown }).text).filter(item => typeof item === 'string').join(' ') : '';
  const line = text.replace(/\s+/g, ' ').trim();
  const who = message?.role ?? entry.type;
  return `${who}${line ? `: ${line.length > 48 ? `${line.slice(0, 47)}…` : line}` : ''}`;
}

function editorTheme(theme: Theme): EditorTheme {
  let selectList: EditorTheme['selectList'];
  try {
    selectList = agent.getSelectListTheme?.() ?? {
      selectedPrefix: t => theme.fg('accent', t),
      selectedText: t => theme.bg('selectedBg', theme.fg('text', t)),
      description: t => theme.fg('dim', t),
      scrollInfo: t => theme.fg('dim', t),
      noMatch: t => theme.fg('dim', t),
    };
  } catch {
    selectList = {
      selectedPrefix: t => theme.fg('accent', t),
      selectedText: t => theme.bg('selectedBg', theme.fg('text', t)),
      description: t => theme.fg('dim', t),
      scrollInfo: t => theme.fg('dim', t),
      noMatch: t => theme.fg('dim', t),
    };
  }
  return { borderColor: text => theme.fg('borderMuted', text), selectList };
}

/** Pi-native bordered multiline editor matching the main chat (thinking-level / bash-mode border + upward autocomplete popup). */
class SideEditor extends Editor {
  private lastBottom = '';

  constructor(
    tui: TUI,
    private uiTheme: Theme,
    private borderStyle: () => (str: string) => string,
    private isWorking: () => boolean,
  ) {
    super(tui, editorTheme(uiTheme), { paddingX: 1, autocompleteMaxVisible: 6 });
  }

  private paintBorder(str: string): string {
    return this.borderStyle()(str);
  }

  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    const left = this.isWorking() ? ' Working… ' : '';
    const right = hiddenLineCount > 0 ? ` ↑ ${hiddenLineCount} more ` : '';
    const fill = Math.max(0, width - visibleWidth(left) - visibleWidth(right));
    const leftPart = left ? this.uiTheme.fg('accent', left) : '';
    const rightPart = right ? this.uiTheme.fg('dim', right) : '';
    return truncateToWidth(leftPart + this.paintBorder('─'.repeat(fill)) + rightPart, width);
  }

  protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
    const right = hiddenLineCount > 0 ? ` ↓ ${hiddenLineCount} more ` : '';
    const fill = Math.max(0, width - visibleWidth(right));
    this.lastBottom = truncateToWidth(this.paintBorder('─'.repeat(fill)) + (right ? this.uiTheme.fg('dim', right) : ''), width);
    return BOTTOM_SENTINEL;
  }

  renderParts(width: number): { box: string[]; popup: string[] } {
    this.borderColor = this.borderStyle();
    const raw = super.render(width);
    const split = raw.indexOf(BOTTOM_SENTINEL);
    const top = raw[0] ?? this.paintBorder('─'.repeat(width));
    const bodyLines = (split > 0 ? raw.slice(1, split) : raw.slice(1)).map(line => truncateToWidth(line, width));
    const popup = split >= 0 ? raw.slice(split + 1) : [];
    return { box: [top, ...bodyLines, this.lastBottom || this.paintBorder('─'.repeat(width))], popup };
  }
}

export interface ChatTabOptions {
  theme: Theme;
  tui: TUI;
  cwd: string;
  requestRender: () => void;
  statusConfig?: () => StatusLineConfig;
  gitBranch?: () => string | null;
  copy?: (text: string) => void;
  sendToMain?: (content: string, mode: MainSendMode) => MainSendResult;
  onArchive?: () => void;
  /** Open the fullscreen search viewer on this chat (Ctrl+F, `/find`). Without it, search is unavailable. */
  openFind?: (tab: ChatTab, query?: string) => void;
  /** Return focus to the main chat. A single Esc on an idle, empty side chat calls this once the double-Esc window passes. */
  blur?: () => void;
  /** Clock and timer, replaceable in tests. */
  now?: () => number;
  schedule?: (run: () => void, ms: number) => () => void;
}

/** A full Codex-style side chat: multiline Editor with slash commands & @file autocomplete, !bash, status line, and Ctrl+C archive. */
export class ChatTab implements SidebarTab {
  private readonly view = new ScrollBody({ follow: true });
  private editor: SideEditor;
  private items: ItemRenderer;
  private shown: string[] = [];
  private streaming?: unknown;
  private notice?: { text: string; isError: boolean };
  private builtFor = -1;
  private dirty = true;
  private cachedUsage = computeUsage([]);
  private usageDirty = true;
  private hasFocus = false;
  private hasHistory = false;
  private archiveChoice?: 'cancel' | 'archive';
  private archiveHover?: 'cancel' | 'archive';
  private archiveButtonsRow = 2;
  private backToBottomRow = -1;
  private backToBottomHover = false;
  private archived = false;
  private panels: SidePanel[] = [];
  private lastHeight = 20;
  /** First body row of each user message, from the last build. */
  private userStarts: number[] = [];
  private escArmedAt = 0;
  private cancelEscTimer?: () => void;
  private unsubscribe: () => void;

  constructor(readonly session: AgentSession, private options: ChatTabOptions) {
    this.editor = new SideEditor(
      options.tui,
      options.theme,
      () => this.editorBorderColor(),
      () => this.session.isStreaming,
    );
    this.editor.setAutocompleteProvider(buildSideAutocomplete(session, options.cwd));
    this.editor.onSubmit = text => {
      this.editor.setText('');
      void this.send(text);
    };
    this.items = new ItemRenderer(options);
    this.unsubscribe = session.subscribe(event => {
      const type = (event as { type: string }).type;
      if (type === 'message_update') this.streaming = (event as { message?: unknown }).message;
      else if (type === 'message_end' || type === 'agent_end') this.streaming = undefined;
      this.dirty = true;
      this.usageDirty = true;
      options.requestRender();
    });
  }

  get key(): string { return `chat:${this.session.sessionManager.getSessionFile() ?? this.session.sessionManager.getSessionId()}`; }
  get isConfirmingArchive(): boolean { return this.archiveChoice !== undefined; }
  /** The panel covering the chat and taking keys, if any. */
  get panel(): SidePanel | undefined { return this.panels.at(-1); }
  get isTreeOpen(): boolean { return this.panels.some(panel => panel.kind === 'tree'); }
  get isConfirmingTrim(): boolean { return this.panel?.kind === 'trim'; }
  /** The scroll area, or none while a dialog or panel covers it (so drag-selection never copies hidden rows). */
  get body(): ScrollBody | undefined { return this.archiveChoice || this.panel ? undefined : this.view; }
  get scrollBody(): ScrollBody { return this.view; }
  title(): string { return this.session.sessionManager.getSessionName() ?? 'Side chat'; }

  setFocused(focused: boolean): void {
    this.hasFocus = focused;
    if (!focused) this.disarmEscape();
    this.editor.focused = focused && !this.archiveChoice && !this.panel;
    this.panel?.setFocused?.(focused);
  }

  private editorBorderColor(): (str: string) => string {
    const { theme } = this.options;
    if (this.editor?.getText().trimStart().startsWith('!')) return str => theme.fg('bashMode', str);
    try {
      if (typeof theme.getThinkingBorderColor === 'function') {
        return theme.getThinkingBorderColor(this.session.thinkingLevel);
      }
    } catch {}
    return str => theme.fg('borderMuted', str);
  }

  private setNotice(text: string, isError = false): void {
    this.notice = text ? { text, isError } : undefined;
    this.options.requestRender();
  }

  private openArchive(): void {
    this.archiveChoice = 'cancel';
    this.archiveHover = undefined;
    this.editor.focused = false;
    this.options.requestRender();
  }

  async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    this.notice = undefined;
    this.editor.addToHistory(message);
    this.hasHistory = true;

    const handled = await handleSideCommand(message, {
      session: this.session,
      cwd: this.options.cwd,
      notify: (msg, isError) => this.setNotice(msg, isError),
      copyText: content => { this.options.copy?.(content); },
      openArchive: () => this.openArchive(),
      allText: () => this.copyAll(),
      sendToMain: this.options.sendToMain,
      openFind: this.options.openFind ? query => this.openFind(query) : undefined,
      openTree: () => this.openTree(),
    });
    if (handled) {
      this.dirty = true;
      this.options.requestRender();
      return;
    }

    if (!this.session.sessionManager.getSessionName()) {
      const words = message.replace(/\s+/g, ' ');
      this.session.sessionManager.appendSessionInfo(words.length > TITLE_LENGTH ? `${words.slice(0, TITLE_LENGTH - 1)}…` : words);
    }
    this.view.following = true;
    try {
      if (this.session.isStreaming) await this.session.steer(message);
      else await this.session.prompt(message);
    } catch (error) {
      this.notice = { text: errorMessage(error), isError: true };
    }
    this.dirty = true;
    this.options.requestRender();
  }

  private stepThinking(direction: 1 | -1): void {
    const levels = this.session.getAvailableThinkingLevels();
    if (!levels.length) return;
    const current = levels.indexOf(this.session.thinkingLevel);
    const next = levels[(Math.max(0, current) + direction + levels.length) % levels.length]!;
    this.session.setThinkingLevel(next);
    this.setNotice(`Thinking: ${next}`);
  }

  private performArchive(): void {
    this.archiveChoice = undefined;
    this.archiveHover = undefined;
    this.archived = true;
    void this.session.abort().catch(() => {}).finally(() => {
      void archiveSideChat(this.session).catch(() => {}).finally(() => {
        this.options.onArchive?.();
      });
    });
  }

  // ── Search (Ctrl+F, /find) ────────────────────────────────────────────────

  /** What the search viewer shows: this side chat's own messages on its current branch. */
  findTranscript(): Transcript {
    return transcriptFromEntries(sideEntries(this.session.sessionManager), { visibleOnly: true });
  }

  openFind(query?: string): void {
    this.disarmEscape();
    if (!this.options.openFind) { this.setNotice('Search needs the fullscreen terminal UI.', true); return; }
    this.options.openFind(this, query);
  }

  /**
   * Scroll to where the search viewer was when Enter closed it. The viewer lays out at `viewerWidth` and the
   * sidebar is narrower, so rows below the user message are scaled by the width ratio and kept inside that turn.
   */
  stayAt(spot: TranscriptSpot | undefined, viewerWidth: number): void {
    const width = this.builtFor > 0 ? this.builtFor : viewerWidth;
    if (!spot) { this.view.following = false; this.view.scrollTo(0); this.options.requestRender(); return; }
    const index = this.userStarts.length - 1 - spot.userFromEnd;
    const start = this.userStarts[index];
    if (start === undefined) { this.setNotice('That part of the side chat is not shown.', true); return; }
    const end = (this.userStarts[index + 1] ?? this.view.size) - 1;
    const below = Math.round(spot.rowsBelow * Math.max(1, viewerWidth) / Math.max(1, width));
    this.view.following = false;
    this.view.scrollTo(Math.max(start, Math.min(end, start + below)));
    this.options.requestRender();
  }

  // ── Panels ────────────────────────────────────────────────────────────────

  /** Cover the chat with a panel that takes keys until `closePanel`. */
  openPanel(panel: SidePanel): void {
    this.disarmEscape();
    this.panel?.setFocused?.(false);
    this.panels.push(panel);
    this.notice = undefined;
    this.editor.focused = false;
    panel.setFocused?.(this.hasFocus);
    this.options.requestRender();
  }

  /** Close a panel and any opened above it, uncovering the next panel or the chat. */
  closePanel(panel: SidePanel | undefined = this.panel): void {
    const at = panel ? this.panels.indexOf(panel) : -1;
    if (at < 0) return;
    for (const closed of this.panels.splice(at).reverse()) closed.dispose?.();
    const next = this.panel;
    if (next) next.setFocused?.(this.hasFocus);
    else this.editor.focused = this.hasFocus && !this.archiveChoice;
    this.options.requestRender();
  }

  closePanels(): void { if (this.panels.length) this.closePanel(this.panels[0]); }

  private renderPanel(panel: SidePanel, width: number, height: number, theme: Theme): string[] {
    const noticeRow = this.notice
      ? [truncateToWidth(theme.fg(this.notice.isError ? 'error' : 'accent', this.notice.text), width)]
      : [];
    return [...panel.render(width, Math.max(1, height - noticeRow.length), theme), ...noticeRow];
  }

  // ── Tree (/tree, double Esc) ──────────────────────────────────────────────

  private treeFilter(): TreeFilterMode | undefined {
    try { return this.session.settingsManager?.getTreeFilterMode?.(); } catch { return undefined; }
  }

  private doubleEscapeAction(): DoubleEscapeAction {
    try { return this.session.settingsManager?.getDoubleEscapeAction?.() ?? 'tree'; } catch { return 'tree'; }
  }

  /** Open Pi's tree selector over the chat, rooted at this side chat's start marker so it cannot leave the side chat. */
  openTree(filter?: TreeFilterMode): void {
    this.disarmEscape();
    const Selector = agent.TreeSelectorComponent;
    if (!Selector) { this.setNotice('This Pi version has no session tree.', true); return; }
    if (this.archiveChoice || this.isTreeOpen) return;
    const manager = this.session.sessionManager;
    const tree = sideTree(manager.getTree());
    if (!tree.length) { this.setNotice('No entries in this side chat.'); return; }
    let panel: ComponentPanel | undefined;
    const selector: TreeSelector = new Selector(
      tree,
      manager.getLeafId(),
      Math.max(10, (this.lastHeight - 12) * 2),
      id => { this.closePanel(panel); this.selectTreeEntry(id); },
      () => this.closePanel(panel),
      (id, label) => { manager.appendLabelChange(id, label); this.options.requestRender(); },
      undefined,
      filter ?? this.treeFilter(),
    );
    selector.onCopy = text => {
      if (!text) { this.setNotice('Selected entry has no text to copy', true); return; }
      this.options.copy?.(text);
      this.setNotice('Copied selected message');
    };
    const list = selector.getTreeList() as unknown as { maxVisibleLines: number };
    panel = new ComponentPanel('tree', selector, {
      hints: [['enter', 'go'], ['^d', 'trim'], ['esc', 'back to chat']],
      // Handled here so pi-qol's main-chat Ctrl+D hook (which trims the main session) never sees this tree.
      intercept: data => {
        if (!matchesKey(data, 'ctrl+d') || (selector as unknown as { labelInput?: unknown }).labelInput) {
          this.notice = undefined;
          return false;
        }
        this.startTrim(selector);
        return true;
      },
      rows: { get: () => list.maxVisibleLines, set: rows => { list.maxVisibleLines = rows; } },
      wheelKeys: ['\x1b[A', '\x1b[B'],
    });
    this.openPanel(panel);
  }

  private selectTreeEntry(id: string): void {
    const manager = this.session.sessionManager;
    const entry = manager.getEntry(id);
    if (entry && id === manager.getLeafId() && navigationLeaf(entry) === id) { this.setNotice('Already at this point'); return; }
    void this.navigate(id);
  }

  /** Move this side chat to another point of its tree, as Pi's /tree does (without a branch summary). */
  async navigate(id: string): Promise<void> {
    try {
      if (this.session.isStreaming) await this.session.abort();
      const result = await this.session.navigateTree(id, { summarize: false });
      if (result.cancelled) this.setNotice('Navigation cancelled');
      else {
        if (result.editorText && !this.editor.getText().trim()) this.editor.setText(result.editorText);
        this.setNotice('Navigated to selected point');
      }
    } catch (error) {
      this.setNotice(errorMessage(error), true);
    }
    this.refreshAfterMove();
  }

  private refreshAfterMove(): void {
    this.view.following = true;
    this.dirty = true;
    this.usageDirty = true;
    this.options.requestRender();
  }

  /** Ctrl+D in the tree: ask how to cut this side chat at the selected point. The start marker always stays. */
  private startTrim(selector: TreeSelector): void {
    const id = selector.getTreeList().getSelectedNode()?.entry.id;
    if (!id) return;
    const manager = this.session.sessionManager;
    const entries = manager.getEntries() as unknown as TrimEntry[];
    const entry = entries.find(candidate => candidate.id === id) as (TrimEntry & Record<string, unknown>) | undefined;
    if (!entry) return;
    const leaf = manager.getLeafId();
    const modes: TrimMode[] = [];
    const labels: string[] = [];
    const option = (mode: TrimMode, label: string) => {
      const plan = planTrim(entries, id, mode, leaf);
      if (!plan.removed.size) return;
      modes.push(mode);
      labels.push(`${label} (${plural(plan.messages, 'message')}${plan.leafRemoved ? ', including where you are' : ''})`);
    };
    option('after', 'Cut after this point');
    const marker = sideTree(manager.getTree())[0];
    if (entry.parentId && !(marker?.entry.type === 'custom' && marker.entry.id === id)) option('including', 'Cut this point and after');
    if (!modes.length) { this.setNotice('Nothing after this point.'); return; }
    const choice: ChoicePanel = new ChoicePanel('trim', {
      title: `Trim at ${entryPreview(entry)}? A backup is kept.`,
      choices: labels,
      pickLabel: 'cut',
      cancelLabel: 'back to tree',
      onPick: index => { this.closePanels(); void this.runTrim(id, modes[index]!); },
      onCancel: () => this.closePanel(choice),
    });
    this.openPanel(choice);
  }

  private async runTrim(id: string, mode: TrimMode): Promise<void> {
    const session = this.session;
    // trimSession only needs the session manager and tree navigation; a side chat puts restored text in its own editor.
    const ctx = {
      sessionManager: session.sessionManager,
      navigateTree: async (target: string, options?: { summarize?: boolean }) => {
        const result = await session.navigateTree(target, options);
        if (result.editorText && !this.editor.getText().trim()) this.editor.setText(result.editorText);
        return result;
      },
    } as unknown as ExtensionCommandContext;
    try {
      if (session.isStreaming) await session.abort();
      this.setNotice(await trimSession(ctx, id, mode));
    } catch (error) {
      this.setNotice(`Could not trim: ${errorMessage(error)}`, true);
    }
    this.refreshAfterMove();
  }

  // ── Esc ───────────────────────────────────────────────────────────────────

  private disarmEscape(): boolean {
    const armed = this.escArmedAt > 0 && (this.options.now ?? Date.now)() - this.escArmedAt < DOUBLE_ESCAPE_MS;
    this.escArmedAt = 0;
    this.cancelEscTimer?.();
    this.cancelEscTimer = undefined;
    return armed;
  }

  /** First Esc on an idle, empty side chat: wait for a second Esc (tree), otherwise hand focus back to the main chat. */
  private armEscape(): void {
    this.escArmedAt = (this.options.now ?? Date.now)();
    const blur = this.options.blur;
    if (!blur) return;
    const schedule = this.options.schedule ?? ((run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); });
    this.cancelEscTimer = schedule(() => {
      this.cancelEscTimer = undefined;
      this.escArmedAt = 0;
      blur();
    }, DOUBLE_ESCAPE_MS);
  }

  private handleEscape(armed: boolean): boolean {
    if (this.session.isStreaming) { void this.session.abort(); return true; }
    const text = this.editor.getText();
    if (text.trimStart().startsWith('!')) { this.editor.setText(''); return true; }
    if (!this.view.following && this.view.maxOffset > 0) { this.view.scrollTo(Number.MAX_SAFE_INTEGER); return true; }
    if (text.trim()) return false;
    const action = this.doubleEscapeAction();
    if (action === 'none') return false;
    if (armed) { this.openTree(action === 'fork' ? 'user-only' : undefined); return true; }
    this.armEscape();
    return true;
  }

  private build(width: number): void {
    if (!this.dirty && this.builtFor === width) return;
    const { items } = transcriptFromEntries(sideEntries(this.session.sessionManager), { visibleOnly: true });
    if (this.streaming) items.push({ kind: 'assistant', message: this.streaming } as TranscriptItem);
    const rows: string[] = [];
    this.userStarts = [];
    items.forEach((item, index) => {
      // Only check/forget cached components when entries changed; width changes reuse existing native components.
      if (this.dirty) {
        const shape = JSON.stringify(item);
        if (this.shown[index] !== shape) this.items.forget(index);
        this.shown[index] = shape;
      }
      if (index) rows.push('');
      if (item.kind === 'user') this.userStarts.push(rows.length);
      rows.push(...this.items.rows(item, index, width, false));
    });
    this.shown.length = items.length;
    if (!items.length) rows.push(this.options.theme.fg('muted', 'This side chat starts from your conversation. Ask anything, or type / for commands.'));
    this.view.setRows(rows.map(text => ({ text })));
    this.builtFor = width;
    this.dirty = false;
  }

  private statusRows(width: number, theme: Theme): string[] {
    if (this.usageDirty) {
      this.cachedUsage = computeUsage(this.session.sessionManager.getEntries());
      this.usageDirty = false;
    }
    const model = this.session.model;
    let context: StatusSnapshot['context'];
    try { context = this.session.getContextUsage(); } catch { context = undefined; }
    const snapshot: StatusSnapshot = {
      model: model ? { id: model.id, provider: model.provider, reasoning: Boolean(model.reasoning) } : undefined,
      providerCount: 1,
      thinkingLevel: this.session.thinkingLevel,
      cwd: this.options.cwd,
      home: process.env.HOME || process.env.USERPROFILE,
      gitBranch: this.options.gitBranch?.() ?? null,
      sessionName: this.session.sessionManager.getSessionName(),
      idle: !this.session.isStreaming,
      context,
      usage: this.cachedUsage,
      subscription: false,
      extensionStatuses: new Map(),
    };
    const config = this.options.statusConfig?.() ?? defaultConfig();
    try {
      return renderStatusLine(snapshot, config, theme, width);
    } catch { return []; }
  }

  private renderArchiveDialog(width: number, height: number, theme: Theme): string[] {
    const promptRows = wrapTextWithAnsi(`This will remove it from Side chats. Archive “${this.title()}”?`, width);
    this.archiveButtonsRow = promptRows.length + 1;
    const button = (kind: 'cancel' | 'archive', label: string) => {
      if (this.archiveChoice === kind) return paintBg(theme, 'selectedBg', theme.fg('text', label));
      if (this.archiveHover === kind) return paintBg(theme, 'userMessageBg', theme.fg('text', label));
      return theme.fg('muted', label);
    };
    const buttons = `${button('cancel', CANCEL_LABEL)}  ${button('archive', ARCHIVE_LABEL)}`;
    const help = formatHints(theme, [['←/→', 'choose'], ['Enter', 'confirm'], ['Esc', 'cancel']]);
    const rows = [...promptRows, '', buttons, '', truncateToWidth(help, width)];
    while (rows.length < height) rows.push('');
    return rows.slice(0, height);
  }

  render(width: number, height: number, theme: Theme): string[] {
    this.backToBottomRow = -1;
    this.lastHeight = height;
    if (this.archiveChoice) return this.renderArchiveDialog(width, height, theme);
    const panel = this.panel;
    if (panel) return this.renderPanel(panel, width, height, theme);
    this.build(width);
    const maxStatus = Math.max(1, Math.min(4, height - 6));
    const status = this.statusRows(width, theme).slice(0, maxStatus);
    const { box, popup } = this.editor.renderParts(width);
    const scrolledUp = !this.view.following && this.view.maxOffset > 0;
    const noticeRow = this.notice
      ? [truncateToWidth(theme.fg(this.notice.isError ? 'error' : 'accent', this.notice.text), width)]
      : [];
    const maxPopup = Math.max(0, height - box.length - status.length - noticeRow.length - 2);
    const shownPopup = popup.slice(0, maxPopup);
    // Keep a 1-line breathing gap above the shaded input box when no popup/notice/indicator separates them.
    const spacer = !shownPopup.length && !scrolledUp && !noticeRow.length && height > box.length + status.length + 2 ? [''] : [];
    const footerCount = spacer.length + shownPopup.length + noticeRow.length + (scrolledUp ? 1 : 0) + box.length + status.length;
    const bodyHeight = Math.max(1, height - footerCount);
    const rows = [...this.view.render(bodyHeight, theme), ...spacer];
    if (scrolledUp) {
      this.backToBottomRow = rows.length;
      const badge = '↓ Back to bottom · esc';
      const pad = ' '.repeat(Math.max(0, Math.floor((width - visibleWidth(badge)) / 2)));
      const styled = this.backToBottomHover
        ? paintBg(theme, 'userMessageBg', theme.bold(theme.fg('accent', ` ${badge} `)))
        : theme.fg('accent', badge);
      rows.push(truncateToWidth(pad + styled, width));
    }
    rows.push(...noticeRow, ...shownPopup, ...box, ...status);
    return rows.slice(0, height);
  }

  private archiveButtonAt(x: number, y: number): 'cancel' | 'archive' | undefined {
    if (y !== this.archiveButtonsRow) return undefined;
    if (x >= 0 && x < CANCEL_LABEL.length) return 'cancel';
    if (x >= ARCHIVE_BTN_START && x < ARCHIVE_BTN_START + ARCHIVE_LABEL.length) return 'archive';
    return undefined;
  }

  hover(x: number, y: number): boolean {
    if (this.panel) return false;
    if (this.archiveChoice) {
      const next = this.archiveButtonAt(x, y);
      if (next === this.archiveHover) return false;
      this.archiveHover = next;
      return true;
    }
    const overBack = this.backToBottomRow >= 0 && y === this.backToBottomRow;
    if (overBack === this.backToBottomHover) return false;
    this.backToBottomHover = overBack;
    return true;
  }

  clearHover(): boolean {
    const changed = this.archiveHover !== undefined || this.backToBottomHover;
    this.archiveHover = undefined;
    this.backToBottomHover = false;
    return changed;
  }

  click(x: number, y: number): void {
    if (this.panel) return;
    if (this.archiveChoice) {
      const hit = this.archiveButtonAt(x, y);
      if (hit === 'cancel') { this.archiveChoice = undefined; this.archiveHover = undefined; this.editor.focused = this.hasFocus; }
      else if (hit === 'archive') this.performArchive();
      return;
    }
    if (this.backToBottomRow >= 0 && y === this.backToBottomRow) {
      this.view.scrollTo(Number.MAX_SAFE_INTEGER);
      this.backToBottomHover = false;
    }
  }

  wheel(delta: number): void {
    if (this.panel) { this.panel.wheel?.(delta); return; }
    if (!this.archiveChoice) this.view.scroll(delta);
  }

  handleInput(data: string): boolean {
    if (this.archiveChoice) {
      if (matchesKey(data, 'escape')) {
        this.archiveChoice = undefined;
        this.archiveHover = undefined;
        this.editor.focused = this.hasFocus;
      } else if (matchesKey(data, 'left') || matchesKey(data, 'right') || matchesKey(data, 'tab')) {
        this.archiveChoice = this.archiveChoice === 'cancel' ? 'archive' : 'cancel';
      } else if (matchesKey(data, 'enter')) {
        if (this.archiveChoice === 'archive') this.performArchive();
        else { this.archiveChoice = undefined; this.archiveHover = undefined; this.editor.focused = this.hasFocus; }
      }
      return true;
    }
    if (this.panel) { this.panel.handleInput(data); return true; }
    const armed = this.disarmEscape();
    if (matchesKey(data, 'ctrl+c')) {
      if (this.editor.getText()) { this.editor.setText(''); return true; }
      this.openArchive();
      return true;
    }
    if (this.editor.isShowingAutocomplete()) {
      this.editor.handleInput(data);
      return true;
    }
    // Like the main chat: Ctrl+F opens straight into the search box, /find without a query does not.
    if (matchesKey(data, 'ctrl+f')) { this.openFind(''); return true; }
    if (matchesKey(data, 'escape')) return this.handleEscape(armed);
    if (matchesKey(data, 'shift+tab') || matchesKey(data, 'alt+.')) { this.stepThinking(1); return true; }
    if (matchesKey(data, 'alt+,')) { this.stepThinking(-1); return true; }
    if (matchesKey(data, 'ctrl+p')) {
      void this.session.cycleModel('forward').then(res => {
        if (res) this.setNotice(`Model: ${res.model.provider}/${res.model.id}`);
      }).catch(error => this.setNotice(errorMessage(error), true));
      return true;
    }
    if (matchesKey(data, 'enter') && !this.editor.getText().trim() && !this.view.following && this.view.maxOffset > 0) {
      this.view.scrollTo(Number.MAX_SAFE_INTEGER);
      return true;
    }
    if (matchesKey(data, 'pageUp')) { this.view.page(-1); return true; }
    if (matchesKey(data, 'pageDown')) { this.view.page(1); return true; }
    if (matchesKey(data, 'up') && !this.editor.getText() && !this.hasHistory) { this.view.scroll(-1); return true; }
    if (matchesKey(data, 'down') && !this.editor.getText() && !this.hasHistory) { this.view.scroll(1); return true; }
    if (matchesKey(data, 'tab') && !this.editor.getText()) return false;
    if (matchesKey(data, 'ctrl+a') || matchesKey(data, 'ctrl+w')
      || matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'ctrl+pageDown')
      || matchesKey(data, 'alt+[') || matchesKey(data, 'alt+]')) return false;
    this.notice = undefined;
    this.editor.handleInput(data);
    return true;
  }

  hints(theme: Theme): string {
    if (this.archiveChoice) return '';
    if (this.panel) return this.panel.hints(theme);
    if (this.escArmedAt) return formatHints(theme, [['esc', 'again for tree']]);
    if (!this.view.following && this.view.maxOffset > 0) {
      return formatHints(theme, [['enter/esc', 'latest'], ['^/', 'to switch'], ['^c', 'to archive']]);
    }
    return formatHints(theme, [
      theme.fg('mdHeading', 'Side from main thread'),
      ...(this.session.isStreaming ? [['esc', 'stop'] as [string, string]] : []),
      ['^f', 'find'],
      ['^/', 'to switch'],
      ['^c', 'to archive'],
    ]);
  }

  copyAll(): string { return this.view.allText(); }

  dispose(): void {
    this.disarmEscape();
    this.closePanels();
    this.unsubscribe();
    const session = this.session;
    void session.abort().catch(() => {}).finally(() => {
      if (this.archived) session.dispose();
      else void discardIfEmpty(session).finally(() => session.dispose());
    });
  }
}
