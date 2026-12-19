import type { AgentToolResult, Theme } from '@earendil-works/pi-coding-agent';
import { Text, truncateToWidth, type Component } from '@earendil-works/pi-tui';
import { sanitizeInline } from '../status-line/sanitize.ts';
import { describeTaskUpdate } from './commands.ts';
import type { TaskCreateParams, TaskGetParams, TaskListParams, TaskUpdateParams } from './schema.ts';
import type { Task } from './model.ts';

export const TASKS_WIDGET_KEY = 'pi-qol-tasks';
export const TASKS_STATUS_KEY = 'pi-qol-tasks';
export const MAX_VISIBLE_TASKS = 8;

const TREE_FIRST = '└  ';
const TREE_REST = '   ';

function renderTaskLine(task: Task, index: number, theme: Theme): string {
  const prefix = index === 0 ? theme.fg('dim', TREE_FIRST) : TREE_REST;
  const subject = sanitizeInline(task.subject, false);
  switch (task.status) {
    case 'in_progress':
      return `${prefix}${theme.fg('accent', '■')} ${theme.bold(subject)}`;
    case 'pending': {
      const blockers = task.blockedBy.map(id => `#${id}`).join(', ');
      const suffix = blockers ? theme.fg('dim', ` › blocked by ${blockers}`) : '';
      return `${prefix}${theme.fg('muted', '□')} ${subject}${suffix}`;
    }
    case 'completed':
      return `${prefix}${theme.fg('success', '✔')} ${theme.strikethrough(theme.fg('dim', subject))}`;
    default: {
      const _exhaustive: never = task.status;
      return _exhaustive;
    }
  }
}

function selectVisibleTasks(tasks: readonly Task[]): { visible: Task[]; hidden: Task[] } {
  if (tasks.length <= MAX_VISIBLE_TASKS) {
    return { visible: [...tasks], hidden: [] };
  }
  const inProgress = tasks.filter(task => task.status === 'in_progress');
  const pending = tasks.filter(task => task.status === 'pending');
  const completed = tasks.filter(task => task.status === 'completed').reverse();
  const ordered = [...inProgress, ...pending, ...completed];
  return {
    visible: ordered.slice(0, MAX_VISIBLE_TASKS),
    hidden: ordered.slice(MAX_VISIBLE_TASKS),
  };
}

/** Plain text lines (no ANSI escapes) for non-TUI hosts such as Pi RPC mode. */
export function renderPlainTaskLines(tasks: readonly Task[]): string[] {
  if (tasks.length === 0) return [];
  const { visible, hidden } = selectVisibleTasks(tasks);
  const lines: string[] = [];
  for (const task of visible) {
    const subject = sanitizeInline(task.subject, false);
    switch (task.status) {
      case 'in_progress':
        lines.push(`■ ${subject}`);
        break;
      case 'pending': {
        const blockers = task.blockedBy.map(id => `#${id}`).join(', ');
        lines.push(`□ ${subject}${blockers ? ` › blocked by ${blockers}` : ''}`);
        break;
      }
      case 'completed':
        lines.push(`✔ ${subject}`);
        break;
      default: {
        const _exhaustive: never = task.status;
        void _exhaustive;
      }
    }
  }
  if (hidden.length > 0) {
    const done = hidden.filter(task => task.status === 'completed').length;
    const open = hidden.length - done;
    lines.push(`… +${hidden.length} more (${done} done/${open} open)`);
  }
  return lines;
}

/** Per-frame render helper, so arguments stay positional to avoid per-line allocations. */
export function renderTaskLines(tasks: readonly Task[], width: number, theme: Theme): string[] {
  if (width <= 0 || tasks.length === 0) return [];
  const { visible, hidden } = selectVisibleTasks(tasks);
  const lines: string[] = [];
  for (const [index, task] of visible.entries()) {
    lines.push(renderTaskLine(task, index, theme));
  }
  if (hidden.length > 0) {
    const done = hidden.filter(task => task.status === 'completed').length;
    const open = hidden.length - done;
    lines.push(`${TREE_REST}${theme.fg('dim', `… +${hidden.length} more (${done} done/${open} open)`)}`);
  }
  return lines.map(line => truncateToWidth(line, width));
}

export function createTaskWidget({
  read,
  theme,
}: {
  read: () => readonly Task[];
  theme: Theme;
}): Component & { dispose(): void } {
  return {
    render(width: number): string[] {
      return renderTaskLines(read(), width, theme);
    },
    invalidate(): void {},
    dispose(): void {},
  };
}

export function taskStatusText({
  tasks,
  visible,
}: {
  tasks: readonly Task[];
  visible: boolean;
}): string | undefined {
  if (tasks.length === 0) return undefined;
  if (visible) return 'Alt+T to hide tasks';
  const done = tasks.filter(task => task.status === 'completed').length;
  if (done === 0) return `${tasks.length} tasks · Alt+T to show`;
  return `${done}/${tasks.length} tasks · Alt+T to show`;
}

function callTitle(name: string, theme: Theme): string {
  return theme.fg('toolTitle', theme.bold(`${name} `));
}

export function renderTaskCreateCall(args: TaskCreateParams, theme: Theme): Text {
  const subject = sanitizeInline(args.subject, false);
  let text = callTitle('task_create', theme) + theme.fg('muted', subject || '…');
  const activeForm = sanitizeInline(args.activeForm ?? '', false);
  if (activeForm) text += theme.fg('dim', ` · ${activeForm}`);
  return new Text(text, 0, 0);
}

export function renderTaskUpdateCall(args: TaskUpdateParams, theme: Theme): Text {
  let text = callTitle('task_update', theme) + theme.fg('accent', `#${args.taskId}`);
  const changes = describeTaskUpdate(args).map(change => sanitizeInline(change, false));
  if (changes.length > 0) text += theme.fg('dim', ` · ${changes.join(' · ')}`);
  return new Text(text, 0, 0);
}

export function renderTaskGetCall(args: TaskGetParams, theme: Theme): Text {
  return new Text(callTitle('task_get', theme) + theme.fg('accent', `#${args.taskId}`), 0, 0);
}

export function renderTaskListCall(_args: TaskListParams, theme: Theme): Text {
  return new Text(callTitle('task_list', theme) + theme.fg('muted', 'tasks'), 0, 0);
}

export function renderTaskToolResult(result: AgentToolResult<unknown>, theme: Theme): Text {
  const first = result.content[0];
  const text = first && first.type === 'text' ? first.text : '';
  return new Text(result.isError ? theme.fg('error', text) : text, 0, 0);
}
