import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sidebar from '../src/sidebar/index.ts';
import { createOrphanSweeper, sweepAllOrphanSideChats, sweepOrphanSideChats } from '../src/sidebar/orphan-sweep.ts';

let dir: string;
const sidechats = () => join(dir, 'sidechats');
const tick = () => new Promise(done => setTimeout(done, 5));

async function sideChat(stem: string, ...files: string[]) {
  for (const file of files.length ? files : ['a.jsonl']) {
    await mkdir(join(sidechats(), stem, file, '..'), { recursive: true });
    await writeFile(join(sidechats(), stem, file), '{}\n');
  }
}

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'pi-qol-sweep-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

test('no sidechats folder is a no-op', async () => {
  await writeFile(join(dir, 'live.jsonl'), '');
  await sweepOrphanSideChats(dir);
  expect(existsSync(sidechats())).toBe(false);
  expect(existsSync(join(dir, 'live.jsonl'))).toBe(true);
});

test('removes orphaned side chats, archived ones included, and the emptied sidechats folder', async () => {
  await sideChat('dead', 'a.jsonl', 'archived/b.jsonl');
  await sweepOrphanSideChats(dir);
  expect(existsSync(sidechats())).toBe(false);
});

test('keeps side chats whose parent session still exists', async () => {
  await writeFile(join(dir, 'live.jsonl'), '');
  await sideChat('live');
  await sideChat('dead');
  await sweepOrphanSideChats(dir);
  expect(existsSync(join(sidechats(), 'live', 'a.jsonl'))).toBe(true);
  expect(existsSync(join(sidechats(), 'dead'))).toBe(false);
});

test('keeps the active session side chats before its file is flushed', async () => {
  await sideChat('fresh');
  await sweepOrphanSideChats(dir, 'fresh');
  expect(existsSync(join(sidechats(), 'fresh', 'a.jsonl'))).toBe(true);
});

test('leaves symlinks and plain files inside sidechats alone', async () => {
  const target = await mkdtemp(join(tmpdir(), 'pi-qol-sweep-target-'));
  try {
    await writeFile(join(target, 'keep.txt'), 'x');
    await mkdir(sidechats());
    await symlink(target, join(sidechats(), 'linked'));
    await writeFile(join(sidechats(), 'stray.txt'), 'x');
    await sweepOrphanSideChats(dir);
    expect(existsSync(join(sidechats(), 'linked', 'keep.txt'))).toBe(true);
    expect(existsSync(join(sidechats(), 'stray.txt'))).toBe(true);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test('sweeps each session folder once per process', async () => {
  const sweeper = createOrphanSweeper();
  await sideChat('dead');
  sweeper.schedule(join(dir, 'main.jsonl'));
  await tick();
  await sweeper.idle();
  expect(existsSync(join(sidechats(), 'dead'))).toBe(false);

  await sideChat('dead');
  sweeper.schedule(join(dir, 'other.jsonl'));
  await tick();
  await sweeper.idle();
  expect(existsSync(join(sidechats(), 'dead', 'a.jsonl'))).toBe(true);
});

test('in-memory sessions are skipped', async () => {
  let calls = 0;
  const sweeper = createOrphanSweeper({ sweep: async () => { calls++; } });
  sweeper.schedule(undefined);
  await tick();
  expect(calls).toBe(0);
});

test('sweeps all project folders under sessionsRoot, keeps live and active sessions, and ignores symlinked projects', async () => {
  const root = join(dir, 'sessions');
  const projA = join(root, '--project-a--');
  const projB = join(root, '--project-b--');
  const custom = join(dir, 'custom-dir');
  const linked = await mkdtemp(join(tmpdir(), 'pi-qol-sweep-linked-'));
  try {
    await mkdir(join(projA, 'sidechats', 'active-a'), { recursive: true });
    await writeFile(join(projA, 'sidechats', 'active-a', 's.jsonl'), '{}\n');
    await mkdir(join(projA, 'sidechats', 'dead-a'), { recursive: true });
    await writeFile(join(projA, 'sidechats', 'dead-a', 's.jsonl'), '{}\n');

    await mkdir(join(projB, 'sidechats', 'live-b'), { recursive: true });
    await writeFile(join(projB, 'live-b.jsonl'), '');
    await writeFile(join(projB, 'sidechats', 'live-b', 's.jsonl'), '{}\n');
    await mkdir(join(projB, 'sidechats', 'dead-b', 'archived'), { recursive: true });
    await writeFile(join(projB, 'sidechats', 'dead-b', 'archived', 's.jsonl'), '{}\n');

    await mkdir(join(custom, 'sidechats', 'dead-custom'), { recursive: true });
    await writeFile(join(custom, 'sidechats', 'dead-custom', 's.jsonl'), '{}\n');

    await mkdir(join(linked, 'sidechats', 'keep-linked'), { recursive: true });
    await writeFile(join(linked, 'sidechats', 'keep-linked', 's.jsonl'), '{}\n');
    await symlink(linked, join(root, '--linked--'));

    await sweepAllOrphanSideChats(root, join(projA, 'active-a.jsonl'));
    expect(existsSync(join(projA, 'sidechats', 'active-a', 's.jsonl'))).toBe(true);
    expect(existsSync(join(projA, 'sidechats', 'dead-a'))).toBe(false);
    expect(existsSync(join(projB, 'sidechats', 'live-b', 's.jsonl'))).toBe(true);
    expect(existsSync(join(projB, 'sidechats', 'dead-b'))).toBe(false);
    expect(existsSync(join(linked, 'sidechats', 'keep-linked', 's.jsonl'))).toBe(true);

    // Custom session folder outside sessionsRoot is also swept when active.
    await sweepAllOrphanSideChats(root, join(custom, 'main.jsonl'));
    expect(existsSync(join(custom, 'sidechats'))).toBe(false);
  } finally {
    await rm(linked, { recursive: true, force: true });
  }
});

test('universal startup sweeper runs once across all projects and cleans sibling projects via session_start', async () => {
  const root = join(dir, 'sessions');
  const projA = join(root, '--project-a--');
  const projB = join(root, '--project-b--');
  await mkdir(projA, { recursive: true });
  await mkdir(join(projB, 'sidechats', 'orphan-b'), { recursive: true });
  await writeFile(join(projB, 'sidechats', 'orphan-b', 's.jsonl'), '{}\n');

  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const on = (name: string, handler: (event: unknown, ctx: unknown) => unknown) => { handlers.set(name, handler); };
  const pi = new Proxy({}, { get: (_target, key) => key === 'on' ? on : () => {} });
  sidebar(pi as never, { settingsPath: join(dir, 'sidebar.json'), sessionsDir: root });
  const ctx = { hasUI: false, mode: 'print', sessionManager: { getSessionFile: () => join(projA, 'main.jsonl') } };

  handlers.get('session_start')!({}, ctx);
  await tick();
  await tick();
  expect(existsSync(join(projB, 'sidechats'))).toBe(false);

  // Subsequent session_start does not re-sweep sessionsRoot in the same process.
  await mkdir(join(projB, 'sidechats', 'orphan-b-2'), { recursive: true });
  await writeFile(join(projB, 'sidechats', 'orphan-b-2', 's.jsonl'), '{}\n');
  handlers.get('session_start')!({}, ctx);
  await tick();
  await tick();
  expect(existsSync(join(projB, 'sidechats', 'orphan-b-2', 's.jsonl'))).toBe(true);
});

test('session_start does not wait for the sweep, and session_shutdown cancels a pending one', async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const on = (name: string, handler: (event: unknown, ctx: unknown) => unknown) => { handlers.set(name, handler); };
  const pi = new Proxy({}, { get: (_target, key) => key === 'on' ? on : () => {} });
  sidebar(pi as never, { settingsPath: join(dir, 'sidebar.json') });
  const ctx = { hasUI: false, mode: 'print', sessionManager: { getSessionFile: () => join(dir, 'main.jsonl') } };

  await sideChat('dead');
  expect(handlers.get('session_start')!({}, ctx)).toBeUndefined();
  expect(existsSync(join(sidechats(), 'dead'))).toBe(true);
  handlers.get('session_shutdown')!({}, ctx);
  await tick();
  expect(existsSync(join(sidechats(), 'dead'))).toBe(true);

  handlers.get('session_start')!({}, ctx);
  await tick();
  await tick();
  expect(existsSync(join(sidechats(), 'dead'))).toBe(false);
});
