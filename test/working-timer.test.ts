import { expect, test } from 'bun:test';
import { formatElapsed } from '../src/shared.ts';
import workingTimer from '../src/working-timer.ts';

test('the working timer advances, resets between runs and clears on shutdown', async () => {
  const events = new Map<string, Function>();
  workingTimer({ on: (name: string, handler: Function) => events.set(name, handler) } as any);
  const messages: (string | undefined)[] = [];
  const emit = (event: string, mode = 'tui') => events.get(event)!({}, {
    hasUI: true, mode, ui: { setWorkingMessage: (text?: string) => messages.push(text) },
  });

  emit('agent_start', 'rpc');
  expect(messages).toHaveLength(0);
  emit('agent_start');
  expect(messages[0]).toStartWith('Working for 0s');
  await Bun.sleep(1100);
  expect(messages.at(-1)).toStartWith('Working for 1s');
  emit('agent_end');
  expect(messages.at(-1)).toBeUndefined();
  emit('agent_start');
  expect(messages.at(-1)).toStartWith('Working for 0s');
  emit('session_shutdown');
  expect(messages.at(-1)).toBeUndefined();
});

test('elapsed time uses at most two units', () => {
  expect(formatElapsed(0)).toBe('0s');
  expect(formatElapsed(59_999)).toBe('59s');
  expect(formatElapsed(60_000)).toBe('1m');
  expect(formatElapsed(61_000)).toBe('1m 1s');
  expect(formatElapsed(3_599_999)).toBe('59m 59s');
  expect(formatElapsed(3_600_000)).toBe('1h');
  expect(formatElapsed(7_200_000)).toBe('2h');
  expect(formatElapsed(4_503_000)).toBe('1h 15m');
});
