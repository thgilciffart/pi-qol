import { readFileSync } from 'node:fs';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { backupInvalidSettings, errorMessage, reloadAfterSave, writeJsonAtomic } from './shared.ts';

const sizes = [75, 100, 125, 150] as const;
const inlineModes = ['typeset', 'compact', 'unicode'] as const;
const inlineHeights = ['auto', 1, 2, 3] as const;
const schema = Type.Object({
  images: Type.Optional(Type.Boolean()),
  size: Type.Enum(sizes),
  background: Type.Boolean(),
  inline: Type.Optional(Type.Enum(inlineModes)),
  inlineHeight: Type.Optional(Type.Union(inlineHeights.map(value => Type.Literal(value)))),
});
type StoredLatexSettings = Static<typeof schema>;
export type LatexSettings = {
  images: boolean;
  size: (typeof sizes)[number];
  background: boolean;
  inline: (typeof inlineModes)[number];
  inlineHeight: (typeof inlineHeights)[number];
};
export const defaults: LatexSettings = { images: false, size: 100, background: false, inline: 'typeset', inlineHeight: 'auto' };

function normalize(data: StoredLatexSettings): LatexSettings {
  return {
    images: data.images ?? defaults.images,
    size: data.size,
    background: data.background,
    inline: data.inline ?? defaults.inline,
    inlineHeight: data.inlineHeight ?? defaults.inlineHeight,
  };
}

export function loadLatexSettings(path: string): LatexSettings {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (Value.Check(schema, data)) return normalize(data);
    throw new SyntaxError('Invalid LaTeX settings.');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return defaults;
    throw error;
  }
}

function inlineHeightLabel(value: LatexSettings['inlineHeight']): string {
  return value === 'auto' ? 'Auto' : `${value} ${value === 1 ? 'row' : 'rows'}`;
}

function inlineModeLabel(value: LatexSettings['inline']): string {
  return value === 'typeset' ? 'Typeset' : value === 'compact' ? 'Compact' : 'Unicode';
}

export async function editLatex({ path, ctx }: { path: string; ctx: ExtensionCommandContext }) {
  if (!ctx.hasUI) return;
  try {
    let initial: LatexSettings | undefined;
    try { initial = loadLatexSettings(path); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      ctx.ui.notify('Invalid LaTeX settings. Save to back up the file and replace it.', 'warning');
    }
    const draft = { ...(initial ?? defaults) };
    while (true) {
      const renderer = draft.images ? 'Rendering  Images' : 'Rendering  Unicode text';
      const size = `Size  ${draft.size}%`;
      const background = `Background  ${draft.background ? 'Theme' : 'Transparent'}`;
      const inline = `Inline math  ${inlineModeLabel(draft.inline)}`;
      const inlineHeight = `Inline height  ${inlineHeightLabel(draft.inlineHeight)}`;
      const options = [renderer];
      if (draft.images) {
        options.push(size, background, inline);
        if (draft.inline === 'typeset') options.push(inlineHeight);
      }
      options.push('Save');
      const choice = await ctx.ui.select('LaTeX', options);
      if (choice === renderer) draft.images = !draft.images;
      else if (choice === size) {
        const selected = await ctx.ui.select('Equation size', sizes.map(value => `${value}%`));
        draft.size = sizes.find(value => `${value}%` === selected) ?? draft.size;
      } else if (choice === background) draft.background = !draft.background;
      else if (choice === inline) {
        const selected = await ctx.ui.select('Inline math', ['Typeset', 'Compact', 'Unicode']);
        draft.inline = inlineModes.find(value => inlineModeLabel(value) === selected) ?? draft.inline;
      } else if (choice === inlineHeight) {
        const selected = await ctx.ui.select('Inline height', inlineHeights.map(inlineHeightLabel));
        draft.inlineHeight = inlineHeights.find(value => inlineHeightLabel(value) === selected) ?? draft.inlineHeight;
      } else if (choice === 'Save' && (!initial || draft.images !== initial.images || draft.size !== initial.size || draft.background !== initial.background ||
        draft.inline !== initial.inline || draft.inlineHeight !== initial.inlineHeight)) {
        if (!initial) await backupInvalidSettings(path);
        await writeJsonAtomic(path, draft);
        await reloadAfterSave(ctx);
        return;
      } else return;
    }
  } catch (error) {
    ctx.ui.notify(errorMessage(error), 'error');
  }
}
