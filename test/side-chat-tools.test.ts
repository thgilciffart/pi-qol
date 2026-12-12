import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ModelRuntime, SessionManager, SettingsManager, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { forkedToolNames, isOwnExtension, restoreForkedTools, resumeSideChat, SIDE_CHAT_ENTRY, SIDE_CHAT_RULES,
  sideChatBuiltinExtensions } from '../src/sidebar/side-chat.ts';

const ROOT = resolve(import.meta.dir, '..');
const tool = (name: string) => ({ name, description: name, parameters: { type: 'object', properties: {} } });

function systemEntry(added: string[], removed: string[] = []): SessionEntry {
  return { type: 'message', id: `sys-${added.join('-')}-${removed.join('-')}`, parentId: null, timestamp: '',
    message: { role: 'system', content: '', timestamp: 0, toolsAdded: added.map(tool), toolsRemoved: removed.map(name => ({ name })) } } as never;
}

const marker = { type: 'custom', id: 'marker', parentId: null, timestamp: '', customType: SIDE_CHAT_ENTRY, data: {} } as never as SessionEntry;

test('side chats load Pi built-in MCP, codemode, and tool_search the way the CLI does', () => {
  const builtins = sideChatBuiltinExtensions();
  expect(builtins.map(ext => typeof ext === 'function' ? ext.name : [ext.name, ext.builtin, ext.replaceable])).toEqual([
    ['codemode', true, true],
    ['tool-search', true, true],
    ['mcp', true, true],
  ]);
  // Fresh instances per side chat, so MCP connections are not shared with the main chat.
  const again = sideChatBuiltinExtensions();
  expect((again[2] as { factory: unknown }).factory).not.toBe((builtins[2] as { factory: unknown }).factory);
});

test('builtin: and inline extension paths are never mistaken for pi-qol, whatever the cwd', () => {
  // Tests run from the pi-qol root, where resolving "builtin:mcp" would land inside pi-qol.
  expect(process.cwd()).toBe(ROOT);
  expect(isOwnExtension('builtin:mcp')).toBe(false);
  expect(isOwnExtension('builtin:codemode')).toBe(false);
  expect(isOwnExtension('<inline:extra>')).toBe(false);
  expect(isOwnExtension(join(ROOT, 'index.ts'))).toBe(true);
  expect(isOwnExtension(join(tmpdir(), 'other', 'index.ts'))).toBe(false);
});

test('the fork loadout is what the main chat declared before the side chat marker', () => {
  const branch = [
    systemEntry(['read', 'bash', 'web_search', 'ask_user', 'old_tool']),
    systemEntry([], ['old_tool']),
    marker,
    // The side chat's own records do not count.
    systemEntry(['read_main_thread'], ['web_search']),
  ];
  expect(forkedToolNames(branch)).toEqual(['read', 'bash', 'web_search', 'ask_user']);
  expect(forkedToolNames([systemEntry(['read'])])).toEqual([]);
});

test('tools the main chat had at the fork come back when registered, others are left alone', () => {
  const branch = [systemEntry(['read', 'web_search', 'ask_user', 'codemode']), marker, systemEntry([], ['web_search', 'codemode'])];
  let active = ['read', 'read_main_thread'];
  const session = {
    sessionManager: { getBranch: () => branch },
    getActiveToolNames: () => active,
    // ask_user is pi-qol's and never registers in a side chat.
    getAllTools: () => ['read', 'read_main_thread', 'web_search', 'codemode', 'grep'].map(name => ({ name })),
    setActiveToolsByName: (names: string[]) => { active = names; },
  };
  expect(restoreForkedTools(session as never)).toEqual(['web_search', 'codemode']);
  expect(active).toEqual(['read', 'read_main_thread', 'web_search', 'codemode']);
  expect(restoreForkedTools(session as never)).toEqual([]);
});

test('side chat rules tell the model ask_user is not available', () => {
  expect(SIDE_CHAT_RULES).toContain('ask_user is not available');
});

test('a resumed side chat gets back extension tools it once recorded as removed, and loads built-in extensions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidechat-tools-'));
  const sessions: { dispose(): void }[] = [];
  try {
    await mkdir(join(dir, 'extensions'), { recursive: true });
    await writeFile(join(dir, 'extensions', 'probe.ts'), `
      import { Type } from 'typebox';
      export default function (pi: any) {
        pi.registerTool({ name: 'probe_search', label: 'Probe', description: 'probe', parameters: Type.Object({}),
          async execute() { return { content: [{ type: 'text', text: 'ok' }], details: {} }; } });
      }
    `);
    // A side chat started while extensions were not loaded: its first run recorded probe_search as removed.
    const side = SessionManager.create(dir, join(dir, 'sidechats'));
    side.appendMessage({ role: 'system', content: '', timestamp: 0, toolsAdded: [tool('read'), tool('bash'), tool('probe_search')] } as never);
    side.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
    side.appendCustomEntry(SIDE_CHAT_ENTRY, { from: null });
    side.appendMessage({ role: 'system', content: '', timestamp: 0, toolsRemoved: [{ name: 'probe_search' }] } as never);
    side.appendMessage({ role: 'user', content: 'what tools do you have', timestamp: 0 });
    const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    side.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'read, bash' }], api: 'x', provider: 'x', model: 'x',
      usage, stopReason: 'stop', timestamp: 0 } as never);

    const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
    const model = runtime.getModels().find(candidate => candidate.provider === 'openai')!;
    const session = await resumeSideChat(side.getSessionFile()!, {
      cwd: dir, agentDir: dir, leafId: null, entries: [],
      readMain: () => ({ entries: [], status: 'idle' }),
      model, modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
    });
    sessions.push(session);
    const active = session.getActiveToolNames();
    expect(active).toContain('probe_search');
    expect(active).toContain('read_main_thread');
    expect(active).not.toContain('ask_user');
    const paths = session.resourceLoader.getExtensions().extensions.map(ext => ext.path);
    expect(paths).toEqual(expect.arrayContaining(['builtin:codemode', 'builtin:tool-search', 'builtin:mcp']));
    expect(paths.some(path => isOwnExtension(path))).toBe(false);
    expect(session.getAllTools().map(info => info.name)).toEqual(expect.arrayContaining(['codemode', 'tool_search']));
  } finally {
    for (const session of sessions) session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the side chat own tools are always turned on', () => {
  let active = ['read'];
  const session = {
    sessionManager: { getBranch: () => [] },
    getActiveToolNames: () => active,
    getAllTools: () => ['read', 'read_main_thread', 'send_to_main_thread'].map(name => ({ name })),
    setActiveToolsByName: (names: string[]) => { active = names; },
  };
  expect(restoreForkedTools(session as never, ['read_main_thread', 'send_to_main_thread', 'not_registered'])).toEqual(['read_main_thread', 'send_to_main_thread']);
  expect(active).toEqual(['read', 'read_main_thread', 'send_to_main_thread']);
});
