import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { CombinedAutocompleteProvider, type AutocompleteItem, type SlashCommand } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { formatHandoffMessage, type MainSendMode, type MainSendResult } from './side-chat.ts';

export interface CommandHost {
  session: AgentSession;
  cwd: string;
  notify: (text: string, isError?: boolean) => void;
  copyText: (text: string) => void;
  openArchive: () => void;
  allText: () => string;
  sendToMain?: (content: string, mode: MainSendMode) => MainSendResult;
  /** Open the fullscreen search viewer on this side chat (`/find`, Ctrl+F). */
  openFind?: (query?: string) => void;
  /** Open the session tree for this side chat (`/tree`, double Esc). */
  openTree?: () => void;
}

async function availableModels(session: AgentSession) {
  try {
    const models = await session.modelRuntime.getAvailable();
    if (models.length) return models;
  } catch {}
  try { return session.modelRuntime.getAvailableSnapshot(); } catch { return []; }
}

async function modelItems(session: AgentSession, prefix: string): Promise<AutocompleteItem[] | null> {
  const models = await availableModels(session);
  const needle = prefix.trim().toLowerCase();
  const filtered = models
    .filter(m => !needle || `${m.provider}/${m.id}`.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle))
    .slice(0, 30);
  if (!filtered.length) return null;
  return filtered.map(m => ({
    value: `${m.provider}/${m.id}`,
    label: `${m.provider}/${m.id}`,
    ...(m.name && m.name !== m.id ? { description: m.name } : {}),
  }));
}

function thinkingItems(session: AgentSession, prefix: string): AutocompleteItem[] | null {
  let levels: string[] = [];
  try { levels = session.getAvailableThinkingLevels(); } catch { return null; }
  const needle = prefix.trim().toLowerCase();
  const filtered = levels.filter(level => !needle || level.toLowerCase().startsWith(needle));
  return filtered.length ? filtered.map(level => ({ value: level, label: level })) : null;
}

function sendModeItems(prefix: string): AutocompleteItem[] | null {
  const needle = prefix.trim().toLowerCase();
  if (needle.includes(' ')) return null;
  const modes: AutocompleteItem[] = [
    { value: 'queue', label: 'queue', description: 'Queue after the main thread finishes its current turn (default)' },
    { value: 'steer', label: 'steer', description: 'Steer/interrupt the main thread if it is currently working' },
  ];
  const filtered = modes.filter(m => !needle || m.value.startsWith(needle));
  return filtered.length ? filtered : null;
}

/** Build the slash-command + skill + prompt-template + @file autocomplete provider for a side chat. */
export function buildSideAutocomplete(session: AgentSession, cwd: string): CombinedAutocompleteProvider {
  const commands: SlashCommand[] = [
    { name: 'send', description: 'Send a request from this side chat back to the main thread', argumentHint: '[queue|steer] [request]',
      getArgumentCompletions: prefix => sendModeItems(prefix) },
    { name: 'model', description: 'Switch or cycle the side chat model', argumentHint: '[provider/id]',
      getArgumentCompletions: prefix => modelItems(session, prefix) },
    { name: 'thinking', description: 'Set or cycle the thinking level', argumentHint: '[level]',
      getArgumentCompletions: prefix => thinkingItems(session, prefix) },
    { name: 'compact', description: 'Compact side chat context', argumentHint: '[instructions]' },
    { name: 'name', description: 'Rename this side chat tab', argumentHint: '<title>' },
    { name: 'find', description: 'Search this side chat (Ctrl+F)', argumentHint: '[query]' },
    { name: 'tree', description: 'Browse and switch branches of this side chat (Esc Esc)' },
    { name: 'copy', description: 'Copy the last reply (or full side chat)' },
    { name: 'steer', description: 'Steer a running side chat turn', argumentHint: '<message>' },
    { name: 'archive', description: 'Archive this side chat' },
    { name: 'clear', description: 'Clear status notices' },
    { name: 'help', description: 'List side chat commands and shortcuts' },
  ];

  // Prompt templates (expanded natively by session.prompt).
  try {
    for (const tpl of session.promptTemplates ?? []) {
      if (!commands.some(cmd => cmd.name === tpl.name)) {
        commands.push({ name: tpl.name, description: tpl.description || 'Prompt template' });
      }
    }
  } catch {}

  // Skills (/skill:<name>, expanded natively by session.prompt).
  try {
    const loaded = (session.resourceLoader as { getSkills?: () => { skills?: { name: string; description?: string }[] } })?.getSkills?.();
    for (const skill of loaded?.skills ?? []) {
      commands.push({ name: `skill:${skill.name}`, description: skill.description || 'Skill' });
    }
  } catch {}

  return new CombinedAutocompleteProvider(commands, cwd);
}

function lastAssistantText(session: AgentSession): string {
  const entries = session.sessionManager.getBranch();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: string; message?: { role?: string; content?: unknown } };
    if (entry.type !== 'message' || entry.message?.role !== 'assistant') continue;
    const content = entry.message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const text = (content as { type?: string; text?: string }[])
        .filter(block => block.type === 'text' && typeof block.text === 'string')
        .map(block => block.text!)
        .join('\n\n')
        .trim();
      if (text) return text;
    }
  }
  return '';
}

/**
 * Handle built-in side-chat slash commands and `!` / `!!` bash commands.
 * Returns `true` if handled locally, or `false` to send to `session.prompt` (including `/skill:` and templates).
 */
export async function handleSideCommand(raw: string, host: CommandHost): Promise<boolean> {
  const text = raw.trim();
  const { session } = host;

  if (text.startsWith('!')) {
    const excludeFromContext = text.startsWith('!!');
    const command = text.slice(excludeFromContext ? 2 : 1).trim();
    if (!command) { host.notify('Usage: !command (or !!command to omit from context)', true); return true; }
    try {
      await session.executeBash(command, undefined, { excludeFromContext });
    } catch (error) {
      host.notify(`Command failed: ${errorMessage(error)}`, true);
    }
    return true;
  }

  if (!text.startsWith('/')) return false;
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return false;
  const name = match[1]!.toLowerCase();
  const args = (match[2] ?? '').trim();

  switch (name) {
    case 'send': {
      if (!host.sendToMain) {
        host.notify('Cannot send to the main thread from here.', true);
        return true;
      }
      const modeMatch = /^(steer|queue)(?:\s+([\s\S]*))?$/i.exec(args);
      const mode: MainSendMode = modeMatch && modeMatch[1]!.toLowerCase() === 'steer' ? 'steer' : 'queue';
      const request = modeMatch ? (modeMatch[2] ?? '').trim() : args;
      const title = session.sessionManager.getSessionName() ?? 'Side chat';
      const id = session.sessionManager.getSessionName() ?? session.sessionManager.getSessionId();
      const payload = formatHandoffMessage(title, id, request || undefined);
      const result = host.sendToMain(payload, mode);
      host.notify(result.message, !result.ok);
      return true;
    }

    case 'model': {
      if (!args) {
        try {
          const result = await session.cycleModel('forward');
          if (result) host.notify(`Model: ${result.model.provider}/${result.model.id}`);
          else host.notify(session.model ? `Model: ${session.model.provider}/${session.model.id}` : 'No models available');
        } catch (error) {
          host.notify(`Could not switch model: ${errorMessage(error)}`, true);
        }
        return true;
      }
      const available = await availableModels(session);
      const needle = args.toLowerCase();
      const exact = available.find(m => `${m.provider}/${m.id}`.toLowerCase() === needle || m.id.toLowerCase() === needle);
      const found = exact ?? available.find(m => `${m.provider}/${m.id}`.toLowerCase().includes(needle));
      if (!found) { host.notify(`Model not found: ${args}`, true); return true; }
      try {
        await session.setModel(found);
        host.notify(`Model: ${found.provider}/${found.id}`);
      } catch (error) {
        host.notify(`Could not switch model: ${errorMessage(error)}`, true);
      }
      return true;
    }

    case 'thinking': {
      const levels = session.getAvailableThinkingLevels();
      if (!args) {
        const next = session.cycleThinkingLevel();
        host.notify(next ? `Thinking: ${next}` : `Thinking: ${session.thinkingLevel}`);
        return true;
      }
      const target = levels.find(level => level.toLowerCase() === args.toLowerCase());
      if (!target) {
        host.notify(`Invalid level "${args}". Available: ${levels.join(', ')}`, true);
        return true;
      }
      session.setThinkingLevel(target);
      host.notify(`Thinking: ${target}`);
      return true;
    }

    case 'compact': {
      host.notify('Compacting…');
      try {
        const result = await session.compact(args || undefined);
        host.notify(`Compacted (was ${result.tokensBefore.toLocaleString()} tokens)`);
      } catch (error) {
        host.notify(`Compaction failed: ${errorMessage(error)}`, true);
      }
      return true;
    }

    case 'name': {
      if (!args) { host.notify('Usage: /name <title>', true); return true; }
      session.sessionManager.appendSessionInfo(args);
      host.notify(`Renamed to “${args}”`);
      return true;
    }

    case 'copy': {
      const content = lastAssistantText(session) || host.allText();
      if (!content) { host.notify('Nothing to copy'); return true; }
      host.copyText(content);
      host.notify(`Copied ${content.length} characters`);
      return true;
    }

    case 'steer': {
      if (!args) { host.notify('Usage: /steer <message>', true); return true; }
      if (session.isStreaming) {
        await session.steer(args);
        host.notify('Steering message queued');
      } else {
        await session.prompt(args);
      }
      return true;
    }

    case 'find':
      if (!host.openFind) { host.notify('Search needs the fullscreen terminal UI.', true); return true; }
      host.openFind(args || undefined);
      return true;

    case 'tree':
      if (!host.openTree) { host.notify('The session tree is not available here.', true); return true; }
      host.openTree();
      return true;

    case 'archive':
      host.openArchive();
      return true;

    case 'clear':
      host.notify('');
      return true;

    case 'help':
      host.notify('/send [queue|steer] · /find · /tree · /model · /thinking · /compact · /name · /copy · /steer · /archive · !cmd · ^F search · Esc Esc tree');
      return true;

    default:
      // Let Pi expand /skill:<name> and file-based prompt templates.
      return false;
  }
}
