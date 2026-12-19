import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, test } from 'bun:test';
import { CURSOR_MARKER, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import autocomplete from '../src/autocomplete.ts';
import { createGoalUI } from '../src/goal-ui.ts';

const paths: string[] = [];
afterEach(() => { for (const dir of paths.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function mount(withGoal = false, path?: string) {
  if (!path) {
    const dir = mkdtempSync(join(tmpdir(), 'pi-autocomplete-'));
    paths.push(dir);
    path = join(dir, 'autocomplete.json');
  }
  let command: any;
  const notifications: string[] = [];
  const other = { provider: 'other', id: 'nested/model', reasoning: true };
  const events: Record<string, Function[]> = {};
  let factory: any;
  let editor: any;
  const calls: any[] = [];
  const submitted: string[] = [];
  const ctx = {
    hasUI: true, mode: 'tui', model: { reasoning: true }, isIdle: () => true, hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => 'chat-session', getBranch: () => [
      { type: 'message', message: { role: 'user', content: 'Check the build' } },
      { type: 'message', message: { role: 'toolResult', content: 'private log' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [
        { type: 'thinking', thinking: 'private thoughts' }, { type: 'text', text: 'Build passed' },
      ] } },
    ] },
    ui: {
      notify: (text: string) => notifications.push(text),
      theme: { fg: (_: string, text: string) => text },
      getEditorComponent: () => factory,
      setEditorComponent: (next: any) => {
        factory = next;
        if (!next) return;
        editor = next({ terminal: { rows: 40 }, requestRender() {} }, { borderColor: String }, { matches: () => false });
        editor.focused = true;
        editor.onSubmit = (value: string) => submitted.push(value);
      },
    },
    modelRegistry: {
      find: (provider: string, id: string) => provider === other.provider && id === other.id ? other : undefined,
      streamSimple: (model: any, request: any, options: any) => ({
        result: () => new Promise(resolve => calls.push({ model, request, options,
          finish: (text: string) => resolve({ stopReason: 'stop', content: [{ type: 'text', text }] }) })),
      }),
    },
  };
  autocomplete({
    registerCommand: (_name: string, value: any) => { command = value; },
    getThinkingLevel: () => 'high',
    on: (event: string, handler: Function) => { (events[event] ??= []).push(handler); } } as any, path);
  const emit = (name: string, data = {}) => { for (const handler of events[name]) handler(data, ctx); };
  const goals = createGoalUI(() => ({ goal: { id: 'g', objective: 'Check', status: 'paused', tokensUsed: 0, timeUsedMs: 0, turns: 0 }, running: false }));
  if (withGoal) goals.update(ctx as any);
  emit('session_start');
  const render = (width = 60) => editor.render(width)[1];
  return { calls, editor, emit, render, submitted, ctx, goals, path, other, notifications, run: (args: string) => command.handler(args, ctx) };
}

test('predicts after a reply, renders inline, and Tab fills the draft without submitting', async () => {
  const h = mount();
  expect(h.calls).toHaveLength(0);
  h.emit('agent_settled');
  const request = h.calls[0].request.messages[0].content;
  expect(request).toContain('Build passed');
  expect(request).not.toContain('private');
  h.calls[0].finish('Run the tests next');
  await Promise.resolve();
  expect(h.render()).toContain(CURSOR_MARKER);
  expect(stripTerminalSequences(h.render())).toContain('Run the tests next  ↹ Tab');
  expect(h.editor.getText()).toBe('');
  h.editor.handleInput('\t');
  expect(h.editor.getText()).toBe('Run the tests next');
  expect(h.submitted).toEqual([]);
  expect(h.render()).not.toContain('Tab');
  h.emit('session_shutdown');
  expect(h.ctx.ui.getEditorComponent()).toBeUndefined();
});

test('clearing a draft restores the saved suggestion without another request', async () => {
  const h = mount();
  h.emit('agent_settled');
  h.calls[0].finish('Run the tests next');
  await Promise.resolve();
  const preview = h.render();
  expect(preview).toContain('Tab');
  h.editor.handleInput('x');
  expect(h.render()).not.toContain('Tab');
  h.editor.handleInput('\x7f');
  expect(h.editor.getText()).toBe('');
  expect(h.render()).toBe(preview);
  h.editor.setText('another draft');
  expect(h.render()).not.toContain('Tab');
  h.editor.setText('');
  expect(h.render()).toBe(preview);
  expect(h.calls).toHaveLength(1);
  h.editor.handleInput('\t');
  expect(h.editor.getText()).toBe('Run the tests next');
  h.editor.setText('');
  expect(h.render()).not.toContain('Tab');
});

test('typing cancels an in-flight prediction and never requests a draft completion', async () => {
  const h = mount();
  h.emit('agent_settled');
  h.editor.handleInput('x');
  expect(h.calls[0].options.signal.aborted).toBe(true);
  h.editor.setText('');
  h.calls[0].finish('stale response');
  await Promise.resolve();
  expect(h.render()).not.toContain('Tab');
  h.editor.handleInput('y');
  h.emit('agent_settled');
  expect(h.calls).toHaveLength(1);
  expect(h.editor.getText()).toBe('y');
});

test('suggestions fit narrow editors and disappear on Escape, typing or Enter', async () => {
  for (const key of ['\x1b', 'a', '\r']) {
    const h = mount();
    h.emit('agent_settled');
    h.calls[0].finish('检查一下这次修改的测试结果');
    await Promise.resolve();
    expect(h.render(6)).not.toContain('Tab');
    expect(visibleWidth(h.render(18))).toBe(18);
    expect(h.render(18)).toContain('Tab');
    h.editor.handleInput(key);
    expect(h.render()).not.toContain('Tab');
    expect(h.submitted).not.toContain('检查一下这次修改的测试结果');
    expect(h.editor.getText()).toBe(key === 'a' ? 'a' : '');
  }
});

test('skips aborted turns, commands, multiline text and obsolete sessions', async () => {
  const h = mount();
  h.emit('agent_settled', { aborted: true });
  expect(h.calls).toHaveLength(0);
  for (const text of ['', '...', 'Delegated task completed', 'NONE', '/delete', '!echo hi', 'one\ntwo', '\x1b[31mred']) {
    h.emit('agent_settled');
    h.calls.at(-1).finish(text);
    await Promise.resolve();
    expect(h.render()).not.toContain('Tab');
  }
  h.emit('agent_settled');
  h.emit('session_tree');
  h.calls.at(-1).finish('Wrong branch');
  await Promise.resolve();
  expect(h.render()).not.toContain('Tab');
});

test('keeps the goal indicator and restores the original editor after both features shut down', async () => {
  const h = mount(true);
  h.emit('agent_settled');
  h.calls[0].finish('Run the tests');
  await Promise.resolve();
  expect(h.editor.render(80)[0]).toContain('Goal paused');
  expect(h.render()).toContain('Tab');
  h.goals.dispose(h.ctx as any);
  h.emit('session_shutdown');
  expect(h.ctx.ui.getEditorComponent()).toBeUndefined();
});

test('uses the prepared prefix and routing ID without mutating the live conversation', async () => {
  const h = mount();
  const messages = [
    { role: 'system', content: 'Project rules', toolsAdded: [{ name: 'read' }] },
    { role: 'user', content: 'Check the build' },
  ];
  const original = structuredClone(messages);
  h.emit('context_with_system', { messages });
  h.emit('agent_settled');
  const { model, options, request } = h.calls[0];
  expect(model).toBe(h.ctx.model);
  expect(options.sessionId).toBe('chat-session');
  expect(options.reasoning).toBe('high');
  expect(request.messages.slice(0, 2)).toEqual(original);
  expect(request.messages[2].role).toBe('assistant');
  expect(request.messages[3].content).toContain('written as the user would type it, in under 20 words');
  expect(messages).toEqual(original);
  await h.run('effort low');
  expect(options.signal.aborted).toBe(true);
  h.emit('context_with_system', { messages });
  h.emit('agent_settled');
  expect(h.calls[1].options.reasoning).toBe('low');
  expect(h.calls[1].options.sessionId).toBe('chat-session');
});

test('persists independent overrides and limits context sent to another model', async () => {
  const h = mount();
  await h.run('model other/nested/model');
  await h.run('effort off');
  await h.run('prompt Match my tone.\nKeep it short.');
  const next = mount(false, h.path);
  next.emit('context_with_system', { messages: [{ role: 'system', content: 'private rules' }] });
  next.emit('agent_settled');
  const { model, options, request } = next.calls[0];
  expect(model).toBe(next.other);
  expect(options.reasoning).toBeUndefined();
  expect(options.sessionId).toBeUndefined();
  expect(request.systemPrompt).toBe('Match my tone.\nKeep it short.');
  expect(JSON.stringify(request.messages)).not.toContain('private');
  await next.run('reset');
  next.emit('agent_settled');
  expect(next.calls[1].model).toBe(next.ctx.model);
  expect(next.calls[1].options.reasoning).toBe('high');
  expect(next.calls[1].request.systemPrompt).toStartWith('Predict the next message');
});

test('menu edits the default prompt and invalid overrides leave working settings intact', async () => {
  const h = mount();
  const choices = ['Edit prompt', undefined];
  Object.assign(h.ctx.ui, {
    select: () => choices.shift(),
    editor: (_label: string, initial: string) => {
      expect(initial).toContain('Do not use tools.');
      return 'reply in five words';
    },
  });
  await h.run('');
  await h.run('model invalid');
  await h.run('effort huge');
  await h.run('status');
  expect(h.notifications.at(-1)).toBe('Model: current\nEffort: current\nPrompt: reply in five words');
  await h.run('prompt default');
  await h.run('status');
  expect(h.notifications.at(-1)).toContain('Predict the next message');
});
