import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, SessionManager, SettingsManager, type AgentSession } from '@earendil-works/pi-coding-agent';
import { collectSideChats, createReadSideChatTool } from '../src/sidebar/bridge.ts';
import { handleSideCommand } from '../src/sidebar/chat-commands.ts';
import { sideEntries, startSideChat, SIDE_CHAT_RULES, type MainSendMode, type MainSendResult, type SideChatSource } from '../src/sidebar/side-chat.ts';

interface Sent { content: string; mode: MainSendMode }

const selectorFrom = (payload: string) => /side_chat: "([^"]+)"/.exec(payload)?.[1];

test('duplicate-title handoffs resolve by session id for live and saved side chats', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sidechat-handoff-'));
  const sessions: AgentSession[] = [];
  try {
    const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
    const model = runtime.getModels().find(candidate => candidate.provider === 'openai');
    if (!model) throw new Error('No test model');
    const main = SessionManager.create(dir, join(dir, 'sessions'));
    main.appendMessage({ role: 'user', content: 'main question', timestamp: 0 });
    const source = (sent: Sent[]): SideChatSource => ({
      cwd: dir, agentDir: dir, parentFile: main.getSessionFile(), parentSessionId: main.getSessionId(),
      leafId: main.getLeafId(), entries: main.getEntries(),
      readMain: () => ({ entries: main.getBranch(), status: 'idle' }),
      sendToMain: (content: string, mode: MainSendMode): MainSendResult => {
        sent.push({ content, mode });
        return { ok: true, delivered: 'queued', message: 'queued' };
      },
      model, modelRuntime: runtime,
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
    });

    const sentA: Sent[] = [];
    const sentB: Sent[] = [];
    const a = await startSideChat(source(sentA));
    sessions.push(a);
    const b = await startSideChat(source(sentB));
    sessions.push(b);
    a.sessionManager.appendSessionInfo('Same title');
    b.sessionManager.appendSessionInfo('Same title');
    a.sessionManager.appendMessage({ role: 'user', content: 'alpha side', timestamp: 0 });
    b.sessionManager.appendMessage({ role: 'user', content: 'beta side', timestamp: 0 });

    const sendTool = a.getToolDefinition('send_to_main_thread');
    if (!sendTool) throw new Error('Missing send_to_main_thread');
    await sendTool.execute('t1', { request: 'do alpha' });
    const selectorA = selectorFrom(sentA[0]?.content ?? '');
    expect(selectorA).toBe(a.sessionManager.getSessionId());
    expect(selectorA).not.toBe('Same title');

    const notices: string[] = [];
    await handleSideCommand('/send do beta', {
      session: b, cwd: dir, notify: text => notices.push(text), copyText() {}, openArchive() {}, allText: () => '',
      sendToMain: (content, mode) => {
        sentB.push({ content, mode });
        return { ok: true, delivered: 'sent', message: 'sent' };
      },
    });
    const selectorB = selectorFrom(sentB[0]?.content ?? '');
    expect(selectorB).toBe(b.sessionManager.getSessionId());
    expect(selectorB).not.toBe('Same title');
    expect(sentB[0]?.content).not.toContain('I had a side conversation');
    expect(notices).toEqual(['sent']);

    const live = await collectSideChats([
      { id: a.sessionManager.getSessionId(), title: 'Same title', path: a.sessionManager.getSessionFile(), streaming: false,
        entries: () => sideEntries(a.sessionManager) },
      { id: b.sessionManager.getSessionId(), title: 'Same title', path: b.sessionManager.getSessionFile(), streaming: false,
        entries: () => sideEntries(b.sessionManager) },
    ], main.getSessionFile());
    const liveTool = createReadSideChatTool(async () => live);
    const readA = await liveTool.execute('r1', { side_chat: selectorA });
    expect(JSON.stringify(readA.content)).toContain('alpha side');
    expect(JSON.stringify(readA.content)).not.toContain('beta side');

    const saved = await collectSideChats([], main.getSessionFile());
    expect(saved.map(chat => chat.id).sort()).toEqual([a.sessionManager.getSessionId(), b.sessionManager.getSessionId()].sort());
    const savedTool = createReadSideChatTool(async () => saved);
    const readB = await savedTool.execute('r2', { side_chat: selectorB });
    expect(JSON.stringify(readB.content)).toContain('beta side');
    expect(JSON.stringify(readB.content)).not.toContain('alpha side');
  } finally {
    for (const session of sessions) session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('side chat rules keep permission boundaries while trimming prompts', () => {
  expect(SIDE_CHAT_RULES).toContain('Do not change files or run state-changing commands unless the user asks');
  expect(SIDE_CHAT_RULES).toContain('Only call send_to_main_thread when the user explicitly asks');
  expect(SIDE_CHAT_RULES).toContain('Never call it unprompted');
  expect(SIDE_CHAT_RULES).toContain('ask_user is not available');
  expect(SIDE_CHAT_RULES).toContain('Only call read_main_thread when you need');
});
