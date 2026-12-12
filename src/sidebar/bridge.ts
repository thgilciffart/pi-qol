import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { SessionManager, type SessionEntry, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import { formatThreadSlice, listSideChats, sideEntries } from './side-chat.ts';

export interface LiveSideChat {
  id: string;
  title: string;
  slug: string;
  path?: string;
  preview?: string;
  working: boolean;
  readEntries: () => readonly SessionEntry[];
}

export interface OpenSideChatHandle {
  id: string;
  title: string;
  path?: string;
  streaming: boolean;
  entries: () => readonly SessionEntry[];
}

/** Stable lowercase slug for `@side:<slug>` mentions in the main chat. */
export function sideChatSlug(title: string, fallback = 'side-chat'): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || fallback;
}

/** Merge open in-memory side chat tabs with saved side chat files on disk (open tabs win for live state). */
export async function collectSideChats(
  openTabs: readonly OpenSideChatHandle[],
  parentFile: string | undefined,
): Promise<LiveSideChat[]> {
  const byPath = new Map<string, LiveSideChat>();
  const list: LiveSideChat[] = [];
  const usedSlugs = new Set<string>();
  const uniqueSlug = (title: string, fallback: string) => {
    const base = sideChatSlug(title, fallback);
    if (!usedSlugs.has(base)) { usedSlugs.add(base); return base; }
    let n = 2;
    while (usedSlugs.has(`${base}-${n}`)) n++;
    const next = `${base}-${n}`;
    usedSlugs.add(next);
    return next;
  };

  for (const tab of openTabs) {
    const item: LiveSideChat = {
      id: tab.id,
      title: tab.title,
      slug: uniqueSlug(tab.title, tab.id.slice(0, 8)),
      ...(tab.path ? { path: tab.path } : {}),
      working: tab.streaming,
      readEntries: tab.entries,
    };
    if (tab.path) byPath.set(tab.path, item);
    list.push(item);
  }

  for (const saved of await listSideChats(parentFile)) {
    const existing = byPath.get(saved.path);
    if (existing) {
      if (saved.preview && !existing.preview) existing.preview = saved.preview;
      continue;
    }
    const id = basename(saved.path, '.jsonl');
    list.push({
      id,
      title: saved.title,
      slug: uniqueSlug(saved.title, id.slice(0, 8)),
      path: saved.path,
      ...(saved.preview ? { preview: saved.preview } : {}),
      working: false,
      readEntries: () => {
        if (!existsSync(saved.path)) return [];
        try { return sideEntries(SessionManager.open(saved.path)); } catch { return []; }
      },
    });
  }

  return list;
}

/** Find a side chat by exact slug, title, id, filename, or case-insensitive substring match. */
export function matchSideChat(chats: readonly LiveSideChat[], selector: string): LiveSideChat | undefined {
  const needle = selector.trim().replace(/^@side:/i, '').toLowerCase();
  if (!needle) return undefined;
  return chats.find(c =>
    c.slug.toLowerCase() === needle
    || c.title.toLowerCase() === needle
    || c.id.toLowerCase() === needle
    || (c.path && basename(c.path, '.jsonl').toLowerCase() === needle))
    ?? chats.find(c =>
      c.slug.toLowerCase().includes(needle)
      || c.title.toLowerCase().includes(needle)
      || c.id.toLowerCase().includes(needle));
}

const READ_SIDE_CHAT_PARAMS = Type.Object({
  side_chat: Type.Optional(Type.String({
    description: 'Title, @side:slug, or ID of the side chat to read. Omit to list all open and saved side chats for the current thread.',
  })),
  query: Type.Optional(Type.String({
    description: 'Optional case-insensitive keyword filter when reading a side chat.',
  })),
  limit: Type.Optional(Type.Number({
    description: 'Maximum number of recent items to return (default 30, max 200).',
  })),
  include_tools: Type.Optional(Type.Boolean({
    description: 'When true, include full tool call arguments and results. Default false (compact one-line tool summaries).',
  })),
});

/** Main-thread tool letting the main agent list or read any open or saved side chat of the current session. */
export function createReadSideChatTool(
  getSideChats: () => Promise<LiveSideChat[]>,
): ToolDefinition<typeof READ_SIDE_CHAT_PARAMS> {
  return {
    name: 'read_side_chat',
    label: 'Read side chat',
    description: 'List or read side chats belonging to this main thread (both currently open tabs and saved side chats). Call with no arguments to list available side chats, or pass side_chat to read its messages.',
    promptSnippet: 'read_side_chat: List or read side chats for this thread (pass side_chat title/slug/id to read, or omit to list).',
    parameters: READ_SIDE_CHAT_PARAMS,
    async execute(_toolCallId, params) {
      const chats = await getSideChats();
      if (!params.side_chat?.trim()) {
        if (!chats.length) {
          return { content: [{ type: 'text', text: 'This thread has no open or saved side chats.' }], details: { count: 0 } };
        }
        const lines = chats.map(c => {
          const extras = [c.working ? 'working' : '', c.preview ? `latest: "${c.preview.slice(0, 80)}"` : ''].filter(Boolean).join(', ');
          return `- "${c.title}" (@side:${c.slug}${extras ? `, ${extras}` : ''})`;
        });
        return {
          content: [{ type: 'text', text: `## Side chats for this thread (${chats.length})\n\n${lines.join('\n')}` }],
          details: { count: chats.length },
        };
      }
      const target = matchSideChat(chats, params.side_chat);
      if (!target) {
        const available = chats.length
          ? `Available side chats: ${chats.map(c => `"${c.title}" (@side:${c.slug})`).join(', ')}.`
          : 'There are currently no open or saved side chats for this thread.';
        return {
          content: [{ type: 'text', text: `Side chat not found: "${params.side_chat}". ${available}` }],
          details: { found: false },
        };
      }
      const meta = `Side chat: "${target.title}" (@side:${target.slug}${target.working ? ', working' : ''})`;
      const text = formatThreadSlice(
        target.readEntries(),
        `Side chat "${target.title}"`,
        'This side chat has no messages yet.',
        { limit: params.limit, includeTools: params.include_tools, query: params.query },
        meta,
      );
      return { content: [{ type: 'text', text }], details: { found: true, slug: target.slug, working: target.working } };
    },
  };
}

const SIDE_MENTION_PREFIX = /(?:^|[\s([{"'])@side:([a-z0-9._-]*)$/i;
const SIDE_MENTION_IN_PROMPT = /(?:^|[\s([{"'])@side:([a-z0-9._-]+)/gi;

/** Wrap Pi's editor autocomplete provider to add `@side:<slug>` completions for the current session's side chats. */
export function wrapWithSideAutocomplete(
  base: AutocompleteProvider,
  getSideChats: () => Promise<LiveSideChat[]>,
): AutocompleteProvider {
  const triggerCharacters = [...new Set([...(base.triggerCharacters ?? []), ':'])];
  return {
    triggerCharacters,
    shouldTriggerFileCompletion: base.shouldTriggerFileCompletion
      ? (lines, cursorLine, cursorCol) => base.shouldTriggerFileCompletion!(lines, cursorLine, cursorCol)
      : undefined,
    async getSuggestions(lines, cursorLine, cursorCol, options): Promise<AutocompleteSuggestions | null> {
      const before = (lines[cursorLine] ?? '').slice(0, cursorCol);
      const match = SIDE_MENTION_PREFIX.exec(before);
      if (match) {
        const query = (match[1] ?? '').toLowerCase();
        const prefix = `@side:${match[1] ?? ''}`;
        const chats = await getSideChats();
        const items: AutocompleteItem[] = chats
          .filter(c => !query || c.slug.includes(query) || c.title.toLowerCase().includes(query))
          .map(c => ({
            value: `@side:${c.slug}`,
            label: `@side:${c.slug}`,
            description: c.working ? `${c.title} (working)` : c.title,
          }));
        return items.length ? { items, prefix } : null;
      }
      return base.getSuggestions(lines, cursorLine, cursorCol, options);
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      if (prefix.toLowerCase().startsWith('@side:')) {
        const line = lines[cursorLine] ?? '';
        const start = Math.max(0, cursorCol - prefix.length);
        const inserted = `${item.value} `;
        const nextLine = line.slice(0, start) + inserted + line.slice(cursorCol);
        const nextLines = [...lines];
        nextLines[cursorLine] = nextLine;
        return { lines: nextLines, cursorLine, cursorCol: start + inserted.length };
      }
      return base.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
  };
}

/** Extract unique `@side:<slug>` mentions from a user prompt and resolve them against current side chats. */
export function resolveSideMentions(prompt: string, chats: readonly LiveSideChat[]): LiveSideChat[] {
  const found: LiveSideChat[] = [];
  const seen = new Set<string>();
  for (const match of prompt.matchAll(SIDE_MENTION_IN_PROMPT)) {
    const token = match[1];
    if (!token) continue;
    const chat = matchSideChat(chats, token);
    if (chat && !seen.has(chat.slug)) {
      seen.add(chat.slug);
      found.push(chat);
    }
  }
  return found;
}
