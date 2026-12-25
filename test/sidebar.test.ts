import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { initTheme, SessionManager, type Theme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences } from '@earendil-works/pi-tui';
import { collectSideChats, createReadSideChatTool, resolveSideMentions, wrapWithSideAutocomplete } from '../src/sidebar/bridge.ts';
import { FileTab } from '../src/sidebar/file-tab.ts';
import { loadFile, type FileContent } from '../src/sidebar/files.ts';
import { mentionedFiles, parseFileLink } from '../src/sidebar/links.ts';
import { ScrollBody } from '../src/sidebar/scroll-body.ts';
import { clampWidth, loadSettings } from '../src/sidebar/settings.ts';
import { archiveSideChat, createReadMainThreadTool, formatMainThread, listSideChats, SIDE_CHAT_ENTRY, sideChatDir, sideEntries,
  type MainSendMode } from '../src/sidebar/side-chat.ts';
import { COLLAPSED_WIDTH, Sidebar, type SidebarOptions } from '../src/sidebar/sidebar.ts';
import { dimLeftPane, dimLine, dimSpan, paintActivePill, paintBg } from '../src/sidebar/style.ts';
import type { SidebarTab } from '../src/sidebar/tab.ts';

initTheme('dark', false);
const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme;
const plain = (rows: string[]) => rows.map(stripTerminalSequences);
const mouse = (type: string, x: number, y: number, screenX = x, button = 'left') =>
  ({ type, button, x, y, screenX, screenY: y, width: 40, height: 10, shift: false, alt: false, ctrl: false }) as never;

test('file links resolve to paths and lines; web links do not', () => {
  expect(parseFileLink('src/a.ts', '/repo')).toEqual({ path: '/repo/src/a.ts' });
  expect(parseFileLink('src/a.ts:42:7', '/repo')).toEqual({ path: '/repo/src/a.ts', line: 42 });
  expect(parseFileLink('README.md#L10-L20', '/repo')).toEqual({ path: '/repo/README.md', line: 10 });
  expect(parseFileLink('file:///tmp/x%20y.md#L3', '/repo')).toEqual({ path: '/tmp/x y.md', line: 3 });
  expect(parseFileLink('~/notes.md', '/repo')).toEqual({ path: join(homedir(), 'notes.md') });
  expect(parseFileLink('https://example.com/a.ts', '/repo')).toBeUndefined();
  expect(parseFileLink('mailto:me@example.com', '/repo')).toBeUndefined();
});

test('mentioned files come from reply links and tool paths, newest first, without duplicates', () => {
  const reply = (content: unknown[]) => ({ type: 'message', message: { role: 'assistant', content } });
  const entries = [
    reply([{ type: 'toolCall', name: 'read', arguments: { path: 'a.ts' } }]),
    { type: 'message', message: { role: 'user', content: 'see [x](ignored.md)' } },
    reply([{ type: 'text', text: 'Edited [b](src/b.ts:3) and [site](https://x.dev) and [a](a.ts)' }]),
  ];
  expect(mentionedFiles(entries, '/repo')).toEqual(['/repo/a.ts', '/repo/src/b.ts']);
});

test('loading keeps plain text, refuses binaries and folders, and marks Markdown as renderable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-'));
  try {
    await writeFile(join(dir, 'notes.txt'), 'one\ntwo\x1b[31m\n');
    await writeFile(join(dir, 'doc.md'), '# Title');
    await writeFile(join(dir, 'blob.bin'), Buffer.from([1, 0, 2]));
    expect(await loadFile({ path: join(dir, 'notes.txt'), line: 2 }, dir)).toMatchObject({ label: 'notes.txt', text: 'one\ntwo', line: 2, renderable: false });
    expect((await loadFile({ path: join(dir, 'doc.md') }, dir))?.renderable).toBe(true);
    expect((await loadFile({ path: join(dir, 'blob.bin') }, dir))?.note).toBe('Binary file.');
    expect(await loadFile({ path: dir }, dir)).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('settings load with defaults and keep the width in range', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-settings-'));
  try {
    expect(loadSettings(join(dir, 'missing.json'))).toEqual({ width: 0.3, rendered: false });
    await writeFile(join(dir, 'a.json'), JSON.stringify({ width: 0.95, rendered: true }));
    expect(loadSettings(join(dir, 'a.json'))).toEqual({ width: 0.8, rendered: true });
    expect(clampWidth(0.1)).toBe(0.2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('selection copies text without line numbers and rejoins wrapped lines', () => {
  const body = new ScrollBody();
  body.setRows([
    { text: 'alpha beta', gutter: '1' },
    { text: 'gamma', gutter: '2' },
    { text: 'delta', gutter: '', joinPrev: true },
    { text: 'omega', gutter: '3' },
  ]);
  body.render(4, theme);
  body.press(3 + 6, 0);
  body.drag(3 + 3, 2);
  expect(body.release()).toBe('beta\ngammadel');
  expect(plain(body.render(4, theme))[0]).toBe('1  alpha beta');
  body.press(5, 1);
  expect(body.release()).toBeUndefined();
  expect(body.allText()).toBe('alpha beta\ngammadelta\nomega');
});

function fileTab(file: FileContent, rendered = false) {
  const changes: boolean[] = [];
  return { tab: new FileTab(file, { preferRendered: () => rendered, onRenderedChange: value => changes.push(value) }), changes };
}

test('a file tab shows numbered lines, opens near a requested line, and scrolls', () => {
  const lines = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`);
  const { tab } = fileTab({ path: '/repo/a.txt', label: 'a.txt', text: lines.join('\n'), lines, renderable: false, line: 30 });
  let rows = plain(tab.render(40, 10, theme));
  expect(rows[0]).toBe('a.txt');
  expect(rows[1]).toBe('28  line 28');
  tab.handleInput('\x1b[B');
  expect(plain(tab.render(40, 10, theme))[1]).toBe('29  line 29');
  expect(tab.copyAll()).toBe(lines.join('\n'));
});

test('p and Ctrl+P switch Markdown between source and preview; a line link opens the source', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidebar-md-'));
  try {
    await writeFile(join(dir, 'doc.md'), '# Title\n\nSome **bold** text.');
    const file = (await loadFile({ path: join(dir, 'doc.md') }, dir))!;
    const { tab, changes } = fileTab(file);
    expect(plain(tab.render(40, 10, theme)).join('\n')).toContain('1  # Title');
    tab.handleInput('p');
    const rendered = plain(tab.render(40, 10, theme)).join('\n');
    expect(rendered).toContain('preview');
    expect(rendered).not.toContain('# Title');
    expect(rendered).toContain('Some bold text.');
    tab.handleInput('\x10');
    expect(tab.isRendered).toBe(false);
    tab.handleInput('v');
    expect(tab.isRendered).toBe(true);
    tab.handleInput('\x1b[118;6u');
    expect(tab.isRendered).toBe(false);
    tab.handleInput('\x1b[112u');
    expect(tab.isRendered).toBe(true);
    expect(changes).toEqual([true, false, true, false, true]);
    expect(fileTab(file, true).tab.isRendered).toBe(true);
    expect(fileTab({ ...file, line: 1 }, true).tab.isRendered).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function stubTab(key: string, title = key): SidebarTab & { closed: boolean } {
  return { key, closed: false, title: () => title, render: (_w, height) => Array(height).fill(`body of ${key}`),
    handleInput: () => false, hints: () => `hints ${key}`, dispose() { this.closed = true; } };
}

function sidebar(extra: Partial<SidebarOptions> = {}) {
  const calls: string[] = [];
  const options: SidebarOptions = {
    theme, rows: () => 8, requestRender() {}, blur: () => calls.push('blur'), closed: () => calls.push('closed'),
    setCollapsed: collapsed => calls.push(`collapsed ${collapsed}`), launcher: () => stubTab('launcher', 'Open'),
    resizeBy: step => calls.push(`resize ${step}`), dragTo: x => calls.push(`drag ${x}`), dragEnd: () => calls.push('drag end'),
    copy: text => calls.push(`copy ${text}`),
    openUrl: url => calls.push(`url ${url}`),
    ...extra,
  };
  const view = new Sidebar(options);
  view.focused = true;
  return { view, calls };
}

test('the tab bar shows 1-row pills with a breathing gap, + launcher toggle without an Open tab, and a line-free collapsed chevron', () => {
  const { view, calls } = sidebar();
  const a = stubTab('a', 'alpha.ts'), b = stubTab('b', 'beta.md');
  view.show(a); view.show(b);
  const rows = plain(view.render(60));
  expect(rows).toHaveLength(8);
  // 1-row tab pill bar on row 0, blank gap on row 1, body starts at row 2.
  expect(rows[0]).toMatch(/alpha\.ts\s+×/);
  expect(rows[0]).toMatch(/beta\.md\s+×/);
  expect(rows[0]!.trimEnd().endsWith('+   ›')).toBe(true);
  expect(rows[2]).toContain('body of b');
  const x = (text: string) => rows[0]!.indexOf(text);
  view.handleMouse(mouse('click', x('alpha'), 0));
  expect(view.current).toBe(a);
  view.handleMouse(mouse('click', rows[0]!.lastIndexOf('×'), 0));
  expect(b.closed).toBe(true);
  // Collapsing shows only the top-right chevron on row 0 with no vertical divider line.
  view.handleMouse(mouse('click', x('›'), 0));
  expect(view.collapsed).toBe(true);
  const collapsed = plain(view.render(COLLAPSED_WIDTH));
  expect(collapsed[0]).toBe(' ‹ ');
  expect(collapsed.slice(1).every(row => row === '   ')).toBe(true);
  // Clicking the chevron expands back to the active tab.
  view.handleMouse(mouse('click', 1, 0));
  expect(view.collapsed).toBe(false);
  // Clicking + opens the launcher without adding an "Open" tab to the tab list.
  view.handleMouse(mouse('click', x('+'), 0));
  expect(view.isLauncherOpen).toBe(true);
  expect(view.current?.key).toBe('launcher');
  expect(view.tabCount).toBe(1);
  expect(plain(view.render(60))[0]).not.toContain('Open');
  // Pressing Esc in the launcher returns to the open tab.
  view.handleInput('\x1b');
  expect(view.isLauncherOpen).toBe(false);
  expect(view.current).toBe(a);
  // Ctrl+T toggles "Open in sidebar" from inside the sidebar.
  view.handleInput('\x14');
  expect(view.isLauncherOpen).toBe(true);
  view.handleInput('\x14');
  expect(view.isLauncherOpen).toBe(false);
  expect(view.current).toBe(a);
  expect(calls).toEqual(['collapsed true', 'collapsed false']);
});

test('sidebar keys close tabs, switch tabs, resize, Ctrl+/ blurs, and closing the last tab collapses to the chevron', () => {
  const { view, calls } = sidebar();
  const a = stubTab('a'), b = stubTab('b');
  view.show(a); view.show(b);
  view.handleInput('\x1b[5;5~');
  expect(view.current).toBe(a);
  view.handleInput('+'); view.handleInput('-'); view.handleInput('\t');
  view.handleInput('\x1f');
  view.handleInput('\x1b\x02');
  expect(view.collapsed).toBe(true);
  view.setCollapsed(false);
  view.handleInput('\x17');
  expect(a.closed).toBe(true);
  view.handleInput('\x1b');
  expect(view.collapsed).toBe(true);
  expect(calls).toEqual(['resize 1', 'resize -1', 'blur', 'blur', 'collapsed true', 'collapsed false', 'collapsed true', 'closed']);
});

test('mouse hover tracks regions and clears cleanly, and inactive panes dim', () => {
  const { view } = sidebar();
  view.show(stubTab('a', 'alpha.ts'));
  const bar = plain(view.render(60))[0]!;
  expect(view.handleMouse(mouse('move', 0, 2))).toEqual({ handled: true, render: true });
  expect(view.handleMouse(mouse('move', 0, 3))).toEqual({ handled: true, render: false });
  expect(view.handleMouse(mouse('move', bar.indexOf('+'), 0))).toEqual({ handled: true, render: true });
  expect(view.clearHover()).toBe(true);
  expect(view.clearHover()).toBe(false);

  // Unfocused sidebar dims its rendered rows; focused sidebar does not.
  view.focused = false;
  expect(view.render(60)[0]).toContain('\x1b[2m');
  view.focused = true;
  expect(view.render(60)[0]).not.toContain('\x1b[2m');

  expect(dimLine('\x1b[38;2;10;20;30mhi\x1b[0m')).toBe('\x1b[2m\x1b[38;2;10;20;30mhi\x1b[0;2m\x1b[22m');
  const split = dimLeftPane('left  right', 6, 11);
  expect(split).toContain('\x1b[2mleft  \x1b[22m');
  expect(stripTerminalSequences(split)).toBe('left  right');

  // Truncated tab titles must not leak ANSI resets, and hovering × uses a darkened accent pill.
  const realBgTheme = {
    fg: (_c: string, t: string) => t,
    bg: (c: string, t: string) => `[${c}]${t}[/${c}]`,
    getFgAnsi: () => '\x1b[38;2;160;120;220m',
    getBgAnsi: () => '\x1b[44m',
    bold: (t: string) => t,
  } as unknown as Theme;
  expect(paintBg(realBgTheme, 'selectedBg', 'abc\x1b[0m…\x1b[0m × ')).toBe('\x1b[44mabc\x1b[0m\x1b[44m…\x1b[0m\x1b[44m × \x1b[49m');
  const { view: pillView } = sidebar({ theme: realBgTheme });
  pillView.show(stubTab('long', 'Investigate TML Thing With Long Name'));
  const rawBar = pillView.render(50)[0]!;
  expect(rawBar).not.toContain('\x1b[0m…');
  const closeX = plain([rawBar])[0]!.indexOf('×');
  pillView.handleMouse(mouse('move', closeX, 0));
  expect(pillView.render(50)[0]).toContain('\x1b[48;2;149;115;183m\x1b[1m\x1b[38;2;15;20;32m × \x1b[22;39;49m');

  // Hovering × on an inactive tab shades its own background to 85% brightness instead of using lavender.
  const blueBgTheme = {
    fg: (_c: string, t: string) => t,
    bg: (c: string, t: string) => `[${c}]${t}[/${c}]`,
    getFgAnsi: () => '\x1b[38;2;160;120;220m',
    getBgAnsi: () => '\x1b[48;2;40;60;100m',
    bold: (t: string) => `\x1b[1m${t}\x1b[22m`,
  } as unknown as Theme;
  const { view: twoTabView } = sidebar({ theme: blueBgTheme });
  twoTabView.show(stubTab('first', 'first.ts'));
  twoTabView.show(stubTab('second', 'second.ts'));
  const twoTabBar = plain(twoTabView.render(60))[0]!;
  const inactiveCloseX = twoTabBar.indexOf('×');
  twoTabView.handleMouse(mouse('move', inactiveCloseX, 0));
  const inactiveHoveredBar = twoTabView.render(60)[0]!;
  expect(inactiveHoveredBar).toContain('\x1b[48;2;34;51;85m\x1b[1m × \x1b[22m\x1b[49m');
  expect(inactiveHoveredBar).not.toContain('\x1b[48;2;149;115;183m');

  // Active pill uses Pi Lavender (#af87d7) with crisp dark ink (#0f1420) across dark and light themes.
  expect(paintActivePill(realBgTheme, ' NOTES.md ')).toBe('\x1b[48;2;175;135;215m\x1b[38;2;15;20;32m NOTES.md \x1b[39;49m');
});

test('dragging the left edge resizes; dragging in the body copies the selection', () => {
  const { view, calls } = sidebar();
  const body = new ScrollBody();
  body.setRows([{ text: 'hello world' }]);
  const tab = { ...stubTab('t'), body, render: (_w: number, height: number) => body.render(height, theme) };
  view.show(tab);
  view.render(40);
  view.handleMouse(mouse('press', 0, 3, 60));
  view.handleMouse(mouse('drag', -10, 3, 50));
  view.handleMouse(mouse('release', -10, 3, 50));
  view.handleMouse(mouse('press', 2, 2));
  view.handleMouse(mouse('drag', 7, 2));
  view.handleMouse(mouse('release', 7, 2));
  expect(calls).toEqual(['drag 50', 'drag end', 'copy hello']);
  expect(plain(view.render(40)).at(-1)).toContain('Copied 5 characters');
});

test('side chats are stored beside their parent session and list by title', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidechat-'));
  try {
    const parent = join(dir, '2026_abc.jsonl');
    expect(sideChatDir(parent)).toBe(join(dir, 'sidechats', '2026_abc'));
    expect(await listSideChats(parent)).toEqual([]);
    await mkdir(sideChatDir(parent), { recursive: true });
    await writeFile(join(sideChatDir(parent), 'one.jsonl'), [
      JSON.stringify({ type: 'session', id: 'x' }),
      JSON.stringify({ type: 'session_info', id: 'i', parentId: null, name: 'Why is it slow' }),
    ].join('\n'));
    const chats = await listSideChats(parent);
    expect(chats.map(chat => chat.title)).toEqual(['Why is it slow']);
    expect(await readdir(dir)).toEqual(['sidechats']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a side chat shows only what came after its start marker', () => {
  const manager = SessionManager.inMemory('/repo');
  manager.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
  manager.appendCustomEntry(SIDE_CHAT_ENTRY, { from: null });
  manager.appendMessage({ role: 'user', content: 'side question', timestamp: 0 });
  expect(sideEntries(manager).map(entry => (entry as { message?: { content?: unknown } }).message?.content)).toEqual(['side question']);
});

test('a side chat starts from the main chat, follows the side rules, saves beside it, and shows only its own messages', async () => {
  const { ModelRuntime, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  const { startSideChat, discardIfEmpty, SIDE_CHAT_RULES } = await import('../src/sidebar/side-chat.ts');
  const { ChatTab } = await import('../src/sidebar/chat-tab.ts');
  const dir = await mkdtemp(join(tmpdir(), 'sidechat-live-'));
  const sessions: { dispose(): void }[] = [];
  try {
    const main = SessionManager.create(dir, join(dir, 'sessions'));
    // Install a dummy user extension in the temp agentDir to confirm side chats load extension tools.
    await mkdir(join(dir, 'extensions'), { recursive: true });
    await writeFile(join(dir, 'extensions', 'extra-tool.ts'), `
      import { Type } from 'typebox';
      export default function (pi: any) {
        pi.registerTool({
          name: 'custom_ext_tool',
          label: 'Custom ext tool',
          description: 'Test extension tool',
          parameters: Type.Object({}),
          async execute() { return { content: [{ type: 'text', text: 'ok' }], details: {} }; },
        });
      }
    `);
    main.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
    const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    main.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'main answer' }], api: 'x', provider: 'x', model: 'x',
      usage, stopReason: 'stop', timestamp: 0 } as never);
    const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
    const model = runtime.getModels().find(candidate => candidate.provider === 'openai')!;
    runtime.getAuth = async () => ({ auth: { apiKey: 'local-test-only' }, env: {} }) as never;
    runtime.hasConfiguredAuth = () => true;
    const sentToMain: { content: string; mode: MainSendMode }[] = [];
    const sendToMain = (content: string, mode: MainSendMode) => {
      sentToMain.push({ content, mode });
      return { ok: true, delivered: mode === 'steer' ? 'steering' as const : 'queued' as const, message: `Sent (${mode}).` };
    };
    const source = { cwd: dir, agentDir: dir, parentFile: main.getSessionFile(), parentSessionId: main.getSessionId(),
      leafId: main.getLeafId(), entries: main.getEntries(),
      readMain: () => ({ entries: main.getBranch(), status: 'working' as const }),
      sendToMain,
      model, modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }) };

    const empty = await startSideChat(source);
    sessions.push(empty);
    await discardIfEmpty(empty);
    expect(await readdir(sideChatDir(main.getSessionFile()!))).toEqual([]);

    const session = await startSideChat(source);
    sessions.push(session);
    // Side chats expose built-ins, custom side tools, and other user extensions (but not pi-qol itself).
    const toolNames = session.getActiveToolNames();
    expect(toolNames).toContain('read_main_thread');
    expect(toolNames).toContain('send_to_main_thread');
    expect(toolNames).toContain('custom_ext_tool');
    expect(toolNames).not.toContain('read_side_chat');
    const forkedAt = main.getLeafId();
    const readTool = createReadMainThreadTool(() => ({ entries: main.getBranch(), status: 'working' }), forkedAt);
    const firstRead = await readTool.execute('t1', {}, undefined, undefined, {} as never);
    expect((firstRead.content[0] as { text: string }).text).toContain('Main thread status: working');
    expect((firstRead.content[0] as { text: string }).text).toContain('No new messages');
    main.appendMessage({ role: 'user', content: 'later follow-up', timestamp: 0 });
    main.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'later reply with zebra' }], api: 'x', provider: 'x', model: 'x',
      usage, stopReason: 'stop', timestamp: 0 } as never);
    const secondRead = await readTool.execute('t2', { since_last_read: true }, undefined, undefined, {} as never);
    const secondText = (secondRead.content[0] as { text: string }).text;
    expect(secondText).toContain('later follow-up');
    expect(secondText).toContain('later reply with zebra');
    expect(secondText).not.toContain('main question');
    // Calling since_last_read again with no further messages reports no new messages.
    const thirdRead = await readTool.execute('t3', { since_last_read: true }, undefined, undefined, {} as never);
    expect((thirdRead.content[0] as { text: string }).text).toContain('since your last read');
    // Query filter narrows matches.
    const filtered = formatMainThread(main.getBranch(), forkedAt, { sinceFork: false, query: 'zebra' });
    expect(filtered).toContain('zebra');
    expect(filtered).not.toContain('main question');
    const contexts: any[] = [];
    session.agent.streamFunction = async (_model, context) => {
      contexts.push(context);
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'done', reason: 'stop', message: { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [{ type: 'text', text: 'side answer' }], usage, stopReason: 'stop', timestamp: Date.now() } as never });
      return stream;
    };
    const tab = new ChatTab(session, { theme, tui: { requestRender() {}, terminal: { rows: 20, columns: 60 } } as never, cwd: dir, requestRender() {} });
    await tab.send('side question');
    await session.waitForIdle();
    const text = JSON.stringify(contexts[0]);
    expect(text).toContain('main question');
    expect(text).toContain('main answer');
    expect(text).toContain(SIDE_CHAT_RULES.split('\n')[0]);
    const shown = plain(tab.render(60, 20, theme)).join('\n');
    expect(shown).toContain('side question');
    expect(shown).toContain('side answer');
    expect(shown).not.toContain('main question');
    expect(shown).toContain('─'.repeat(20));
    expect(shown).toContain(model.id);
    const hintText = stripTerminalSequences(tab.hints(theme));
    expect(hintText).toContain('Side from main thread');
    expect(hintText).toContain('^/ to switch');
    expect(hintText).toContain('^c to archive');
    expect(hintText).not.toContain('drag to copy');
    expect(tab.title()).toBe('side question');
    const saved = await listSideChats(main.getSessionFile());
    expect(saved.map(chat => chat.title)).toEqual(['side question']);
    expect(saved[0]!.path.startsWith(sideChatDir(main.getSessionFile()!))).toBe(true);

    // Side-chat slash commands (/send, /name, /thinking, /copy, /help, /archive) and !bash work inside the tab.
    const copied: string[] = [];
    const cmdTab = new ChatTab(session, {
      theme, tui: { requestRender() {}, terminal: { rows: 24, columns: 60 } } as never, cwd: dir, requestRender() {},
      copy: content => copied.push(content),
      sendToMain,
    });
    await cmdTab.send('/name Renamed side');
    expect(cmdTab.title()).toBe('Renamed side');
    await cmdTab.send('/send apply the caching fix');
    await cmdTab.send('/send steer stop and apply now');
    expect(sentToMain).toHaveLength(2);
    expect(sentToMain[0]!.mode).toBe('queue');
    expect(sentToMain[0]!.content).toContain('read_side_chat');
    expect(sentToMain[0]!.content).toContain('Renamed side');
    expect(sentToMain[0]!.content).toContain('apply the caching fix');
    expect(sentToMain[1]!.mode).toBe('steer');
    expect(sentToMain[1]!.content).toContain('stop and apply now');
    await cmdTab.send('/copy');
    expect(copied[0]).toBe('side answer');
    await cmdTab.send('/help');
    expect(plain(cmdTab.render(60, 24, theme)).join('\n')).toContain('/send');
    await cmdTab.send('!!printf side-bash-ok');
    expect(plain(cmdTab.render(60, 24, theme)).join('\n')).toContain('side-bash-ok');

    // Main-thread read_side_chat tool + @side: autocomplete & mention resolution work on live + saved side chats.
    const getChats = () => collectSideChats([{
      id: session.sessionManager.getSessionId(),
      title: cmdTab.title(),
      path: session.sessionManager.getSessionFile(),
      streaming: false,
      entries: () => sideEntries(session.sessionManager),
    }], main.getSessionFile());
    const sideTool = createReadSideChatTool(getChats);
    const listed = await sideTool.execute('s1', {}, undefined, undefined, {} as never);
    expect((listed.content[0] as { text: string }).text).toContain('@side:renamed-side');
    const readBack = await sideTool.execute('s2', { side_chat: '@side:renamed-side' }, undefined, undefined, {} as never);
    const readBackText = (readBack.content[0] as { text: string }).text;
    expect(readBackText).toContain('side question');
    expect(readBackText).toContain('side answer');
    expect(readBackText).not.toContain('main question');

    const baseAc = {
      async getSuggestions() { return null; },
      applyCompletion: (lines: string[], cursorLine: number, cursorCol: number) => ({ lines, cursorLine, cursorCol }),
    };
    const ac = wrapWithSideAutocomplete(baseAc, getChats);
    const sugg = await ac.getSuggestions(['check @side:ren'], 0, 'check @side:ren'.length, { signal: new AbortController().signal });
    expect(sugg?.items[0]?.value).toBe('@side:renamed-side');
    const applied = ac.applyCompletion(['check @side:ren'], 0, 'check @side:ren'.length, sugg!.items[0]!, sugg!.prefix);
    expect(applied.lines[0]).toBe('check @side:renamed-side ');
    expect(resolveSideMentions('Please review @side:renamed-side and apply it', await getChats()).map(c => c.slug)).toEqual(['renamed-side']);
    // Typing '/' opens slash-command autocomplete above the padded input box.
    cmdTab.setFocused(true);
    cmdTab.handleInput('/');
    await new Promise(resolve => setTimeout(resolve, 30));
    const withPopup = plain(cmdTab.render(60, 24, theme)).join('\n');
    expect(withPopup).toContain('model');
    expect(withPopup).toContain('thinking');
    await cmdTab.send('/archive');
    expect(cmdTab.isConfirmingArchive).toBe(true);
    cmdTab.dispose();

    // Ctrl+C opens archive confirmation, and confirming archives the side chat out of Side chats.
    let archived = false;
    const archTab = new ChatTab(session, {
      theme, tui: { requestRender() {}, terminal: { rows: 20, columns: 60 } } as never, cwd: dir, requestRender() {},
      onArchive: () => { archived = true; },
    });
    archTab.handleInput('\x03');
    expect(archTab.isConfirmingArchive).toBe(true);
    const dialog = plain(archTab.render(70, 12, theme)).join('\n');
    expect(dialog).toContain('This will remove it from Side chats. Archive “Renamed side”?');
    expect(dialog).toContain('Cancel');
    expect(dialog).toContain('Archive');
    archTab.handleInput('\x1b[C');
    archTab.handleInput('\r');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(archived).toBe(true);
    expect(await listSideChats(main.getSessionFile())).toEqual([]);
    expect((await readdir(join(sideChatDir(main.getSessionFile()!), 'archived'))).length).toBe(1);
    archTab.dispose();
    tab.dispose();
  } finally {
    for (const session of sessions) session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the launcher offers a new side chat, saved side chats with previews, and mentioned files, and filters as you type', async () => {
  const { LauncherTab } = await import('../src/sidebar/launcher-tab.ts');
  const calls: string[] = [];
  const launcher = new LauncherTab({
    cwd: '/repo',
    mentioned: () => ['/repo/src/a.ts', '/repo/README.md'],
    sideChats: async () => [{ path: '/s/1.jsonl', title: 'Why slow', preview: 'are side chats saved?', modified: new Date(0) }],
    newChat: () => calls.push('new'), openChat: path => calls.push(`chat ${path}`), openFile: path => calls.push(`file ${path}`),
    requestRender() {},
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const rows = plain(launcher.render(60, 16, theme));
  expect(rows[0]).toBe('Open in sidebar');
  const text = rows.join('\n');
  for (const part of ['+ New side chat', 'Start from this conversation', 'Side chats  1', '○ Why slow', 'are side chats saved?', 'Files  2', '· a.ts  src', '· README.md']) {
    expect(text).toContain(part);
  }
  launcher.handleInput('\r');
  launcher.handleInput('\x1b[B'); launcher.handleInput('\r');
  launcher.click(4, rows.findIndex(row => row.includes('README.md')));
  expect(calls).toEqual(['new', 'chat /s/1.jsonl', 'file /repo/README.md']);
  expect(launcher.hover(4, rows.findIndex(row => row.includes('a.ts')))).toBe(true);
  expect(launcher.clearHover()).toBe(true);
  // Hovering or selecting a side chat highlights BOTH its title row and its preview row as one card.
  const cardTheme = {
    fg: (_c: string, t: string) => t,
    bg: (c: string, t: string) => `[${c}]${t}[/${c}]`,
    getBgAnsi: (c: string) => `[${c}]`,
    bold: (t: string) => t,
  } as unknown as Theme;
  const chatRowIdx = rows.findIndex(row => row.includes('Why slow'));
  launcher.hover(4, chatRowIdx);
  const cardRows = launcher.render(60, 16, cardTheme);
  expect(cardRows[chatRowIdx]).toContain('[selectedBg]');
  expect(cardRows[chatRowIdx + 1]).toContain('[selectedBg]');
  launcher.clearHover();
  // Mouse wheel in the launcher steps through options like Up/Down and is consumed by Sidebar.
  const { view: wheelView } = sidebar({ launcher: () => launcher });
  wheelView.openLauncher();
  wheelView.render(60);
  const wheelEvt = (wheelDelta: number) => ({ type: 'wheel', button: 'none', x: 5, y: 4, screenX: 5, screenY: 4, width: 60, height: 16, shift: false, alt: false, ctrl: false, wheelDelta }) as never;
  expect(wheelView.handleMouse(wheelEvt(3))).toEqual({ handled: true, render: true });
  launcher.handleInput('\r');
  expect(wheelView.handleMouse(wheelEvt(-3))).toEqual({ handled: true, render: true });
  launcher.handleInput('\r');
  expect(calls.slice(-2)).toEqual(['file /repo/src/a.ts', 'chat /s/1.jsonl']);
  for (const key of 'read') launcher.handleInput(key);
  const filtered = plain(launcher.render(60, 16, theme)).join('\n');
  expect(filtered).toContain('README.md');
  expect(filtered).not.toContain('a.ts');
  expect(launcher.handleInput('\x1b')).toBe(false);
  expect(launcher.handleInput('\x1b[')).toBe(false);
});

test('clicking a hyperlink in the body opens it, right-clicks pass through, and many tabs keep the active tab visible', () => {
  const { view, calls } = sidebar();
  const body = new ScrollBody();
  body.setRows([{ text: 'see \x1b]8;;src/a.ts\x07a.ts\x1b]8;;\x07 and \x1b]8;;https://pi.dev\x1b\\pi\x1b]8;;\x1b\\', gutter: '1' }]);
  const linked = { ...stubTab('link', 'doc.md'), body, render: (_w: number, height: number) => body.render(height, theme) };
  view.show(linked);
  view.render(40);
  // Gutter '1' + '  ' is 3 columns, sidebar border + space is 2 columns -> text starts at x=5; body starts at y=2.
  view.handleMouse(mouse('click', 5 + 5, 2));
  view.handleMouse(mouse('click', 5 + 14, 2));
  expect(view.handleMouse(mouse('press', 5, 2, 5, 'right'))).toBeUndefined();
  expect(calls).toEqual(['url src/a.ts', 'url https://pi.dev']);

  for (let i = 1; i <= 8; i++) view.show(stubTab(`f${i}`, `file${i}.ts`));
  const bar = plain(view.render(40))[0]!;
  expect(bar).toContain('file8.…');
  expect(view.current?.key).toBe('f8');
  view.handleMouse(mouse('click', bar.lastIndexOf('×'), 0));
  expect(view.current?.key).toBe('f7');
});

test('the split root moves only the sidebar edge: the main chat keeps its layout width, covered or edged by blank space', async () => {
  const { SplitRoot } = await import('../src/sidebar/index.ts');
  const { renderLayoutFrame } = await import('@earendil-works/pi-tui/dist/layout.js' as string) as {
    renderLayoutFrame: (root: unknown, width: number, height: number, requestRender: () => void) => { lines: string[] };
  };
  const widths: number[] = [];
  const base = { render: (w: number) => { widths.push(w); return ['a'.repeat(w), 'a'.repeat(w)]; }, invalidate() {} };
  const pane = { render: (w: number) => ['│' + 'b'.repeat(w - 1), '│' + 'b'.repeat(w - 1)], invalidate() {} };
  let geometry = { columns: 20, sidebar: 6, base: 17, pane: 8 };
  const root = new SplitRoot(base as never, pane as never, () => geometry, () => false, () => {}, () => {});
  const frame = () => plain(renderLayoutFrame(root, 20, 2, () => {}).lines).map(line => line.padEnd(20));
  // Sliding in: the sidebar covers the chat and is clipped at the screen edge.
  expect(frame()[0]).toBe('a'.repeat(14) + '│' + 'b'.repeat(5));
  // Shrinking with the chat frozen: blank space between the chat and the edge.
  geometry = { columns: 20, sidebar: 6, base: 10, pane: 6 };
  expect(frame()[0]).toBe('a'.repeat(10) + ' '.repeat(4) + '│' + 'b'.repeat(5));
  expect(new Set(widths)).toEqual(new Set([17, 10]));
});

test('dimSpan dims only the center span and SplitRoot supports swapping its base for a left sidebar peer', async () => {
  const line = 'LLLLCCCCCCRRRR';
  const dimmed = dimSpan(line, 4, 10, 14);
  expect(stripTerminalSequences(dimmed)).toBe(line);
  expect(dimmed).toContain('LLLL\x1b[0m\x1b[2mCCCCCC\x1b[22m\x1b[0mRRRR');
  expect(dimSpan(line, 0, 10, 14)).toBe(dimLeftPane(line, 10, 14));

  const { SplitRoot } = await import('../src/sidebar/index.ts');
  const { renderLayoutFrame } = await import('@earendil-works/pi-tui/dist/layout.js' as string) as {
    renderLayoutFrame: (root: unknown, width: number, height: number, requestRender: () => void) => { lines: string[] };
  };
  const chat = { render: (w: number) => ['C'.repeat(w)], invalidate() {} };
  const nested = { render: (w: number) => ['L'.repeat(4) + 'C'.repeat(Math.max(0, w - 4))], invalidate() {} };
  const pane = { render: (w: number) => ['│' + 'R'.repeat(w - 1)], invalidate() {} };
  let leftPressed = 0;
  const root = new SplitRoot(
    chat as never,
    pane as never,
    () => ({ columns: 20, sidebar: 6, base: 14, pane: 6 }),
    () => false,
    () => { leftPressed++; },
    () => {},
    () => 4,
  );
  expect(root.getBase()).toBe(chat);
  root.setBase(nested as never);
  expect(root.getBase()).toBe(nested);
  const rendered = plain(renderLayoutFrame(root, 20, 1, () => {}).lines)[0]!;
  expect(rendered).toBe('LLLL' + 'C'.repeat(10) + '│' + 'R'.repeat(5));
  // Click inside the left sidebar area (screenX < 4) does not blur right sidebar via center-click handler.
  root.handleMouse(mouse('press', 2, 0, 2));
  expect(leftPressed).toBe(0);
  // Click inside the center chat area (4 <= screenX < 14) blurs right sidebar.
  root.handleMouse(mouse('press', 6, 0, 6));
  expect(leftPressed).toBe(1);
});
