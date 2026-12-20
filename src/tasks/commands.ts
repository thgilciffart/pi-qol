import { completions } from '../shared.ts';
import { listTasks, openBlockers, type Task, type TaskState } from './model.ts';
import type { TaskUpdateParams } from './schema.ts';

export type TasksCommand =
  | { kind: 'toggle' }
  | { kind: 'show' }
  | { kind: 'hide' }
  | { kind: 'list' }
  | { kind: 'clear' };

export const TASKS_COMMAND_WORDS: readonly string[] = ['show', 'hide', 'list', 'clear'];

export function parseTasksCommand(args: string): TasksCommand {
  const text = args.trim().toLowerCase();
  if (!text) return { kind: 'toggle' };
  switch (text) {
    case 'show':
      return { kind: 'show' };
    case 'hide':
      return { kind: 'hide' };
    case 'list':
      return { kind: 'list' };
    case 'clear':
      return { kind: 'clear' };
    default:
      throw new Error('Usage: /tasks [show|hide|list|clear]');
  }
}

export function tasksCompletions(prefix: string) {
  return completions(TASKS_COMMAND_WORDS, prefix.trimStart().toLowerCase());
}

function formatIds(ids: readonly string[]): string {
  return ids.map(id => `#${id}`).join(', ');
}

/** Human-readable list of the fields a task_update call changes. */
export function describeTaskUpdate(args: TaskUpdateParams): string[] {
  const changes: string[] = [];
  if (args.status !== undefined) changes.push(`status ${args.status}`);
  if (args.subject !== undefined) changes.push('subject');
  if (args.description !== undefined) changes.push('description');
  if (args.group !== undefined) {
    const group = args.group.trim();
    changes.push(group ? `group ${group}` : 'clear group');
  }
  if (args.activeForm !== undefined) changes.push('activeForm');
  if (args.owner !== undefined) changes.push(`owner ${args.owner.trim()}`);
  if (args.addBlocks && args.addBlocks.length > 0) changes.push(`blocks ${formatIds(args.addBlocks)}`);
  if (args.addBlockedBy && args.addBlockedBy.length > 0) {
    changes.push(`blocked by ${formatIds(args.addBlockedBy)}`);
  }
  if (args.metadata !== undefined) changes.push('metadata');
  return changes;
}

export function formatTaskList(state: TaskState): string {
  if (state.tasks.length === 0) return 'No tasks.';
  const tasks = listTasks(state);
  const done = tasks.filter(task => task.status === 'completed').length;
  const open = tasks.length - done;
  const lines = [`Tasks (${open} open, ${done} done):`];
  for (const task of tasks) {
    const parts = [`#${task.id} [${task.status}] ${task.subject}`];
    if (task.group) parts.push(`group: ${task.group}`);
    if (task.activeForm) parts.push(`active: ${task.activeForm}`);
    if (task.owner) parts.push(`owner: ${task.owner}`);
    if (task.blockedBy.length > 0) parts.push(`blocked by ${formatIds(task.blockedBy)}`);
    lines.push(parts.join(' · '));
  }
  return lines.join('\n');
}

export function formatTaskDetails({ state, task }: { state: TaskState; task: Task }): string {
  const lines = [`#${task.id} [${task.status}] ${task.subject}`];
  if (task.description) lines.push(`Description: ${task.description}`);
  if (task.group) lines.push(`Group: ${task.group}`);
  if (task.activeForm) lines.push(`Active form: ${task.activeForm}`);
  if (task.owner) lines.push(`Owner: ${task.owner}`);
  if (task.blocks.length > 0) lines.push(`Blocks: ${formatIds(task.blocks)}`);
  const blockers = openBlockers(state, task);
  if (blockers.length > 0) lines.push(`Blocked by: ${formatIds(blockers)}`);
  if (task.metadata && Object.keys(task.metadata).length > 0) {
    lines.push(`Metadata: ${JSON.stringify(task.metadata)}`);
  }
  return lines.join('\n');
}
