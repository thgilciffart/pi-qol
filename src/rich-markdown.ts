import { getAgentDir, SettingsManager, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Markdown, colorToHex, getCapabilities, wrapTextWithAnsi, type MarkdownTheme } from '@earendil-works/pi-tui';
import { createHeadingImages } from './heading-images.ts';
import { decodeHTMLStrict } from 'entities';
import { installInlineTransform, setBlockRenderer, type InlineToken } from './markdown.ts';

let users = 0;
let restore: (() => void) | undefined;
export function richMarkdownEnabled() { return users > 0; }

function readableText(text: string) {
  return decodeHTMLStrict(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ');
}

function format(tokens: InlineToken[]): InlineToken[] {
  let skip = 0;
  return tokens.map((token, index) => {
    if (index < skip) return { type: 'text', text: '' };
    if (token.type === 'link' && token.tokens?.some(child => child.type === 'image')) {
      return { ...token, tokens: token.tokens.map(child => child.type === 'image' ? { type: 'text', text: child.text || '[Image]' } : child) };
    }
    if (token.type === 'html') {
      const tag = /^<(kbd|code|b|strong|i|em|s|del)>$/i.exec(token.raw ?? '')?.[1]?.toLowerCase();
      const body = tokens[index + 1];
      const end = tokens[index + 2];
      if (tag && body?.type === 'text' && end?.type === 'html' && end.raw?.toLowerCase() === '</' + tag + '>') {
        skip = index + 3;
        if (tag === 'kbd' || tag === 'code') return { type: 'codespan', text: readableText(body.text ?? '') };
        const type = tag === 'b' || tag === 'strong' ? 'strong' : tag === 'em' || tag === 'i' ? 'em' : 'del';
        return { type, tokens: [body] };
      }
    }
    if (token.type === 'text' && token.text && !token.tokens) {
      const text = readableText(token.text);
      return text === token.text ? token : { ...token, text };
    }
    if (token.type === 'image') {
      const label = { type: 'text', text: token.text ? '[Image: ' + token.text + ']' : '[Image]' };
      const href = token.href;
      if (!href || /[\x00-\x1f\x7f-\x9f]/.test(href) || /^(?!https?:)[a-z][\w+.-]*:/i.test(href)) return { ...label, text: readableText(label.text) };
      return { type: 'link', href, tokens: [label] };
    }
    if (token.type === 'html' && /^<br\s*\/?>$/i.test(token.raw ?? '')) return { type: 'br' };
    return token;
  });
}

type Cell = { tokens?: InlineToken[] };
type Table = { header: Cell[]; rows: Cell[][] };
type TableRenderer = (this: { theme: MarkdownTheme; renderInlineTokens(tokens: InlineToken[], style?: unknown): string },
  table: Table, width: number, next?: string, style?: unknown) => string[];

function hasTableRenderer(target: unknown): target is { renderTable: TableRenderer } {
  return typeof target === 'object' && target !== null && 'renderTable' in target && typeof target.renderTable === 'function';
}

function installTables(target: unknown) {
  if (!hasTableRenderer(target)) return;
  const original = target.renderTable;
  target.renderTable = function (table, width, next, style) {
    if (!table.rows.length || width >= table.header.length * 8 + 1) return original.call(this, table, width, next, style);
    const headers = table.header.map(cell => this.theme.bold(this.renderInlineTokens(cell.tokens ?? [], style)));
    const lines: string[] = [];
    for (const row of table.rows) {
      if (lines.length) lines.push('');
      row.forEach((cell, index) => {
        const label = headers[index] ? headers[index] + ': ' : '';
        lines.push(...wrapTextWithAnsi(label + this.renderInlineTokens(cell.tokens ?? [], style), Math.max(1, width)));
      });
    }
    if (next && next !== 'space') lines.push('');
    return lines;
  };
  return () => { target.renderTable = original; };
}

export function installRichMarkdown(headingColor?: () => string) {
  if (!users) {
    const images = headingColor && getCapabilities().images ? createHeadingImages() : undefined;
    setBlockRenderer(Markdown, 'heading', function (token, width, _next, style) {
      if (token.type !== 'heading' || !Array.isArray(token.tokens) ||
          typeof this.getStylePrefix !== 'function' || typeof this.renderInlineTokens !== 'function') return;
      if (images && headingColor && !style && token.tokens.every(part => part.type === 'text')) {
        const padding = Reflect.get(this, 'paddingX');
        const text = format(token.tokens).map(part => part.text).join('');
        const lines = images({ token, width, depth: token.depth, text, color: headingColor(),
          padding: typeof padding === 'number' ? padding : 0 });
        if (lines) return lines;
      }
      if (token.depth < 3) return;
      const theme = this.theme;
      const applyText = (text: string) => {
        switch (token.depth) {
          case 3: return theme.heading(theme.italic(text));
          case 4: return theme.heading(text);
          case 5: return theme.bold(text);
          default: return theme.italic(text);
        }
      };
      return [this.renderInlineTokens(token.tokens, { applyText, stylePrefix: this.getStylePrefix(applyText) })];
    });
    const restoreInline = installInlineTransform(Markdown.prototype, format);
    const restoreTables = installTables(Markdown.prototype);
    restore = () => {
      setBlockRenderer(Markdown, 'heading');
      restoreTables?.();
      restoreInline?.();
    };
  }
  users++;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (--users === 0) {
      restore?.();
      restore = undefined;
    }
  };
}

export default function richMarkdown(pi: ExtensionAPI) {
  let dispose: (() => void) | undefined;
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui' || dispose) return;
    const images = getCapabilities().images && SettingsManager.create(ctx.cwd, getAgentDir(),
      { projectTrusted: ctx.isProjectTrusted() }).getShowImages();
    dispose = installRichMarkdown(images ? () => colorToHex(ctx.ui.theme.colors.mdHeading) : undefined);
  });
  pi.on('session_shutdown', () => {
    dispose?.();
    dispose = undefined;
  });
}
