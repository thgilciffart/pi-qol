import { listTasks, type TaskState } from './model.ts';

export const TASK_CREATE_DESCRIPTION =
  'Create a task in the shared task list to track one unit of work. ' +
  'Use tasks for multi-step work (3 or more steps) or when the user asks for a task list. Skip them for trivial single-step requests. ' +
  'Give a short imperative subject, an optional group header when organizing tasks into phases, and an activeForm in present continuous (for example "Running unit tests"). New tasks start pending.';

export const TASK_UPDATE_DESCRIPTION =
  'Update a task by id. Set status to in_progress before starting it, completed as soon as it is done, or deleted to remove it and clear its references. ' +
  'Supports changing subject, description, group, activeForm, owner, dependencies (addBlocks, addBlockedBy), and metadata (shallow merge; a null value deletes the key). ' +
  'Dependencies must not form cycles or block the task itself. Do not start a task that is blocked by an incomplete task.';

export const TASK_GET_DESCRIPTION =
  'Get one task by id: subject, description, status, active form, owner, dependencies, open blockers, and metadata.';

export const TASK_LIST_DESCRIPTION =
  'List all tasks with their ids, statuses, subjects, and open blockers.';

export const TASK_CREATE_SNIPPET = 'task_create: add a task to the shared task list.';
export const TASK_UPDATE_SNIPPET =
  'task_update: change a task status, fields, or dependencies; status deleted removes it.';
export const TASK_GET_SNIPPET = 'task_get: read one task by id.';
export const TASK_LIST_SNIPPET = 'task_list: list tasks with status and open blockers.';

export const TASK_PROMPT_GUIDELINES: readonly string[] = [
  'Use the task tools for multi-step work (3 or more steps) or when the user asks for a task list. Skip them for trivial single-step questions.',
  'Mark a task in_progress with task_update before starting it, and completed as soon as it is done. Keep one task in_progress at a time when possible.',
  'Give each task a short imperative subject, and an activeForm in present continuous (for example "Running unit tests") describing what is happening while it is in progress. Use optional group headers (such as "Planning" or "Verification") when a larger list benefits from sections.',
  'Use addBlocks or addBlockedBy for dependencies, and do not start a task while an incomplete task blocks it. Delete stale tasks with status deleted instead of leaving them pending.',
  'When every task is completed, the task list clears automatically at the end of the turn.',
];

/** Hidden context reminder injected only while tasks exist. */
export function tasksContext(state: TaskState): string {
  const lines = [
    'Current session task list. Keep it current with task_update: mark a task in_progress before starting it and completed as soon as it is done.',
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
