import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { checkShellGrep } from './shell-grep.ts';

export default function modernTools(pi: ExtensionAPI): void {
  pi.on('before_agent_start', ({ systemPromptOptions: options }) => {
    const active = options.selectedTools.filter(name => !options.hiddenTools.includes(name));
    const builtins = ['grep', 'find', 'ls'].filter(name => active.includes(name));
    const lines = [];
    if (builtins.length) lines.push(`Prefer Pi's built-in tools: ${builtins.join(', ')}.`);
    if (active.includes('bash')) {
      lines.push('Use jq to extract JSON fields and ast-grep (never sg) for structural code search. In bash use rg for text search and fd to find files by name. Simple grep commands are rewritten to rg. Unsupported grep commands are blocked.');
      lines.push("Protect ast-grep metavariables from shell expansion, e.g. ast-grep run -l ts -p '$OBJ.$METHOD($ARG)' src.");
    }
    if (lines.length) options.sections.tool_preferences = [options.sections.tool_preferences, ...lines].filter(Boolean).join('\n');
  });

  pi.on('tool_call', event => {
    if (event.toolName !== 'bash' || typeof event.input.command !== 'string') return;
    const command = checkShellGrep(event.input.command);
    if (command !== null) {
      event.input.command = command;
      return;
    }
    const alternative = pi.getActiveTools().includes('grep') ? 'Pi’s built-in grep (ripgrep) or rg in bash' : 'rg in bash';
    return { block: true, reason: `Cannot safely convert this grep command. Use ${alternative}.` };
  });
}
