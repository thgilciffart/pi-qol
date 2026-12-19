import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initTheme, ModelRuntime, SessionManager, SettingsManager, type AgentSession, type Theme } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { stripTerminalSequences } from '@earendil-works/pi-tui';
import { buildSideAutocomplete, handleSideCommand, type CommandHost } from '../src/sidebar/chat-commands.ts';
import { ChatTab, ChoicePanel, ComponentPanel, DOUBLE_ESCAPE_MS, sideTree, type ChatTabOptions, type SidePanel } from '../src/sidebar/chat-tab.ts';
import { discardIfEmpty, SIDE_CHAT_ENTRY, sideEntries, startSideChat } from '../src/sidebar/side-chat.ts';
import { setTreeKeyHook } from '../src/trim.ts';

initTheme('dark', false);
const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme;
const plain = (rows: string[]) => rows.map(stripTerminalSequences);
const ESC = '\x1b', UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r', ALT_T = '\x1bt', CTRL_F = '\x06';
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

let dir: string;
let runtime: ModelRuntime;
const sessions: AgentSession[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'side-nav-'));
  runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  runtime.getAuth = async () => ({ auth: { apiKey: 'local-test-only' }, env: {} }) as never;
  runtime.hasConfiguredAuth = () => true;
});

afterAll(async () => {
  for (const session of sessions) session.dispose();
  await rm(dir, { recursive: true, force: true });
});

/** A side chat forked from a one-turn main chat, whose model answers `answer: <prompt>` (or hangs while `hold` is set). */
async function sideChat(options: { hold?: boolean } = {}): Promise<AgentSession> {
  const main = SessionManager.create(dir, join(dir, `sessions-${sessions.length}`));
  main.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
  main.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'main answer' }], api: 'x', provider: 'x', model: 'x',
    usage, stopReason: 'stop', timestamp: 0 } as never);
  const model = runtime.getModels().find(candidate => candidate.provider === 'openai')!;
  const session = await startSideChat({
    cwd: dir, agentDir: dir, parentFile: main.getSessionFile(), parentSessionId: main.getSessionId(),
    leafId: main.getLeafId(), entries: main.getEntries(),
    readMain: () => ({ entries: main.getBranch(), status: 'idle' as const }),
    sendToMain: () => ({ ok: true, delivered: 'sent' as const, message: 'sent' }),
    model, modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
  } as never);
  sessions.push(session);
  session.agent.streamFunction = async (_model, context, streamOptions) => {
    const stream = createAssistantMessageEventStream();
    const last = context.messages.at(-1) as { content?: unknown };
    const prompt = typeof last?.content === 'string' ? last.content
      : (last?.content as { text?: string }[] | undefined)?.map(block => block.text ?? '').join('') ?? '';
    const finish = (stopReason: string, text: string) => stream.push({ type: 'done', reason: stopReason as never, message: {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: [{ type: 'text', text }], usage, stopReason, timestamp: Date.now() } as never });
    if (options.hold) {
      streamOptions?.signal?.addEventListener('abort', () => stream.push({ type: 'error', reason: 'aborted', error: {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [], usage, stopReason: 'aborted', timestamp: Date.now() } as never }));
    } else queueMicrotask(() => finish('stop', `answer: ${prompt}`));
    return stream;
  };
  return session;
}

function chatTab(session: AgentSession, extra: Partial<ChatTabOptions> = {}): ChatTab {
  const tab = new ChatTab(session, {
    theme, tui: { requestRender() {}, terminal: { rows: 30, columns: 120 } } as never, cwd: dir, requestRender() {}, ...extra,
  });
  tab.setFocused(true);
  return tab;
}

async function converse(tab: ChatTab, session: AgentSession, ...prompts: string[]): Promise<void> {
  for (const prompt of prompts) {
    await tab.send(prompt);
    await session.waitForIdle();
  }
}

const sideMessages = (session: AgentSession) => sideEntries(session.sessionManager)
  .filter(entry => entry.type === 'message' && ['user', 'assistant'].includes((entry as { message: { role: string } }).message.role))
  .map(entry => {
    const message = (entry as { message: { role: string; content: unknown } }).message;
    const text = typeof message.content === 'string' ? message.content
      : (message.content as { text?: string }[]).map(block => block.text ?? '').join('');
    return `${message.role}: ${text}`;
  });

test('sideTree roots the tree at the side chat marker, and falls back to the whole tree without one', () => {
  const node = (id: string, type: string, children: unknown[] = [], customType?: string) =>
    ({ entry: { id, type, parentId: null, ...(customType ? { customType } : {}) }, children }) as never;
  const marker = node('m', 'custom', [node('u1', 'message')], SIDE_CHAT_ENTRY);
  const roots = [node('root', 'message', [node('a', 'message', [marker]), node('b', 'message')])];
  expect(sideTree(roots)).toEqual([marker]);
  const plainRoots = [node('x', 'message')];
  expect(sideTree(plainRoots)).toBe(plainRoots);
});

test('/find and /tree are side chat commands with autocomplete entries', async () => {
  const session = await sideChat();
  const provider = buildSideAutocomplete(session, dir);
  const suggestions = await provider.getSuggestions(['/'], 0, 1, { signal: new AbortController().signal });
  const names = suggestions?.items.map(item => item.value) ?? [];
  expect(names).toContain('find');
  expect(names).toContain('tree');

  const calls: string[] = [];
  const notices: string[] = [];
  const host: CommandHost = {
    session, cwd: dir, notify: text => notices.push(text), copyText() {}, openArchive() {}, allText: () => '',
    openFind: query => calls.push(`find:${query ?? ''}`), openTree: () => calls.push('tree'),
  };
  expect(await handleSideCommand('/find zebra stripes', host)).toBe(true);
  expect(await handleSideCommand('/find', host)).toBe(true);
  expect(await handleSideCommand('/tree', host)).toBe(true);
  expect(calls).toEqual(['find:zebra stripes', 'find:', 'tree']);
  expect(await handleSideCommand('/find x', { ...host, openFind: undefined })).toBe(true);
  expect(notices.at(-1)).toContain('fullscreen');
  await handleSideCommand('/help', host);
  expect(notices.at(-1)).toContain('/find');
  expect(notices.at(-1)).toContain('/tree');
});

test('Ctrl+F and /find search only this side chat, and Enter in the viewer scrolls the side chat there', async () => {
  const session = await sideChat();
  const opened: (string | undefined)[] = [];
  const tab = chatTab(session, { openFind: (_tab, query) => opened.push(query) });
  await converse(tab, session, 'first question', 'second question', 'third question');

  expect(tab.handleInput(CTRL_F)).toBe(true);
  await tab.send('/find second');
  expect(opened).toEqual(['', 'second']);

  const transcript = tab.findTranscript();
  const users = transcript.items.filter(item => item.kind === 'user').map(item => (item as { text: string }).text);
  expect(users).toEqual(['first question', 'second question', 'third question']);
  expect(JSON.stringify(transcript.items)).not.toContain('main question');

  // Lay the chat out in a short viewport so it can scroll, then "stay" at the second user message.
  plain(tab.render(60, 12, theme));
  const body = tab.scrollBody;
  expect(body.maxOffset).toBeGreaterThan(0);
  tab.stayAt({ userFromEnd: 1, rowsBelow: 0 }, 60);
  expect(body.following).toBe(false);
  const shown = plain(tab.render(60, 12, theme)).join('\n');
  expect(shown.split('\n').slice(0, 2).join('\n')).toContain('second question');
  // Above the first user message means the top of the chat.
  tab.stayAt(undefined, 60);
  expect(body.top).toBe(0);
  // Esc jumps back to the latest message from there.
  expect(tab.handleInput(ESC)).toBe(true);
  plain(tab.render(60, 12, theme));
  expect(body.following).toBe(true);

  // Without a viewer (no fullscreen), Ctrl+F explains why instead of doing nothing.
  const bare = chatTab(session);
  bare.handleInput(CTRL_F);
  expect(plain(bare.render(60, 12, theme)).join('\n')).toContain('Search needs the fullscreen terminal UI.');
});

test('/tree opens Pi\'s tree inside the side chat; Esc closes it and Enter moves the side chat, restoring the message', async () => {
  const session = await sideChat();
  const tab = chatTab(session);
  await converse(tab, session, 'first question', 'second question');
  expect(sideMessages(session)).toHaveLength(4);

  await tab.send('/tree');
  expect(tab.isTreeOpen).toBe(true);
  expect(tab.body).toBeUndefined();
  const tree = plain(tab.render(70, 24, theme)).join('\n');
  expect(tree).toContain('Session Tree');
  expect(tree).toContain('second question');
  // The tree is rooted at the side chat, so the main chat's history is not offered.
  expect(tree).not.toContain('main question');
  expect(stripTerminalSequences(tab.hints(theme))).toContain('esc back to chat');

  tab.handleInput(ESC);
  expect(tab.isTreeOpen).toBe(false);
  expect(tab.body).toBe(tab.scrollBody);

  // Select "second question" (one up from the leaf) and go there: Pi moves to its parent and returns its text.
  await tab.send('/tree');
  tab.handleInput(UP);
  tab.handleInput(ENTER);
  expect(tab.isTreeOpen).toBe(false);
  await tick();
  expect(sideMessages(session)).toEqual(['user: first question', 'assistant: answer: first question']);
  const after = plain(tab.render(70, 24, theme)).join('\n');
  expect(after).toContain('Navigated to selected point');
  expect(after).toContain('second question'); // back in the editor
  expect(after).not.toContain('answer: second question');

  // Going to the very first side message empties the side chat without leaving it.
  tab.handleInput('\x15'); // clear editor (Ctrl+U)
  await tab.send('/tree');
  tab.handleInput(UP); // the leaf is now the first answer; one up is the first question
  tab.handleInput(ENTER);
  await tick();
  expect(sideMessages(session)).toEqual([]);
  // The side chat's own start is still on the branch, so it shows its own (empty) part and not the main chat.
  expect(JSON.stringify(session.sessionManager.getBranch())).toContain(SIDE_CHAT_ENTRY);
  expect(JSON.stringify(sideEntries(session.sessionManager))).not.toContain('main question');
  const empty = plain(tab.render(70, 24, theme)).join('\n');
  expect(empty).toContain('This side chat starts from your conversation.');
  expect(empty).not.toContain('main question');
  const marker = session.sessionManager.getBranch().findLast(entry => entry.type === 'custom' && entry.customType === SIDE_CHAT_ENTRY);
  if (!marker) throw new Error('Missing side chat marker');
  session.sessionManager.branch(marker.id);
  const file = session.sessionManager.getSessionFile();
  if (!file) throw new Error('Expected a persisted side chat');
  await discardIfEmpty(session);
  expect(await readFile(file, 'utf8')).toContain('second question');
});

test('Alt+T in the side chat tree trims the side chat, never the main chat', async () => {
  const session = await sideChat();
  const tab = chatTab(session);
  await converse(tab, session, 'keep me', 'cut me');
  const mainHookCalls: string[] = [];
  setTreeKeyHook((_selector, data) => { if (data === ALT_T) mainHookCalls.push(data); return false; });
  try {
    await tab.send('/tree');
    tab.handleInput('\x04');
    expect(tab.isConfirmingTrim).toBe(false);
    // Select the first answer (leaf is the last answer; up twice lands on it).
    tab.handleInput(UP);
    tab.handleInput(UP);
    tab.handleInput(ALT_T);
    expect(tab.isConfirmingTrim).toBe(true);
    const prompt = plain(tab.render(70, 20, theme)).join('\n');
    expect(prompt).toContain('Trim at assistant: answer: keep me');
    expect(prompt).toContain('Cut after this point (2 messages, including where you are)');
    // Esc goes back to the tree, not the chat.
    tab.handleInput(ESC);
    expect(tab.isConfirmingTrim).toBe(false);
    expect(tab.isTreeOpen).toBe(true);
    tab.handleInput(ALT_T);
    tab.handleInput(ENTER);
    await tick(50);
    expect(tab.isTreeOpen).toBe(false);
    expect(mainHookCalls).toEqual([]);
    expect(sideMessages(session)).toEqual(['user: keep me', 'assistant: answer: keep me']);
    expect(plain(tab.render(70, 20, theme)).join('\n')).toContain('Trimmed 2 messages.');
    const all = JSON.stringify(session.sessionManager.getEntries());
    expect(all).not.toContain('cut me');
    expect(all).toContain(SIDE_CHAT_ENTRY);

    // The start marker can be cut after (emptying the side chat) but never removed.
    await tab.send('/tree');
    for (let i = 0; i < 5; i++) tab.handleInput(UP);
    const selector = (tab.panel as ComponentPanel).component as unknown as { getTreeList(): { getSelectedNode(): { entry: { type: string } } } };
    expect(selector.getTreeList().getSelectedNode()?.entry.type).toBe('message');
    tab.handleInput(ALT_T);
    const options = plain(tab.render(70, 20, theme)).join('\n');
    expect(options).toContain('Cut this point and after');
  } finally {
    setTreeKeyHook(undefined);
  }
});

test('Esc in a side chat: closes popups and dialogs, stops a turn, leaves bash mode, jumps to latest, double Esc opens the tree', async () => {
  const session = await sideChat();
  let now = 1_000;
  let pending: (() => void) | undefined;
  let blurred = 0;
  const tab = chatTab(session, {
    now: () => now,
    schedule: run => { pending = run; return () => { pending = undefined; }; },
    blur: () => { blurred++; },
  });
  await converse(tab, session, 'hello');

  // Idle + empty editor: the first Esc waits for a second one, then hands focus back to the main chat.
  expect(tab.handleInput(ESC)).toBe(true);
  expect(stripTerminalSequences(tab.hints(theme))).toContain('esc again for tree');
  expect(pending).toBeDefined();
  pending!();
  expect(blurred).toBe(1);
  expect(tab.isTreeOpen).toBe(false);

  // Two Esc presses inside Pi's double-Esc window open the tree and cancel the blur.
  tab.handleInput(ESC);
  now += DOUBLE_ESCAPE_MS - 100;
  tab.handleInput(ESC);
  expect(tab.isTreeOpen).toBe(true);
  expect(pending).toBeUndefined();
  expect(blurred).toBe(1);
  // Esc closes the tree and returns to the side chat.
  tab.handleInput(ESC);
  expect(tab.isTreeOpen).toBe(false);

  // Too slow: the second Esc starts a new wait instead.
  now += 10_000;
  tab.handleInput(ESC);
  now += DOUBLE_ESCAPE_MS + 1;
  tab.handleInput(ESC);
  expect(tab.isTreeOpen).toBe(false);
  // Any other key cancels a pending Esc.
  tab.handleInput('x');
  expect(pending).toBeUndefined();
  tab.handleInput('\x15');

  // Bash mode: Esc clears the command, like Pi.
  for (const ch of '!ls') tab.handleInput(ch);
  tab.handleInput(ESC);
  expect(plain(tab.render(60, 20, theme)).join('\n')).not.toContain('!ls');

  // With text in the editor, Esc keeps the draft and lets the sidebar return focus.
  tab.handleInput('d');
  expect(tab.handleInput(ESC)).toBe(false);
  tab.handleInput('\x15');

  // doubleEscapeAction "none" turns double Esc off: Esc returns focus at once.
  const settings = session.settingsManager as unknown as { getDoubleEscapeAction(): string };
  const original = settings.getDoubleEscapeAction;
  settings.getDoubleEscapeAction = () => 'none';
  expect(tab.handleInput(ESC)).toBe(false);
  settings.getDoubleEscapeAction = original;

  // Autocomplete: Esc closes the popup only.
  tab.handleInput('/');
  await tick(30);
  expect(plain(tab.render(60, 24, theme)).join('\n')).toContain('find');
  expect(tab.handleInput(ESC)).toBe(true);
  expect(plain(tab.render(60, 24, theme)).join('\n')).not.toContain('Search this');
  expect(tab.isTreeOpen).toBe(false);
  expect(pending).toBeUndefined();
  tab.handleInput('\x15');

  // Archive dialog: Esc cancels it.
  tab.handleInput('\x03');
  expect(tab.isConfirmingArchive).toBe(true);
  tab.handleInput(ESC);
  expect(tab.isConfirmingArchive).toBe(false);
  tab.dispose();
});

test('Esc stops a running side chat turn', async () => {
  const session = await sideChat({ hold: true });
  const tab = chatTab(session);
  void tab.send('long task');
  await tick();
  expect(session.isStreaming).toBe(true);
  expect(stripTerminalSequences(tab.hints(theme))).toContain('esc stop');
  expect(tab.handleInput(ESC)).toBe(true);
  await session.waitForIdle();
  expect(session.isStreaming).toBe(false);
  expect(tab.isTreeOpen).toBe(false);
});

test('panels stack over the side chat: the top one takes keys, wheel, and hints, and Esc uncovers the one below', async () => {
  const session = await sideChat();
  const tab = chatTab(session);
  await converse(tab, session, 'hello');
  const picked: number[] = [];
  let lower: ChoicePanel;
  lower = new ChoicePanel('lower', { title: 'Lower?', choices: ['a', 'b'], onPick: i => picked.push(i), onCancel: () => tab.closePanel(lower) });
  let upper: ChoicePanel;
  upper = new ChoicePanel('upper', { title: 'Upper?', choices: ['x', 'y', 'z'], pickLabel: 'use',
    onPick: i => { picked.push(10 + i); tab.closePanels(); }, onCancel: () => tab.closePanel(upper) });
  tab.openPanel(lower);
  tab.openPanel(upper);
  expect(tab.panel).toBe(upper);
  expect(tab.body).toBeUndefined();
  expect(plain(tab.render(40, 10, theme)).join('\n')).toContain('Upper?');
  expect(stripTerminalSequences(tab.hints(theme))).toContain('enter use');
  tab.wheel(1);
  expect(upper.selected).toBe(1);
  tab.handleInput(ESC);
  expect(tab.panel).toBe(lower);
  expect(plain(tab.render(40, 10, theme)).join('\n')).toContain('Lower?');
  tab.handleInput(DOWN);
  tab.handleInput(ENTER);
  expect(picked).toEqual([1]);
  tab.openPanel(upper);
  tab.handleInput(DOWN);
  tab.handleInput(DOWN);
  tab.handleInput(ENTER);
  // Reopened panels keep their selection (y), so two steps down wrap to x.
  expect(picked).toEqual([1, 10]);
  // Picking in the top panel closed the whole stack, so keys reach the editor again.
  expect(tab.panel).toBeUndefined();
  expect(tab.body).toBe(tab.scrollBody);
  tab.handleInput('q');
  expect(plain(tab.render(40, 12, theme)).join('\n')).toContain('q');
});

test('ComponentPanel hosts any Pi component, fits its flexible rows, and lets an intercept take keys first', () => {
  const seen: string[] = [];
  let visible = 50;
  const component = {
    focused: false,
    render: (width: number) => ['head', ...Array.from({ length: visible }, (_, i) => `row ${i}`.padEnd(width).slice(0, width)), 'foot'],
    handleInput: (data: string) => { seen.push(data); },
    invalidate() {},
  };
  const panel: SidePanel = new ComponentPanel('demo', component, {
    hints: [['enter', 'go']],
    intercept: data => data === 'x',
    rows: { get: () => visible, set: rows => { visible = rows; } },
    wheelKeys: ['U', 'D'],
  });
  const rows = panel.render(20, 12, theme);
  expect(rows).toHaveLength(12);
  expect(visible).toBe(10);
  expect(rows.at(-1)).toBe('foot');
  panel.setFocused?.(true);
  expect(component.focused).toBe(true);
  panel.handleInput('x');
  panel.handleInput('y');
  panel.wheel?.(-2);
  expect(seen).toEqual(['y', 'U', 'U']);
  expect(stripTerminalSequences(panel.hints(theme))).toContain('enter go');
  panel.dispose?.();
  expect(component.focused).toBe(false);
});
