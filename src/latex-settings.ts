import { readFileSync } from 'node:fs';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { backupInvalidSettings, errorMessage, reloadAfterSave, writeJsonAtomic } from './shared.ts';

const sizes = [75, 100, 125, 150] as const;
const schema = Type.Object({ size: Type.Enum(sizes), background: Type.Boolean() });
export type LatexSettings = Static<typeof schema>;
export const defaults: LatexSettings = { size: 100, background: false };

export function loadLatexSettings(path: string): LatexSettings {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (Value.Check(schema, data)) return data;
    throw new SyntaxError('Invalid display settings.');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return defaults;
    throw error;
  }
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
      const size = `Size  ${draft.size}%`;
      const background = `Background  ${draft.background ? 'Theme' : 'Transparent'}`;
      const choice = await ctx.ui.select('Display math', [size, background, 'Save']);
      if (choice === size) {
        const selected = await ctx.ui.select('Equation size', sizes.map(value => `${value}%`));
        draft.size = sizes.find(value => `${value}%` === selected) ?? draft.size;
      } else if (choice === background) draft.background = !draft.background;
      else if (choice === 'Save' && (!initial || draft.size !== initial.size || draft.background !== initial.background)) {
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
