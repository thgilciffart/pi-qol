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

export const TASK_PROMPT_GUIDELINES: readonly string[] = [
  'Use task tools for multi-step work (3 or more steps) or when the user asks for a task list; skip trivial one-step requests.',
  'Mark a task in_progress with task_update before starting and completed as soon as done; keep one in_progress when possible.',
  'Give each task a short imperative subject and a present-continuous activeForm (e.g. "Running unit tests"); use optional group headers (e.g. "Planning") for phases.',
  'Use addBlocks or addBlockedBy for dependencies and never start a task blocked by an incomplete one; delete stale tasks with status deleted.',
  'When every task is completed, the list clears automatically at the end of the turn.',
];

/** Hidden context reminder injected only while tasks exist. */
export function tasksContext(state: TaskState): string {
  const lines = [
    'Session tasks. Keep current with task_update: in_progress before starting, completed when done.',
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
