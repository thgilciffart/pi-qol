import { test, expect } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import threads, { matchingSessions, deleteFiles } from '../src/threads.ts';
import { sideChatDir } from '../src/sidebar/side-chat.ts';

function harness(manager: SessionManager) {
  const commands = new Map<string, any>();
  const notifications: string[] = [];
  const prompts: string[] = [];
  const savedFile = manager.getSessionFile();
  const hadSavedFile = savedFile !== undefined && existsSync(savedFile);
  let confirmed = true;
  let cancelled = false;
  let hasUI = true;
  let newSessions = 0;
  const keys: string[] = [];
  let picker: any;
  const ctx: any = { mode: 'tui', cwd: manager.getCwd(), sessionManager: manager, waitForIdle: async () => {},
    get hasUI() { return hasUI; },
    ui: { notify: (text: string) => notifications.push(text), confirm: async (_title: string, message: string) => {
      prompts.push(message);
      return confirmed;
    },
      custom: async (factory: any) => {
        picker = factory({ requestRender() {}, terminal: { rows: 30 } }, { fg: (_: string, text: string) => text, bg: (_: string, text: string) => text, bold: (text: string) => text }, {}, () => {});
        for (const key of keys) {
          picker.handleInput(key);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        picker.dispose();
      } },
    newSession: async (options: any) => {
      newSessions++;
      if (cancelled) return { cancelled: true };
      // The old file must exist until the host has switched sessions.
      if (hadSavedFile) await readFile(savedFile!);
      await options.withSession(ctx);
      return { cancelled: false };
    },
  };
  threads({ registerCommand: (name: string, spec: any) => commands.set(name, spec) } as any);
  return { keys, notifications, prompts, run: (name: string, args = '') => commands.get(name).handler(args, ctx),
    decline: () => { confirmed = false; }, cancelSwitch: () => { cancelled = true; },
    noUI: () => { hasUI = false; }, get newSessions() { return newSessions; } };
}
async function addSideChats(parent: string, active: number, archived = 0): Promise<string> {
  const dir = sideChatDir(parent);
  await mkdir(join(dir, 'archived'), { recursive: true });
  for (let i = 0; i < active; i++) await writeFile(join(dir, `active-${i}.jsonl`), '');
  for (let i = 0; i < archived; i++) await writeFile(join(dir, 'archived', `old-${i}.jsonl`), '');
  return dir;
}
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'pi-qol-delete-'));
  const manager = SessionManager.create(dir, dir);
  manager.appendMessage({ role: 'user', content: 'current', timestamp: Date.now() });
  return { dir, manager, file: manager.getSessionFile()! };
}

test('current thread is deleted only after a successful session switch', async () => {
  const { dir, manager, file } = await fixture();
  try {
    const declined = harness(manager); declined.decline(); await declined.run('delete');
    expect(declined.newSessions).toBe(0); expect(await readFile(file, 'utf8')).toContain('current');
    const cancelled = harness(manager); cancelled.cancelSwitch(); await cancelled.run('delete');
    expect(await readFile(file, 'utf8')).toContain('current');
    await harness(manager).run('delete');
    await expect(readFile(file)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('bulk deletion toggles selection, preserves the current thread, and cancels safely', async () => {
  const { dir, manager, file } = await fixture();
  try {
    const other = SessionManager.create(dir, dir);
    other.appendMessage({ role: 'user', content: 'other', timestamp: Date.now() });
    const cancelled = harness(manager); cancelled.keys.push('\x01', '\x1b');
    await cancelled.run('delete-threads'); expect(await readFile(other.getSessionFile()!, 'utf8')).toContain('other');
    const h = harness(manager); h.keys.push(' ', '\x04', '\r');
    await h.run('delete-threads', 'other');
    await expect(readFile(other.getSessionFile()!)).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toContain('current');
    expect(h.notifications[0]).toBe('Deleted 1 thread.');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('deletion refuses headless calls', async () => {
  const h = harness(SessionManager.inMemory()); h.noUI();
  await h.run('delete'); await h.run('delete-threads');
  expect(h.newSessions).toBe(0); expect(h.notifications).toHaveLength(2);
});

test('deleting an empty chat discards it without reporting a missing session file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-qol-empty-delete-'));
  try {
    const manager = SessionManager.create(dir, dir);
    expect(manager.getSessionFile()).toBeDefined();
    expect(existsSync(manager.getSessionFile()!)).toBe(false);
    const h = harness(manager);
    await h.run('delete');
    expect(h.newSessions).toBe(1);
    expect(h.prompts).toEqual(['This chat is not saved.']);
    expect(h.notifications).toEqual(['Chat discarded.']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('file failures are reported without stopping the batch, and paths are deduplicated', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-qol-files-'));
  try {
    const file = join(dir, 'saved.jsonl'); await writeFile(file, 'saved');
    const result = await deleteFiles([join(dir, 'missing'), file, file]);
    expect(result.deleted).toEqual([file]); expect(result.failures).toHaveLength(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('matching excludes current and searches names, prompts, directories, and IDs', () => {
  const sessions = [{ path: '/a', name: 'Example', firstMessage: '', cwd: '/project', id: '123' }];
  expect(matchingSessions(sessions as any, '/a', '')).toHaveLength(0);
  for (const query of ['EXAMPLE', 'project', '123']) expect(matchingSessions(sessions as any, undefined, query)).toHaveLength(1);
});

test('file deletion removes the side chats of deleted threads only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-qol-sidechats-'));
  try {
    const [a, b, c] = ['a', 'b', 'c'].map(name => join(dir, `${name}.jsonl`));
    for (const file of [a, b, c]) await writeFile(file, '');
    const [aChats, bChats] = [await addSideChats(a, 2, 1), await addSideChats(b, 1)];
    const result = await deleteFiles([a]);
    expect(result).toEqual({ deleted: [a], failures: [] });
    expect(existsSync(aChats)).toBe(false);
    expect(existsSync(join(bChats, 'active-0.jsonl'))).toBe(true);
    await deleteFiles([b, c]);
    expect(existsSync(dirname(bChats))).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('/delete removes side chats and counts them in the prompt', async () => {
  const { dir, manager, file } = await fixture();
  try {
    const chats = await addSideChats(file, 1, 1);
    const h = harness(manager);
    await h.run('delete');
    expect(h.prompts).toEqual([`This deletes ${file} (and 2 side chats) and cannot be undone.`]);
    expect(existsSync(chats)).toBe(false);
    expect(existsSync(dirname(chats))).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
  const plain = await fixture();
  try {
    const h = harness(plain.manager);
    await h.run('delete');
    expect(h.prompts).toEqual([`This deletes ${plain.file} and cannot be undone.`]);
  } finally { await rm(plain.dir, { recursive: true, force: true }); }
});

test('/delete-threads removes side chats of deleted threads and keeps the rest', async () => {
  const { dir, manager, file } = await fixture();
  try {
    const other = SessionManager.create(dir, dir);
    other.appendMessage({ role: 'user', content: 'other', timestamp: Date.now() });
    const [kept, removed] = [await addSideChats(file, 1), await addSideChats(other.getSessionFile()!, 1, 1)];
    const h = harness(manager); h.keys.push(' ', '\x04', '\r');
    await h.run('delete-threads', 'other');
    expect(existsSync(removed)).toBe(false);
    expect(existsSync(join(kept, 'active-0.jsonl'))).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
