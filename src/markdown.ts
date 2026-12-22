import { renderLatex, type Markdown, type MarkdownOptions, type MarkdownTheme } from '@earendil-works/pi-tui';

type Token =
  | { type: 'heading'; text: string; depth: number; tokens: InlineToken[] }
  | { type: 'code'; text: string; lang?: string }
  | { type: 'latexBlock'; text: string; pending?: boolean };
type Owner = Pick<Markdown, 'invalidate'> & {
  theme: MarkdownTheme;
  options?: MarkdownOptions;
  renderInlineTokens: InlineRenderer;
  getStylePrefix(style: (text: string) => string): string;
};
type Renderer = (this: Owner, token: Token, width: number, next?: string, style?: unknown) => string[] | undefined;
type Prototype = { renderToken: Renderer };
const patches = new WeakMap<Prototype, { original: Renderer; renderers: Map<Token['type'], Renderer> }>();

function hasRenderer(value: unknown): value is Prototype {
  return typeof value === 'object' && value !== null && 'renderToken' in value && typeof value.renderToken === 'function';
}

export function setBlockRenderer(target: unknown, type: Token['type'], renderer?: Renderer): boolean {
  if (typeof target !== 'function' || !hasRenderer(target.prototype)) return false;
  const proto: Prototype = target.prototype;
  let patch = patches.get(proto);
  if (!patch) {
    if (!renderer) return false;
    const original = proto.renderToken;
    const renderers = new Map<Token['type'], Renderer>();
    patch = { original, renderers };
    patches.set(proto, patch);
    proto.renderToken = function (token, width, next, style) {
      const render = renderers.get(token?.type);
      if (render && typeof token.text === 'string') {
        const lines = render.call(this, token, width, next, style);
        if (lines) {
          if (next && next !== 'space') lines.push('');
          return lines;
        }
      }
      return original.call(this, token, width, next, style);
    };
  }
  if (renderer) patch.renderers.set(type, renderer);
  else patch.renderers.delete(type);
  if (!patch.renderers.size) {
    proto.renderToken = patch.original;
    patches.delete(proto);
  }
  return true;
}

export type InlineToken = { type: string; text?: string; raw?: string; href?: string; pending?: boolean; tokens?: InlineToken[] };
type InlineRenderer = (this: Owner, tokens: InlineToken[], style?: unknown) => string;
export type InlineMathResolver = (source: string, owner: Pick<Markdown, 'invalidate'>) => string | undefined;

let inlineMathResolver: InlineMathResolver | undefined;

export function setInlineMathResolver(resolver?: InlineMathResolver) {
  inlineMathResolver = resolver;
}

function hasInlineRenderer(value: unknown): value is { renderInlineTokens: InlineRenderer } {
  return typeof value === 'object' && value !== null && 'renderInlineTokens' in value && typeof value.renderInlineTokens === 'function';
}

type InlineTransform = (this: Owner, tokens: InlineToken[]) => InlineToken[];
type InlinePrototype = { renderInlineTokens: InlineRenderer };
const inlinePatches = new WeakMap<InlinePrototype, { original: InlineRenderer; transforms: Set<InlineTransform> }>();

export function installInlineTransform(target: unknown, transform: InlineTransform) {
  if (!hasInlineRenderer(target)) return;
  let patch = inlinePatches.get(target);
  if (!patch) {
    const original = target.renderInlineTokens;
    const transforms = new Set<InlineTransform>();
    patch = { original, transforms };
    inlinePatches.set(target, patch);
    target.renderInlineTokens = function (tokens, style) {
      for (const apply of transforms) tokens = apply.call(this, tokens);
      return original.call(this, tokens, style);
    };
  }
  const { transforms, original } = patch;
  transforms.add(transform);
  return () => {
    if (transforms.delete(transform) && !transforms.size) {
      target.renderInlineTokens = original;
      inlinePatches.delete(target);
    }
  };
}

export function installInlineMath(target: unknown) {
  return installInlineTransform(target, function (tokens) {
    if (this.options?.renderLatex === false || !tokens.some(token => token.type === 'latex')) return tokens;
    return tokens.map(token => {
      if (token.type !== 'latex' || token.pending || !token.text) return token;
      const custom = inlineMathResolver?.(token.text, this);
      if (custom !== undefined) return { type: 'text', text: custom };
      const text = renderLatex(token.text);
      if (!text || text.includes('\n')) return token;
      return { type: 'em', tokens: [{ type: 'text', text }] };
    });
  });
}
