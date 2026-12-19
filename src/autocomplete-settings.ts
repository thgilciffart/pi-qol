import { readFileSync } from 'node:fs';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { EFFORTS, pickModel } from './model-picker.ts';
import { completions, errorMessage, findModelRef, writeJsonAtomic } from './shared.ts';

const efforts = ['current', ...EFFORTS] as const;
type Settings = { model: string; effort: typeof efforts[number]; prompt: string };
const defaults: Settings = {
  model: 'current',
  effort: 'current',
  prompt: 'Predict the next message the user will send in this conversation. Reply with only that message, written as the user would type it, in under 20 words. Do not use tools. If there is no clear next step, reply with nothing.',
};

function validate(value: unknown): Settings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a settings object.');
  const { model, effort, prompt } = { ...defaults, ...value as Partial<Settings> };
  if (typeof model !== 'string' || (model !== 'current' && !/^[^/\s]+\/\S+$/.test(model))) throw new Error('Choose current or provider/model.');
  if (!efforts.includes(effort)) throw new Error(`Choose an effort: ${efforts.join(', ')}.`);
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Enter a prompt.');
  return { model, effort, prompt: prompt.trim() };
}

export function autocompleteSettings(pi: ExtensionAPI, path: string, clear: () => void) {
  let settings: Settings | undefined;
  pi.on('session_start', (_event, ctx) => {
    try { settings = validate(JSON.parse(readFileSync(path, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') settings = defaults;
      else {
        settings = undefined;
        ctx.ui.notify(`Autocomplete paused. ${errorMessage(error)} Run /autocomplete reset to restore defaults.`, 'warning');
      }
    }
  });

  async function change(action: string, value: string, ctx: ExtensionCommandContext) {
    if (action === 'reset') return defaults;
    if (!settings) throw new Error('Run /autocomplete reset to restore defaults.');
    switch (action) {
      case 'model': {
        const model = value || await pickModel(ctx, settings.model, 'autocomplete');
        if (!model) return;
        if (model !== 'current' && !findModelRef(ctx.modelRegistry, model)) throw new Error('Unknown model. Choose current or provider/model.');
        return validate({ ...settings, model });
      }
      case 'effort': {
        const effort = value || await ctx.ui.select('Autocomplete effort', [...efforts]);
        if (effort) return validate({ ...settings, effort });
        return;
      }
      case 'prompt': {
        const prompt = value === 'default' ? defaults.prompt : value || await ctx.ui.editor('Autocomplete prompt', settings.prompt);
        if (prompt !== undefined) return validate({ ...settings, prompt });
        return;
      }
      default: throw new Error('Usage: /autocomplete [status|model|effort|prompt|reset]');
    }
  }

  pi.registerCommand('autocomplete', {
    description: 'Configure suggested replies',
    getArgumentCompletions: prefix => completions(prefix.startsWith('effort ') ? efforts.map(e => 'effort ' + e) :
      ['status', 'model', 'model current', 'effort', 'prompt', 'prompt default', 'reset'], prefix),
    handler: async (args, ctx) => {
      const [action, value = ''] = args.trim().split(/\s+([\s\S]*)/, 2);
      try {
        if (action === 'status' || (!action && !ctx.hasUI)) {
          if (!settings) throw new Error('Run /autocomplete reset to restore defaults.');
          ctx.ui.notify(`Model: ${settings.model}\nEffort: ${settings.effort}\nPrompt: ${settings.prompt}`, 'info');
          return;
        }
        do {
          let choice = action;
          if (!choice) {
            const menu = new Map([[`Model: ${settings?.model}`, 'model'], ['Use chat model', 'model current'],
              [`Effort: ${settings?.effort}`, 'effort'], ['Edit prompt', 'prompt'], ['Restore default prompt', 'prompt default'], ['Reset all', 'reset']]);
            const selected = await ctx.ui.select('Autocomplete', settings ? [...menu.keys()] : ['Reset all']);
            if (!selected) return;
            choice = menu.get(selected)!;
          }
          const [key, preset] = choice.split(' ');
          const next = await change(key, preset ?? value, ctx);
          if (!next) continue;
          await writeJsonAtomic(path, next);
          clear();
          settings = next;
          if (action) ctx.ui.notify('Autocomplete settings saved.', 'info');
        } while (!action);
      } catch (error) { ctx.ui.notify(`Autocomplete: ${errorMessage(error)}`, 'error'); }
    },
  });

  return (ctx: ExtensionContext) => {
    if (!settings) return;
    const model = settings.model === 'current' ? ctx.model : findModelRef(ctx.modelRegistry, settings.model);
    if (!model) return;
    const effort = settings.effort === 'current' ? pi.getThinkingLevel() : settings.effort;
    return { model, effort, prompt: settings.prompt };
  };
}
