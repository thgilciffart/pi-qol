import { join } from 'node:path';
import { clampThinkingLevel, modelsAreEqual, type Message } from '@earendil-works/pi-ai';
import { convertToLlm, getAgentDir, type ExtensionAPI, type ExtensionContext, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { type EditorComponent, CURSOR_MARKER, matchesKey, renderFakeCursor, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { wrapEditor } from './editor.ts';
import { autocompleteSettings } from './autocomplete-settings.ts';

const graphemes = new Intl.Segmenter();

function recentConversation(entries: SessionEntry[]) {
  const messages = [];
  for (let i = entries.length - 1; i >= 0 && messages.length < 4; i--) {
    const entry = entries[i];
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role !== 'assistant' && message.role !== 'user') continue;
    const text = typeof message.content === 'string' ? message.content :
      message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (text.trim()) messages.push({ role: message.role, text: text.slice(-2000) });
  }
  return messages.reverse();
}

function ghostRow(row: string, suggestion: string, color: (text: string) => string): string | undefined {
  const marker = row.indexOf(CURSOR_MARKER);
  if (marker < 0) return;
  const start = row.slice(0, marker + CURSOR_MARKER.length);
  const tail = row.slice(start.length);
  if (tail.trimEnd() !== renderFakeCursor(' ')) return;
  const hint = '  ↹ Tab';
  const width = visibleWidth(tail);
  if (width < visibleWidth(hint) + 4) return;
  const preview = truncateToWidth(suggestion, width - visibleWidth(hint));
  const first = graphemes.segment(preview).containing(0)?.segment;
  if (!first) return;
  return start + renderFakeCursor(first) + color(preview.slice(first.length) + hint) +
    ' '.repeat(width - visibleWidth(preview + hint));
}

export default function autocomplete(pi: ExtensionAPI, path = join(getAgentDir(), 'pi-qol', 'autocomplete.json')): void {
  let unwrap: ReturnType<typeof wrapEditor> | undefined;
  let editor: EditorComponent | undefined;
  let redraw: (() => void) | undefined;
  let prefix: Message[] | undefined;
  let pending: AbortController | undefined;
  let suggestion: string | undefined;
  let visible = false;

  function clear() {
    pending?.abort();
    pending = undefined;
    visible = false;
    suggestion = undefined;
  }

  const resolveSettings = autocompleteSettings(pi, path, clear);
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    unwrap = wrapEditor(ctx, (component: EditorComponent & { isShowingAutocomplete?(): boolean }, tui) => {
      clear();
      redraw = () => tui.requestRender();
      editor = component;
      const render = component.render.bind(component);
      const input = component.handleInput.bind(component);
      const setText = component.setText.bind(component);
      component.setText = text => {
        if (pending) clear();
        setText(text);
      };
      component.render = width => {
        const rows = render(width);
        visible = false;
        if (!suggestion || component.getText() || component.isShowingAutocomplete?.()) return rows;
        const index = rows.findIndex(row => row.includes(CURSOR_MARKER));
        if (index < 0) return rows;
        const row = ghostRow(rows[index], suggestion, text => ctx.ui.theme.fg('dim', text));
        if (!row) return rows;
        visible = true;
        return rows.with(index, row);
      };
      component.handleInput = data => {
        const text = visible && !component.getText() && !component.isShowingAutocomplete?.() ? suggestion : undefined;
        if (text && (matchesKey(data, 'tab') || matchesKey(data, 'escape'))) {
          clear();
          if (matchesKey(data, 'tab')) setText(text);
          return;
        }
        if (pending || matchesKey(data, 'enter')) clear();
        input(data);
      };
    });
  });

  pi.on('context_with_system', (event, ctx) => {
    prefix = editor && modelsAreEqual(resolveSettings(ctx)?.model, ctx.model) ? convertToLlm(event.messages) : undefined;
  });

  async function suggest(ctx: ExtensionContext, history: Message[] | undefined) {
    if (!editor || editor.getText() || !ctx.isIdle() || ctx.hasPendingMessages()) return;
    const settings = resolveSettings(ctx);
    if (!settings) return;
    const { model, prompt } = settings;
    const effort = clampThinkingLevel(model, settings.effort);
    const entries = ctx.sessionManager.getBranch();
    const last = entries.findLast(entry => entry.type === 'message');
    if (last?.message.role !== 'assistant' || last.message.stopReason !== 'stop' ||
        !last.message.content.some(block => block.type === 'text' && block.text.trim())) return;
    const reuse = history && modelsAreEqual(model, ctx.model);
    const messages: Message[] = reuse
      ? [...history, last.message, { role: 'user', content: prompt, timestamp: Date.now() }]
      : [{ role: 'user', content: JSON.stringify(recentConversation(entries)), timestamp: Date.now() }];
    const controller = new AbortController();
    pending = controller;
    try {
      const response = await ctx.modelRegistry.streamSimple(model, {
        systemPrompt: reuse ? undefined : prompt, messages,
      }, {
        sessionId: reuse ? ctx.sessionManager.getSessionId() : undefined,
        reasoning: effort === 'off' ? undefined : effort,
        maxTokens: Math.min(model.maxTokens || 2048, effort === 'off' ? 256 : 2048),
        maxRetries: 0, timeoutMs: 30000, signal: controller.signal,
      }).result();
      if (pending !== controller || response.stopReason !== 'stop' || editor.getText() || !ctx.isIdle()) return;
      const text = response.content.filter(block => block.type === 'text').map(block => block.text).join('').trim();
      if (!/[\p{L}\p{N}]/u.test(text) || text === 'NONE' || text.startsWith('Delegated task')) return;
      if (text.length > 160 || /^[!/]|[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(text)) return;
      suggestion = text;
      redraw?.();
    } finally {
      if (pending === controller) pending = undefined;
    }
  }

  pi.on('agent_settled', (event, ctx) => {
    clear();
    const history = prefix;
    prefix = undefined;
    if (!event.aborted) void suggest(ctx, history).catch(() => {});
  });
  function reset() {
    prefix = undefined;
    clear();
  }
  pi.on('agent_start', reset);
  pi.on('session_tree', reset);
  pi.on('model_select', reset);
  pi.on('thinking_level_select', clear);
  pi.on('session_shutdown', (_event, ctx) => {
    reset();
    unwrap?.(ctx);
    editor = redraw = unwrap = undefined;
  });
}
