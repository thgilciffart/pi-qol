import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ExtensionCommandContext, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function reloadAfterSave(ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.isIdle() || ctx.hasPendingMessages()) {
    ctx.ui.notify('Saved. Run /reload when Pi is idle.', 'info');
    return;
  }
  try {
    await ctx.reload();
  } catch (error) {
    ctx.ui.notify(`Saved, but reload failed: ${errorMessage(error)} Run /reload.`, 'error');
  }
}

export async function backupInvalidSettings(path: string): Promise<string | undefined> {
  const target = `${path}.invalid-${Date.now()}`;
  try {
    await copyFile(path, target);
    return target;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function completions(choices: readonly string[], prefix: string) {
  const matches = choices.filter(value => value.startsWith(prefix));
  return matches.length ? matches.map(value => ({ value, label: value })) : null;
}

export function findModelRef(registry: Pick<ExtensionContext['modelRegistry'], 'find'>, reference: string) {
  const separator = reference.indexOf('/');
  if (separator <= 0) return undefined;
  return registry.find(reference.slice(0, separator), reference.slice(separator + 1));
}

export function hasConversation(entries: readonly SessionEntry[]): boolean {
  return entries.some(entry => entry.type === 'message' &&
    (entry.message.role === 'user' || entry.message.role === 'assistant'));
}

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h` + (minutes % 60 ? ` ${minutes % 60}m` : '');
  if (minutes > 0) return `${minutes}m` + (seconds % 60 ? ` ${seconds % 60}s` : '');
  return `${seconds}s`;
}
