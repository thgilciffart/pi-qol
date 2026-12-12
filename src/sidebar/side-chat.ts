import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentSession, createCodemodeExtension, createMcpExtension, createToolSearchExtension, DefaultResourceLoader, SessionManager,
  type AgentSession, type CreateAgentSessionOptions, type InlineExtension, type SessionEntry, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { transcriptFromEntries, type TranscriptItem } from '../thread-transcript.ts';

export const SIDE_CHAT_ENTRY = 'pi-qol-side-chat';
const SIDE_CHAT_LOAD_GUARD = Symbol.for('pi-qol:loading-side-chat');
const MAX_THREAD_READ_CHARS = 24_000;

function canonicalPath(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

const OWN_ROOT = canonicalPath(fileURLToPath(new URL('../..', import.meta.url)));

/** Whether an extension path is pi-qol itself. `builtin:<name>` and `<inline:name>` paths name no file. */
export function isOwnExtension(path: string): boolean {
  if (!isAbsolute(path)) return false;
  const resolved = canonicalPath(path);
  return resolved === OWN_ROOT || resolved.startsWith(`${OWN_ROOT}/`) || resolved.startsWith(`${OWN_ROOT}\\`);
}

export const SIDE_CHAT_RULES = `## Side chat
You are in a side chat. The user opened it next to their main chat, which may be working in the same project at the same time.
- Answer questions, explain, and explore freely.
- Do not change files or run commands that change state unless the user asks for it in this side chat.
- If they ask for a change, keep it narrow and avoid files the main chat is likely changing.
- Your initial history is a snapshot of the main thread from when this side chat started. Call read_main_thread when you need newer messages or live updates from the main thread.
- Only call send_to_main_thread when the user explicitly asks you in this side chat to send, relay, or hand off a message to the main thread. Never call it unprompted.
- ask_user is not available here. If you need a decision from the user, ask in your reply.`;

/**
 * Pi's CLI hands its built-in extensions (MCP, codemode, tool_search) to its resource loader as
 * `builtin:<name>` factories. A loader built through the SDK gets none of them unless it passes them
 * too, so side chats would miss `mcp.json` servers and codemode. Each side chat gets fresh instances,
 * so its MCP connections are its own and close with it. They stay subject to `-builtin:<name>` in
 * the `extensions` setting, like in the main chat. (llama.cpp is not exported by Pi, so it is left out.)
 */
export function sideChatBuiltinExtensions(): InlineExtension[] {
  return [
    { name: 'codemode', factory: createCodemodeExtension(), replaceable: true, builtin: true },
    { name: 'tool-search', factory: createToolSearchExtension(), replaceable: true, builtin: true },
    { name: 'mcp', factory: createMcpExtension(), replaceable: true, builtin: true },
  ];
}

/** Side chats of a session live beside it, in a folder Pi's session lists do not read. */
export function sideChatDir(parentFile: string): string {
  return join(dirname(parentFile), 'sidechats', basename(parentFile, '.jsonl'));
}

export interface SideChatInfo { path: string; title: string; preview?: string; modified: Date }

function userMessagePreview(content: unknown): string | undefined {
  const raw = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as { type?: string; text?: string }[]).find(block => block?.type === 'text' && typeof block.text === 'string')?.text
      : undefined;
  const line = raw?.replace(/\s+/g, ' ').trim();
  return line || undefined;
}

export async function listSideChats(parentFile: string | undefined): Promise<SideChatInfo[]> {
  if (!parentFile) return [];
  const dir = sideChatDir(parentFile);
  let names: string[];
  try { names = (await readdir(dir)).filter(name => name.endsWith('.jsonl')); } catch { return []; }
  const chats = await Promise.all(names.map(async (name): Promise<SideChatInfo | undefined> => {
    const path = join(dir, name);
    try {
      const [info, text] = await Promise.all([stat(path), readFile(path, 'utf8')]);
      if (!info.isFile()) return undefined;
      let title = 'Side chat';
      let afterMarker = false;
      let lastPrompt: string | undefined;
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as { type?: string; name?: string; customType?: string; message?: { role?: string; content?: unknown } };
          if (entry.type === 'session_info' && entry.name) title = entry.name;
          else if (entry.type === 'custom' && entry.customType === SIDE_CHAT_ENTRY) afterMarker = true;
          else if (afterMarker && entry.type === 'message' && entry.message?.role === 'user') {
            const snippet = userMessagePreview(entry.message.content);
            if (snippet) lastPrompt = snippet;
          }
        } catch {}
      }
      const preview = lastPrompt && lastPrompt !== title ? lastPrompt : undefined;
      return { path, title, ...(preview ? { preview } : {}), modified: info.mtime };
    } catch { return undefined; }
  }));
  return chats.filter((chat): chat is SideChatInfo => !!chat).sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

export type MainSendMode = 'queue' | 'steer';

export interface MainThreadSnapshot {
  entries: readonly SessionEntry[];
  status: 'idle' | 'working' | 'inactive';
}

export interface MainSendResult {
  ok: boolean;
  delivered: 'sent' | 'queued' | 'steering' | 'error';
  message: string;
}

/** Where the main chat stands: the side chat starts from this point. */
export interface SideChatSource {
  cwd: string;
  agentDir: string;
  parentFile?: string;
  parentSessionId?: string;
  leafId: string | null;
  entries: readonly SessionEntry[];
  /** Live reader for the parent main thread (falling back to disk if main switched sessions). */
  readMain?: () => MainThreadSnapshot;
  /** Send a message back to the parent main thread (only used via /send or explicit send_to_main_thread). */
  sendToMain?: (content: string, mode: MainSendMode) => MainSendResult;
  model?: CreateAgentSessionOptions['model'];
  thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
  /** Tests supply their own model access and settings. */
  modelRuntime?: CreateAgentSessionOptions['modelRuntime'];
  settingsManager?: CreateAgentSessionOptions['settingsManager'];
}

export function formatTranscriptItem(item: TranscriptItem, includeTools: boolean): string {
  switch (item.kind) {
    case 'user': return `### User\n${item.text}`;
    case 'assistant': {
      const text = item.message.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
        .map(b => b.text.trim())
        .filter(Boolean)
        .join('\n\n');
      return text ? `### Assistant\n${text}` : '';
    }
    case 'tool': {
      const failed = item.result?.isError || (!item.result && item.interrupted);
      const status = failed ? 'error' : item.result ? 'ok' : 'running';
      if (!includeTools) {
        const argSummary = Object.entries(item.args).slice(0, 2)
          .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v)?.slice(0, 80)}`)
          .join(', ');
        return `- [tool:${item.name} (${status})]${argSummary ? ` ${argSummary}` : ''}`;
      }
      const args = JSON.stringify(item.args, null, 2).slice(0, 800);
      const out = item.result
        ? item.result.content.map(b => b.type === 'text' ? (b.text ?? '') : `[${b.type}]`).join('\n').slice(0, 1500)
        : (item.interrupted ?? '(pending)');
      return `#### Tool: ${item.name} (${status})\nArgs: ${args}\nResult: ${out}`;
    }
    case 'bash': {
      const out = item.output.slice(0, includeTools ? 1500 : 300);
      return `#### Bash: \`${item.command}\` (exit ${item.exitCode ?? '?'})\n${out}`;
    }
    case 'compaction': return `### Compaction summary\n${item.summary}`;
    case 'branch': return `### Branch summary\n${item.summary}`;
    case 'custom': return item.display ? `### ${item.customType}\n${typeof item.content === 'string' ? item.content : ''}` : '';
    default: return '';
  }
}

export interface ThreadFormatOptions {
  limit?: number;
  includeTools?: boolean;
  query?: string;
}

/** Format a slice of session entries into bounded Markdown for cross-thread read tools. */
export function formatThreadSlice(
  entries: readonly SessionEntry[],
  headingLabel: string,
  emptyMessage: string,
  options: ThreadFormatOptions = {},
  meta?: string,
): string {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 30)));
  const includeTools = options.includeTools === true;
  const needle = options.query?.trim().toLowerCase();
  const { items } = transcriptFromEntries(entries, { visibleOnly: true });
  let parts = items.map(item => formatTranscriptItem(item, includeTools)).filter(Boolean);
  if (needle) parts = parts.filter(part => part.toLowerCase().includes(needle));
  const headerPrefix = meta ? `${meta}\n\n` : '';
  if (!parts.length) {
    return `${headerPrefix}${needle ? `No messages matching "${options.query?.trim()}".` : emptyMessage}`;
  }
  const omitted = Math.max(0, parts.length - limit);
  const shown = parts.slice(-limit);
  const heading = `## ${headingLabel} (${shown.length}${omitted ? ` of ${parts.length}` : ''} items)`;
  const omittedNote = omitted ? `(${omitted} older items omitted; increase limit to read more)\n\n` : '';
  let body = `${headerPrefix}${heading}\n${omittedNote}${shown.join('\n\n')}`;
  if (body.length > MAX_THREAD_READ_CHARS) {
    body = `${body.slice(0, MAX_THREAD_READ_CHARS)}\n\n… (truncated at ${MAX_THREAD_READ_CHARS} characters)`;
  }
  return body;
}

export interface ReadMainThreadOptions extends ThreadFormatOptions {
  sinceFork?: boolean;
  afterId?: string | null;
  status?: MainThreadSnapshot['status'];
}

/** Format the live main thread branch for the side chat's `read_main_thread` tool. */
export function formatMainThread(entries: readonly SessionEntry[], forkedAt: string | null, options: ReadMainThreadOptions = {}): string {
  const sinceFork = options.sinceFork !== false;
  const cursor = options.afterId ?? (sinceFork ? forkedAt : null);
  let slice = entries;
  let scope: 'last_read' | 'fork' | 'full' = 'full';
  if (cursor) {
    const idx = entries.findIndex(entry => entry.id === cursor);
    if (idx >= 0) {
      slice = entries.slice(idx + 1);
      scope = options.afterId ? 'last_read' : 'fork';
    }
  }
  const statusLine = options.status === 'working'
    ? 'Main thread status: working (currently running a turn)'
    : options.status === 'inactive'
      ? 'Main thread status: inactive (a different session is currently open in the main pane; reading saved parent thread)'
      : options.status === 'idle'
        ? 'Main thread status: idle'
        : undefined;
  const label = scope === 'last_read'
    ? 'Main thread updates since last read'
    : scope === 'fork'
      ? 'Main thread updates since fork'
      : 'Main thread';
  const empty = scope === 'last_read'
    ? 'No new messages in the main thread since your last read.'
    : scope === 'fork'
      ? 'No new messages in the main thread since this side chat started.'
      : 'The main thread currently has no messages.';
  return formatThreadSlice(slice, label, empty, options, statusLine);
}

/** Format the structured handoff message sent from a side chat back into the main thread. */
export function formatHandoffMessage(title: string, sideChatId: string, request?: string): string {
  const cleanTitle = title.trim() || 'Side chat';
  const trimmed = request?.trim();
  const intro = `[From side chat "${cleanTitle}"]\n`
    + `I had a side conversation in "${cleanTitle}". Call \`read_side_chat\` with \`side_chat: "${sideChatId}"\` to read the relevant context before proceeding.`;
  return trimmed
    ? `${intro}\n\nRequest:\n${trimmed}`
    : `${intro}\n\nPlease review the side chat findings and continue from there.`;
}

const READ_MAIN_THREAD_PARAMS = Type.Object({
  since_fork: Type.Optional(Type.Boolean({
    description: 'When true (default), return only messages added to the main thread after this side chat started. Set false to read the full active branch.',
  })),
  since_last_read: Type.Optional(Type.Boolean({
    description: 'When true, return only messages added since your previous read_main_thread call (falls back to since_fork on the first call).',
  })),
  query: Type.Optional(Type.String({
    description: 'Optional case-insensitive keyword filter to return only matching messages.',
  })),
  limit: Type.Optional(Type.Number({
    description: 'Maximum number of recent items to return (default 30, max 200).',
  })),
  include_tools: Type.Optional(Type.Boolean({
    description: 'When true, include full tool call arguments and results. Default false (compact one-line tool summaries).',
  })),
});

export function createReadMainThreadTool(
  readMain: () => MainThreadSnapshot,
  forkedAt: string | null,
): ToolDefinition<typeof READ_MAIN_THREAD_PARAMS> {
  let lastReadId: string | null = null;
  return {
    name: 'read_main_thread',
    label: 'Read main thread',
    description: 'Read live messages and status from the parent main thread next to this side chat, including anything that happened after this side chat was opened.',
    promptSnippet: 'read_main_thread: Read live messages and idle/working status from the parent main thread (supports since_fork, since_last_read, and query).',
    parameters: READ_MAIN_THREAD_PARAMS,
    async execute(_toolCallId, params) {
      const { entries, status } = readMain();
      const text = formatMainThread(entries, forkedAt, {
        sinceFork: params.since_fork,
        afterId: params.since_last_read ? lastReadId : undefined,
        query: params.query,
        limit: params.limit,
        includeTools: params.include_tools,
        status,
      });
      const tail = entries[entries.length - 1];
      if (tail?.id) lastReadId = tail.id;
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}

const SEND_TO_MAIN_PARAMS = Type.Object({
  request: Type.String({
    description: 'The request, decision, or instruction to send to the main thread. The main agent will also be told to call read_side_chat for full context.',
  }),
  mode: Type.Optional(Type.Union([Type.Literal('queue'), Type.Literal('steer')], {
    description: 'Delivery mode if the main thread is busy: "queue" (default, follow-up after current turn) or "steer" (interrupt/steer the active turn).',
  })),
});

export function createSendToMainTool(
  getMeta: () => { title: string; id: string },
  sendToMain: (content: string, mode: MainSendMode) => MainSendResult,
): ToolDefinition<typeof SEND_TO_MAIN_PARAMS> {
  return {
    name: 'send_to_main_thread',
    label: 'Send to main thread',
    description: 'Send a message/request from this side chat back to the main thread, instructing the main agent to call read_side_chat for context. ONLY call this when the user explicitly asks you to send or relay something to the main thread.',
    promptSnippet: 'send_to_main_thread: Relay a message to the main thread (queue or steer). Only call when explicitly asked by the user.',
    parameters: SEND_TO_MAIN_PARAMS,
    async execute(_toolCallId, params) {
      const { title, id } = getMeta();
      const mode: MainSendMode = params.mode === 'steer' ? 'steer' : 'queue';
      const payload = formatHandoffMessage(title, id, params.request);
      const result = sendToMain(payload, mode);
      return {
        content: [{ type: 'text', text: result.message }],
        details: { ok: result.ok, delivered: result.delivered, mode },
      };
    },
  };
}

function markerData(manager: Pick<SessionManager, 'getBranch'>): { from?: string | null; parentFile?: string; parentSessionId?: string } {
  const branch = manager.getBranch();
  const marker = [...branch].reverse().find(entry => entry.type === 'custom' && (entry as { customType?: string }).customType === SIDE_CHAT_ENTRY);
  const data = (marker as { data?: Record<string, unknown> } | undefined)?.data;
  return {
    from: typeof data?.from === 'string' ? data.from : null,
    parentFile: typeof data?.parentFile === 'string' ? data.parentFile : undefined,
    parentSessionId: typeof data?.parentSessionId === 'string' ? data.parentSessionId : undefined,
  };
}

function isSystemMessageEntry(entry: SessionEntry): entry is SessionEntry & { message: { toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] } } {
  return entry.type === 'message' && (entry as { message?: { role?: string } }).message?.role === 'system';
}

/** The tools the main chat declared to its model when this side chat forked from it. */
export function forkedToolNames(branch: readonly SessionEntry[]): string[] {
  const start = branch.findLastIndex(entry => entry.type === 'custom' && (entry as { customType?: string }).customType === SIDE_CHAT_ENTRY);
  if (start < 0) return [];
  const tools = new Set<string>();
  for (const entry of branch.slice(0, start)) {
    if (!isSystemMessageEntry(entry)) continue;
    for (const tool of entry.message.toolsRemoved ?? []) tools.delete(tool.name);
    for (const tool of entry.message.toolsAdded ?? []) tools.add(tool.name);
  }
  return [...tools];
}

/**
 * Pi restores a session's tools from the system messages in its transcript, and a tool the side
 * chat once recorded as removed stays off for good. A side chat records that for every main chat
 * tool it could not load at the time (an older side chat that ran without extensions, an MCP tool
 * that had not connected yet). Turn the main chat's tools from the fork point back on when they are
 * registered now, along with the side chat's own tools (`always`), which older Pi versions leave off
 * when the transcript already declares tools. Call it before `bindExtensions()`, so an extension that
 * turns its own tool off in `session_start` still has the last word.
 */
export function restoreForkedTools(
  session: Pick<AgentSession, 'sessionManager' | 'getActiveToolNames' | 'getAllTools' | 'setActiveToolsByName'>,
  always: readonly string[] = [],
): string[] {
  const wanted = [...new Set([...forkedToolNames(session.sessionManager.getBranch()), ...always])];
  if (!wanted.length) return [];
  const active = session.getActiveToolNames();
  const registered = new Set(session.getAllTools().map(tool => tool.name));
  const missing = wanted.filter(name => registered.has(name) && !active.includes(name));
  if (missing.length) session.setActiveToolsByName([...active, ...missing]);
  return missing;
}

/** Read entries from a saved parent session file on disk when the main pane has switched away. */
export function readSessionFileBranch(path: string): readonly SessionEntry[] {
  if (!existsSync(path)) return [];
  try { return SessionManager.open(path).getBranch(); } catch { return []; }
}

async function open(manager: SessionManager, source: SideChatSource): Promise<AgentSession> {
  // Load user extensions (web_search, IDA, ...) and Pi's built-in ones (MCP, codemode), but not pi-qol itself.
  const loader = new DefaultResourceLoader({
    cwd: source.cwd,
    agentDir: source.agentDir,
    extensionFactories: sideChatBuiltinExtensions(),
    ...(source.settingsManager ? { settingsManager: source.settingsManager } : {}),
    extensionsOverride: base => ({
      ...base,
      extensions: base.extensions.filter(ext => !isOwnExtension(ext.path)),
    }),
    appendSystemPromptOverride: base => [...base, SIDE_CHAT_RULES],
  });
  const globals = globalThis as Record<symbol, unknown>;
  const prevGuard = globals[SIDE_CHAT_LOAD_GUARD];
  globals[SIDE_CHAT_LOAD_GUARD] = true;
  try {
    await loader.reload();
  } finally {
    globals[SIDE_CHAT_LOAD_GUARD] = prevGuard;
  }
  const meta = markerData(manager);
  const forkedAt = meta.from ?? source.leafId;
  const customTools: ToolDefinition<any>[] = [];
  if (source.readMain) customTools.push(createReadMainThreadTool(source.readMain, forkedAt));
  if (source.sendToMain) {
    customTools.push(createSendToMainTool(
      () => ({
        title: manager.getSessionName() ?? 'Side chat',
        id: manager.getSessionName() ?? manager.getSessionId(),
      }),
      source.sendToMain,
    ));
  }
  const { session } = await createAgentSession({
    cwd: source.cwd,
    agentDir: source.agentDir,
    sessionManager: manager,
    resourceLoader: loader,
    ...(customTools.length ? { customTools } : {}),
    ...(source.model ? { model: source.model } : {}),
    ...(source.thinkingLevel ? { thinkingLevel: source.thinkingLevel } : {}),
    ...(source.modelRuntime ? { modelRuntime: source.modelRuntime } : {}),
    ...(source.settingsManager ? { settingsManager: source.settingsManager } : {}),
  });
  restoreForkedTools(session, customTools.map(tool => tool.name));
  await session.bindExtensions({});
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
  manager.appendCustomEntry(SIDE_CHAT_ENTRY, {
    from: source.leafId,
    ...(source.parentFile ? { parentFile: source.parentFile } : {}),
    ...(source.parentSessionId ? { parentSessionId: source.parentSessionId } : {}),
  });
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

/** Archive a side chat by moving its file into an `archived/` subfolder so it no longer appears in Side chats. */
export async function archiveSideChat(session: AgentSession): Promise<boolean> {
  const file = session.sessionManager.getSessionFile();
  if (!file || !existsSync(file)) return false;
  const archiveDir = join(dirname(file), 'archived');
  await mkdir(archiveDir, { recursive: true });
  await rename(file, join(archiveDir, basename(file)));
  return true;
}
