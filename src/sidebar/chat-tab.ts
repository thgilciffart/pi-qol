import type { AgentSession, Theme } from '@earendil-works/pi-coding-agent';
import { Input, matchesKey, truncateToWidth, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { ItemRenderer, transcriptFromEntries, type TranscriptItem } from '../thread-transcript.ts';
import { ScrollBody } from './scroll-body.ts';
import { discardIfEmpty, sideEntries } from './side-chat.ts';
import type { SidebarTab } from './tab.ts';

const TITLE_LENGTH = 24;

/** A side chat: its own messages, streamed as they arrive, and an input line. */
export class ChatTab implements SidebarTab {
  readonly body = new ScrollBody({ follow: true });
  private input = new Input();
  private items: ItemRenderer;
  private shown: string[] = [];
  private streaming?: unknown;
  private error?: string;
  private builtFor = -1;
  private dirty = true;
  private unsubscribe: () => void;

  constructor(readonly session: AgentSession, private options: { theme: Theme; tui: TUI; cwd: string; requestRender: () => void }) {
    this.items = new ItemRenderer(options);
    this.unsubscribe = session.subscribe(event => {
      const type = (event as { type: string }).type;
      if (type === 'message_update') this.streaming = (event as { message?: unknown }).message;
      else if (type === 'message_end' || type === 'agent_end') this.streaming = undefined;
      this.dirty = true;
      options.requestRender();
    });
  }

  get key(): string { return `chat:${this.session.sessionManager.getSessionFile() ?? this.session.sessionManager.getSessionId()}`; }
  title(): string { return this.session.sessionManager.getSessionName() ?? 'Side chat'; }

  setFocused(focused: boolean): void { this.input.focused = focused; }

  async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    this.error = undefined;
    if (!this.session.sessionManager.getSessionName()) {
      const words = message.replace(/\s+/g, ' ');
      this.session.sessionManager.appendSessionInfo(words.length > TITLE_LENGTH ? `${words.slice(0, TITLE_LENGTH - 1)}…` : words);
    }
    this.body.following = true;
    try {
      if (this.session.isStreaming) await this.session.followUp(message);
      else await this.session.prompt(message);
    } catch (error) {
      this.error = errorMessage(error);
    }
    this.dirty = true;
    this.options.requestRender();
  }

  private build(width: number): void {
    if (!this.dirty && this.builtFor === width) return;
    const { items } = transcriptFromEntries(sideEntries(this.session.sessionManager), { visibleOnly: true });
    if (this.streaming) items.push({ kind: 'assistant', message: this.streaming } as TranscriptItem);
    const rows: string[] = [];
    items.forEach((item, index) => {
      // Rebuild a message only when it changed, such as a tool call that got its result.
      const shape = JSON.stringify(item);
      if (this.shown[index] !== shape || this.builtFor !== width) this.items.forget(index);
      this.shown[index] = shape;
      if (index && item.kind === 'user') rows.push('');
      rows.push(...this.items.rows(item, index, width, false));
    });
    this.shown.length = items.length;
    if (!items.length) rows.push(this.options.theme.fg('muted', 'This side chat starts from your conversation. Ask anything.'));
    if (this.error) rows.push('', this.options.theme.fg('error', this.error));
    this.body.setRows(rows.map(text => ({ text })));
    this.builtFor = width;
    this.dirty = false;
  }

  render(width: number, height: number, theme: Theme): string[] {
    this.build(width);
    const status = this.session.isStreaming ? theme.fg('dim', 'Working… Esc stops') : '';
    const input = this.input.render(width)[0] ?? '';
    return [...this.body.render(Math.max(1, height - 3), theme), truncateToWidth(status, width), theme.fg('borderMuted', '─'.repeat(width)), input];
  }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'escape')) {
      if (!this.session.isStreaming) return false;
      void this.session.abort();
      return true;
    }
    if (matchesKey(data, 'enter')) {
      const text = this.input.getValue();
      this.input.setValue('');
      void this.send(text);
      return true;
    }
    if (matchesKey(data, 'up')) { this.body.scroll(-1); return true; }
    if (matchesKey(data, 'down')) { this.body.scroll(1); return true; }
    if (matchesKey(data, 'pageUp')) { this.body.page(-1); return true; }
    if (matchesKey(data, 'pageDown')) { this.body.page(1); return true; }
    if (matchesKey(data, 'tab') || matchesKey(data, 'ctrl+a') || matchesKey(data, 'ctrl+w')
      || matchesKey(data, 'ctrl+pageUp') || matchesKey(data, 'ctrl+pageDown')
      || matchesKey(data, 'alt+[') || matchesKey(data, 'alt+]')) return false;
    this.input.handleInput(data);
    return true;
  }

  hints(): string { return 'Enter send · Esc stop · drag to copy · ^A copy all · ^W close · Tab chat'; }

  copyAll(): string { return this.body.allText(); }

  dispose(): void {
    this.unsubscribe();
    const session = this.session;
    void session.abort().catch(() => {}).finally(() => {
      void discardIfEmpty(session).finally(() => session.dispose());
    });
  }
}
