import { listTasks, type TaskState } from './model.ts';

export const TASK_CREATE_DESCRIPTION =
  'Add one pending task.';

export const TASK_UPDATE_DESCRIPTION =
  'Edit one task, its status or dependencies. No cycles or self-links.';

export const TASK_GET_DESCRIPTION =
  'Read task details by ID.';

export const TASK_LIST_DESCRIPTION =
  'List tasks and open blockers.';

export const TASK_CREATE_SNIPPET = 'Add a task to the shared task list.';
export const TASK_UPDATE_SNIPPET =
  'Change task status, fields, or dependencies; status deleted removes it.';
export const TASK_GET_SNIPPET = 'Read one task by id.';
export const TASK_LIST_SNIPPET = 'List tasks with status and open blockers.';

export const TASK_TRACKING_PROMPT =
  '<task_tracking>Your FIRST action must be task_create unless the user requests fewer than 3 distinct outcomes and no task list. Count each question, lookup or check separately. Create one task per outcome. For each: task_update in_progress → work → task_update completed. Completed lists clear at turn end. Never start blocked tasks.</task_tracking>';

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
