import { existsSync } from 'node:fs';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createAgentSession, DefaultResourceLoader, SessionManager, type AgentSession, type CreateAgentSessionOptions, type SessionEntry } from '@earendil-works/pi-coding-agent';

export const SIDE_CHAT_ENTRY = 'pi-qol-side-chat';

export const SIDE_CHAT_RULES = `## Side chat
You are in a side chat. The user opened it next to their main chat, which may be working in the same project at the same time.
- Answer questions, explain, and explore freely.
- Do not change files or run commands that change state unless the user asks for it in this side chat.
- If they ask for a change, keep it narrow and avoid files the main chat is likely changing.`;

/** Side chats of a session live beside it, in a folder Pi's session lists do not read. */
export function sideChatDir(parentFile: string): string {
  return join(dirname(parentFile), 'sidechats', basename(parentFile, '.jsonl'));
}

export interface SideChatInfo { path: string; title: string; modified: Date }

export async function listSideChats(parentFile: string | undefined): Promise<SideChatInfo[]> {
  if (!parentFile) return [];
  const dir = sideChatDir(parentFile);
  let names: string[];
  try { names = (await readdir(dir)).filter(name => name.endsWith('.jsonl')); } catch { return []; }
  const chats = await Promise.all(names.map(async (name): Promise<SideChatInfo | undefined> => {
    const path = join(dir, name);
    try {
      const [info, text] = await Promise.all([stat(path), readFile(path, 'utf8')]);
      let title = 'Side chat';
      for (const line of text.split('\n')) {
        if (!line.includes('"session_info"')) continue;
        try { const entry = JSON.parse(line) as { type?: string; name?: string }; if (entry.type === 'session_info' && entry.name) title = entry.name; } catch {}
      }
      return { path, title, modified: info.mtime };
    } catch { return undefined; }
  }));
  return chats.filter((chat): chat is SideChatInfo => !!chat).sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Where the main chat stands: the side chat starts from this point. */
export interface SideChatSource {
  cwd: string;
  agentDir: string;
  parentFile?: string;
  leafId: string | null;
  entries: readonly SessionEntry[];
  model?: CreateAgentSessionOptions['model'];
  thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
  /** Tests supply their own model access and settings. */
  modelRuntime?: CreateAgentSessionOptions['modelRuntime'];
  settingsManager?: CreateAgentSessionOptions['settingsManager'];
}

async function open(manager: SessionManager, source: SideChatSource): Promise<AgentSession> {
  // No extensions: pi-qol and the user's other extensions stay with the main chat.
  const loader = new DefaultResourceLoader({
    cwd: source.cwd,
    agentDir: source.agentDir,
    noExtensions: true,
    ...(source.settingsManager ? { settingsManager: source.settingsManager } : {}),
    appendSystemPromptOverride: base => [...base, SIDE_CHAT_RULES],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: source.cwd,
    agentDir: source.agentDir,
    sessionManager: manager,
    resourceLoader: loader,
    ...(source.model ? { model: source.model } : {}),
    ...(source.thinkingLevel ? { thinkingLevel: source.thinkingLevel } : {}),
    ...(source.modelRuntime ? { modelRuntime: source.modelRuntime } : {}),
    ...(source.settingsManager ? { settingsManager: source.settingsManager } : {}),
  });
  return session;
}

/**
 * Start a side chat as a copy of the main chat at its current point. A saved main chat is copied
 * into its side chat folder. An unsaved (ephemeral) one gives an unsaved side chat.
 */
export async function startSideChat(source: SideChatSource): Promise<AgentSession> {
  let manager: SessionManager;
  if (source.parentFile && existsSync(source.parentFile)) {
    manager = SessionManager.forkFrom(source.parentFile, source.cwd, sideChatDir(source.parentFile));
  } else {
    manager = SessionManager.inMemory(source.cwd, undefined, [...source.entries] as never);
  }
  if (source.leafId && manager.getEntry(source.leafId)) manager.branch(source.leafId);
  manager.appendCustomEntry(SIDE_CHAT_ENTRY, { from: source.leafId });
  return open(manager, source);
}

export async function resumeSideChat(path: string, source: SideChatSource): Promise<AgentSession> {
  return open(SessionManager.open(path), source);
}

/** Entries the side chat added: everything after its start marker on the current branch. */
export function sideEntries(manager: Pick<SessionManager, 'getBranch'>): SessionEntry[] {
  const branch = manager.getBranch();
  const start = branch.findLastIndex(entry => entry.type === 'custom' && (entry as { customType?: string }).customType === SIDE_CHAT_ENTRY);
  return branch.slice(start + 1);
}

/** Remove a side chat file that never got a message of its own. */
export async function discardIfEmpty(session: AgentSession): Promise<void> {
  const file = session.sessionManager.getSessionFile();
  if (!file || sideEntries(session.sessionManager).some(entry => entry.type === 'message')) return;
  await unlink(file).catch(() => {});
}
