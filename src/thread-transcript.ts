import { readFile } from 'node:fs/promises';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import { getMarkdownTheme, type Theme, type ToolRenderers } from '@earendil-works/pi-coding-agent';
import * as PiTui from '@earendil-works/pi-tui';
import { Container, decodeKittyPrintable, Input, Markdown, matchesKey, stripTerminalSequences, Text, truncateToWidth, visibleWidth,
  type Component, type Focusable, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from '@earendil-works/pi-tui';
import { paintActivePill } from './sidebar/style.ts';

// Missing exports read as undefined here, so another Pi version disables a feature instead of failing to load.
const agent: Partial<typeof PiAgent> = PiAgent;
const tuiApi: Partial<typeof PiTui> = PiTui;

type ImageBlock = { type: 'image'; mimeType: string; data: string };
type ResultBlock = { type: string; text?: string; data?: string; mimeType?: string };
export type ToolResultView = { content: ResultBlock[]; details?: unknown; isError: boolean; durationMs?: number };

/** Strings are free of terminal controls, and images carry no data. */
export type TranscriptItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; message: AssistantMessage }
  | { kind: 'tool'; id: string; name: string; args: Record<string, unknown>; result?: ToolResultView; interrupted?: string }
  | { kind: 'bash'; command: string; output: string; exitCode: number | undefined; cancelled: boolean; truncated: boolean;
      fullOutputPath?: string; excludeFromContext: boolean }
  | { kind: 'custom'; customType: string; content: string | (ResultBlock & { type: 'text' | 'image' })[]; display: boolean;
      details?: unknown; timestamp: number }
  | { kind: 'system'; text: string; timestamp: number }
  | { kind: 'compaction'; summary: string; tokensBefore: number; timestamp: number }
  | { kind: 'branch'; summary: string; fromId: string | null; timestamp: number }
  | { kind: 'other'; label: string; text: string };

export interface Transcript {
  items: TranscriptItem[];
  /** Saved message entries, counted before tool calls are paired with results. */
  messages: number;
  /** Lines that were not valid JSON. */
  skipped: number;
}

const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[P^_X][^\x1b]*(?:\x1b\\)?|[@-Z\\-_])|\x9b[0-?]*[ -/]*[@-~]/g;

export function cleanText(value: string): string {
  return value.replace(ESCAPES, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');
}

export interface TranscriptMatch { row: number; start: number; end: number }

export function findMatches(rows: readonly string[], query: string): TranscriptMatch[] {
  if (!query) return [];
  const sensitive = query !== query.toLocaleLowerCase();
  const needle = sensitive ? query : query.toLocaleLowerCase();
  const matches: TranscriptMatch[] = [];
  rows.forEach((row, index) => {
    const plain = row.replace(ESCAPES, '');
    const haystack = sensitive ? plain : plain.toLocaleLowerCase();
    // Lower-casing changes the length of a few characters, and then positions would not map back.
    if (haystack.length !== plain.length) return;
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
      matches.push({ row: index, start: at, end: at + needle.length });
    }
  });
  return matches;
}

const SGR = /^\x1b\[[0-9;:]*m$/;

export function highlightRow(row: string, ranges: readonly { start: number; end: number; on: string; off: string }[]): string {
  if (!ranges.length) return row;
  const escape = new RegExp(ESCAPES.source, 'y');
  let out = '', visible = 0, index = 0;
  let active: typeof ranges[number] | undefined;
  const open = () => { const range = ranges.find(candidate => candidate.start === visible); if (range) { active = range; out += range.on; } };
  const close = () => { if (active && active.end === visible) { out += active.off; active = undefined; } };
  open();
  while (index < row.length) {
    escape.lastIndex = index;
    const code = escape.exec(row);
    if (code) {
      out += code[0];
      index += code[0].length;
      // Reapply the highlight so a reset inside the range does not end it.
      if (active && SGR.test(code[0])) out += active.on;
      continue;
    }
    out += row[index++];
    visible++;
    close();
    open();
  }
  if (active) out += active.off;
  return out;
}

const oneLine = (value: string) => cleanText(value).replace(/\s+/g, ' ').trim();

function scrub(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return cleanText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 64) return null;
  if (Array.isArray(value)) return value.map(item => scrub(item, depth + 1));
  const record = value as Record<string, unknown>;
  if (record.type === 'image') {
    return { type: 'image', mimeType: typeof record.mimeType === 'string' ? oneLine(record.mimeType) : 'image', data: '' } satisfies ImageBlock;
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [cleanText(key), scrub(item, depth + 1)]));
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const number = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const blocks = (content: unknown): Record<string, unknown>[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.map(record) : [];

function contentText(content: unknown): string {
  return blocks(content).map(block => block.type === 'text' ? text(block.text)
    : block.type === 'image' ? `[Image: ${text(block.mimeType, 'image')}]`
    : JSON.stringify(block, null, 2)).filter(Boolean).join('\n');
}

// Newer Pi sessions store the system prompt as named `sections` instead of `content`.
function systemText(message: Record<string, unknown>): string {
  const content = contentText(message.content);
  if (content) return content;
  const sections = record(message.sections);
  const parts = Object.entries(sections).map(([label, value]) =>
    `**${label}**\n\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`);
  return parts.filter(Boolean).join('\n\n');
}

function resultBlocks(content: unknown): ResultBlock[] {
  return blocks(content).map(block => block.type === 'text' || block.type === 'image'
    ? block as ResultBlock : { type: 'text', text: JSON.stringify(block, null, 2) });
}

const ASSISTANT_BLOCKS = new Set(['text', 'thinking', 'toolCall']);

export async function readTranscript(path: string): Promise<Transcript> {
  const entries: unknown[] = [];
  let skipped = 0;
  for (const line of (await readFile(path, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch { skipped++; }
  }
  return { ...transcriptFromEntries(entries), skipped };
}

export interface TranscriptEntryOptions {
  /** Drop what Pi hides in the chat. */
  visibleOnly?: boolean;
}

const ROLE_OF_ENTRY: Record<string, string> = { custom_message: 'custom', compaction: 'compactionSummary', branch_summary: 'branchSummary' };

export function transcriptFromEntries(entries: readonly unknown[], options: TranscriptEntryOptions = {}): Transcript {
  const items: TranscriptItem[] = [];
  const tools = new Map<string, Extract<TranscriptItem, { kind: 'tool' }>>();
  let messages = 0;
  for (const raw of entries) {
    const entry = record(scrub(raw));
    const timestamp = Date.parse(text(entry.timestamp)) || 0;
    const entryRole = ROLE_OF_ENTRY[text(entry.type)];
    if (entry.type !== 'message' && !entryRole) continue;
    messages++;
    const message = entryRole ? entry : record(entry.message);
    const role = entryRole ?? text(message.role, 'unknown');
    if (role === 'user') {
      items.push({ kind: 'user', text: contentText(message.content) });
    } else if (role === 'assistant') {
      const content = blocks(message.content);
      items.push({ kind: 'assistant', message: { ...message, content } as unknown as AssistantMessage });
      const interrupted = message.stopReason === 'aborted' ? 'Operation aborted'
        : message.stopReason === 'error' ? text(message.errorMessage, 'Error') : undefined;
      for (const block of content) {
        if (block.type === 'toolCall') {
          const item = { kind: 'tool' as const, id: text(block.id), name: text(block.name, 'tool'), args: record(block.arguments), interrupted };
          items.push(item);
          tools.set(item.id, item);
        } else if (!ASSISTANT_BLOCKS.has(text(block.type))) {
          items.push({ kind: 'other', label: `Assistant ${text(block.type, 'content')}`, text: contentText([block]) });
        }
      }
    } else if (role === 'toolResult') {
      const result: ToolResultView = { content: resultBlocks(message.content), details: message.details, isError: message.isError === true,
        ...(typeof message.durationMs === 'number' ? { durationMs: message.durationMs } : {}) };
      const id = text(message.toolCallId);
      const call = tools.get(id);
      if (call && !call.result) call.result = result;
      else items.push({ kind: 'tool', id, name: text(message.toolName, 'tool'), args: {}, result });
    } else if (role === 'bashExecution') {
      items.push({ kind: 'bash', command: text(message.command), output: text(message.output),
        exitCode: typeof message.exitCode === 'number' ? message.exitCode : undefined, cancelled: message.cancelled === true,
        truncated: message.truncated === true, fullOutputPath: text(message.fullOutputPath) || undefined,
        excludeFromContext: message.excludeFromContext === true });
    } else if (role === 'custom') {
      items.push({ kind: 'custom', customType: text(message.customType, 'custom'), content: message.content as never ?? '',
        display: message.display !== false, details: message.details, timestamp: number(message.timestamp, timestamp) });
    } else if (role === 'system') {
      items.push({ kind: 'system', text: systemText(message), timestamp });
    } else if (role === 'compactionSummary') {
      items.push({ kind: 'compaction', summary: text(message.summary), tokensBefore: number(message.tokensBefore, 0), timestamp });
    } else if (role === 'branchSummary') {
      items.push({ kind: 'branch', summary: text(message.summary), fromId: text(message.fromId) || null, timestamp });
    } else {
      items.push({ kind: 'other', label: role, text: contentText(message.content) || JSON.stringify(message, null, 2) });
    }
  }
  const shown = options.visibleOnly
    ? items.filter(item => item.kind !== 'system' && !(item.kind === 'custom' && !item.display)) : items;
  return { items: shown, messages, skipped: 0 };
}

// Pi's fullscreen renderer has no public getter for its layout root.
export function layoutRoot(tui: TUI): Component | undefined {
  if (typeof tuiApi.isViewportTUI !== 'function' || !tuiApi.isViewportTUI(tui) || typeof tui.setLayoutRoot !== 'function') return undefined;
  const root = (tui as unknown as { layoutRoot?: unknown }).layoutRoot;
  return root && typeof (root as Component).render === 'function' ? root as Component : undefined;
}

export function canTakeOverScreen(tui: TUI): boolean { return !!layoutRoot(tui); }

/** Contains the viewer so Pi's focus checks still find it. */
class TranscriptScreen extends Container {
  constructor(private viewer: ThreadTranscript, private draw: (width: number) => string[]) { super(); this.children.push(viewer); }
  override render(width: number): string[] { return this.draw(width); }
  override handleMouse(event: TuiMouseEvent): ReturnType<Container['handleMouse']> {
    const result = this.viewer.handleMouse(event);
    return result?.handled ? { ...result, handled: true, target: { component: this.viewer, originX: event.screenX - event.x,
      originY: event.screenY - event.y, width: event.width, height: event.height } } : undefined;
  }
}

type Expandable = Component & { setExpanded?(expanded: boolean): void; setHideThinkingBlock?(hide: boolean): void };
type Body = { component?: Expandable; native: boolean; width: number; expanded: boolean; hideThinking: boolean; rows: string[] };
type ScreenViewport = TUI & { setLayoutRoot(component: Component | undefined): void };

const BUILT_IN_TOOLS: Record<string, keyof typeof PiAgent> = {
  read: 'createReadToolDefinition', bash: 'createBashToolDefinition', edit: 'createEditToolDefinition',
  write: 'createWriteToolDefinition', grep: 'createGrepToolDefinition', find: 'createFindToolDefinition',
  ls: 'createLsToolDefinition', powershell: 'createPowerShellToolDefinition',
};

/** Draws transcript items with Pi's message components, falling back to plain text. */
export class ItemRenderer {
  private bodies: (Body | undefined)[] = [];
  private renderers = new Map<string, ToolRenderers | undefined>();

  constructor(private options: { theme: Theme; tui: TUI; cwd: string }) {}

  private toolRenderers(name: string): ToolRenderers | undefined {
    if (this.renderers.has(name)) return this.renderers.get(name);
    let renderers: ToolRenderers | undefined;
    const factory = BUILT_IN_TOOLS[name] && agent[BUILT_IN_TOOLS[name]];
    if (typeof factory === 'function') {
      try {
        const definition = (factory as (cwd: string) => ToolRenderers)(this.options.cwd);
        renderers = { renderShell: definition.renderShell, renderCall: definition.renderCall, renderResult: definition.renderResult };
      } catch { renderers = undefined; }
    }
    this.renderers.set(name, renderers);
    return renderers;
  }

  private nativeComponent(item: TranscriptItem): Expandable | undefined {
    const markdown = getMarkdownTheme();
    switch (item.kind) {
      case 'user': return agent.UserMessageComponent && new agent.UserMessageComponent(item.text, markdown);
      case 'assistant': return agent.AssistantMessageComponent && new agent.AssistantMessageComponent(item.message, false, markdown);
      case 'tool': {
        if (!agent.ToolExecutionComponent) return undefined;
        const component = new agent.ToolExecutionComponent(item.name, item.id, item.args, { showImages: false },
          this.toolRenderers(item.name), this.options.tui, this.options.cwd);
        if (item.result) component.updateResult(item.result);
        else if (item.interrupted) component.updateResult({ content: [{ type: 'text', text: item.interrupted }], isError: true });
        return component;
      }
      case 'bash': {
        if (!agent.BashExecutionComponent) return undefined;
        const component = new agent.BashExecutionComponent(item.command, this.options.tui, item.excludeFromContext);
        if (item.output) component.appendOutput(item.output);
        component.setComplete(item.exitCode, item.cancelled, item.truncated ? { truncated: true } as never : undefined, item.fullOutputPath);
        return component;
      }
      case 'custom': return agent.CustomMessageComponent && new agent.CustomMessageComponent({ role: 'custom', customType: item.customType,
        content: item.content as never, display: item.display, details: item.details, timestamp: item.timestamp }, undefined, markdown);
      // Pi has no component for system prompts.
      case 'system': return undefined;
      case 'compaction': return agent.CompactionSummaryMessageComponent && new agent.CompactionSummaryMessageComponent({ role: 'compactionSummary',
        summary: item.summary, tokensBefore: item.tokensBefore, timestamp: item.timestamp }, markdown);
      case 'branch': return agent.BranchSummaryMessageComponent && new agent.BranchSummaryMessageComponent({ role: 'branchSummary',
        summary: item.summary, fromId: item.fromId, timestamp: item.timestamp }, markdown);
      case 'other': return undefined;
    }
  }

  private fallback(item: TranscriptItem, width: number, hideThinking: boolean): string[] {
    const { theme } = this.options;
    const inner = Math.max(1, width - 4);
    let label: string, body: string, markdown = true, color: 'accent' | 'userMessageText' | 'success' | 'error' | 'muted' = 'muted';
    switch (item.kind) {
      case 'user': label = 'User'; body = item.text; color = 'userMessageText'; break;
      case 'assistant': {
        label = 'Assistant'; color = 'accent';
        body = item.message.content.map(block => block.type === 'text' ? block.text
          : block.type === 'thinking' && !hideThinking ? `_Thinking_\n\n${block.thinking}` : '').filter(Boolean).join('\n\n');
        if (item.message.errorMessage) body += `\n\n${item.message.errorMessage}`;
        break;
      }
      case 'tool': {
        const failed = item.result?.isError || (!item.result && item.interrupted);
        label = `${failed ? '✗' : '✓'} ${item.name}`; color = failed ? 'error' : 'success'; markdown = false;
        body = [JSON.stringify(item.args, null, 2), item.result ? contentText(item.result.content) : item.interrupted ?? ''].filter(Boolean).join('\n\n');
        break;
      }
      case 'bash': label = `$ ${item.command}`; body = item.output; markdown = false; break;
      case 'custom': label = item.customType; body = contentText(item.content); break;
      case 'system': label = 'System'; body = item.text; color = 'muted'; break;
      case 'compaction': label = 'Compaction summary'; body = item.summary; break;
      case 'branch': label = 'Branch summary'; body = item.summary; break;
      case 'other': label = item.label; body = item.text; markdown = false; break;
    }
    const rows = [this.options.theme.fg(color, theme.bold(truncateToWidth(`  ${oneLine(label)}`, width)))];
    if (body) {
      const component = markdown ? new Markdown(body, 0, 0, getMarkdownTheme(), { color: value => theme.fg('text', value) }) : new Text(body, 0, 0);
      rows.push(...component.render(inner).map(line => `  ${line}`));
    }
    return rows;
  }

  /** Rows for one item. Results are cached by index; call `forget` when the item at an index changes. */
  rows(item: TranscriptItem, index: number, width: number, expanded: boolean, hideThinking = false): string[] {
    let body = this.bodies[index];
    if (body && body.width === width && body.expanded === expanded && body.hideThinking === hideThinking) return body.rows;
    if (body?.native !== false) {
      try {
        const component = body?.component ?? this.nativeComponent(item);
        if (component) {
          component.setExpanded?.(item.kind === 'compaction' || item.kind === 'branch' || expanded);
          component.setHideThinkingBlock?.(hideThinking);
          body = { component, native: true, width, expanded, hideThinking, rows: component.render(width) };
          this.bodies[index] = body;
          return body.rows;
        }
      } catch { /* Use the plain rendering. */ }
    }
    body = { native: false, width, expanded, hideThinking, rows: this.fallback(item, width, hideThinking) };
    this.bodies[index] = body;
    return body.rows;
  }

  forget(index: number): void { this.bodies[index] = undefined; }

  invalidate(): void {
    for (const body of this.bodies) body?.component?.invalidate?.();
    this.bodies = this.bodies.map(body => body && { ...body, width: -1 });
  }
}

export interface ThreadTranscriptOptions {
  title: string;
  transcript: Transcript;
  theme: Theme;
  tui: TUI;
  /** Tool renderers shorten paths relative to this. */
  cwd: string;
  done: () => void;
  /** Rows available outside fullscreen takeover. */
  rows?: () => number;
  startAtEnd?: boolean;
  search?: string;
  heading?: string;
  description?: string;
  /** Start with tool output expanded (default false: tool calls start collapsed). */
  expandTools?: boolean;
  /** Start with thinking blocks collapsed (default false). */
  hideThinking?: boolean;
  /** Bind Ctrl+T to toggle thinking blocks (instead of closing, as in /open's Ctrl+T viewer). */
  toggleThinkingOnCtrlT?: boolean;
  /** Enter closes the viewer and reports where it was, so the caller can scroll Pi's chat there. */
  onStay?: (spot: TranscriptSpot | undefined) => void;
}

/** A viewer position: the user message at or above the top, counted from the last one, and the rows below its start. */
export interface TranscriptSpot { userFromEnd: number; rowsBelow: number }

const MATCH_ON = '\x1b[7m', MATCH_OFF = '\x1b[27m';
const OTHER_ON = '\x1b[4m', OTHER_OFF = '\x1b[24m';

export class ThreadTranscript implements Component, Focusable {
  /** Pi 1.5+ sends Page Up, Page Down, and other viewport keys here instead of to the parent. */
  readonly capturesViewportInput = true;
  private hasFocus = true;
  private screen?: { tui: ScreenViewport; root: TranscriptScreen; previous?: Component };
  private offset = 0;
  private maxOffset = 0;
  private viewportHeight = 1;
  private expanded: boolean;
  private hideThinking: boolean;
  private disposed = false;
  private closed = false;
  private items: ItemRenderer;
  /** First rendered row of each item, from the last render. */
  private starts: number[] = [];
  private searchBox = new Input();
  private searching = false;
  private query = '';
  private matches: TranscriptMatch[] = [];
  private matchIndex = -1;
  private matchKey = '';
  /** After the query changes, select the first hit at or below this row. */
  private seekFrom?: number;

  constructor(private options: ThreadTranscriptOptions) {
    this.expanded = options.expandTools ?? false;
    this.hideThinking = options.hideThinking ?? false;
    this.items = new ItemRenderer(options);
    if (options.startAtEnd) this.offset = Number.MAX_SAFE_INTEGER;
    if (options.search !== undefined) this.startSearch(options.search);
  }

  get isSearching(): boolean { return this.searching; }

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) {
    if (this.hasFocus === value) return;
    this.hasFocus = value;
    this.syncScreen();
    if (!this.disposed) this.options.tui.requestRender();
  }

  /** On Pi's fullscreen renderer, fill the screen while focused. Returns false on other renderers. */
  takeOverScreen(tui: TUI): boolean {
    if (this.disposed || !layoutRoot(tui)) return false;
    this.screen = { tui: tui as ScreenViewport, root: new TranscriptScreen(this, width => this.renderView(width, tui.terminal.rows)) };
    this.syncScreen();
    return true;
  }

  get ownsScreen(): boolean { return !!this.screen && layoutRoot(this.screen.tui) === this.screen.root; }

  private syncScreen(): void {
    const screen = this.screen;
    if (!screen) return;
    const current = layoutRoot(screen.tui);
    if (this.hasFocus && !this.disposed) {
      if (current && current !== screen.root) { screen.previous = current; screen.tui.setLayoutRoot(screen.root); }
    } else if (current === screen.root && screen.previous) {
      screen.tui.setLayoutRoot(screen.previous);
      screen.previous = undefined;
    }
  }

  /** Other mouse events stay with Pi for text selection. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.disposed || !this.hasFocus || event.type !== 'wheel' || !event.wheelDelta) return undefined;
    this.scroll(event.wheelDelta);
    return { handled: true };
  }

  private scroll(lines: number): void { this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + lines)); }

  private startSearch(query = this.query): void {
    this.searching = true;
    this.searchBox.focused = true;
    this.searchBox.setValue(query);
    this.setQuery(query);
  }

  private setQuery(query: string): void {
    if (query === this.query) return;
    this.query = query;
    this.seekFrom = Math.min(this.offset, this.maxOffset);
  }

  private reveal(row: number): void {
    if (row >= this.offset && row < this.offset + this.viewportHeight) return;
    this.offset = Math.max(0, Math.min(this.maxOffset, row - Math.floor(this.viewportHeight / 3)));
  }

  private stepMatch(direction: 1 | -1): void {
    if (!this.matches.length) return;
    const count = this.matches.length;
    this.matchIndex = this.matchIndex < 0 ? (direction > 0 ? 0 : count - 1) : (this.matchIndex + direction + count) % count;
    this.reveal(this.matches[this.matchIndex]!.row);
  }

  private userRows(): number[] {
    return this.options.transcript.items.flatMap((item, index) => item.kind === 'user' && this.starts[index] !== undefined ? [this.starts[index]!] : []);
  }

  /** Where the viewer is, or undefined above the first user message. */
  spot(): TranscriptSpot | undefined {
    const rows = this.userRows();
    const top = Math.min(this.offset, this.maxOffset);
    const index = rows.findLastIndex(row => row <= top);
    return index < 0 ? undefined : { userFromEnd: rows.length - 1 - index, rowsBelow: top - rows[index]! };
  }

  private stepUser(direction: 1 | -1): void {
    const rows = this.userRows();
    const top = Math.min(this.offset, this.maxOffset);
    const target = direction > 0 ? rows.find(row => row > top) : rows.findLast(row => row < top);
    this.offset = target ?? (direction > 0 ? this.maxOffset : 0);
  }

  private searchInput(data: string): void {
    if (matchesKey(data, 'escape') || matchesKey(data, 'enter')) {
      this.searching = false;
      this.searchBox.focused = false;
    } else if (matchesKey(data, 'down') || matchesKey(data, 'ctrl+n') || matchesKey(data, 'ctrl+f')) this.stepMatch(1);
    else if (matchesKey(data, 'up') || matchesKey(data, 'ctrl+p')) this.stepMatch(-1);
    else {
      this.searchBox.handleInput(data);
      this.setQuery(this.searchBox.getValue());
    }
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.options.done();
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    if (matchesKey(data, 'ctrl+c')) { this.close(); return; }
    if (this.searching) { this.searchInput(data); this.options.tui.requestRender(); return; }
    if (matchesKey(data, 'escape') && this.query) {
      this.query = ''; this.searchBox.setValue(''); this.matches = []; this.matchIndex = -1;
      this.options.tui.requestRender();
      return;
    }
    const key = decodeKittyPrintable(data) ?? data;
    if (matchesKey(data, 'escape') || key === 'q' || (!this.options.toggleThinkingOnCtrlT && matchesKey(data, 'ctrl+t'))) {
      this.close();
      return;
    }
    if (this.options.onStay && matchesKey(data, 'enter')) { this.options.onStay(this.spot()); this.close(); return; }
    const page = Math.max(1, this.viewportHeight - 1);
    if (matchesKey(data, 'ctrl+f') || key === '/') this.startSearch();
    else if (key === 'n') this.stepMatch(1);
    else if (key === 'N' || matchesKey(data, 'shift+n')) this.stepMatch(-1);
    else if (matchesKey(data, 'tab') || key === ']') this.stepUser(1);
    else if (matchesKey(data, 'shift+tab') || key === '[') this.stepUser(-1);
    else if (matchesKey(data, 'up')) this.scroll(-1);
    else if (matchesKey(data, 'down')) this.scroll(1);
    else if (matchesKey(data, 'pageUp')) this.scroll(-page);
    else if (matchesKey(data, 'pageDown') || matchesKey(data, 'space')) this.scroll(page);
    else if (matchesKey(data, 'home')) this.offset = 0;
    else if (matchesKey(data, 'end')) this.offset = this.maxOffset;
    else if (matchesKey(data, 'ctrl+o')) this.expanded = !this.expanded;
    else if (key === 't' || (this.options.toggleThinkingOnCtrlT && matchesKey(data, 'ctrl+t'))) this.hideThinking = !this.hideThinking;
    else return;
    this.options.tui.requestRender();
  }

  private conversation(width: number): string[] {
    const { items, skipped } = this.options.transcript;
    const lines: string[] = [];
    this.starts = [];
    if (skipped) lines.push(this.options.theme.fg('warning', `  ${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped`), '');
    items.forEach((item, index) => {
      // Pi separates user messages and summaries from the preceding message with one blank row.
      if (index && ['user', 'system', 'compaction', 'branch', 'other'].includes(item.kind)) lines.push('');
      this.starts[index] = lines.length;
      lines.push(...this.items.rows(item, index, width, this.expanded, this.hideThinking));
    });
    if (!items.length) lines.push(this.options.theme.fg('muted', '  No saved messages.'));
    return lines;
  }

  render(width: number): string[] {
    // Unfocused, render nothing so a dialog above can show. With the screen taken over, the layout root draws it.
    if (width < 1 || !this.hasFocus || this.ownsScreen) return [];
    return this.renderView(width, this.options.rows?.() ?? this.options.tui.terminal.rows);
  }

  private renderView(width: number, terminalRows: number): string[] {
    if (width < 1) return [];
    const { theme, transcript } = this.options;
    const rows = Math.max(1, terminalRows);
    const border = theme.fg('borderAccent', '─'.repeat(width));
    const heading = this.options.heading ?? 'Transcript';
    const header = theme.bold(theme.fg('text', truncateToWidth(` ${heading} · ${oneLine(this.options.title)}`, width)));
    const body = this.conversation(width);
    const footerSize = Math.min(this.searching ? 3 : 2, Math.max(1, rows - 1));
    const topSize = Math.min(3, Math.max(0, rows - footerSize - 1));
    const height = Math.max(0, rows - topSize - footerSize);
    this.viewportHeight = Math.max(1, height);
    this.maxOffset = Math.max(0, body.length - height);
    this.offset = Math.min(this.offset, this.maxOffset);
    this.updateMatches(body, width);
    const users = this.userRows();
    const position = users.filter(row => row <= this.offset).length;
    const description = this.options.description ?? `${transcript.messages} saved message${transcript.messages === 1 ? '' : 's'} · read-only`;
    const where = users.length ? ` · user message ${Math.max(1, position)}/${users.length}` : '';
    const meta = theme.fg('muted', truncateToWidth(` ${description}${where}`, width));
    const top = [header, meta, border].slice(0, topSize);
    const footer = [border, ...this.footerRows(width)].slice(-footerSize);
    const content = body.slice(this.offset, this.offset + height).map((line, index) => this.highlight(line, this.offset + index));
    while (content.length < height) content.push('');
    return [...top, ...content, ...footer].slice(0, rows).map(line => visibleWidth(line) > width ? truncateToWidth(line, width) : line);
  }

  private matchBadge(): string {
    const { theme } = this.options;
    if (!this.query) return '';
    if (!this.matches.length) return theme.fg('warning', 'no matches');
    return paintActivePill(theme, ` ${this.matchIndex + 1}/${this.matches.length} `);
  }

  private footerRows(width: number): string[] {
    const { theme } = this.options;
    const sep = theme.fg('dim', ' · ');
    const key = (k: string, label: string, active = false) => active
      ? `${theme.bold(theme.fg('accent', k))} ${theme.fg('accent', label)}`
      : `${theme.bold(theme.fg('text', k))} ${theme.fg('dim', label)}`;
    const badge = this.matchBadge();
    const badgeWidth = visibleWidth(badge);

    if (this.searching) {
      const label = theme.bold(theme.fg('accent', ' Find '));
      const right = badge ? ` ${badge} ` : '';
      const fieldWidth = Math.max(1, width - visibleWidth(label) - visibleWidth(right));
      const field = truncateToWidth(this.searchBox.render(fieldWidth)[0] ?? '', fieldWidth);
      const pad = ' '.repeat(Math.max(0, width - visibleWidth(label) - visibleWidth(field) - visibleWidth(right)));
      const help = ` ${key('↑↓', 'matches')}${sep}${key('enter/esc', 'done')}`;
      return [label + field + pad + right, truncateToWidth(help, width)];
    }

    const parts: string[] = [];
    if (this.query) {
      const maxQ = Math.max(6, Math.min(24, Math.floor(width / 4)));
      const q = stripTerminalSequences(truncateToWidth(this.query, maxQ, '…'));
      parts.push(`${theme.bg('userMessageBg', theme.bold(theme.fg('accent', ` /${q} `)))} ${theme.bold(theme.fg('text', 'n/N'))}`);
    } else {
      parts.push(key('^F', 'find'));
    }
    parts.push(key('Tab', 'msgs'));
    if (this.options.onStay) parts.push(key('Enter', 'stay'));
    parts.push(key('^O', 'tools', this.expanded));
    parts.push(key(this.options.toggleThinkingOnCtrlT ? '^T' : 't', 'thinking', this.hideThinking));
    parts.push(key('Esc', this.query ? 'clear' : 'back'));

    const right = badge ? ` ${badge} ` : '';
    const leftRoom = Math.max(1, width - visibleWidth(right));
    const left = truncateToWidth(` ${parts.join(sep)}`, leftRoom);
    if (!right || badgeWidth + 2 > width) return [left];
    const gap = ' '.repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right)));
    return [left + gap + right];
  }

  private updateMatches(body: string[], width: number): void {
    const key = `${width}\u0000${this.expanded}\u0000${this.hideThinking}\u0000${body.length}\u0000${this.query}`;
    if (key !== this.matchKey) {
      const current = this.matches[this.matchIndex];
      this.matchKey = key;
      this.matches = findMatches(body, this.query);
      this.matchIndex = current ? this.matches.findIndex(match => match.row >= current.row) : -1;
      if (this.matchIndex < 0 && this.matches.length && current) this.matchIndex = this.matches.length - 1;
    }
    if (this.seekFrom === undefined) return;
    const from = this.seekFrom;
    this.seekFrom = undefined;
    if (!this.matches.length) { this.matchIndex = -1; return; }
    const next = this.matches.findIndex(match => match.row >= from);
    this.matchIndex = next < 0 ? 0 : next;
    this.reveal(this.matches[this.matchIndex]!.row);
  }

  private highlight(line: string, row: number): string {
    if (!this.matches.length) return line;
    const ranges = this.matches.flatMap((match, index) => match.row !== row ? [] : [{ start: match.start, end: match.end,
      on: index === this.matchIndex ? MATCH_ON : OTHER_ON, off: index === this.matchIndex ? MATCH_OFF : OTHER_OFF }]);
    return highlightRow(line, ranges);
  }

  invalidate(): void {
    this.items.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncScreen();
  }
}

type Hosted = Component & Partial<Focusable> & { dispose?(): void };

/** Swaps the picker for a transcript in one dialog slot. Pi 1.3 restores the editor, not the picker, when a nested dialog closes. */
export class TranscriptHost implements Component, Focusable {
  private view?: ThreadTranscript;
  private closeView?: () => void;
  private hasFocus = false;
  private disposed = false;
  constructor(readonly base: Hosted, private requestRender: () => void) {}

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) {
    this.hasFocus = value;
    const active: Hosted = this.view ?? this.base;
    if ('focused' in active) active.focused = value;
  }
  get capturesViewportInput(): boolean { return !!this.view; }
  get showingTranscript(): boolean { return !!this.view; }

  open(create: (close: () => void) => ThreadTranscript): Promise<void> {
    if (this.view || this.disposed) return Promise.resolve();
    return new Promise(resolve => {
      let view: ThreadTranscript | undefined;
      const close = () => {
        if (!view || this.view !== view) return;
        this.view = undefined;
        this.closeView = undefined;
        view.dispose();
        if (!this.disposed) {
          if ('focused' in this.base) this.base.focused = this.hasFocus;
          this.requestRender();
        }
        resolve();
      };
      view = create(close);
      this.view = view;
      this.closeView = close;
      if ('focused' in this.base) this.base.focused = false;
      view.focused = this.hasFocus;
      this.requestRender();
    });
  }

  handleInput(data: string): void { (this.view ?? this.base).handleInput?.(data); }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.view ? this.view.handleMouse(event) : this.base.handleMouse?.(event);
  }
  render(width: number): string[] { return (this.view ?? this.base).render(width); }
  invalidate(): void { this.base.invalidate?.(); this.view?.invalidate(); }
  dispose(): void {
    this.disposed = true;
    this.closeView?.();
    this.base.dispose?.();
  }
}
