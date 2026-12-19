import { afterEach, describe, expect, test } from 'bun:test';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { Value } from 'typebox/value';
import tasks, { TASKS_ENTRY } from '../src/tasks/index.ts';
import {
  activeTask,
  allTasksCompleted,
  clearTasks,
  createTask,
  getTask,
  isTaskId,
  listTasks,
  openBlockers,
  parseTaskId,
  readTaskState,
  updateTask,
  type CreateTaskInput,
  type Task,
  type TaskState,
} from '../src/tasks/model.ts';
import {
  formatTaskDetails,
  formatTaskList,
  parseTasksCommand,
  tasksCompletions,
} from '../src/tasks/commands.ts';
import { tasksContext } from '../src/tasks/prompts.ts';
import { TaskToolDetailsSchema } from '../src/tasks/schema.ts';
import {
  MAX_VISIBLE_TASKS,
  createTaskWidget,
  renderPlainTaskLines,
  renderTaskCreateCall,
  renderTaskGetCall,
  renderTaskListCall,
  renderTaskLines,
  renderTaskToolResult,
  renderTaskUpdateCall,
  taskStatusText,
} from '../src/tasks/ui.ts';
import {
  getWorkingLabel,
  setWorkingLabel,
  setWorkingTimerActive,
  subscribeWorkingLabel,
} from '../src/working-label.ts';
import workingTimer from '../src/working-timer.ts';
import { strip } from './status-line/helpers.ts';

afterEach(() => {
  setWorkingLabel(undefined);
  setWorkingTimerActive(false);
});

const COLOR_CODES: Record<string, number> = {
  accent: 33,
  muted: 90,
  dim: 2,
  success: 32,
  error: 31,
  toolTitle: 36,
};

function taskTheme() {
  const fgCalls: string[] = [];
  const styleCalls: string[] = [];
  const theme = {
    fg: (color: string, text: string) => {
      fgCalls.push(color);
      return `\x1b[38;5;${COLOR_CODES[color] ?? 37}m${text}\x1b[39m`;
    },
    bold: (text: string) => {
      styleCalls.push('bold');
      return `\x1b[1m${text}\x1b[22m`;
    },
    strikethrough: (text: string) => {
      styleCalls.push('strikethrough');
      return `\x1b[9m${text}\x1b[29m`;
    },
  } as unknown as Theme;
  return { theme, fgCalls, styleCalls };
}

function addTask(state: TaskState, subject: string, extra: Omit<CreateTaskInput, 'subject'> = {}) {
  return createTask(state, { subject, ...extra });
}

function buildTasks(subjects: Array<{ subject: string; status?: Task['status']; activeForm?: string }>): TaskState {
  let state = clearTasks();
  for (const item of subjects) {
    const created = addTask(state, item.subject, item.activeForm ? { activeForm: item.activeForm } : {});
    state = created.state;
    if (item.status && item.status !== 'pending') {
      const updated = updateTask(state, { taskId: created.task.id, status: item.status });
      state = updated.state;
    }
  }
  return state;
}

describe('task model', () => {
  test('creates tasks with sequential string ids, trimmed fields, and defaults', () => {
    let state = clearTasks();
    const first = createTask(state, {
      subject: '  Choose a date  ',
      activeForm: '  Choosing a date  ',
      metadata: { area: 'planning' },
    });
    expect(first.task.id).toBe('1');
    expect(first.task.subject).toBe('Choose a date');
    expect(first.task.description).toBe('');
    expect(first.task.status).toBe('pending');
    expect(first.task.activeForm).toBe('Choosing a date');
    expect(first.task.blocks).toEqual([]);
    expect(first.task.blockedBy).toEqual([]);
    expect(first.task.metadata).toEqual({ area: 'planning' });
    expect(first.state.nextId).toBe(2);
    state = first.state;

    const second = addTask(state, 'Plan food', { description: ' List snacks ' });
    expect(second.task.id).toBe('2');
    expect(second.task.description).toBe('List snacks');
    expect(second.task.activeForm).toBeUndefined();
    expect(second.state.tasks.map(task => task.id)).toEqual(['1', '2']);
    expect(() => createTask(second.state, { subject: '   ' })).toThrow(/empty/);
  });

  test('task ids are branded by a verifying guard and parse rejects malformed values', () => {
    expect(isTaskId('1')).toBe(true);
    expect(isTaskId('42')).toBe(true);
    expect(isTaskId('0')).toBe(false);
    expect(isTaskId('01')).toBe(false);
    expect(isTaskId('abc')).toBe(false);
    expect(isTaskId('')).toBe(false);
    expect(parseTaskId('7')).toBe('7');
    expect(() => parseTaskId('0')).toThrow(/Invalid task id/);
    expect(() => parseTaskId('x')).toThrow(/Invalid task id/);
  });

  test('updates fields, statuses, and merges metadata with null deletion', () => {
    let state = addTask(clearTasks(), 'Task one').state;
    const id = parseTaskId('1');
    const updated = updateTask(state, {
      taskId: id,
      subject: '  Renamed  ',
      description: 'Details',
      activeForm: 'Doing it',
      owner: 'agent',
      status: 'in_progress',
      metadata: { a: 1, b: 2 },
    });
    expect(updated.kind).toBe('updated');
    if (updated.kind !== 'updated') throw new Error('expected update');
    expect(updated.task.subject).toBe('Renamed');
    expect(updated.task.description).toBe('Details');
    expect(updated.task.activeForm).toBe('Doing it');
    expect(updated.task.owner).toBe('agent');
    expect(updated.task.status).toBe('in_progress');
    expect(updated.task.metadata).toEqual({ a: 1, b: 2 });
    state = updated.state;

    const merged = updateTask(state, { taskId: id, metadata: { b: null, c: 3 } });
    if (merged.kind !== 'updated') throw new Error('expected update');
    expect(merged.task.metadata).toEqual({ a: 1, c: 3 });
    state = merged.state;

    const cleared = updateTask(state, {
      taskId: id,
      metadata: { a: null, c: null },
      activeForm: '   ',
      owner: '',
    });
    if (cleared.kind !== 'updated') throw new Error('expected update');
    expect(cleared.task.metadata).toBeUndefined();
    expect(cleared.task.activeForm).toBeUndefined();
    expect(cleared.task.owner).toBeUndefined();
    expect(() => updateTask(cleared.state, { taskId: id, subject: '  ' })).toThrow(/empty/);
    expect(() => updateTask(cleared.state, { taskId: parseTaskId('9'), status: 'completed' })).toThrow(/not found/);
  });

  test('deleting a task removes it and cleans references from other tasks', () => {
    let state = clearTasks();
    const one = addTask(state, 'One');
    state = one.state;
    const two = addTask(state, 'Two');
    state = two.state;
    const three = addTask(state, 'Three');
    state = three.state;
    state = updateTask(state, { taskId: parseTaskId('1'), addBlocks: ['2'] }).state;
    state = updateTask(state, { taskId: parseTaskId('3'), addBlockedBy: ['1'] }).state;
    expect(getTask(state, parseTaskId('1'))!.blocks).toEqual(['2', '3']);
    expect(getTask(state, parseTaskId('2'))!.blockedBy).toEqual(['1']);
    expect(getTask(state, parseTaskId('3'))!.blockedBy).toEqual(['1']);

    const deleted = updateTask(state, { taskId: parseTaskId('1'), status: 'deleted' });
    expect(deleted.kind).toBe('deleted');
    if (deleted.kind !== 'deleted') throw new Error('expected delete');
    expect(deleted.taskId).toBe('1');
    expect(deleted.state.tasks.map(task => task.id)).toEqual(['2', '3']);
    expect(getTask(deleted.state, parseTaskId('2'))!.blockedBy).toEqual([]);
    expect(getTask(deleted.state, parseTaskId('3'))!.blockedBy).toEqual([]);
  });

  test('dependencies are bidirectional, deduplicated, and block self and cycles', () => {
    let state = buildTasks([{ subject: 'A' }, { subject: 'B' }, { subject: 'C' }]);
    state = updateTask(state, { taskId: parseTaskId('1'), addBlocks: ['2', '2'] }).state;
    expect(getTask(state, parseTaskId('1'))!.blocks).toEqual(['2']);
    expect(getTask(state, parseTaskId('2'))!.blockedBy).toEqual(['1']);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlocks: ['3'] }).state;
    state = updateTask(state, { taskId: parseTaskId('3'), addBlockedBy: ['1'] }).state;
    // Duplicate existing edges stay deduplicated.
    expect(getTask(state, parseTaskId('1'))!.blocks).toEqual(['2', '3']);
    expect([...getTask(state, parseTaskId('3'))!.blockedBy].sort()).toEqual(['1', '2']);

    expect(() => updateTask(state, { taskId: parseTaskId('1'), addBlocks: ['1'] })).toThrow(/itself/);
    expect(() => updateTask(state, { taskId: parseTaskId('1'), addBlockedBy: ['1'] })).toThrow(/itself/);
    expect(() => updateTask(state, { taskId: parseTaskId('1'), addBlocks: ['9'] })).toThrow(/not found/);
    expect(() => updateTask(state, { taskId: parseTaskId('1'), addBlocks: ['bad'] })).toThrow(/Invalid task id/);

    // Direct two-node cycle: 1 blocks 2, so 2 cannot block 1.
    expect(() => updateTask(state, { taskId: parseTaskId('2'), addBlocks: ['1'] })).toThrow(/cycle/);
    // Indirect three-node cycle: 1 blocks 2 blocks 3, so 3 cannot block 1.
    let chain = buildTasks([{ subject: 'A' }, { subject: 'B' }, { subject: 'C' }]);
    chain = updateTask(chain, { taskId: parseTaskId('1'), addBlocks: ['2'] }).state;
    chain = updateTask(chain, { taskId: parseTaskId('2'), addBlocks: ['3'] }).state;
    expect(() => updateTask(chain, { taskId: parseTaskId('3'), addBlocks: ['1'] })).toThrow(/cycle/);
    expect(() => updateTask(chain, { taskId: parseTaskId('1'), addBlockedBy: ['3'] })).toThrow(/cycle/);
    // Failed updates leave the state untouched.
    expect(getTask(chain, parseTaskId('3'))!.blocks).toEqual([]);
  });

  test('open blockers ignore completed tasks and listTasks exposes only open blockers', () => {
    let state = buildTasks([{ subject: 'A' }, { subject: 'B' }, { subject: 'C' }]);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1', '3'] }).state;
    expect(listTasks(state).find(task => task.id === '2')!.blockedBy).toEqual(['1', '3']);
    expect(openBlockers(state, getTask(state, parseTaskId('2'))!)).toEqual(['1', '3']);
    state = updateTask(state, { taskId: parseTaskId('1'), status: 'completed' }).state;
    expect(listTasks(state).find(task => task.id === '2')!.blockedBy).toEqual(['3']);
    state = updateTask(state, { taskId: parseTaskId('3'), status: 'completed' }).state;
    expect(listTasks(state).find(task => task.id === '2')!.blockedBy).toEqual([]);
    expect(openBlockers(state, getTask(state, parseTaskId('2'))!)).toEqual([]);
  });

  test('allTasksCompleted and activeTask track status', () => {
    let state = clearTasks();
    expect(allTasksCompleted(state)).toBe(false);
    expect(activeTask(state)).toBeUndefined();
    state = addTask(state, 'One').state;
    expect(allTasksCompleted(state)).toBe(false);
    state = updateTask(state, { taskId: parseTaskId('1'), status: 'in_progress' }).state;
    expect(activeTask(state)!.subject).toBe('One');
    expect(allTasksCompleted(state)).toBe(false);
    state = updateTask(state, { taskId: parseTaskId('1'), status: 'completed' }).state;
    expect(allTasksCompleted(state)).toBe(true);
    expect(activeTask(state)).toBeUndefined();
    state = addTask(state, 'Two').state;
    expect(allTasksCompleted(state)).toBe(false);
  });

  test('readTaskState validates persisted data and filters dangling references', () => {
    const valid = buildTasks([
      { subject: 'A', status: 'in_progress', activeForm: 'Doing A' },
      { subject: 'B' },
    ]);
    let state = updateTask(valid, { taskId: parseTaskId('1'), addBlocks: ['2'], owner: 'me' }).state;
    state = updateTask(state, { taskId: parseTaskId('1'), metadata: { k: 'v' } }).state;
    const restored = readTaskState(JSON.parse(JSON.stringify(state)));
    expect(restored).toEqual(state);

    expect(readTaskState(null)).toEqual(clearTasks());
    expect(readTaskState(undefined)).toEqual(clearTasks());
    expect(readTaskState('nope')).toEqual(clearTasks());
    expect(readTaskState({ version: 2, nextId: 1, tasks: [] })).toEqual(clearTasks());
    expect(readTaskState({ version: 1, nextId: 1, tasks: [{ id: '1' }] })).toEqual(clearTasks());

    const dangling = readTaskState({
      version: 1,
      nextId: 1,
      tasks: [
        {
          id: '1',
          subject: 'A',
          description: '',
          status: 'pending',
          blocks: ['2', '99', '1', '2'],
          blockedBy: ['99'],
        },
        {
          id: '2',
          subject: 'B',
          description: '',
          status: 'pending',
          blocks: [],
          blockedBy: [],
        },
        {
          id: '2',
          subject: 'Duplicate',
          description: '',
          status: 'completed',
          blocks: [],
          blockedBy: [],
        },
      ],
    });
    expect(dangling.tasks.map(task => task.id)).toEqual(['1', '2']);
    expect(dangling.tasks[0]!.blocks).toEqual(['2']);
    expect(dangling.tasks[0]!.blockedBy).toEqual([]);
    expect(dangling.tasks[1]!.blockedBy).toEqual(['1']);
    expect(dangling.nextId).toBe(3);
  });

  test('clearTasks returns a fresh empty state', () => {
    const first = clearTasks();
    const second = clearTasks();
    expect(first).toEqual({ version: 1, nextId: 1, tasks: [] });
    expect(first).not.toBe(second);
  });
});

describe('/tasks command parsing and formatting', () => {
  test('parses toggle, show, hide, list, clear, and rejects bad usage', () => {
    expect(parseTasksCommand('')).toEqual({ kind: 'toggle' });
    expect(parseTasksCommand('   ')).toEqual({ kind: 'toggle' });
    expect(parseTasksCommand('show')).toEqual({ kind: 'show' });
    expect(parseTasksCommand('HIDE')).toEqual({ kind: 'hide' });
    expect(parseTasksCommand(' list ')).toEqual({ kind: 'list' });
    expect(parseTasksCommand('clear')).toEqual({ kind: 'clear' });
    expect(() => parseTasksCommand('bogus')).toThrow(/Usage: \/tasks/);
    expect(() => parseTasksCommand('show extra')).toThrow(/Usage: \/tasks/);
  });

  test('completions list the four verbs', () => {
    expect(tasksCompletions('sh')).toEqual([{ value: 'show', label: 'show' }]);
    expect(tasksCompletions('h')!.map(item => item.value)).toEqual(['hide']);
    expect(tasksCompletions('')!.map(item => item.value)).toEqual(['show', 'hide', 'list', 'clear']);
    expect(tasksCompletions('zz')).toBeNull();
  });

  test('formats lists and task details with open blockers', () => {
    expect(formatTaskList(clearTasks())).toBe('No tasks.');
    let state = buildTasks([
      { subject: 'Choose a date', status: 'in_progress', activeForm: 'Choosing a date' },
      { subject: 'Plan food' },
      { subject: 'Send invites', status: 'completed' },
    ]);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1', '3'], owner: 'me' }).state;
    const list = formatTaskList(state);
    expect(list).toContain('Tasks (2 open, 1 done):');
    expect(list).toContain('#1 [in_progress] Choose a date · active: Choosing a date');
    expect(list).toContain('#2 [pending] Plan food · owner: me · blocked by #1');
    expect(list).not.toContain('blocked by #1, #3');
    expect(list).toContain('#3 [completed] Send invites');

    const details = formatTaskDetails({ state, task: getTask(state, parseTaskId('2'))! });
    expect(details).toContain('#2 [pending] Plan food');
    expect(details).toContain('Owner: me');
    expect(details).toContain('Blocked by: #1');
    const taskOne = formatTaskDetails({ state, task: getTask(state, parseTaskId('1'))! });
    expect(taskOne).toContain('Active form: Choosing a date');
    expect(taskOne).toContain('Blocks: #2');
  });

  test('context reminder lists tasks and open blockers', () => {
    expect(tasksContext(buildTasks([{ subject: 'A' }]))).toContain('#1 [pending] A');
    let state = buildTasks([{ subject: 'A' }, { subject: 'B' }]);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1'] }).state;
    expect(tasksContext(state)).toContain('#2 [pending] B · blocked by #1');
  });
});

describe('task UI rendering', () => {
  test('renders tree prefix, status glyphs, and styling', () => {
    const { theme, fgCalls, styleCalls } = taskTheme();
    const state = buildTasks([
      { subject: 'Plan the food', status: 'pending' },
      { subject: 'Choose a date', status: 'in_progress', activeForm: 'Choosing a date' },
      { subject: 'Send invitations', status: 'completed' },
    ]);
    const lines = renderTaskLines(listTasks(state), 80, theme);
    expect(lines).toHaveLength(3);
    expect(strip(lines[0]!)).toStartWith('└  □ Plan the food');
    expect(strip(lines[1]!)).toStartWith('   ■ Choose a date');
    expect(strip(lines[2]!)).toStartWith('   ✔ Send invitations');
    expect(lines[0]!.startsWith('\x1b[38;5;2m└  \x1b[39m')).toBe(true);
    expect(lines[1]).toContain('\x1b[1mChoose a date\x1b[22m');
    expect(lines[2]).toContain('\x1b[9m');
    expect(fgCalls).toContain('dim');
    expect(fgCalls).toContain('muted');
    expect(fgCalls).toContain('accent');
    expect(fgCalls).toContain('success');
    expect(styleCalls).toContain('bold');
    expect(styleCalls).toContain('strikethrough');
  });

  test('appends open blocker suffix only to pending tasks', () => {
    const { theme } = taskTheme();
    let state = buildTasks([{ subject: 'A' }, { subject: 'B' }, { subject: 'C', status: 'in_progress' }]);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1', '3'] }).state;
    state = updateTask(state, { taskId: parseTaskId('3'), addBlockedBy: ['1'] }).state;
    const lines = renderTaskLines(listTasks(state), 120, theme);
    expect(strip(lines[1]!)).toContain('› blocked by #1, #3');
    expect(strip(lines[2]!)).not.toContain('blocked by');
  });

  test('caps visible tasks at eight, prioritizes active work, and shows a summary row', () => {
    const { theme } = taskTheme();
    const subjects: Array<{ subject: string; status?: Task['status'] }> = [];
    subjects.push({ subject: 'Done one', status: 'completed' });
    subjects.push({ subject: 'Done two', status: 'completed' });
    for (let i = 0; i < 8; i++) subjects.push({ subject: `Pending ${i + 1}` });
    subjects.push({ subject: 'Active one', status: 'in_progress' });
    subjects.push({ subject: 'Active two', status: 'in_progress' });
    const state = buildTasks(subjects);
    const lines = renderTaskLines(listTasks(state), 80, theme);
    expect(lines).toHaveLength(MAX_VISIBLE_TASKS + 1);
    expect(strip(lines[0]!)).toContain('Active one');
    expect(strip(lines[1]!)).toContain('Active two');
    expect(strip(lines[2]!)).toContain('Pending 1');
    expect(strip(lines[7]!)).toContain('Pending 6');
    expect(strip(lines[8]!)).toBe('   … +4 more (2 done/2 open)');
    const rendered = lines.map(strip).join('\n');
    expect(rendered).not.toContain('Done one');
    expect(rendered).not.toContain('Pending 7');
  });

  test('prefers the most recent completed tasks when completed tasks overflow', () => {
    const { theme } = taskTheme();
    const subjects: Array<{ subject: string; status?: Task['status'] }> = [{ subject: 'Active', status: 'in_progress' }];
    subjects.push({ subject: 'Pending' });
    for (let i = 1; i <= 7; i++) subjects.push({ subject: `Done ${i}`, status: 'completed' });
    const state = buildTasks(subjects);
    const lines = renderTaskLines(listTasks(state), 80, theme);
    expect(lines).toHaveLength(MAX_VISIBLE_TASKS + 1);
    const rendered = lines.map(strip).join('\n');
    expect(rendered).toContain('Done 7');
    expect(rendered).not.toContain('Done 1');
    expect(strip(lines[8]!)).toBe('   … +1 more (1 done/0 open)');
  });

  test('fits lines to narrow widths and handles non-positive widths', () => {
    const { theme } = taskTheme();
    const state = buildTasks([
      { subject: 'A very long task subject that keeps going and going', status: 'in_progress' },
      { subject: 'Another long pending task with a blocked suffix' },
    ]);
    const withBlocker = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1'] }).state;
    const tasksList = listTasks(withBlocker);
    expect(renderTaskLines(tasksList, 0, theme)).toEqual([]);
    expect(renderTaskLines(tasksList, -5, theme)).toEqual([]);
    expect(renderTaskLines([], 80, theme)).toEqual([]);
    for (const width of [10, 25, 80]) {
      const lines = renderTaskLines(tasksList, width, theme);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  test('sanitizes control characters and newlines in subjects', () => {
    const { theme } = taskTheme();
    const state = buildTasks([
      { subject: 'Bad\x1b[31m title\nwith\tbreaks' },
      { subject: 'Active\x07\x08 task', status: 'in_progress' },
    ]);
    const lines = renderTaskLines(listTasks(state), 80, theme);
    expect(lines).toHaveLength(2);
    const plain = lines.map(strip).join('\n');
    expect(plain).not.toContain('\nwith');
    expect(plain).not.toContain('\x1b');
    expect(plain).not.toContain('\x07');
    expect(plain).toContain('Bad title with breaks');
    expect(plain).toContain('Active task');
  });

  test('widget component reads current tasks and exposes dispose', () => {
    const { theme } = taskTheme();
    let tasksList = listTasks(buildTasks([{ subject: 'First' }]));
    const widget = createTaskWidget({ read: () => tasksList, theme });
    expect(strip(widget.render(80)[0]!)).toContain('First');
    tasksList = listTasks(buildTasks([{ subject: 'Second', status: 'in_progress' }]));
    expect(strip(widget.render(80)[0]!)).toContain('Second');
    widget.invalidate();
    widget.dispose();
  });

  test('footer status text reflects visibility and completion counts', () => {
    expect(taskStatusText({ tasks: [], visible: true })).toBeUndefined();
    const pending = buildTasks([{ subject: 'A' }, { subject: 'B' }]).tasks;
    expect(taskStatusText({ tasks: pending, visible: true })).toBe('Alt+T to hide tasks');
    expect(taskStatusText({ tasks: pending, visible: false })).toBe('2 tasks · Alt+T to show');
    const mixed = buildTasks([{ subject: 'A', status: 'completed' }, { subject: 'B' }]).tasks;
    expect(taskStatusText({ tasks: mixed, visible: false })).toBe('1/2 tasks · Alt+T to show');
  });

  test('renders plain lines without ANSI codes for RPC hosts', () => {
    let state = buildTasks([
      { subject: 'Choose a date', status: 'in_progress' },
      { subject: 'Plan\x1b[31m food\nlist', status: 'pending' },
      { subject: 'Send invites', status: 'completed' },
    ]);
    state = updateTask(state, { taskId: parseTaskId('2'), addBlockedBy: ['1', '3'] }).state;
    const lines = renderPlainTaskLines(listTasks(state));
    expect(lines).toEqual([
      '■ Choose a date',
      '□ Plan food list › blocked by #1',
      '✔ Send invites',
    ]);
    for (const line of lines) expect(line).not.toContain('\x1b');
    expect(renderPlainTaskLines([])).toEqual([]);

    const many = buildTasks(Array.from({ length: 10 }, (_, i) => ({ subject: `Task ${i + 1}` })));
    const capped = renderPlainTaskLines(listTasks(many));
    expect(capped).toHaveLength(MAX_VISIBLE_TASKS + 1);
    expect(capped.at(-1)).toBe('… +2 more (0 done/2 open)');
  });

  test('tool call and result renderers stay compact', () => {
    const { theme } = taskTheme();
    const create = renderTaskCreateCall({ subject: 'Run tests', activeForm: 'Running tests' }, theme);
    expect(strip(create.render(80).join('\n'))).toContain('task_create');
    expect(strip(create.render(80).join('\n'))).toContain('Run tests');
    const update = renderTaskUpdateCall({ taskId: '2', status: 'completed', owner: 'me' }, theme);
    expect(strip(update.render(80).join('\n'))).toContain('task_update #2');
    expect(strip(update.render(80).join('\n'))).toContain('status completed');
    expect(strip(renderTaskGetCall({ taskId: '3' }, theme).render(80).join('\n'))).toContain('task_get #3');
    expect(strip(renderTaskListCall({}, theme).render(80).join('\n'))).toContain('task_list');
    const result = renderTaskToolResult(
      { content: [{ type: 'text', text: 'Created task #1: Run tests' }], details: undefined },
      theme,
    );
    expect(strip(result.render(80).join('\n'))).toContain('Created task #1: Run tests');
  });
});

function extensionHarness(options: { hasUI?: boolean; mode?: string; branch?: unknown[]; withWorkingTimer?: boolean } = {}) {
  const commands = new Map<string, any>();
  const tools = new Map<string, any>();
  const shortcuts = new Map<string, any>();
  const handlers = new Map<string, any[]>();
  const entries: any[] = options.branch ?? [];
  const widgetCalls: Array<{ key: string; content: unknown; options?: unknown }> = [];
  const statuses: Array<{ key: string; text: string | undefined }> = [];
  const workingMessages: Array<string | undefined> = [];
  const notifications: Array<{ message: string; type?: string }> = [];
  const { theme } = taskTheme();
  const pi = {
    registerCommand: (name: string, command: any) => commands.set(name, command),
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerShortcut: (key: string, shortcut: any) => shortcuts.set(String(key), shortcut),
    on: (event: string, handler: any) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    appendEntry: (customType: string, data: unknown) => {
      entries.push({ type: 'custom', customType, data: structuredClone(data) });
    },
  };
  tasks(pi as never);
  if (options.withWorkingTimer) workingTimer(pi as never);

  const ctx = {
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? 'tui',
    ui: {
      setWidget: (key: string, content: unknown, widgetOptions?: unknown) => {
        widgetCalls.push({ key, content, options: widgetOptions });
      },
      setStatus: (key: string, text: string | undefined) => {
        statuses.push({ key, text });
      },
      setWorkingMessage: (text?: string) => {
        workingMessages.push(text);
      },
      notify: (message: string, type?: string) => {
        notifications.push({ message, type });
      },
      theme,
    },
    sessionManager: { getBranch: () => entries },
    isIdle: () => true,
    hasPendingMessages: () => false,
  };

  const emit = async (event: string, payload: Record<string, unknown> = {}) => {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) {
      const value = await handler({ type: event, ...payload }, ctx);
      if (value !== undefined) result = value;
    }
    return result;
  };

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Missing tool ${name}`);
    return tool.execute('call-1', args, undefined, undefined, ctx);
  };

  const runCommand = async (args: string) => {
    const command = commands.get('tasks');
    if (!command) throw new Error('Missing /tasks command');
    await command.handler(args, ctx);
  };

  const latestState = () => {
    const entry = entries.findLast(item => item.type === 'custom' && item.customType === TASKS_ENTRY);
    return entry?.data as TaskState | undefined;
  };

  return {
    pi,
    ctx,
    commands,
    tools,
    shortcuts,
    handlers,
    entries,
    widgetCalls,
    statuses,
    workingMessages,
    notifications,
    emit,
    callTool,
    runCommand,
    latestState,
    theme,
  };
}

describe('tasks extension', () => {
  test('registers the four tools, /tasks command, and Alt+T shortcut', () => {
    const h = extensionHarness();
    expect([...h.tools.keys()].sort()).toEqual(['task_create', 'task_get', 'task_list', 'task_update']);
    expect(h.commands.has('tasks')).toBe(true);
    expect(h.shortcuts.has('alt+t')).toBe(true);
    expect(h.commands.get('tasks').getArgumentCompletions('sh')).toEqual([{ value: 'show', label: 'show' }]);
  });

  test('tool calls mutate state, persist entries, and update the widget and footer', async () => {
    const h = extensionHarness();
    await h.emit('session_start');

    const created = await h.callTool('task_create', {
      subject: 'Write tests',
      activeForm: 'Writing tests',
      metadata: { area: 'qa' },
    });
    expect(created.content[0].text).toBe('Created task #1: Write tests');
    expect(h.latestState()!.tasks).toHaveLength(1);
    expect(h.latestState()!.tasks[0]!.metadata).toEqual({ area: 'qa' });
    expect(h.statuses.at(-1)).toEqual({ key: 'pi-qol-tasks', text: 'Alt+T to hide tasks' });
    expect(h.widgetCalls.at(-1)!.options).toEqual({ placement: 'aboveEditor' });
    expect(typeof h.widgetCalls.at(-1)!.content).toBe('function');

    const updated = await h.callTool('task_update', { taskId: '1', status: 'in_progress' });
    expect(updated.content[0].text).toBe('Updated task #1: status in_progress.');
    expect(h.latestState()!.tasks[0]!.status).toBe('in_progress');

    const got = await h.callTool('task_get', { taskId: '1' });
    expect(got.content[0].text).toContain('#1 [in_progress] Write tests');
    expect(got.content[0].text).toContain('Active form: Writing tests');
    expect(got.content[0].text).toContain('Metadata: {"area":"qa"}');

    const listed = await h.callTool('task_list', {});
    expect(listed.content[0].text).toContain('Tasks (1 open, 0 done):');

    const completed = await h.callTool('task_update', { taskId: '1', status: 'completed' });
    expect(completed.content[0].text).toBe('Updated task #1: status completed.');
    expect((await h.callTool('task_list', {})).content[0].text).toContain('Tasks (0 open, 1 done):');

    await expect(h.callTool('task_get', { taskId: '9' })).rejects.toThrow(/not found/);
    await expect(h.callTool('task_update', { taskId: 'x', status: 'completed' })).rejects.toThrow(/Invalid task id/);
    await expect(h.callTool('task_update', { taskId: '1', status: 'deleted' })).resolves.toMatchObject({
      content: [{ type: 'text', text: 'Deleted task #1.' }],
    });
  });

  test('widget factory renders live state and re-renders on updates', async () => {
    const h = extensionHarness();
    await h.emit('session_start');
    await h.callTool('task_create', { subject: 'First task' });
    const factory = h.widgetCalls.at(-1)!.content as (tui: unknown, theme: Theme) => { render(width: number): string[] };
    let renders = 0;
    const component = factory({ requestRender: () => { renders++; } }, h.theme);
    expect(strip(component.render(80)[0]!)).toContain('First task');
    await h.callTool('task_update', { taskId: '1', status: 'in_progress' });
    expect(renders).toBe(1);
    expect(strip(component.render(80)[0]!)).toContain('■');
  });

  test('restores state on session_start and session_tree and clears on shutdown', async () => {
    const state = buildTasks([{ subject: 'Persisted task' }]);
    const branch = [{ type: 'custom', customType: TASKS_ENTRY, data: state }];
    const h = extensionHarness({ branch });
    await h.emit('session_start');
    expect((await h.callTool('task_list', {})).content[0].text).toContain('Persisted task');
    expect(h.statuses.at(-1)!.text).toBe('Alt+T to hide tasks');

    const other = buildTasks([{ subject: 'Branch task', status: 'in_progress' }]);
    branch.push({ type: 'custom', customType: TASKS_ENTRY, data: other });
    await h.emit('session_tree');
    expect((await h.callTool('task_list', {})).content[0].text).toContain('Branch task');

    await h.emit('session_shutdown');
    expect(h.widgetCalls.at(-1)!.content).toBeUndefined();
    expect(h.statuses.at(-1)!.text).toBeUndefined();
    expect(getWorkingLabel()).toBeUndefined();
  });

  test('auto-clears on agent_end and agent_settled only when every task is completed', async () => {
    const h = extensionHarness();
    await h.emit('session_start');
    await h.callTool('task_create', { subject: 'One' });
    await h.callTool('task_create', { subject: 'Two' });
    await h.callTool('task_update', { taskId: '1', status: 'completed' });
    await h.emit('agent_end');
    expect(h.latestState()!.tasks).toHaveLength(2);
    expect(h.latestState()!.tasks[1]!.status).toBe('pending');

    await h.callTool('task_update', { taskId: '2', status: 'in_progress' });
    await h.emit('agent_settled');
    expect(h.latestState()!.tasks).toHaveLength(2);

    await h.callTool('task_update', { taskId: '2', status: 'completed' });
    await h.emit('agent_end');
    expect(h.latestState()!.tasks).toEqual([]);
    expect(h.widgetCalls.at(-1)!.content).toBeUndefined();
    expect(h.statuses.at(-1)!.text).toBeUndefined();
    expect((await h.callTool('task_list', {})).content[0].text).toBe('No tasks.');

    await h.callTool('task_create', { subject: 'Three' });
    await h.callTool('task_update', { taskId: '1', status: 'completed' });
    await h.emit('agent_settled');
    expect(h.latestState()!.tasks).toEqual([]);
  });

  test('injects hidden task context only while tasks exist and removes old reminders', async () => {
    const h = extensionHarness();
    await h.emit('session_start');
    const userMessage = { role: 'user', content: 'Hello' };
    expect(await h.emit('context', { messages: [userMessage] })).toBeUndefined();

    await h.callTool('task_create', { subject: 'First' });
    await h.callTool('task_create', { subject: 'Second' });
    await h.callTool('task_update', { taskId: '2', addBlockedBy: ['1'] });
    const result = await h.emit('context', {
      messages: [
        { role: 'custom', customType: TASKS_ENTRY, display: false, content: 'old reminder' },
        userMessage,
      ],
    }) as { messages: Array<Record<string, unknown>> };
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]!.role).toBe('custom');
    expect(result.messages[0]!.customType).toBe(TASKS_ENTRY);
    expect(result.messages[0]!.display).toBe(false);
    expect(result.messages[0]!.content).toContain('#1 [pending] First');
    expect(result.messages[0]!.content).toContain('#2 [pending] Second · blocked by #1');
    expect(result.messages[1]).toBe(userMessage);

    await h.runCommand('clear');
    expect(await h.emit('context', { messages: [userMessage] })).toBeUndefined();
  });

  test('Alt+T toggles visibility and /tasks handles show, hide, list, clear, and errors', async () => {
    const h = extensionHarness();
    await h.emit('session_start');

    await h.runCommand('');
    expect(h.notifications.at(-1)).toEqual({ message: 'No tasks.', type: 'info' });
    await h.shortcuts.get('alt+t').handler(h.ctx);

    await h.callTool('task_create', { subject: 'One' });
    await h.callTool('task_update', { taskId: '1', status: 'completed' });
    await h.callTool('task_create', { subject: 'Two' });
    expect(h.statuses.at(-1)!.text).toBe('Alt+T to hide tasks');

    await h.shortcuts.get('alt+t').handler(h.ctx);
    expect(h.widgetCalls.at(-1)!.content).toBeUndefined();
    expect(h.statuses.at(-1)!.text).toBe('1/2 tasks · Alt+T to show');
    await h.shortcuts.get('alt+t').handler(h.ctx);
    expect(typeof h.widgetCalls.at(-1)!.content).toBe('function');
    expect(h.statuses.at(-1)!.text).toBe('Alt+T to hide tasks');

    await h.runCommand('hide');
    expect(h.statuses.at(-1)!.text).toBe('1/2 tasks · Alt+T to show');
    await h.runCommand('show');
    expect(h.statuses.at(-1)!.text).toBe('Alt+T to hide tasks');

    await h.runCommand('list');
    expect(h.notifications.at(-1)!.message).toContain('Tasks (1 open, 1 done):');

    await h.runCommand('clear');
    expect(h.notifications.at(-1)).toEqual({ message: 'Tasks cleared.', type: 'info' });
    expect(h.latestState()!.tasks).toEqual([]);
    await h.runCommand('clear');
    expect(h.notifications.at(-1)).toEqual({ message: 'No tasks.', type: 'info' });

    await h.runCommand('bogus');
    expect(h.notifications.at(-1)!.type).toBe('error');
    expect(h.notifications.at(-1)!.message).toContain('Usage: /tasks');
  });

  test('activeForm drives the working message when working-timer is disabled', async () => {
    const h = extensionHarness();
    await h.emit('session_start');
    await h.callTool('task_create', { subject: 'Fallback subject' });
    await h.callTool('task_create', { subject: 'Run tests', activeForm: 'Running unit tests' });
    await h.callTool('task_update', { taskId: '2', status: 'in_progress' });
    expect(getWorkingLabel()).toBe('Running unit tests');

    await h.emit('agent_start');
    expect(h.workingMessages.at(-1)).toBe('Running unit tests');
    await h.callTool('task_update', { taskId: '2', activeForm: 'Testing changes' });
    expect(h.workingMessages.at(-1)).toBe('Testing changes');
    await h.callTool('task_update', { taskId: '2', activeForm: '' });
    expect(h.workingMessages.at(-1)).toBe('Run tests');
    await h.callTool('task_update', { taskId: '2', status: 'completed' });
    expect(getWorkingLabel()).toBeUndefined();
    expect(h.workingMessages.at(-1)).toBeUndefined();
    await h.callTool('task_update', { taskId: '1', status: 'in_progress' });
    expect(h.workingMessages.at(-1)).toBe('Fallback subject');
    await h.emit('agent_end');
    expect(h.workingMessages.at(-1)).toBeUndefined();
  });

  test('activeForm updates the working timer immediately and resets after the run', async () => {
    const h = extensionHarness({ withWorkingTimer: true });
    await h.emit('session_start');
    await h.callTool('task_create', { subject: 'Build', activeForm: 'Building project' });
    await h.callTool('task_update', { taskId: '1', status: 'in_progress' });
    await h.emit('agent_start');
    expect(h.workingMessages.at(-1)).toStartWith('Building project (');

    await h.callTool('task_update', { taskId: '1', activeForm: 'Running tests' });
    expect(h.workingMessages.at(-1)).toStartWith('Running tests (');
    await h.callTool('task_update', { taskId: '1', status: 'completed' });
    expect(h.workingMessages.at(-1)).toStartWith('Working for ');
    await h.emit('agent_end');
    expect(h.workingMessages.at(-1)).toBeUndefined();
  });

  test('headless contexts work without touching UI methods', async () => {
    const h = extensionHarness({ hasUI: false, mode: 'print' });
    await h.emit('session_start');
    await h.callTool('task_create', { subject: 'Headless task' });
    expect(h.latestState()!.tasks).toHaveLength(1);
    expect(h.widgetCalls).toHaveLength(0);
    expect(h.statuses).toHaveLength(0);
    expect(h.workingMessages).toHaveLength(0);
  });

  test('tools return schema-valid structured task snapshots in details', async () => {
    const h = extensionHarness();
    await h.emit('session_start');

    const first = await h.callTool('task_create', {
      subject: 'Choose a date',
      activeForm: 'Choosing a date',
    });
    expect(Value.Check(TaskToolDetailsSchema, first.details)).toBe(true);
    expect(first.details).toEqual({
      version: 1,
      action: 'create',
      taskId: '1',
      tasks: [
        {
          id: '1',
          subject: 'Choose a date',
          status: 'pending',
          activeForm: 'Choosing a date',
          blocks: [],
          blockedBy: [],
        },
      ],
    });

    await h.callTool('task_create', { subject: 'Plan food' });
    const linked = await h.callTool('task_update', {
      taskId: '2',
      addBlockedBy: ['1'],
      owner: 'agent',
    });
    expect(Value.Check(TaskToolDetailsSchema, linked.details)).toBe(true);
    expect(linked.details.action).toBe('update');
    expect(linked.details.taskId).toBe('2');
    expect(linked.details.tasks[1]).toMatchObject({ id: '2', owner: 'agent', blockedBy: ['1'] });

    const doneOne = await h.callTool('task_update', { taskId: '1', status: 'completed' });
    expect(doneOne.details.tasks[1].blockedBy).toEqual([]);

    const got = await h.callTool('task_get', { taskId: '2' });
    expect(Value.Check(TaskToolDetailsSchema, got.details)).toBe(true);
    expect(got.details.action).toBe('get');
    expect(got.details.taskId).toBe('2');
    expect(got.details.tasks).toHaveLength(2);

    const listed = await h.callTool('task_list', {});
    expect(Value.Check(TaskToolDetailsSchema, listed.details)).toBe(true);
    expect(listed.details.action).toBe('list');
    expect(listed.details.taskId).toBeUndefined();
    expect(listed.details.tasks).toHaveLength(2);

    const deleted = await h.callTool('task_update', { taskId: '2', status: 'deleted' });
    expect(Value.Check(TaskToolDetailsSchema, deleted.details)).toBe(true);
    expect(deleted.details.action).toBe('delete');
    expect(deleted.details.taskId).toBe('2');
    expect(deleted.details.tasks.map((task: { id: string }) => task.id)).toEqual(['1']);
  });

  test('RPC mode emits plain string[] widget lines on every update and clears on reset', async () => {
    const h = extensionHarness({ hasUI: true, mode: 'rpc' });
    await h.emit('session_start');

    await h.callTool('task_create', { subject: 'Choose a date' });
    expect(h.widgetCalls.at(-1)).toEqual({
      key: 'pi-qol-tasks',
      content: ['□ Choose a date'],
      options: { placement: 'aboveEditor' },
    });

    await h.callTool('task_create', { subject: 'Plan food' });
    await h.callTool('task_update', { taskId: '1', status: 'in_progress' });
    await h.callTool('task_update', { taskId: '2', addBlockedBy: ['1'] });
    expect(h.widgetCalls.at(-1)!.content).toEqual([
      '■ Choose a date',
      '□ Plan food › blocked by #1',
    ]);

    await h.callTool('task_update', { taskId: '1', status: 'completed' });
    await h.callTool('task_update', { taskId: '2', status: 'completed' });
    expect(h.widgetCalls.at(-1)!.content).toEqual(['✔ Choose a date', '✔ Plan food']);

    await h.emit('agent_end');
    expect(h.widgetCalls.at(-1)!.content).toBeUndefined();
  });
});

describe('working label helper', () => {
  test('normalizes to one line, truncates, and notifies listeners on change only', () => {
    const seen: Array<string | undefined> = [];
    const unsubscribe = subscribeWorkingLabel(label => seen.push(label));
    setWorkingLabel('  Running\nunit\t\ttests  ');
    expect(getWorkingLabel()).toBe('Running unit tests');
    setWorkingLabel('Running unit tests');
    expect(seen).toEqual(['Running unit tests']);
    const long = 'x'.repeat(80);
    setWorkingLabel(long);
    expect(getWorkingLabel()!.length).toBe(60);
    expect(getWorkingLabel()!.endsWith('…')).toBe(true);
    setWorkingLabel('   ');
    expect(getWorkingLabel()).toBeUndefined();
    expect(seen.at(-1)).toBeUndefined();
    unsubscribe();
    setWorkingLabel('Ignored');
    expect(seen).toHaveLength(3);
  });
});
