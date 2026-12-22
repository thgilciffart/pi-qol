import { basename } from 'node:path';
import { formatElapsed } from '../shared.ts';
import { sanitizeInline } from '../status-line/sanitize.ts';
import type { Task } from './model.ts';

export type RunPhase = 'idle' | 'working' | 'thinking' | 'tool' | 'responding';

const MAX_SUMMARY_CHARS = 240;
const MAX_ARG_CHARS = 200;
const THINKING_TAIL_LIMIT = 800;

function clip(text: string, maxChars: number): string {
  const clean = sanitizeInline(text, false).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = [...clean];
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function readRawStringArg(args: unknown, keys: readonly string[]): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  for (const key of keys) {
    if (!(key in args)) continue;
    const value = Reflect.get(args, key);
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function readStringArg(args: unknown, keys: readonly string[]): string | undefined {
  const raw = readRawStringArg(args, keys);
  if (!raw) return undefined;
  const clean = sanitizeInline(raw, false).trim();
  return clean || undefined;
}

function shortPath(raw: string): string {
  const stripped = raw.replace(/^@/, '').trim();
  if (!stripped) return '';
  const parts = stripped.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return clip(stripped, MAX_ARG_CHARS);
  return clip(`${parts.at(-2)}/${basename(stripped)}`, MAX_ARG_CHARS);
}

/** Zero-cost present-continuous summary of an executing tool call. */
export function describeToolActivity(toolName: string, args: unknown): string {
  const name = sanitizeInline(toolName, false).trim();
  if (!name) return 'Running tool';
  switch (name) {
    case 'read': {
      const path = readStringArg(args, ['path', 'file_path']);
      return path ? `Reading ${shortPath(path)}` : 'Reading file';
    }
    case 'edit': {
      const path = readStringArg(args, ['path', 'file_path']);
      return path ? `Editing ${shortPath(path)}` : 'Editing file';
    }
    case 'write': {
      const path = readStringArg(args, ['path', 'file_path']);
      return path ? `Writing ${shortPath(path)}` : 'Writing file';
    }
    case 'bash':
    case 'powershell': {
      const rawCommand = readRawStringArg(args, ['command']);
      if (!rawCommand) return 'Running command';
      const firstLine = rawCommand.split(/[\r\n]/).map(line => line.trim()).find(Boolean) ?? rawCommand;
      const clipped = clip(firstLine, MAX_ARG_CHARS);
      return clipped ? `Running ${clipped}` : 'Running command';
    }
    case 'grep': {
      const pattern = readStringArg(args, ['pattern', 'query']);
      return pattern ? `Searching for "${clip(pattern, MAX_ARG_CHARS)}"` : 'Searching codebase';
    }
    case 'find':
    case 'ls': {
      const target = readStringArg(args, ['path', 'pattern']);
      return target ? `Exploring ${shortPath(target)}` : 'Exploring files';
    }
    default:
      return `Running ${clip(name, MAX_ARG_CHARS)}`;
  }
}

export function isTaskBookkeepingTool(toolName: string): boolean {
  return (
    toolName === 'task_create' ||
    toolName === 'task_update' ||
    toolName === 'task_get' ||
    toolName === 'task_list'
  );
}

/**
 * Extracts the latest short heading (`**Heading**` or `### Heading`) from a
 * model's streaming thinking buffer. Zero extra tokens or model calls.
 */
export function extractThinkingSummary(buffer: string): string | undefined {
  if (!buffer.includes('*') && !buffer.includes('#')) return undefined;
  let latest: string | undefined;
  const headingPattern = /(?:^|\n)\s*(?:\*\*([^\n*]{3,160})\*\*|#{1,6}\s+([^\n]{3,160}))(?=\s*(?:\n|$))/g;
  for (const match of buffer.matchAll(headingPattern)) {
    const raw = match[1] ?? match[2] ?? '';
    const cleaned = clip(raw.replace(/[:.\s]+$/, ''), MAX_SUMMARY_CHARS);
    if (cleaned.length >= 3) latest = cleaned;
  }
  return latest;
}

export function appendThinkingTail(current: string, delta: string): string {
  const next = current + delta;
  if (next.length <= THINKING_TAIL_LIMIT) return next;
  return next.slice(next.length - THINKING_TAIL_LIMIT);
}

export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe < 1000) return String(safe);
  if (safe < 10_000) return `${(safe / 1000).toFixed(1)}k`;
  if (safe < 1_000_000) return `${Math.round(safe / 1000)}k`;
  if (safe < 10_000_000) return `${(safe / 1_000_000).toFixed(1)}M`;
  return `${Math.round(safe / 1_000_000)}M`;
}

export function formatHeaderMeta({
  elapsedMs,
  outputTokens,
  hint,
}: {
  elapsedMs: number;
  outputTokens: number;
  hint?: string;
}): string {
  const parts: string[] = [formatElapsed(Math.max(0, elapsedMs))];
  if (outputTokens > 0) parts.push(`↓ ${formatCompactTokens(outputTokens)} tokens`);
  if (hint) parts.push(hint);
  return `(${parts.join(' · ')})`;
}

export function ensureEllipsis(text: string): string {
  const clean = clip(text, MAX_SUMMARY_CHARS);
  if (!clean) return 'Working…';
  if (clean.endsWith('…') || clean.endsWith('...')) return clean;
  return `${clean}…`;
}

export function resolveHeaderSummary({
  activeTask,
  activeTool,
  thinkingSummary,
  phase,
}: {
  activeTask: Task | undefined;
  activeTool: string | undefined;
  thinkingSummary: string | undefined;
  phase: RunPhase;
}): string {
  if (activeTool) return ensureEllipsis(activeTool);
  if (thinkingSummary) return ensureEllipsis(thinkingSummary);
  if (activeTask) return ensureEllipsis(activeTask.activeForm?.trim() || activeTask.subject);
  switch (phase) {
    case 'thinking':
      return 'Thinking…';
    case 'responding':
      return 'Responding…';
    case 'tool':
    case 'working':
    case 'idle':
      return 'Working…';
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}
