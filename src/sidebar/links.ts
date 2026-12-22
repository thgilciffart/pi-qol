import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LINK_GUIDELINE = 'Link file references as [path](path) or [path:42](path:42).';

export interface FileTarget { path: string; line?: number }

/** Read a link target as a local file path. Web links and other schemes return undefined. */
export function parseFileLink(href: string, cwd: string): FileTarget | undefined {
  let value = href.trim();
  let hash = '';
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      hash = url.hash;
      url.hash = '';
      value = fileURLToPath(url);
    } catch { return undefined; }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(mailto|tel|data|javascript|about|vscode):/i.test(value)) {
    return undefined;
  } else {
    const at = value.indexOf('#');
    if (at >= 0) { hash = value.slice(at); value = value.slice(0, at); }
  }
  let line: number | undefined;
  const anchor = /^#L(\d+)/i.exec(hash);
  if (anchor) line = Number(anchor[1]);
  const suffix = /:(\d+)(?::\d+)?$/.exec(value);
  if (suffix) { line ??= Number(suffix[1]); value = value.slice(0, suffix.index); }
  if (!value) return undefined;
  if (value === '~' || value.startsWith('~/')) value = join(homedir(), value.slice(2));
  return { path: resolve(cwd, value), ...(line ? { line } : {}) };
}

export function fileLinkTargets({ href, cwd, from }: { href: string; cwd: string; from?: string }): FileTarget[] {
  const project = parseFileLink(href, cwd);
  if (!project) return [];
  const local = from && parseFileLink(href, dirname(from));
  return local && local.path !== project.path ? [local, project] : [project];
}

const MARKDOWN_LINK = /\]\(([^)\s]+)\)/g;
const PATH_ARGS = ['path', 'file_path', 'filePath'];

/**
 * Files the conversation points at, newest first: markdown links in replies and
 * paths given to tools. Paths are resolved but not checked for existence.
 */
export function mentionedFiles(entries: readonly unknown[], cwd: string): string[] {
  const found: string[] = [];
  const add = (href: string) => {
    const target = parseFileLink(href, cwd);
    if (target) found.push(target.path);
  };
  for (const entry of entries) {
    const message = (entry as { type?: string; message?: { role?: string; content?: unknown } }).message;
    if ((entry as { type?: string }).type !== 'message' || message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content as Record<string, unknown>[]) {
      if (block.type === 'text' && typeof block.text === 'string') {
        for (const match of block.text.matchAll(MARKDOWN_LINK)) add(match[1]!);
      } else if (block.type === 'toolCall' && block.arguments && typeof block.arguments === 'object') {
        const args = block.arguments as Record<string, unknown>;
        for (const key of PATH_ARGS) if (typeof args[key] === 'string') add(args[key] as string);
      }
    }
  }
  return [...new Set(found.reverse())];
}
