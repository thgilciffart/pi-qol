import * as PiAgent from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Container, type Component, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from './shared.ts';
import { layoutRoot, ThreadTranscript, transcriptFromEntries, type TranscriptSpot } from './thread-transcript.ts';

const agent: Partial<typeof PiAgent> = PiAgent;

export const FIND_SHORTCUT = 'ctrl+f';

type ChatScroll = Component & {
  primary: boolean;
  scrollTo(row: number, options?: { disableFollow?: boolean }): void;
  getContentWidth(width: number): number;
  child?: Component;
};

const childrenOf = (node: Component): Component[] => {
  const children = (node as Partial<Container>).children;
  return Array.isArray(children) ? children : [];
};

// Pi keeps its fullscreen chat ScrollView in a private field, so find it in the layout.
function findChatScroll(node: Component): ChatScroll | undefined {
  const scroll = node as Partial<ChatScroll>;
  if (scroll.primary === true && typeof scroll.scrollTo === 'function' && typeof scroll.getContentWidth === 'function') return scroll as ChatScroll;
  for (const child of childrenOf(node)) {
    const found = findChatScroll(child);
    if (found) return found;
  }
  return undefined;
}

function collect(node: Component, match: (component: Component) => boolean, into: Component[] = []): Component[] {
  if (match(node)) into.push(node);
  else for (const child of childrenOf(node)) collect(child, match, into);
  return into;
}

/** First row of `target` inside `node`. Only plain Containers are entered, since they draw children one after another. */
export function rowOf(node: Component, target: Component, width: number): number | undefined {
  if (node === target) return 0;
  if (node.render !== Container.prototype.render) return undefined;
  let row = 0;
  for (const child of childrenOf(node)) {
    const inside = rowOf(child, target, width);
    if (inside !== undefined) return row + inside;
    row += child.render(width).length;
  }
  return undefined;
}

/** Scroll Pi's fullscreen chat to a viewer position. Returns false when the chat cannot show it. */
export function scrollChat(tui: TUI, spot: TranscriptSpot | undefined): boolean {
  const root = layoutRoot(tui);
  const scroll = root && findChatScroll(root);
  const document = scroll?.child;
  const User = agent.UserMessageComponent;
  if (!scroll || !document || !User) return false;
  if (!spot) {
    scroll.scrollTo(0, { disableFollow: true });
    tui.requestRender();
    return true;
  }
  const users = collect(document, component => component instanceof User);
  const target = users[users.length - 1 - spot.userFromEnd];
  const row = target && rowOf(document, target, scroll.getContentWidth(tui.terminal.columns));
  if (row === undefined) return false;
  scroll.scrollTo(row + spot.rowsBelow, { disableFollow: true });
  tui.requestRender();
  return true;
}

export async function showNavigator(ctx: ExtensionContext, query?: string): Promise<void> {
  if (!ctx.hasUI || ctx.mode !== 'tui') {
    ctx.ui.notify('Search needs the terminal UI.', 'error');
    return;
  }
  const transcript = transcriptFromEntries(ctx.sessionManager.getBranch(), { visibleOnly: true });
  const users = transcript.items.filter(item => item.kind === 'user').length;
  const title = ctx.sessionManager.getSessionName() || 'Current branch';
  let stay: { tui: TUI; spot: TranscriptSpot | undefined } | undefined;
  try {
    await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
      const view = new ThreadTranscript({
        title, transcript, theme, tui, cwd: ctx.cwd, done: () => done(), rows: () => tui.terminal.rows,
        heading: 'Session', startAtEnd: true, search: query, toggleThinkingOnCtrlT: true,
        description: `${users} user message${users === 1 ? '' : 's'} · read-only`,
        // Only the fullscreen chat can be scrolled from here.
        onStay: layoutRoot(tui) ? spot => { stay = { tui, spot }; } : undefined,
      });
      view.takeOverScreen(tui);
      return view;
    }, { overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left', margin: 0 } });
  } catch (error) {
    ctx.ui.notify(`Could not open search: ${errorMessage(error)}`, 'error');
    return;
  }
  if (stay && !scrollChat(stay.tui, stay.spot)) ctx.ui.notify('That part of the chat is not shown, for example after compaction.', 'info');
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
