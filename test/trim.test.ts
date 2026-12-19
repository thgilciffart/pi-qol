import { test, expect } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getKeybindings, setKeybindings } from '@earendil-works/pi-tui';
import { getPackageDir, initTheme, SessionManager, TreeSelectorComponent } from '@earendil-works/pi-coding-agent';
import trim, { applyTrim, planTrim, setTreeKeyHook, trimSession, type TrimEntry } from '../src/trim.ts';

const user = (text: string) => ({ role: 'user' as const, content: text, timestamp: 0 });
const reply = (text: string) => ({ role: 'assistant' as const, content: [{ type: 'text' as const, text }], api: 'x', provider: 'x',
  model: 'x', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop' as const, timestamp: 0 });

/** root user → a reply, then two branches: b1 user → b1 reply, and b2 user → b2 reply (the leaf). */
async function branched() {
  const dir = await mkdtemp(join(tmpdir(), 'trim-'));
  const manager = SessionManager.create('/project', dir);
  const root = manager.appendMessage(user('root'));
  const a = manager.appendMessage(reply('a'));
  const b1 = manager.appendMessage(user('b1'));
  const b1r = manager.appendMessage(reply('b1 reply'));
  manager.branch(a);
  const b2 = manager.appendMessage(user('b2'));
  const b2r = manager.appendMessage(reply('b2 reply'));
  return { dir, manager, ids: { root, a, b1, b1r, b2, b2r } };
}

function fakeContext(manager: SessionManager) {
  const navigations: string[] = [];
  return {
    navigations,
    ctx: {
      sessionManager: manager,
      navigateTree: async (id: string) => {
        navigations.push(id);
        const entry = manager.getEntry(id)!;
        const toEditor = entry.type === 'message' && entry.message.role === 'user';
        if (toEditor && entry.parentId) manager.branch(entry.parentId); else manager.branch(id);
        return { cancelled: false };
      },
    } as never,
  };
}

const fileIds = async (manager: SessionManager) => (await readFile(manager.getSessionFile()!, 'utf8')).trim().split('\n')
  .map(line => JSON.parse(line)).filter(entry => entry.type !== 'session').map(entry => entry.id);

test('cutting a side branch leaves one line of history', async () => {
  const { dir, manager, ids } = await branched();
  try {
    const { ctx, navigations } = fakeContext(manager);
    await trimSession(ctx, ids.b1, 'including');
    expect(navigations).toEqual([]);
    expect(manager.getLeafId()).toBe(ids.b2r);
    expect(manager.getTree()[0]!.children[0]!.children.map(child => child.entry.id)).toEqual([ids.b2]);
    expect(await fileIds(manager)).toEqual([ids.root, ids.a, ids.b2, ids.b2r]);
    expect(SessionManager.open(manager.getSessionFile()!).getEntries().map(entry => entry.id)).toEqual([ids.root, ids.a, ids.b2, ids.b2r]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cutting after a point on the current branch moves there first', async () => {
  const { dir, manager, ids } = await branched();
  try {
    const { ctx, navigations } = fakeContext(manager);
    await trimSession(ctx, ids.a, 'after');
    expect(navigations).toEqual([ids.a]);
    expect(manager.getLeafId()).toBe(ids.a);
    expect(await fileIds(manager)).toEqual([ids.root, ids.a]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cutting the current reply returns its prompt to the editor and drops the prompt', async () => {
  const { dir, manager, ids } = await branched();
  try {
    const { ctx, navigations } = fakeContext(manager);
    const message = await trimSession(ctx, ids.b2r, 'including');
    expect(navigations).toEqual([ids.b2]);
    expect(message).toContain('back in the editor');
    expect(manager.getLeafId()).toBe(ids.a);
    expect(await fileIds(manager)).toEqual([ids.root, ids.a, ids.b1, ids.b1r]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('labels on removed entries go, and entries after them reattach', () => {
  const entries: TrimEntry[] = [
    { type: 'session' },
    { type: 'message', id: 'r', parentId: null, message: { role: 'user' } },
    { type: 'message', id: 'x', parentId: 'r', message: { role: 'assistant' } },
    { type: 'label', id: 'l', parentId: 'r', targetId: 'x' },
    { type: 'message', id: 'y', parentId: 'l', message: { role: 'user' } },
  ];
  const plan = planTrim(entries, 'x', 'including', 'y');
  expect([...plan.removed].sort()).toEqual(['l', 'x']);
  expect(plan.leafRemoved).toBe(false);
  expect(applyTrim(entries, plan).map(entry => [entry.id, entry.parentId])).toEqual([[undefined, undefined], ['r', null], ['y', 'r']]);
});

test('cutting after a point with no children removes nothing', () => {
  const plan = planTrim([{ type: 'message', id: 'r', parentId: null }], 'r', 'after', 'r');
  expect(plan.removed.size).toBe(0);
});

test('Alt+T in /tree closes the tree and runs /trim for the selected entry', async () => {
  initTheme('dark', false);
  const { dir, manager, ids } = await branched();
  const handlers = new Map<string, () => void>();
  const sent: unknown[][] = [];
  const pi = {
    on: (event: string, handler: () => void) => handlers.set(event, handler),
    registerCommand() {},
    sendUserMessage: (...args: unknown[]) => { sent.push(args); },
  } as never;
  const previous = getKeybindings();
  const { KeybindingsManager } = await import(join(getPackageDir(), 'dist/core/keybindings.js'));
  try {
    setKeybindings(new KeybindingsManager());
    trim(pi);
    handlers.get('session_start')!();
    let cancelled = 0, selected = 0;
    const tree = new TreeSelectorComponent(manager.getTree(), manager.getLeafId(), 40, () => { selected++; }, () => { cancelled++; });
    const original = tree.render(120);
    tree.handleInput('\x14');
    expect(tree.render(120)).not.toEqual(original);
    tree.handleInput('\x04');
    expect(tree.render(120)).toEqual(original);
    expect(cancelled).toBe(0);
    expect(sent).toEqual([]);
    tree.handleInput('\x1bt');
    expect(cancelled).toBe(1);
    expect(sent).toEqual([[`/trim ${ids.b2r}`, { expandPromptTemplates: true }]]);
    tree.handleInput('\r');
    expect(selected).toBe(1);
    handlers.get('session_shutdown')!();
    tree.handleInput('\x1bt');
    expect(sent).toHaveLength(1);
  } finally {
    setKeybindings(previous);
    setTreeKeyHook(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
