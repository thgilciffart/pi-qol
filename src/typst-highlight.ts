import type { Colorize, ColorName } from './code-blocks.ts';

/**
 * A small Typst highlighter for code blocks; highlight.js has no Typst
 * grammar. It follows Typst's three modes: markup (the default), code (after
 * `#`, or inside a code expression's brackets), and math (between `$`). A
 * stack of frames tracks nesting, so `#f(x)[content]` returns to markup
 * inside the brackets and to the outer mode after them.
 *
 * Lines keep their order and count, like the shell highlighter.
 */

const KEYWORDS = new Set([
  'let', 'set', 'show', 'import', 'include', 'if', 'else', 'for', 'while', 'return', 'context',
  'break', 'continue', 'in', 'as', 'and', 'or', 'not',
]);
/** Keywords that start a statement running to the end of the line, as in `#set text(...)`. */
const STATEMENTS = new Set(['let', 'set', 'show', 'import', 'include', 'if', 'for', 'while', 'return', 'context']);
const LITERALS = new Set(['none', 'auto', 'true', 'false']);
const IDENT = /^[A-Za-z_][A-Za-z0-9_-]*/;
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:pt|mm|cm|in|em|fr|deg|rad|%)?/;
const CODE_OPERATOR = /^(?:=>|==|!=|<=|>=|\+=|-=|\*=|\/=|\.\.|[=+\-*/<>.,:;!?])/;

interface Frame {
  mode: 'markup' | 'code';
  /** The character that closes the frame; a statement frame closes at the line end. */
  close?: ')' | ']' | '}' | '\n';
  /** An embedded expression from markup: after it closes, `(`, `[` or `.field` continue it. */
  chain?: boolean;
}

export function highlightTypst(code: string, color: Colorize): string[] {
  const out: string[] = [];
  const emit = (name: ColorName, text: string) => {
    const parts = text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) out.push('\n');
      if (part) out.push(color(name, part));
    });
  };
  const stack: Frame[] = [{ mode: 'markup' }];
  let i = 0;
  let atLineStart = true;
  let heading = false;
  let strong = false;
  let emphasis = false;

  const rest = () => code.slice(i);
  const take = (name: ColorName, length: number) => {
    emit(name, code.slice(i, i + length));
    i += length;
    atLineStart = false;
  };
  const untilClosing = (from: number, marker: string) => {
    const end = code.indexOf(marker, from);
    return end < 0 ? code.length - i : end + marker.length - i;
  };
  /** After an embedded expression: `.field`, then call arguments or a content block. */
  const continueChain = () => {
    while (code[i] === '.' && IDENT.test(code.slice(i + 1))) {
      take('syntaxOperator', 1);
      const name = IDENT.exec(rest())![0];
      take(code[i + name.length] === '(' || code[i + name.length] === '[' ? 'syntaxFunction' : 'syntaxVariable', name.length);
    }
    if (code[i] === '(') { take('syntaxOperator', 1); stack.push({ mode: 'code', close: ')', chain: true }); }
    else if (code[i] === '[') { take('syntaxOperator', 1); stack.push({ mode: 'markup', close: ']', chain: true }); }
  };
  /** Shared by both modes: comments, raw text, math, and closing the current frame. */
  const common = (frame: Frame): boolean => {
    const text = rest();
    if (text.startsWith('//')) {
      const end = code.indexOf('\n', i);
      take('syntaxComment', (end < 0 ? code.length : end) - i);
      return true;
    }
    if (text.startsWith('/*')) { take('syntaxComment', untilClosing(i + 2, '*/')); return true; }
    if (text.startsWith('```')) { take('syntaxString', untilClosing(i + 3, '```')); return true; }
    if (text[0] === '`') { take('syntaxString', untilClosing(i + 1, '`')); return true; }
    if (text[0] === '$') {
      let end = i + 1;
      while (end < code.length && code[end] !== '$') end += code[end] === '\\' ? 2 : 1;
      take('syntaxNumber', Math.min(code.length, end + 1) - i);
      return true;
    }
    if (frame.close && frame.close !== '\n' && text[0] === frame.close) {
      take('syntaxOperator', 1);
      stack.pop();
      if (frame.mode === 'markup') { strong = false; emphasis = false; }
      if (frame.chain) continueChain();
      return true;
    }
    return false;
  };

  const markup = (frame: Frame) => {
    const text = rest();
    if (atLineStart) {
      const indent = /^[ \t]*/.exec(text)![0];
      const marker = /^(=+)[ \t]/.exec(text.slice(indent.length));
      if (marker) {
        out.push(indent);
        i += indent.length;
        take('syntaxKeyword', marker[1]!.length);
        heading = true;
        return;
      }
      const list = /^(?:[-+/]|\d+\.)(?=[ \t])/.exec(text.slice(indent.length));
      if (list) {
        out.push(indent);
        i += indent.length;
        take('syntaxOperator', list[0].length);
        return;
      }
    }
    if (common(frame)) return;
    const ch = text[0]!;
    if (ch === '#') {
      const name = IDENT.exec(text.slice(1))?.[0];
      if (name && STATEMENTS.has(name)) {
        take('syntaxKeyword', name.length + 1);
        stack.push({ mode: 'code', close: '\n' });
        return;
      }
      if (name) {
        const next = code[i + 1 + name.length];
        const kind: ColorName = KEYWORDS.has(name) ? 'syntaxKeyword' : LITERALS.has(name) ? 'syntaxNumber'
          : next === '(' || next === '[' ? 'syntaxFunction' : 'syntaxVariable';
        take(kind, name.length + 1);
        continueChain();
        return;
      }
      if (text[1] === '(' || text[1] === '{' || text[1] === '[') {
        take('syntaxOperator', 1);
        continueChain();
        if (code[i] === '{') { take('syntaxOperator', 1); stack.push({ mode: 'code', close: '}', chain: true }); }
        return;
      }
    }
    if (ch === '\\') { take('syntaxOperator', Math.min(2, text.length)); return; }
    if (ch === '*') { take('syntaxOperator', 1); strong = !strong; return; }
    if (ch === '_') { take('syntaxOperator', 1); emphasis = !emphasis; return; }
    const label = /^<[A-Za-z0-9_\-:.]+>/.exec(text) ?? /^@[A-Za-z0-9_\-:.]+/.exec(text);
    if (label) { take('syntaxVariable', label[0].length); return; }
    // Plain text runs to the next character that can start something.
    const run = /^[^\n#*_`$<@\]\\/]+/.exec(text)?.[0] ?? ch;
    const style: ColorName = heading ? 'syntaxKeyword' : strong ? 'strong' : emphasis ? 'emphasis' : 'text';
    if (/^[ \t]+$/.test(run)) out.push(run); else emit(style, run);
    i += run.length;
    if (run.trim()) atLineStart = false;
  };

  const codeMode = (frame: Frame) => {
    const text = rest();
    if (text[0] === ' ' || text[0] === '\t') {
      const space = /^[ \t]+/.exec(text)![0];
      out.push(space);
      i += space.length;
      return;
    }
    if (common(frame)) return;
    const ch = text[0]!;
    if (ch === '"') {
      let end = i + 1;
      while (end < code.length && code[end] !== '"' && code[end] !== '\n') end += code[end] === '\\' ? 2 : 1;
      take('syntaxString', Math.min(code.length, end + 1) - i);
      return;
    }
    const number = NUMBER.exec(text);
    if (number) { take('syntaxNumber', number[0].length); return; }
    const ident = IDENT.exec(text);
    if (ident) {
      const name = ident[0];
      const after = code.slice(i + name.length);
      const kind: ColorName = KEYWORDS.has(name) ? 'syntaxKeyword'
        : LITERALS.has(name) ? 'syntaxNumber'
        : after[0] === '(' || after[0] === '[' ? 'syntaxFunction'
        : /^[ \t]*:(?!:)/.test(after) && frame.close === ')' ? 'syntaxVariable'
        : 'text';
      take(kind, name.length);
      return;
    }
    if (ch === '[') { take('syntaxOperator', 1); stack.push({ mode: 'markup', close: ']' }); return; }
    if (ch === '(') { take('syntaxOperator', 1); stack.push({ mode: 'code', close: ')' }); return; }
    if (ch === '{') { take('syntaxOperator', 1); stack.push({ mode: 'code', close: '}' }); return; }
    const label = /^<[A-Za-z0-9_\-:.]+>/.exec(text);
    if (label) { take('syntaxVariable', label[0].length); return; }
    const operator = CODE_OPERATOR.exec(text);
    take(operator ? 'syntaxOperator' : 'text', operator ? operator[0].length : 1);
  };

  while (i < code.length) {
    const frame = stack[stack.length - 1]!;
    if (code[i] === '\n') {
      out.push('\n');
      i++;
      atLineStart = true;
      heading = false;
      if (frame.close === '\n') stack.pop();
      // A blank line ends a paragraph, and with it any unclosed strong or emphasis.
      if (code[i] === '\n') { strong = false; emphasis = false; }
      continue;
    }
    if (frame.mode === 'markup') markup(frame);
    else codeMode(frame);
  }
  return out.join('').split('\n');
}
