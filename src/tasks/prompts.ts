import { listTasks, type TaskState } from './model.ts';

export const TASK_CREATE_DESCRIPTION =
  'Add one pending task; one per phase.';

export const TASK_UPDATE_DESCRIPTION =
  'Update task: set in_progress before starting work, completed when done. Never start blocked tasks; lists clear at turn end.';

export const TASK_GET_DESCRIPTION =
  'Read task details by ID.';

export const TASK_LIST_DESCRIPTION =
  'List tasks and open blockers.';

export const TASK_CREATE_SNIPPET = 'Add a pending task.';
export const TASK_UPDATE_SNIPPET = 'Update task status.';
export const TASK_GET_SNIPPET = 'Read one task by id.';
export const TASK_LIST_SNIPPET = 'List tasks with status and open blockers.';

export const TASK_TRACKING_PROMPT =
  'task_create FIRST (before any tool) for: task list/tracking request, or 3+ file build/refactor/migrate/audit+fix. Skip Q&A, searches, reads, checks, small edits. Immediately task_update in_progress before work.';

/** Hidden context reminder injected only while tasks exist. */
export function tasksContext(state: TaskState): string {
  const lines = [
    'Session tasks. Keep current with task_update: in_progress before starting, completed when done.',
    'Never start a blocked task. The list clears automatically at turn end once all tasks are complete.',
  ];
  for (const task of listTasks(state)) {
    const parts = [`#${task.id} [${task.status}] ${task.subject}`];
    if (task.group) parts.push(`group: ${task.group}`);
    if (task.activeForm) parts.push(`active: ${task.activeForm}`);
    if (task.owner) parts.push(`owner: ${task.owner}`);
    if (task.blockedBy.length > 0) {
      parts.push(`blocked by ${task.blockedBy.map(id => `#${id}`).join(', ')}`);
    }
    lines.push(parts.join(' · '));
  }
  return lines.join('\n');
}
