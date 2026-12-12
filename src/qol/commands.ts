import { completions } from '../shared.ts';
import { resolveTarget, targetChoices, type QolTarget } from './features.ts';

export type QolAction =
  | { kind: 'editor' }
  | { kind: 'status' }
  | { kind: 'reset' }
  | { kind: 'set'; enabled: boolean; target: QolTarget };

const VERBS = ['status', 'on', 'off', 'enable', 'disable', 'reset'] as const;

function usage(): never {
  throw new Error('Usage: /qol [status|on|off <feature|domain:name>|reset]');
}

export function parseQolArgs(args: string): QolAction {
  const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const [verb, target, ...rest] = words;
  switch (verb) {
    case undefined: return { kind: 'editor' };
    case 'status':
      if (target) usage();
      return { kind: 'status' };
    case 'reset':
      if (target) usage();
      return { kind: 'reset' };
    case 'on': case 'off': case 'enable': case 'disable': {
      if (!target || rest.length) usage();
      const resolved = resolveTarget(target);
      if (!resolved) throw new Error(`Unknown feature or domain "${target}". Choose: ${targetChoices().join(', ')}.`);
      return { kind: 'set', enabled: verb === 'on' || verb === 'enable', target: resolved };
    }
    default: usage();
  }
}

export function qolCompletions(prefix: string) {
  const text = prefix.trimStart().toLowerCase();
  const targetMatch = /^(on|off|enable|disable)\s+(\S*)$/.exec(text);
  if (targetMatch) return completions(targetChoices().map(target => `${targetMatch[1]} ${target}`), text);
  return completions([...VERBS], text);
}
