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

export const TASK_TRACKING_PROMPT = `<task_tracking>
Create tasks ONLY for genuinely long-running, complex, multi-phase work. Everything else: do it directly with no task tools.

DO NOT create tasks for:
- Answering questions, explaining code, or looking up facts — several questions in one message are still one lookup, not a task list
- Searching, reading, comparing, or summarizing files, however many files
- Running a check or test, or verifying current behavior
- Quick edits touching 1–2 files, including a small edit plus a test run

DO create tasks when:
- The user explicitly asks for a task list
- Work spans 3+ files or several phases: an end-to-end feature, a refactor into new modules, a cross-cutting migration, or an audit → fix → test workflow
- The request asks for multiple deliverables (code + docs + tests + verification) that each take real work

If it qualifies, your VERY FIRST action must be task_create — do not run commands, read files, or explore first. Then call task_update status=in_progress on the first task before working, and completed when done. Completed lists clear at turn end. Never start blocked tasks. When in doubt, do NOT create tasks.
</task_tracking>`;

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
