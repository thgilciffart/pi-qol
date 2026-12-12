import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { initTheme, SessionManager, type Theme } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences } from '@earendil-works/pi-tui';
import { FileTab } from '../src/sidebar/file-tab.ts';
import { loadFile, type FileContent } from '../src/sidebar/files.ts';
import { mentionedFiles, parseFileLink } from '../src/sidebar/links.ts';
import { ScrollBody } from '../src/sidebar/scroll-body.ts';
import { clampWidth, loadSettings } from '../src/sidebar/settings.ts';
import { listSideChats, SIDE_CHAT_ENTRY, sideChatDir, sideEntries } from '../src/sidebar/side-chat.ts';
import { Sidebar, type SidebarOptions } from '../src/sidebar/sidebar.ts';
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
    expect(loadSettings(join(dir, 'missing.json'))).toEqual({ width: 0.45, rendered: false });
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

function sidebar() {
  const calls: string[] = [];
  const options: SidebarOptions = {
    theme, rows: () => 8, requestRender() {}, blur: () => calls.push('blur'), closed: () => calls.push('closed'),
    setCollapsed: collapsed => calls.push(`collapsed ${collapsed}`), launcher: () => stubTab('launcher', 'Open'),
    resizeBy: step => calls.push(`resize ${step}`), dragTo: x => calls.push(`drag ${x}`), dragEnd: () => calls.push('drag end'),
    copy: text => calls.push(`copy ${text}`),
    openUrl: url => calls.push(`url ${url}`),
  };
  return { view: new Sidebar(options), calls };
}

test('the tab bar shows tabs with close buttons, + and the chevron, and clicks act on them', () => {
  const { view, calls } = sidebar();
  const a = stubTab('a', 'alpha.ts'), b = stubTab('b', 'beta.md');
  view.show(a); view.show(b);
  const rows = plain(view.render(60));
  expect(rows).toHaveLength(8);
  expect(rows[0]).toContain(' alpha.ts × ');
  expect(rows[0]).toContain(' beta.md × ');
  expect(rows[0]!.trimEnd().endsWith('+ ›')).toBe(true);
  expect(rows[1]).toContain('body of b');
  const x = (text: string) => rows[0]!.indexOf(text);
  view.handleMouse(mouse('click', x('alpha'), 0));
  expect(view.current).toBe(a);
  view.handleMouse(mouse('click', x('beta.md') + 'beta.md '.length, 0));
  expect(b.closed).toBe(true);
  view.handleMouse(mouse('click', x('›'), 0));
  expect(view.collapsed).toBe(true);
  expect(plain(view.render(3))[0]).toBe('│ ‹');
  view.handleMouse(mouse('click', 2, 0));
  expect(view.collapsed).toBe(false);
  view.handleMouse(mouse('click', x('+'), 0));
  expect(view.current?.key).toBe('launcher');
  expect(calls).toEqual(['collapsed true', 'collapsed false']);
});

test('sidebar keys close tabs, switch tabs, resize, and return to the chat; closing the last tab closes the sidebar', () => {
  const { view, calls } = sidebar();
  const a = stubTab('a'), b = stubTab('b');
  view.show(a); view.show(b);
  view.handleInput('\x1b[5;5~');
  expect(view.current).toBe(a);
  view.handleInput('+'); view.handleInput('-'); view.handleInput('\t');
  view.handleInput('\x1b\x02');
  expect(view.collapsed).toBe(true);
  view.setCollapsed(false);
  view.handleInput('\x17');
  expect(a.closed).toBe(true);
  view.handleInput('\x1b');
  expect(calls).toEqual(['resize 1', 'resize -1', 'blur', 'collapsed true', 'collapsed false', 'closed']);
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
  view.handleMouse(mouse('press', 2, 1));
  view.handleMouse(mouse('drag', 7, 1));
  view.handleMouse(mouse('release', 7, 1));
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
    main.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
    const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    main.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'main answer' }], api: 'x', provider: 'x', model: 'x',
      usage, stopReason: 'stop', timestamp: 0 } as never);
    const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
    const model = runtime.getModels().find(candidate => candidate.provider === 'openai')!;
    runtime.getAuth = async () => ({ auth: { apiKey: 'local-test-only' }, env: {} }) as never;
    runtime.hasConfiguredAuth = () => true;
    const source = { cwd: dir, agentDir: dir, parentFile: main.getSessionFile(), leafId: main.getLeafId(), entries: main.getEntries(),
      model, modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }) };

    const empty = await startSideChat(source);
    sessions.push(empty);
    await discardIfEmpty(empty);
    expect(await readdir(sideChatDir(main.getSessionFile()!))).toEqual([]);

    const session = await startSideChat(source);
    sessions.push(session);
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
    expect(tab.title()).toBe('side question');
    const saved = await listSideChats(main.getSessionFile());
    expect(saved.map(chat => chat.title)).toEqual(['side question']);
    expect(saved[0]!.path.startsWith(sideChatDir(main.getSessionFile()!))).toBe(true);
  } finally {
    for (const session of sessions) session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the launcher offers a new side chat, saved side chats, and mentioned files, and filters as you type', async () => {
  const { LauncherTab } = await import('../src/sidebar/launcher-tab.ts');
  const calls: string[] = [];
  const launcher = new LauncherTab({
    cwd: '/repo',
    mentioned: () => ['/repo/src/a.ts', '/repo/README.md'],
    sideChats: async () => [{ path: '/s/1.jsonl', title: 'Why slow', modified: new Date(0) }],
    newChat: () => calls.push('new'), openChat: path => calls.push(`chat ${path}`), openFile: path => calls.push(`file ${path}`),
    requestRender() {},
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const rows = plain(launcher.render(60, 14, theme));
  expect(rows[0]).toBe('Open in sidebar');
  const text = rows.join('\n');
  for (const part of ['+ New side chat', 'Start from this conversation', 'Side chats  1', '· Why slow', 'Files  2', '· a.ts', 'src', '· README.md']) {
    expect(text).toContain(part);
  }
  launcher.handleInput('\r');
  launcher.handleInput('\x1b[B'); launcher.handleInput('\r');
  launcher.click(4, rows.findIndex(row => row.includes('README.md')));
  expect(calls).toEqual(['new', 'chat /s/1.jsonl', 'file /repo/README.md']);
  for (const key of 'read') launcher.handleInput(key);
  const filtered = plain(launcher.render(60, 14, theme)).join('\n');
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
  // Gutter '1' + '  ' is 3 columns, sidebar border + space is 2 columns -> text starts at x=5.
  view.handleMouse(mouse('click', 5 + 5, 1));
  view.handleMouse(mouse('click', 5 + 14, 1));
  expect(view.handleMouse(mouse('press', 5, 1, 5, 'right'))).toBeUndefined();
  expect(calls).toEqual(['url src/a.ts', 'url https://pi.dev']);

  for (let i = 1; i <= 8; i++) view.show(stubTab(`f${i}`, `file${i}.ts`));
  const bar = plain(view.render(40))[0]!;
  expect(bar).toContain('fil…');
  expect(view.current?.key).toBe('f8');
  view.handleMouse(mouse('click', bar.lastIndexOf('×'), 0));
  expect(view.current?.key).toBe('f7');
});
