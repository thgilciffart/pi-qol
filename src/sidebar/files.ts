import { readFile, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import * as PiAgent from '@earendil-works/pi-coding-agent';
import { cleanText } from '../thread-transcript.ts';
import type { FileTarget } from './links.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HIGHLIGHT_BYTES = 512 * 1024;
const RENDERABLE = /\.(md|markdown|mdx|mkd|mdown)$/i;

export interface FileContent {
  path: string;
  /** Relative to the working directory when inside it. */
  label: string;
  /** Plain text, without terminal codes. Undefined with a note when the file cannot be shown. */
  text?: string;
  /** Highlighted display lines. */
  lines?: string[];
  /** The file has a rendered view (Markdown). */
  renderable: boolean;
  note?: string;
  line?: number;
}

export function labelFor(path: string, cwd: string): string {
  const inside = relative(cwd, path);
  return inside && !inside.startsWith('..') ? inside : path;
}

/** Undefined when the path is not a readable file. */
export async function loadFile(target: FileTarget, cwd: string): Promise<FileContent | undefined> {
  let info;
  try { info = await stat(target.path); } catch { return undefined; }
  if (!info.isFile()) return undefined;
  const base = { path: target.path, label: labelFor(target.path, cwd), renderable: false, ...(target.line ? { line: target.line } : {}) };
  if (info.size > MAX_BYTES) return { ...base, note: `Too large to preview (${(info.size / 1024 / 1024).toFixed(1)} MB).` };
  const buffer = await readFile(target.path);
  if (buffer.subarray(0, 8000).includes(0)) return { ...base, note: 'Binary file.' };
  const text = cleanText(buffer.toString('utf8')).replace(/\n$/, '');
  const language = agent.getLanguageFromPath?.(target.path);
  let lines: string[] | undefined;
  if (language && info.size <= MAX_HIGHLIGHT_BYTES && agent.highlightCode) {
    try { lines = agent.highlightCode(text, language); } catch { lines = undefined; }
  }
  return { ...base, text, lines: lines ?? text.split('\n'), renderable: RENDERABLE.test(target.path) };
}
