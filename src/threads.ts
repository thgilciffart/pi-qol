import { access, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { canTakeOverScreen, readTranscript, ThreadTranscript, TranscriptHost } from './thread-transcript.ts';
import { ThreadPicker, type ThreadPickerMode } from './thread-picker.ts';
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext, type SessionInfo, type Theme } from '@earendil-works/pi-coding-agent';
import { getCapabilities, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from './shared.ts';
import { sessionSearchText } from './threads/search.ts';
import { sideChatDir } from './sidebar/side-chat.ts';

export function matchingSessions(sessions: SessionInfo[], current: string | undefined, query: string): SessionInfo[] {
  const search = query.toLocaleLowerCase();
  return sessions.filter(session => (!current || resolve(session.path) !== resolve(current)) &&
    sessionSearchText(session).includes(search));
}

export async function deleteFiles(paths: string[]): Promise<{ deleted: string[]; failures: string[] }> {
  const deleted: string[] = [];
  const failures: string[] = [];
  for (const path of new Set(paths)) {
    try {
      await unlink(path);
      deleted.push(path);
    } catch (error) {
      failures.push(`${path}: ${errorMessage(error)}`);
      continue;
    }
    const dir = sideChatDir(path);
    try {
      await rm(dir, { recursive: true, force: true });
    } catch (error) {
      failures.push(`${dir}: ${errorMessage(error)}`);
    }
    // Drop `sidechats/` once its last thread folder is gone.
    await rmdir(dirname(dir)).catch(() => {});
  }
  return { deleted, failures };
}

/** Counts saved side chats of a thread, archived ones included. */
async function countSideChats(path: string): Promise<number> {
  const dir = sideChatDir(path);
  const count = async (folder: string) => (await readdir(folder).catch(() => [])).filter(name => name.endsWith('.jsonl')).length;
  return await count(dir) + await count(join(dir, 'archived'));
}

async function savedSessionFile(ctx: ExtensionCommandContext): Promise<string | undefined> {
  const path = ctx.sessionManager.getSessionFile();
  if (!path) return undefined;
  try {
    await access(path);
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function report(ctx: ExtensionCommandContext, result: Awaited<ReturnType<typeof deleteFiles>>): void {
  const count = result.deleted.length;
  ctx.ui.notify(`Deleted ${count} thread${count === 1 ? '' : 's'}.`, 'info');
  if (result.failures.length) ctx.ui.notify(`Could not delete:\n${result.failures.join('\n')}`, 'error');
}

export default function threads(pi: ExtensionAPI): void {
  pi.registerCommand('delete', {
    description: 'Delete this thread and start a new one',
    handler: async (args, ctx) => {
      if (!ctx.hasUI) { ctx.ui.notify('/delete needs the interactive UI.', 'error'); return; }
      if (args.trim()) { ctx.ui.notify('Usage: /delete', 'error'); return; }
      await ctx.waitForIdle();
      const path = await savedSessionFile(ctx);
      const sideChats = path ? await countSideChats(path) : 0;
      const extra = sideChats ? ` (and ${sideChats} side chat${sideChats === 1 ? '' : 's'})` : '';
      if (!await ctx.ui.confirm('Delete this thread and start a new one?', path
        ? `This deletes ${path}${extra} and cannot be undone.`
        : 'This chat is not saved.')) return;
      const result = await ctx.newSession({
        withSession: async (next) => {
          if (path) report(next, await deleteFiles([path]));
          else next.ui.notify('Chat discarded.', 'info');
        },
      });
      if (result.cancelled) ctx.ui.notify('Delete cancelled.', 'info');
    },
  });
  pi.registerCommand('delete-threads', {
    description: 'Delete saved threads',
    handler: async (args, ctx) => {
      if (!pickerAvailable(ctx, '/delete-threads needs the interactive UI.')) return;
      await ctx.waitForIdle();
      try {
        await showThreadPicker<void>(ctx, args.trim(), () => ({
          deleteThreads: async (sessions) => {
            const result = await deleteFiles(sessions.map(session => session.path));
            report(ctx, result);
            return result.deleted;
          },
        }));
      } catch (error) {
        ctx.ui.notify(`Could not delete threads: ${errorMessage(error)}`, 'error');
      }
    },
  });
  pi.registerCommand('open', {
    description: 'Open a saved thread',
    handler: async (args, ctx) => {
      if (!pickerAvailable(ctx, '/open needs the interactive UI. Use /resume instead.')) return;
      await ctx.waitForIdle();
      let current: string | undefined;
      let target: SessionInfo | undefined;
      try {
        current = ctx.sessionManager.getSessionFile();
        // Close the picker before switching. Pi replaces the screen during a switch.
        target = await showThreadPicker<SessionInfo>(ctx, args.trim(), finish => ({ openThread: session => finish(session) }));
      } catch (error) {
        ctx.ui.notify(`Could not show threads: ${errorMessage(error)}`, 'error');
        return;
      }
      if (!target) return;
      // A successful switch makes this context stale, so keep plain data only.
      const { path } = target;
      if (current && resolve(path) === resolve(current)) {
        ctx.ui.notify('That thread is already open.', 'info');
        return;
      }
      try {
        await access(path);
      } catch (error) {
        ctx.ui.notify(`Could not open thread ${path}: ${errorMessage(error)}`, 'error');
        return;
      }
      try {
        await ctx.waitForIdle();
        const result = await ctx.switchSession(path);
        if (result.cancelled) ctx.ui.notify('Open cancelled.', 'info');
      } catch (error) {
        ctx.ui.notify(`Could not open thread: ${errorMessage(error)}`, 'error');
      }
    },
  });
}

function pickerAvailable(ctx: ExtensionCommandContext, noUI: string): boolean {
  if (!ctx.hasUI) {
    ctx.ui.notify(noUI, 'error');
    return false;
  }
  if (ctx.mode !== 'tui') {
    ctx.ui.notify('The thread picker needs the terminal UI.', 'error');
    return false;
  }
  return true;
}

type PickerMode<T> = (finish: (value: T) => void) => ThreadPickerMode;

async function showThreadPicker<T>(ctx: ExtensionCommandContext, query: string, mode: PickerMode<T>): Promise<T | undefined> {
  const current = ctx.sessionManager.getSessionFile();
  const project = matchingSessions(await SessionManager.list(ctx.cwd, ctx.sessionManager.getSessionDir() || undefined), current, '');
  return ctx.ui.custom<T | undefined>((tui, theme, _keybindings, done) => {
    let host: TranscriptHost | undefined;
    const picker = new ThreadPicker({
      ...mode(value => done(value)),
      project,
      loadAll: async () => {
        const sessions = await SessionManager.listAll();
        // Include the current project's custom session directory.
        const combined = new Map([...sessions, ...project].map(session => [resolve(session.path), session]));
        return matchingSessions([...combined.values()], current, '').sort((a, b) => b.modified.getTime() - a.modified.getTime());
      },
      viewTranscript: async (session) => {
        const transcript = await readTranscript(session.path);
        const viewer = (viewerTui: TUI, viewerTheme: Theme, close: () => void, rows: () => number) => {
          const view = new ThreadTranscript({ title: session.name || session.firstMessage || session.id, transcript,
            theme: viewerTheme, tui: viewerTui, cwd: session.cwd || ctx.cwd, done: close, rows });
          view.takeOverScreen(viewerTui);
          return view;
        };
        // The regular renderer leaves parent image rows visible under an overlay, so image terminals use the picker's slot.
        if (canTakeOverScreen(tui) || !getCapabilities().images) {
          await ctx.ui.custom<void>((viewerTui, viewerTheme, _keys, close) =>
            viewer(viewerTui, viewerTheme, () => close(), () => viewerTui.terminal.rows),
          { overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left', margin: 0 } });
        } else {
          await host?.open(close => viewer(tui, theme, close, () => Math.max(1, tui.terminal.rows - 6)));
        }
      },
      query,
      theme,
      rows: () => tui.terminal.rows,
      requestRender: () => tui.requestRender(),
      done: () => done(undefined),
    });
    host = new TranscriptHost(picker, () => tui.requestRender());
    return host;
  });
}
