import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { errorMessage } from './shared.ts';
import { ThreadTranscript, transcriptFromEntries } from './thread-transcript.ts';

export const FIND_SHORTCUT = 'ctrl+f';

export async function showNavigator(ctx: ExtensionContext, query?: string): Promise<void> {
  if (!ctx.hasUI || ctx.mode !== 'tui') {
    ctx.ui.notify('Search needs the terminal UI.', 'error');
    return;
  }
  const transcript = transcriptFromEntries(ctx.sessionManager.getBranch(), { visibleOnly: true });
  const users = transcript.items.filter(item => item.kind === 'user').length;
  const title = ctx.sessionManager.getSessionName() || 'Current branch';
  try {
    await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
      const view = new ThreadTranscript({
        title, transcript, theme, tui, cwd: ctx.cwd, done: () => done(), rows: () => tui.terminal.rows,
        heading: 'Session', startAtEnd: true, search: query,
        description: `${users} user message${users === 1 ? '' : 's'} · read-only`,
      });
      view.takeOverScreen(tui);
      return view;
    }, { overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left', margin: 0 } });
  } catch (error) {
    ctx.ui.notify(`Could not open search: ${errorMessage(error)}`, 'error');
  }
}

export default function navigator(pi: ExtensionAPI): void {
  pi.registerShortcut(FIND_SHORTCUT, {
    description: 'Search this session',
    handler: async (ctx) => { await showNavigator(ctx, ''); },
  });
  pi.registerCommand('find', {
    description: 'Search this session',
    handler: async (args, ctx) => { await showNavigator(ctx, args.trim() || undefined); },
  });
}
