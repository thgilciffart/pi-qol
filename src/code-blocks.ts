import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Markdown, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';

/**
 * Renders fenced code blocks in Pi's markdown as framed blocks instead of raw
 * ``` fences: a rule carrying the language label, the code indented beneath it,
 * and a closing rule. Shell code gets a dedicated highlighter that colours
 * commands, flags, variables, and operators, which highlight.js's bash grammar
 * leaves plain. Every other language keeps Pi's own highlighter.
 *
 * Code lines keep only leading spaces, never side borders, so selecting text in
 * the terminal still copies runnable code.
 */

/** Theme colour names used here; every Pi theme defines them. */
type ColorName =
  | 'mdCodeBlockBorder' | 'muted' | 'text'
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
  /** Pi's theme colours; without them shell code falls back to Pi's highlighter. */
  color?: Colorize;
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

/**
 * Highlight shell code. Lines keep their order and count, so the result can be
 * indented and wrapped like Pi's highlighter output. Unterminated quotes, as in
 * a streaming reply, colour to the end of the text.
 */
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
    // A word runs to whitespace, a quote, an operator, or a variable.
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

/** Render one fenced code block as display lines no wider than `width`. */
export function renderCodeBlock(code: string, lang: string | undefined, width: number, style: CodeBlockStyle): string[] {
  const { theme, color } = style;
  const indent = theme.codeBlockIndent ?? '  ';
  const label = (lang ?? '').trim().split(/\s+/)[0] ?? '';
  const ruleWidth = Math.max(4, Math.min(width, MAX_RULE_WIDTH));
  const labelText = label ? `─ ${label} ` : '';
  const top = theme.codeBlockBorder(labelText + '─'.repeat(Math.max(1, ruleWidth - visibleWidth(labelText))));
  const bottom = theme.codeBlockBorder('─'.repeat(ruleWidth));

  let highlighted: string[];
  if (isShellLanguage(label) && color) {
    highlighted = highlightShell(code, color, label);
  } else if (theme.highlightCode) {
    highlighted = theme.highlightCode(code, label || undefined);
  } else {
    highlighted = code.split('\n').map(line => theme.codeBlock(line));
  }

  const innerWidth = Math.max(1, width - visibleWidth(indent));
  const lines = [top];
  for (const line of highlighted) {
    if (visibleWidth(line) <= innerWidth) {
      lines.push(indent + line);
      continue;
    }
    for (const part of wrapTextWithAnsi(line, innerWidth)) lines.push(indent + part);
  }
  lines.push(bottom);
  return lines;
}

const ORIGINAL = Symbol.for('pi-qol.code-blocks.originalRenderToken');

type RenderToken = (this: any, token: any, width: number, nextTokenType?: string, styleContext?: unknown) => string[];
type PatchablePrototype = { renderToken: RenderToken; [ORIGINAL]?: RenderToken };

function prototypeOf(target: unknown): PatchablePrototype | undefined {
  const proto = (target as { prototype?: PatchablePrototype } | undefined)?.prototype;
  return proto && typeof proto.renderToken === 'function' ? proto : undefined;
}

/**
 * Replace code block rendering on a Markdown class. Installing twice, for
 * example after /reload, keeps a single wrapper around Pi's original method.
 * Returns false when the class has no renderToken method to wrap.
 */
export function installCodeBlocks(MarkdownClass: unknown, getColor: () => Colorize | undefined): boolean {
  const proto = prototypeOf(MarkdownClass);
  if (!proto) return false;
  const original = proto[ORIGINAL] ?? proto.renderToken;
  proto[ORIGINAL] = original;
  proto.renderToken = function renderToken(token, width, nextTokenType, styleContext) {
    if (token?.type !== 'code' || typeof token.text !== 'string' || !this.theme) {
      return original.call(this, token, width, nextTokenType, styleContext);
    }
    try {
      const lines = renderCodeBlock(token.text, token.lang, width, { theme: this.theme, color: getColor() });
      if (nextTokenType && nextTokenType !== 'space') lines.push('');
      return lines;
    } catch {
      return original.call(this, token, width, nextTokenType, styleContext);
    }
  };
  return true;
}

/** Restore Pi's own code block rendering. */
export function uninstallCodeBlocks(MarkdownClass: unknown): void {
  const proto = prototypeOf(MarkdownClass);
  const original = proto?.[ORIGINAL];
  if (!proto || !original) return;
  proto.renderToken = original;
  delete proto[ORIGINAL];
}

export default function codeBlocks(pi: ExtensionAPI): void {
  let ui: { theme?: { fg: (color: never, text: string) => string } } | undefined;
  const getColor = (): Colorize | undefined => {
    const theme = ui?.theme;
    return theme ? (name, text) => theme.fg(name as never, text) : undefined;
  };
  installCodeBlocks(Markdown, getColor);
  pi.on('session_start', (_event, ctx) => {
    ui = ctx.ui as typeof ui;
    installCodeBlocks(Markdown, getColor);
  });
  // Unwrap on shutdown so disabling the feature and reloading restores Pi's rendering.
  pi.on('session_shutdown', () => {
    ui = undefined;
    uninstallCodeBlocks(Markdown);
  });
}
