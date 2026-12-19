import { readFileSync } from 'node:fs';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { errorMessage, writeJsonAtomic } from './shared.ts';

const sizes = [75, 100, 125, 150] as const;
export type LatexSettings = { size: typeof sizes[number]; background: boolean };
export const defaults: LatexSettings = { size: 100, background: false };

export function loadLatexSettings(path: string): LatexSettings {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (data && typeof data === 'object' && 'size' in data && 'background' in data) {
      const size = sizes.find(value => value === data.size);
      if (size && typeof data.background === 'boolean') return { size, background: data.background };
    }
    throw new Error('Invalid LaTeX settings.');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return defaults;
    throw error;
  }
}

export async function editLatex({ path, ctx }: { path: string; ctx: ExtensionCommandContext }) {
  if (!ctx.hasUI) return;
  try {
    const initial = loadLatexSettings(path);
    const draft = { ...initial };
    while (true) {
      const size = `Size  ${draft.size}%`;
      const background = `Background  ${draft.background ? 'Theme' : 'Transparent'}`;
      const choice = await ctx.ui.select('Display math', [size, background, 'Save']);
      if (choice === size) {
        const selected = await ctx.ui.select('Equation size', sizes.map(value => `${value}%`));
        draft.size = sizes.find(value => `${value}%` === selected) ?? draft.size;
      } else if (choice === background) draft.background = !draft.background;
      else if (choice === 'Save' && (draft.size !== initial.size || draft.background !== initial.background)) {
        await writeJsonAtomic(path, draft);
        await ctx.reload();
        return;
      } else return;
    }
  } catch (error) {
    ctx.ui.notify(errorMessage(error), 'error');
  }
}
