import { mkdir, copyFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { matchesKey } from '@earendil-works/pi-tui';
import { errorMessage } from './shared.ts';

// A Pi version without TreeSelectorComponent disables the Alt+T key instead of failing to load.
const agent: Partial<typeof PiAgent> = PiAgent;

export interface TrimEntry {
  type: string;
  id?: string;
  parentId?: string | null;
  targetId?: string;
  message?: { role?: string };
}

export type TrimMode = 'after' | 'including';

export interface TrimPlan {
  removed: Set<string>;
  /** Kept entries whose parent is removed, mapped to their nearest kept ancestor. */
  reparent: Map<string, string | null>;
  leafRemoved: boolean;
  messages: number;
}

export function planTrim(entries: readonly TrimEntry[], targetId: string, mode: TrimMode, leafId: string | null): TrimPlan {
  const byId = new Map<string, TrimEntry>();
  const children = new Map<string | null, string[]>();
  for (const entry of entries) {
    if (entry.type === 'session' || !entry.id) continue;
    byId.set(entry.id, entry);
    const parent = entry.parentId ?? null;
    children.set(parent, [...children.get(parent) ?? [], entry.id]);
  }
  if (!byId.has(targetId)) throw new Error(`Entry ${targetId} is not in this session.`);
  const removed = new Set<string>();
  const stack = mode === 'including' ? [targetId] : [...children.get(targetId) ?? []];
  while (stack.length) {
    const id = stack.pop()!;
    if (removed.has(id)) continue;
    removed.add(id);
    stack.push(...children.get(id) ?? []);
  }
  // A label or context edit is meaningless once its target is gone.
  for (const entry of byId.values()) {
    if ((entry.type === 'label' || entry.type === 'context_edit') && entry.targetId && removed.has(entry.targetId)) removed.add(entry.id!);
  }
  const reparent = new Map<string, string | null>();
  for (const entry of byId.values()) {
    if (removed.has(entry.id!) || !entry.parentId || !removed.has(entry.parentId)) continue;
    let parent: string | null = entry.parentId;
    while (parent && removed.has(parent)) parent = byId.get(parent)?.parentId ?? null;
    reparent.set(entry.id!, parent);
  }
  const messages = [...removed].filter(id => byId.get(id)!.type === 'message').length;
  return { removed, reparent, leafRemoved: !!leafId && removed.has(leafId), messages };
}

export function applyTrim<T extends TrimEntry>(entries: readonly T[], plan: TrimPlan): T[] {
  return entries.flatMap(entry => {
    if (entry.id && plan.removed.has(entry.id)) return [];
    return entry.id && plan.reparent.has(entry.id) ? [{ ...entry, parentId: plan.reparent.get(entry.id)! }] : [entry];
  });
}

// Private SessionManager state. Pi has no public API that removes entries.
interface ManagerInternals {
  fileEntries: TrimEntry[];
  _buildIndex(): void;
  _rewriteFile(): void;
  branch(id: string): void;
  resetLeaf(): void;
}

function managerInternals(manager: unknown): ManagerInternals | undefined {
  const value = manager as Partial<ManagerInternals> | undefined;
  return value && Array.isArray(value.fileEntries) && typeof value._buildIndex === 'function' && typeof value._rewriteFile === 'function'
    && typeof value.branch === 'function' && typeof value.resetLeaf === 'function' ? value as ManagerInternals : undefined;
}

function returnsToEditor(entry: TrimEntry | undefined): boolean {
  return !!entry && (entry.type === 'custom_message' || (entry.type === 'message' && entry.message?.role === 'user'));
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

type TreeSelector = InstanceType<typeof PiAgent.TreeSelectorComponent>;
type TreeKeyHook = (selector: TreeSelector, data: string) => boolean;

// Pi's /tree has no extension hook for keys, so pi-qol wraps the tree's handleInput once per process.
// The hook lives on globalThis so /reload swaps it instead of wrapping again.
const TREE_HOOK = Symbol.for('pi-qol.tree-key');
const TREE_ORIGINAL = Symbol.for('pi-qol.tree-key.original');

export function setTreeKeyHook(hook: TreeKeyHook | undefined): boolean {
  const Selector = agent.TreeSelectorComponent;
  if (!Selector) return false;
  const proto = Selector.prototype as unknown as Record<symbol, unknown> & { handleInput(data: string): void };
  if (!proto[TREE_ORIGINAL]) {
    const original = proto.handleInput;
    proto[TREE_ORIGINAL] = original;
    proto.handleInput = function (this: TreeSelector, data: string) {
      const current = (globalThis as Record<symbol, unknown>)[TREE_HOOK] as TreeKeyHook | undefined;
      if (current?.(this, data)) return;
      original.call(this, data);
    };
  }
  (globalThis as Record<symbol, unknown>)[TREE_HOOK] = hook;
  return true;
}

export function isTrimKey(selector: object, data: string): boolean {
  return matchesKey(data, 'alt+t') && !('labelInput' in selector && selector.labelInput);
}

function trimKey(pi: ExtensionAPI): TreeKeyHook {
  return (selector, data) => {
    if (!isTrimKey(selector, data)) return false;
    const list = selector.getTreeList();
    const id = list.getSelectedNode()?.entry.id;
    if (!id) return true;
    list.onCancel?.();
    // Only a command can move the current position, so the cut runs as one.
    void Promise.resolve(pi.sendUserMessage(`/trim ${id}`, { expandPromptTemplates: true })).catch(() => {});
    return true;
  };
}

function preview(entry: TrimEntry & Record<string, unknown>): string {
  const message = entry.message as { role?: string; content?: unknown } | undefined;
  const content = message?.content ?? entry.content ?? entry.summary;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(block => (block as { text?: unknown }).text).filter(item => typeof item === 'string').join(' ') : '';
  const who = message?.role ?? entry.type;
  const line = text.replace(/\s+/g, ' ').trim();
  return `${who}${line ? `: ${line.length > 60 ? `${line.slice(0, 59)}…` : line}` : ''}`;
}

async function confirmTrim(ctx: ExtensionCommandContext, entries: TrimEntry[], id: string): Promise<TrimMode | undefined> {
  const entry = entries.find(candidate => candidate.id === id)! as TrimEntry & Record<string, unknown>;
  const leaf = ctx.sessionManager.getLeafId();
  const choices = new Map<string, TrimMode>();
  const option = (mode: TrimMode, label: string) => {
    const plan = planTrim(entries, id, mode, leaf);
    if (!plan.removed.size) return;
    const here = plan.leafRemoved ? ', including where you are' : '';
    choices.set(`${label} (${plural(plan.messages, 'message')}${here})`, mode);
  };
  option('after', 'Cut after this point');
  if (entry.parentId) option('including', 'Cut this point and after');
  if (!choices.size) {
    ctx.ui.notify(entry.parentId ? 'Nothing after this point.' : 'Nothing to cut. Use /delete instead.', 'info');
    return undefined;
  }
  const back = 'Cancel';
  const picked = await ctx.ui.select(`Trim at ${preview(entry)}? A backup is kept.`, [...choices.keys(), back]);
  return picked && picked !== back ? choices.get(picked) : undefined;
}

async function backup(file: string | undefined): Promise<string | undefined> {
  if (!file) return undefined;
  try { await access(file); } catch { return undefined; }
  const dir = join(tmpdir(), 'pi-qol-trim');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${basename(file)}`);
  await copyFile(file, path);
  return path;
}

export async function trimSession(ctx: ExtensionCommandContext, id: string, mode: TrimMode): Promise<string> {
  const manager = managerInternals(ctx.sessionManager);
  if (!manager) throw new Error('This Pi version does not support /trim.');
  let entries = manager.fileEntries;
  let plan = planTrim(entries, id, mode, ctx.sessionManager.getLeafId());
  let restored = false;
  if (plan.leafRemoved) {
    const keep = mode === 'after' ? id : entries.find(entry => entry.id === id)!.parentId ?? null;
    if (!keep) throw new Error('Nothing would be left.');
    const keptEntry = entries.find(entry => entry.id === keep);
    // Move off the cut first so Pi rebuilds the chat and the model context.
    const result = await ctx.navigateTree(keep, { summarize: false });
    if (result.cancelled) throw new Error('Pi cancelled the move.');
    entries = manager.fileEntries;
    let target = id, targetMode = mode;
    if (returnsToEditor(keptEntry)) {
      // Pi put this message in the editor and stopped at its parent. Cut it too unless another branch continues from it.
      restored = true;
      const cut = planTrim(entries, id, mode, null).removed;
      if (!entries.some(entry => entry.parentId === keep && !cut.has(entry.id!))) { target = keep; targetMode = 'including'; }
    }
    plan = planTrim(entries, target, targetMode, ctx.sessionManager.getLeafId());
    if (plan.leafRemoved) throw new Error('You are still inside the part to cut.');
  }
  const leaf = ctx.sessionManager.getLeafId();
  const saved = await backup(ctx.sessionManager.getSessionFile());
  manager.fileEntries = applyTrim(entries, plan);
  manager._buildIndex();
  if (leaf) manager.branch(leaf); else manager.resetLeaf();
  manager._rewriteFile();
  return [`Trimmed ${plural(plan.messages, 'message')}.`,
    restored ? 'Your message is back in the editor.' : '', saved ? `Backup: ${saved}` : ''].filter(Boolean).join(' ');
}

const ACTIVE_TRIM_OWNER = Symbol.for('pi-qol.trim.activeOwner');

export default function trim(pi: ExtensionAPI): void {
  const owner = Symbol('trim');
  let installed = false;
  pi.on('session_start', (_event, ctx) => {
    if (ctx && (!ctx.hasUI || ctx.mode !== 'tui')) return;
    installed = true;
    (globalThis as Record<symbol, unknown>)[ACTIVE_TRIM_OWNER] = owner;
    setTreeKeyHook(trimKey(pi));
  });
  pi.on('session_shutdown', () => {
    if (!installed) return;
    installed = false;
    const globals = globalThis as Record<symbol, unknown>;
    if (globals[ACTIVE_TRIM_OWNER] === owner) {
      delete globals[ACTIVE_TRIM_OWNER];
      setTreeKeyHook(undefined);
    }
  });
  pi.registerCommand('trim', {
    description: 'Cut at a tree point (Alt+T in /tree)',
    handler: async (args, ctx) => {
      const id = args.trim();
      if (!id) { ctx.ui.notify('Open /tree, select a point, and press Alt+T.', 'info'); return; }
      if (!ctx.hasUI) { ctx.ui.notify('Trim needs the terminal UI.', 'error'); return; }
      const manager = managerInternals(ctx.sessionManager);
      if (!manager) { ctx.ui.notify('This Pi version does not support trimming.', 'error'); return; }
      await ctx.waitForIdle();
      if (!manager.fileEntries.some(entry => entry.id === id)) { ctx.ui.notify(`No entry ${id} in this session.`, 'error'); return; }
      const mode = await confirmTrim(ctx, manager.fileEntries, id);
      if (!mode) return;
      try {
        await ctx.waitForIdle();
        ctx.ui.notify(await trimSession(ctx, id, mode), 'info');
      } catch (error) {
        ctx.ui.notify(`Could not trim: ${errorMessage(error)}`, 'error');
      }
    },
  });
}
