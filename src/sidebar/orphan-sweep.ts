import type { Dirent } from 'node:fs';
import { access, readdir, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Removes `sidechats/<stem>/` folders whose `<stem>.jsonl` is gone (Pi's `/resume` delete and plain `rm`
 * drop only the session file). Shallow by design: one `readdir` when there is no `sidechats/`, never reads
 * a session file, and only recurses into a folder it has confirmed is orphaned.
 */
export async function sweepOrphanSideChats(sessionDir: string, activeStem?: string): Promise<void> {
  const root = join(sessionDir, 'sidechats');
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  if (!entries.length) return;

  let live: Set<string>;
  try {
    live = new Set((await readdir(sessionDir)).filter(name => name.endsWith('.jsonl')).map(name => basename(name, '.jsonl')));
  } catch {
    return;
  }

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || live.has(entry.name) || entry.name === activeStem) continue;
    if (await exists(join(sessionDir, `${entry.name}.jsonl`))) continue;
    try {
      await rm(join(root, entry.name), { recursive: true, force: true });
      removed++;
    } catch {}
  }
  if (removed === entries.length) await rmdir(root).catch(() => {});
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * Sweeps every project folder under Pi's `sessions/` root, plus `activeSessionFile`'s folder if it
 * lives outside `sessionsRoot` (e.g. `--session-dir`). Stops early if `signal?.cancelled` is set.
 */
export async function sweepAllOrphanSideChats(
  sessionsRoot: string | undefined,
  activeSessionFile?: string,
  signal?: { cancelled: boolean },
  sweep = sweepOrphanSideChats,
): Promise<void> {
  const activeDir = activeSessionFile ? resolve(dirname(activeSessionFile)) : undefined;
  const activeStem = activeSessionFile ? basename(activeSessionFile, '.jsonl') : undefined;
  const seen = new Set<string>();
  const runDir = async (dir: string) => {
    const key = resolve(dir);
    if (seen.has(key) || signal?.cancelled) return;
    seen.add(key);
    await sweep(key, key === activeDir ? activeStem : undefined);
  };
  if (sessionsRoot) {
    let entries: Dirent[];
    try {
      entries = await readdir(sessionsRoot, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (signal?.cancelled) return;
      if (!entry.isDirectory()) continue;
      await runDir(join(sessionsRoot, entry.name));
    }
  }
  if (activeDir) await runDir(activeDir);
}

export interface OrphanSweeperOptions {
  sessionsRoot?: string;
  sweep?: (sessionDir: string, activeStem?: string) => Promise<void>;
}

/** Runs the sweep off the startup path: once across all project folders in `sessionsRoot`, plus once per custom session folder. */
export function createOrphanSweeper(options: OrphanSweeperOptions = {}) {
  const sweep = options.sweep ?? sweepOrphanSideChats;
  const sessionsRoot = options.sessionsRoot ? resolve(options.sessionsRoot) : undefined;
  const sweptDirs = new Set<string>();
  let sweptRoot = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signal: { cancelled: boolean } | undefined;
  let running: Promise<void> | undefined;

  return {
    schedule(sessionFile: string | undefined): void {
      if (!sessionFile) return;
      const dir = resolve(dirname(sessionFile));
      const rootToSweep = sessionsRoot && !sweptRoot ? sessionsRoot : undefined;
      const dirToSweep = sweptDirs.has(dir) ? undefined : dir;
      if (!rootToSweep && !dirToSweep) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        const doRoot = rootToSweep && !sweptRoot ? rootToSweep : undefined;
        const doDir = !sweptDirs.has(dir) ? dir : undefined;
        if (!doRoot && !doDir) return;
        const runSignal = { cancelled: false };
        signal = runSignal;
        const activeStem = basename(sessionFile, '.jsonl');
        running = (async () => {
          if (doRoot) {
            await sweepAllOrphanSideChats(doRoot, sessionFile, runSignal, async (folder, stem) => {
              if (sweptDirs.has(folder)) return;
              sweptDirs.add(folder);
              await sweep(folder, stem);
            });
            if (!runSignal.cancelled) sweptRoot = true;
          } else if (doDir && !runSignal.cancelled) {
            sweptDirs.add(doDir);
            await sweep(doDir, activeStem);
          }
        })().catch(() => {});
      }, 0);
      timer.unref?.();
    },
    cancel(): void {
      clearTimeout(timer);
      timer = undefined;
      if (signal) signal.cancelled = true;
    },
    /** Settles once the sweep in flight, if any, is done. */
    idle: () => running ?? Promise.resolve(),
  };
}
