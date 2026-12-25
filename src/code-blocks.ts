import { codeLabel } from './code-languages.ts';
import { setBlockRenderer } from './markdown.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import * as PiTui from '@earendil-works/pi-tui';
import { Markdown, stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { highlightTypst } from './typst-highlight.ts';

// Code lines have only spaces around them, never border characters, so a terminal selection copies runnable code.

export type ColorName =
  | 'mdCodeBlockBorder' | 'muted' | 'text' | 'strong' | 'emphasis'
  | 'syntaxComment' | 'syntaxKeyword' | 'syntaxFunction' | 'syntaxVariable'
  | 'syntaxString' | 'syntaxNumber' | 'syntaxType' | 'syntaxOperator';

export type Colorize = (color: ColorName, text: string) => string;

interface MarkdownThemeLike {
  codeBlockBorder: (text: string) => string;
  codeBlock: (text: string) => string;
  codeBlockIndent?: string;
  highlightCode?: (code: string, lang?: string) => string[];
}

export interface CodeBlockStyle {
  theme: MarkdownThemeLike;
  light?: boolean;
  color?: Colorize;
  background?: CodeBlockBackground;
  copyUrl?: (code: string) => string;
}

export interface CodeBlockBackground {
  header: string;
  body: string;
  light?: boolean;
}

const SHELL_LANGUAGES = new Set([
  'sh', 'bash', 'zsh', 'ksh', 'fish', 'shell', 'console', 'terminal', 'shellsession', 'shell-session',
]);
const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in',
  'function', 'select', 'return', 'export', 'local', 'readonly', 'declare', 'set', 'unset', 'end',
  'begin', 'switch', 'not', 'and', 'or',
]);
/** Words after which the next word is still a command, as in `sudo du`. */
const COMMAND_PREFIXES = new Set([
  'sudo', 'doas', 'env', 'time', 'exec', 'nohup', 'command', 'builtin', 'xargs', 'nice', 'watch',
  'then', 'else', 'do', 'if', 'elif', 'while', 'until', '!', 'and', 'or', 'not',
]);
const MAX_RULE_WIDTH = 80;

export function isShellLanguage(lang: string | undefined): boolean {
  return !!lang && SHELL_LANGUAGES.has(lang.toLowerCase());
}

/** Returns one entry per source line, like Pi's highlighter. */
export function highlightShell(code: string, color: Colorize, lang?: string): string[] {
  const out: string[] = [];
  const emit = (name: ColorName, text: string) => {
    // Colour each line separately so no escape sequence spans a newline.
    const parts = text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) out.push('\n');
      if (part) out.push(color(name, part));
    });
  };
  const sessionLike = !!lang && /^(console|terminal|shell-?session)$/i.test(lang);
  let commandPosition = true;
  let atLineStart = true;
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === '\n') {
      out.push('\n');
      // A trailing backslash or pipe continues the command on the next line.
      const before = code.slice(0, i).trimEnd();
      if (!before.endsWith('\\') && !/(\|\||&&|\|)$/.test(before)) commandPosition = true;
      atLineStart = true;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      let end = i;
      while (end < code.length && (code[end] === ' ' || code[end] === '\t')) end++;
      out.push(code.slice(i, end));
      i = end;
      continue;
    }
    if (sessionLike && atLineStart) {
      const prompt = /^[$#>] /.exec(code.slice(i));
      if (prompt) {
        emit('muted', prompt[0]);
        i += prompt[0].length;
        atLineStart = false;
        commandPosition = true;
        continue;
      }
    }
    atLineStart = false;
    if (ch === '#') {
      const end = lineEnd(code, i);
      emit('syntaxComment', code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const end = quotedEnd(code, i);
      emit('syntaxString', code.slice(i, end));
      i = end;
      commandPosition = false;
      continue;
    }
    if (ch === '$') {
      if (code[i + 1] === '(') {
        emit('syntaxOperator', '$(');
        i += 2;
        commandPosition = true;
        continue;
      }
      const match = /^\$(\{[^}\n]*\}?|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(code.slice(i));
      if (match) {
        emit('syntaxVariable', match[0]);
        i += match[0].length;
        commandPosition = false;
        continue;
      }
    }
    const operator = /^(\|\||&&|;;|\|&|\||&|;|>>|<<|>&|<&|&>|>|<|\(|\)|\{|\})/.exec(code.slice(i));
    if (operator) {
      emit('syntaxOperator', operator[0]);
      i += operator[0].length;
      if (/^(\|\||&&|\|&|\||;|;;|&|\(|\{)$/.test(operator[0])) commandPosition = true;
      continue;
    }
    let end = i;
    while (end < code.length && !/[\s'"`|&;<>(){}$]/.test(code[end]!)) end++;
    if (end === i) end = i + 1;
    const word = code.slice(i, end);
    i = end;
    if (/^[0-9]+$/.test(word)) {
      emit('syntaxNumber', word);
    } else if (/^--?[A-Za-z0-9]/.test(word) || /^[+-][A-Za-z0-9]/.test(word)) {
      emit('syntaxType', word);
    } else if (commandPosition && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      // An environment assignment before a command: FOO=1 cmd.
      const eq = word.indexOf('=');
      emit('syntaxVariable', word.slice(0, eq));
      emit('syntaxOperator', '=');
      if (eq + 1 < word.length) emit('text', word.slice(eq + 1));
    } else if (commandPosition && SHELL_KEYWORDS.has(word)) {
      emit('syntaxKeyword', word);
      commandPosition = COMMAND_PREFIXES.has(word);
    } else if (commandPosition && word !== '\\') {
      emit('syntaxFunction', word);
      commandPosition = COMMAND_PREFIXES.has(word);
    } else {
      emit('text', word);
    }
  }
  return out.join('').split('\n');
}

function lineEnd(code: string, from: number): number {
  const end = code.indexOf('\n', from);
  return end < 0 ? code.length : end;
}

function quotedEnd(code: string, from: number): number {
  const quote = code[from]!;
  let i = from + 1;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === '\\' && quote !== '\'') { i += 2; continue; }
    if (ch === quote) return i + 1;
    i++;
  }
  return code.length;
}

/** Fence labels Pi's highlighter lacks, mapped to the closest language it has. */
const LANGUAGE_ALIASES: Record<string, string> = {
  jsonc: 'json', json5: 'json', proto: 'protobuf', vue: 'xml', svelte: 'xml', astro: 'xml',
};

// Highlighting is the costliest part of a code block and does not depend on width, so a resize only re-wraps.
// Pi gives each message its own Markdown theme, so keying on it keeps entries per message and frees them with it.
type Highlighted = { color?: Colorize; active: unknown; lines: string[] };
const MAX_HIGHLIGHTS_PER_MESSAGE = 32;
const highlights = new WeakMap<MarkdownThemeLike, Map<string, Highlighted>>();
// Pi swaps the active theme behind stable theme objects, so a theme switch shows up only here.
const ACTIVE_THEME = Symbol.for('@earendil-works/pi-coding-agent:theme');
const activeTheme = () => (globalThis as Record<symbol, unknown>)[ACTIVE_THEME];

function highlightLines(code: string, label: string, style: CodeBlockStyle): string[] {
  let cache = highlights.get(style.theme);
  if (!cache) highlights.set(style.theme, cache = new Map());
  const key = `${label}\0${code}`;
  const active = activeTheme();
  const hit = cache.get(key);
  if (hit && hit.color === style.color && hit.active === active) return hit.lines;
  const lines = highlightUncached(code, label, style);
  // A streaming block changes on every token; keep only recent versions.
  if (cache.size >= MAX_HIGHLIGHTS_PER_MESSAGE) cache.delete(cache.keys().next().value!);
  cache.set(key, { color: style.color, active, lines });
  return lines;
}

function highlightUncached(code: string, label: string, style: CodeBlockStyle): string[] {
  const { theme, color } = style;
  if (isShellLanguage(label) && color) return highlightShell(code, color, label);
  if (/^typ(?:st)?$/i.test(label) && color) return highlightTypst(code, color);
  const language = Object.hasOwn(LANGUAGE_ALIASES, label.toLowerCase()) ? LANGUAGE_ALIASES[label.toLowerCase()] : label;
  if (theme.highlightCode) return theme.highlightCode(code, language || undefined);
  return code.split('\n').map(line => theme.codeBlock(line));
}

function wrapLines(lines: string[], width: number): string[] {
  return lines.flatMap(line => visibleWidth(line) <= width ? [line] : wrapTextWithAnsi(line, width));
}

/** Room the code keeps beside the gutter before line numbers are dropped. */
const MIN_CODE_WIDTH = 12;
const GUTTER_GAP = '  ';

export function numberLines(lines: string[], width: number, color?: Colorize): string[] {
  const digits = String(lines.length).length;
  const gutterWidth = digits + GUTTER_GAP.length;
  const numbered = width - gutterWidth >= MIN_CODE_WIDTH;
  const codeWidth = numbered ? width - gutterWidth : width;
  const blank = numbered ? ' '.repeat(gutterWidth) : '';
  return lines.flatMap((line, index) => {
    const number = String(index + 1).padStart(digits);
    const gutter = numbered ? (color ? color('syntaxComment', number) : number) + GUTTER_GAP : '';
    const parts = wrapLines([line], codeWidth);
    const gaps = wrapGaps(stripTerminalSequences(line), parts);
    return parts.map((part, i) => i === 0
      ? gutter + CODE_MARK + part
      : blank + CODE_MARK + continuationMark(gaps[i] ?? 0) + part);
  });
}

/** Spaces the wrapper dropped before each part, so a copy can rebuild the source line. */
function wrapGaps(source: string, parts: string[]): number[] {
  const gaps = [0];
  let position = 0;
  parts.forEach((part, i) => {
    const text = stripTerminalSequences(part).trim();
    if (!text) { if (i > 0) gaps.push(0); return; }
    const found = source.indexOf(text, position);
    const at = found < 0 ? position : found;
    // Copies drop trailing spaces, so count every space between the visible texts.
    if (i > 0) gaps.push(source.slice(position, at).length);
    position = at + text.length;
  });
  return gaps;
}

// Zero-width APC markers that terminals ignore. Fullscreen Pi copies selections itself, and these tell it
// to drop SKIP rows, skip text before CODE_MARK, and join continuation rows to the previous row.
const MARK_PREFIX = '\x1b_pi-qol:';
const CODE_MARK = `${MARK_PREFIX}code\x07`;
const SKIP_MARK = `${MARK_PREFIX}skip\x07`;
const continuationMark = (spaces: number) => `${MARK_PREFIX}cont:${spaces}\x07`;
const CONTINUATION_PATTERN = /\x1b_pi-qol:cont:(\d+)\x07/;

export function renderCodeBlock(code: string, lang: string | undefined, width: number, style: CodeBlockStyle): string[] {
  const label = stripTerminalSequences(lang ?? '').trim().split(/\s+/)[0] ?? '';
  return style.background
    ? renderCard(code, label, width, style, style.background)
    : renderRuled(code, label, width, style);
}

function renderCard(code: string, label: string, width: number, style: CodeBlockStyle, background: CodeBlockBackground): string[] {
  const { color } = style;
  const padX = width >= 24 ? 2 : width >= 3 ? 1 : 0;
  const innerWidth = Math.max(1, width - padX * 2);
  const pad = ' '.repeat(padX);
  const row = (bg: string, content: string) => {
    // Highlighters reset styles; put the card background back after each reset.
    const kept = content.replace(/\x1b\[(?:0|49)?m/g, match => match + bg);
    const fill = ' '.repeat(Math.max(0, innerWidth - visibleWidth(content)));
    return `${bg}${pad}${kept}${fill}${pad}\x1b[49m`;
  };

  const lines: string[] = [];
  const button = style.copyUrl ? copyButton(style.copyUrl(code), color) : undefined;
  const available = button ? innerWidth - visibleWidth(button) - 1 : -1;
  const showButton = button && visibleWidth(label) <= available;
  const title = codeLabel(label, showButton ? available : innerWidth, background.light ?? style.light);
  if (label || showButton) {
    const name = color && title ? color('muted', title) : title;
    const right = showButton ? button : '';
    const gap = ' '.repeat(Math.max(0, innerWidth - visibleWidth(name) - visibleWidth(right)));
    lines.push(row(background.header, name + gap + right) + SKIP_MARK);
  }
  lines.push(row(background.body, '') + SKIP_MARK);
  for (const line of numberLines(highlightLines(code, label, style), innerWidth, color)) lines.push(row(background.body, line));
  lines.push(row(background.body, '') + SKIP_MARK);
  return lines;
}

const COPY_LABEL = '⧉ Copy';

/** Fullscreen Pi resolves this link on click. */
export function copyButton(url: string, color?: Colorize): string {
  const text = color ? color('muted', COPY_LABEL) : COPY_LABEL;
  return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

// The id hashes the code, so re-rendering a block reuses its entry.
const COPY_SCHEME = 'pi-qol-copy:';
const MAX_COPY_TARGETS = 2000;
const copyTargets = new Map<string, string>();

export function copyUrlFor(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 0x01000193);
  const id = `${(hash >>> 0).toString(36)}-${code.length.toString(36)}`;
  if (!copyTargets.has(id)) {
    if (copyTargets.size >= MAX_COPY_TARGETS) copyTargets.delete(copyTargets.keys().next().value!);
    copyTargets.set(id, code);
  }
  return COPY_SCHEME + id;
}

export function copyTarget(url: string): { code?: string } | undefined {
  if (!url.startsWith(COPY_SCHEME)) return undefined;
  return { code: copyTargets.get(url.slice(COPY_SCHEME.length)) };
}

function renderRuled(code: string, label: string, width: number, style: CodeBlockStyle): string[] {
  const { theme } = style;
  const margin = theme.codeBlockIndent ?? '  ';
  const indent = width > visibleWidth(margin) ? margin : '';
  const ruleWidth = Math.max(1, Math.min(width, MAX_RULE_WIDTH));
  const title = codeLabel(label, ruleWidth - 4, style.light);
  const labelText = title ? `─ ${title} ` : '';
  const top = theme.codeBlockBorder(labelText + '─'.repeat(Math.max(1, ruleWidth - visibleWidth(labelText)))) + SKIP_MARK;
  const bottom = theme.codeBlockBorder('─'.repeat(ruleWidth)) + SKIP_MARK;
  const innerWidth = Math.max(1, width - visibleWidth(indent));
  const body = numberLines(highlightLines(code, label, style), innerWidth, style.color);
  return [top, ...body.map(line => indent + line), bottom];
}

export function cardBackground(bodyAnsi: string): CodeBlockBackground {
  const rgb = /^\x1b\[48;2;(\d+);(\d+);(\d+)m$/.exec(bodyAnsi);
  if (!rgb) return { body: bodyAnsi, header: bodyAnsi };
  const [r, g, b] = rgb.slice(1, 4).map(Number) as [number, number, number];
  const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  const shift = (value: number) => Math.max(0, Math.min(255, Math.round(dark ? value + 14 : value - 14)));
  return { body: bodyAnsi, light: !dark, header: `\x1b[48;2;${shift(r)};${shift(g)};${shift(b)}m` };
}

export function installCodeBlocks(MarkdownClass: unknown, getStyle: () => Omit<CodeBlockStyle, 'theme'>): boolean {
  return setBlockRenderer(MarkdownClass, 'code', function (token, width) {
    if (token.type === 'code' && this.theme) return renderCodeBlock(token.text, token.lang, width, { ...getStyle(), theme: this.theme });
  });
}

export function uninstallCodeBlocks(MarkdownClass: unknown): void {
  setBlockRenderer(MarkdownClass, 'code');
}

interface CopyRow { skip: boolean; spaces?: number }

const SELECTION_ORIGINALS = Symbol.for('pi-qol.code-blocks.originalSelection');
const COLLECT = Symbol.for('pi-qol.code-blocks.collectRows');

type Columns = { start: number; end: number };
type SelectionColumns = (this: any, line: string, row: number, selection: unknown, minColumn?: number, maxColumn?: number) => Columns;
type SelectionText = (this: any) => string | undefined;
type Render = (this: any, ...args: unknown[]) => unknown;
interface SelectionPrototype {
  getSelectionColumns: SelectionColumns;
  getActiveSelectionText: SelectionText;
  doRender?: Render;
  [SELECTION_ORIGINALS]?: { columns: SelectionColumns; text: SelectionText; render?: Render };
}

type OpenUrl = (url: string) => void;
const ORIGINAL_OPEN_URL = Symbol.for('pi-qol.code-blocks.originalOpenUrl');

const wrappedScreens = new Set<WeakRef<any>>();
let fullscreenSeen = false;

export function isFullscreenActive(): boolean {
  return fullscreenSeen;
}

function wrapOpenUrl(screen: any): void {
  if (screen[ORIGINAL_OPEN_URL] !== undefined) return;
  const original: OpenUrl | undefined = screen.openUrl;
  screen[ORIGINAL_OPEN_URL] = original ?? null;
  screen.openUrl = (url: string) => {
    const target = copyTarget(url);
    if (!target) return original?.call(screen, url);
    if (target.code === undefined) {
      screen.flash?.('Could not copy this block');
      return;
    }
    void Promise.resolve(screen.copyTextToClipboard?.(target.code)).catch(() => screen.flash?.('Could not copy'));
  };
  wrappedScreens.add(new WeakRef(screen));
}

function unwrapOpenUrls(): void {
  for (const ref of wrappedScreens) {
    const screen = ref.deref();
    if (!screen || screen[ORIGINAL_OPEN_URL] === undefined) continue;
    const original = screen[ORIGINAL_OPEN_URL];
    if (original === null) delete screen.openUrl;
    else screen.openUrl = original;
    delete screen[ORIGINAL_OPEN_URL];
  }
  wrappedScreens.clear();
  fullscreenSeen = false;
}

function selectionPrototype(target: unknown): SelectionPrototype | undefined {
  const proto = (target as { prototype?: SelectionPrototype } | undefined)?.prototype;
  return proto && typeof proto.getSelectionColumns === 'function' && typeof proto.getActiveSelectionText === 'function'
    ? proto : undefined;
}

export function codeSelection(line: string, columns: Columns): { columns: Columns; row: CopyRow } {
  if (!line.includes(MARK_PREFIX)) return { columns, row: { skip: false } };
  if (line.includes(SKIP_MARK)) return { columns: { start: columns.start, end: columns.start }, row: { skip: true } };
  const at = line.indexOf(CODE_MARK);
  if (at < 0) return { columns, row: { skip: false } };
  const codeStart = visibleWidth(line.slice(0, at));
  const start = Math.max(columns.start, codeStart);
  const continuation = CONTINUATION_PATTERN.exec(line);
  return {
    columns: { start, end: Math.max(start, columns.end) },
    row: { skip: false, spaces: continuation ? Number(continuation[1]) : undefined },
  };
}

export function joinCopiedRows(text: string, rows: readonly CopyRow[]): string | undefined {
  const lines = text.split('\n');
  if (lines.length !== rows.length) return text;
  const out: string[] = [];
  lines.forEach((line, i) => {
    const row = rows[i]!;
    if (row.skip) return;
    if (row.spaces !== undefined && out.length > 0) out[out.length - 1] += ' '.repeat(row.spaces) + line;
    else out.push(line);
  });
  const result = out.join('\n');
  return result.length > 0 ? result : undefined;
}

/** Returns false on Pi versions whose TUI class lacks the selection methods. */
export function installCodeSelection(TuiClass: unknown): boolean {
  const proto = selectionPrototype(TuiClass);
  if (!proto) return false;
  const originals = proto[SELECTION_ORIGINALS]
    ?? { columns: proto.getSelectionColumns, text: proto.getActiveSelectionText, render: proto.doRender };
  proto[SELECTION_ORIGINALS] = originals;
  const render = originals.render;
  if (render) {
    proto.doRender = function doRender(...args) {
      fullscreenSeen = true;
      wrapOpenUrl(this);
      return render.apply(this, args);
    };
  }
  proto.getSelectionColumns = function getSelectionColumns(line, row, selection, minColumn, maxColumn) {
    const columns = originals.columns.call(this, line, row, selection, minColumn, maxColumn);
    const result = codeSelection(line, columns);
    (this[COLLECT] as CopyRow[] | undefined)?.push(result.row);
    return result.columns;
  };
  proto.getActiveSelectionText = function getActiveSelectionText() {
    const rows: CopyRow[] = [];
    this[COLLECT] = rows;
    let text: string | undefined;
    try {
      text = originals.text.call(this);
    } finally {
      delete this[COLLECT];
    }
    return text === undefined ? undefined : joinCopiedRows(text, rows);
  };
  return true;
}

export function uninstallCodeSelection(TuiClass: unknown): void {
  const proto = selectionPrototype(TuiClass);
  const originals = proto?.[SELECTION_ORIGINALS];
  if (!proto || !originals) return;
  proto.getSelectionColumns = originals.columns;
  proto.getActiveSelectionText = originals.text;
  if (originals.render) proto.doRender = originals.render;
  delete proto[SELECTION_ORIGINALS];
  unwrapOpenUrls();
}

/** Pi's fullscreen TUI class, absent from older pi-tui versions. */
const TuiAltScreen = (PiTui as Record<string, unknown>).TuiAltScreen;

const CARD_BACKGROUND = 'toolPendingBg';

interface ThemeLike {
  readonly appearance?: string;
  fg: (color: never, text: string) => string;
  bold: (text: string) => string;
  italic: (text: string) => string;
  getBgAnsi?: (color: never) => string;
}

const ACTIVE_OWNER = Symbol.for('pi-qol.code-blocks.activeOwner');

export default function codeBlocks(pi: ExtensionAPI): void {
  const owner = Symbol('code-blocks');
  let installed = false;
  let ui: { theme?: ThemeLike } | undefined;
  let cached: { theme: ThemeLike; bodyAnsi: string; background: CodeBlockBackground } | undefined;
  // One colorizer per theme, so highlighted code stays cached across renders.
  let colors: { theme: ThemeLike; color: Colorize } | undefined;
  const getStyle = (): Omit<CodeBlockStyle, 'theme'> => {
    const theme = ui?.theme;
    if (!theme) return {};
    if (colors?.theme !== theme) {
      colors = {
        theme,
        color: (name, text) => name === 'strong' ? theme.bold(theme.fg('text' as never, text))
          : name === 'emphasis' ? theme.italic(theme.fg('text' as never, text))
          : theme.fg(name as never, text),
      };
    }
    const { color } = colors;
    let bodyAnsi: string | undefined;
    try { bodyAnsi = theme.getBgAnsi?.(CARD_BACKGROUND as never); } catch { bodyAnsi = undefined; }
    const light = theme.appearance === 'light';
    if (!bodyAnsi) return { color, light };
    // Outside fullscreen Pi, the terminal would try to open the link.
    const copyUrl = isFullscreenActive() ? copyUrlFor : undefined;
    if (cached?.theme !== theme || cached.bodyAnsi !== bodyAnsi) {
      cached = { theme, bodyAnsi, background: cardBackground(bodyAnsi) };
    }
    return { color, light, background: cached.background, copyUrl };
  };
  // Install only for live TUI sessions so background/standby extension reloads (e.g. subagents)
  // never overwrite or uninstall the active terminal's Markdown / selection hooks.
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    ui = ctx.ui as typeof ui;
    installed = true;
    (globalThis as Record<symbol, unknown>)[ACTIVE_OWNER] = owner;
    installCodeBlocks(Markdown, getStyle);
    installCodeSelection(TuiAltScreen);
    if (typeof ctx.ui.setWidget === 'function') {
      ctx.ui.setWidget('pi-qol-code-blocks', tui => {
        tui.invalidate();
        tui.requestRender(true);
        queueMicrotask(() => ctx.ui.setWidget('pi-qol-code-blocks', undefined));
        return { render: () => [], invalidate() {} };
      });
    }
  });
  // Unwrap on shutdown only if this TUI session still owns the installation.
  pi.on('session_shutdown', () => {
    if (!installed) return;
    installed = false;
    ui = undefined;
    cached = undefined;
    colors = undefined;
    const globals = globalThis as Record<symbol, unknown>;
    if (globals[ACTIVE_OWNER] === owner) {
      delete globals[ACTIVE_OWNER];
      uninstallCodeBlocks(Markdown);
      uninstallCodeSelection(TuiAltScreen);
    }
  });
}
