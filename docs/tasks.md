# Task reference

Tasks are a Claude Code–style checklist for the current session. The agent creates and updates tasks with tools, and Pi shows the open list above the editor.

Use tasks for multi-step work (3 or more steps) or when you ask for a task list. Skip them for trivial single-step questions.

## Commands and keys

| Command | Behavior |
| --- | --- |
| `/tasks` | Shows or hides the task widget. Same as Alt+T. |
| `/tasks show` | Shows the task widget. |
| `/tasks hide` | Hides the task widget. |
| `/tasks list` | Shows the task ids, statuses, subjects, active forms, owners, and open blockers. |
| `/tasks clear` | Removes every task. |

Alt+T toggles the widget from the editor. Pi reserves Ctrl+T for thinking, so the task toggle is Alt+T.

## Widget

The task list appears above the editor:

```text
└  ■ Choose a date, time, and location for the picnic
   □ Plan the food and drink list › blocked by #1
   ✔ Prepare gear and send invitations
```

| Status | Glyph | Style |
| --- | --- | --- |
| `in_progress` | `■` | Accent color, bold subject |
| `pending` | `□` | Muted glyph, normal subject, dim `› blocked by #1, #2` when incomplete tasks block it |
| `completed` | `✔` | Success color, dim strikethrough subject |

The first line starts with a dim `└  ` tree connector and later lines are indented three spaces. Subjects are flattened to one line and stripped of terminal controls. Every line fits the widget width.

The widget shows at most 8 tasks and never takes more than 9 rows. When there are more than 8 tasks, it shows all `in_progress` tasks first, then `pending`, then the most recent `completed` tasks, and adds a dim `… +N more (done/open)` summary row.

When the task list is empty the widget disappears. The footer shows `Alt+T to hide tasks` while the widget is visible, or `1/3 tasks · Alt+T to show` while it is hidden.

## Model tools

| Tool | Parameters | Behavior |
| --- | --- | --- |
| `task_create` | `subject`, optional `description`, `activeForm`, `metadata` | Creates a pending task with the next sequential id (`"1"`, `"2"`, ...). |
| `task_update` | `taskId`, optional `status`, `subject`, `description`, `activeForm`, `owner`, `addBlocks`, `addBlockedBy`, `metadata` | Updates fields, status, dependencies, or metadata. `status: "deleted"` removes the task. |
| `task_get` | `taskId` | Returns one task with its details and open blockers. |
| `task_list` | none | Lists every task with ids, statuses, subjects, and open blockers. |

Statuses are `pending`, `in_progress`, and `completed`. `deleted` is accepted only by `task_update` and removes the task.

The agent marks a task `in_progress` before starting it and `completed` as soon as it is done. Give tasks an imperative `subject` and a present-continuous `activeForm`, such as `"Running unit tests"`, which is used in the working message.

`metadata` is shallow-merged on update. A `null` value deletes that key. If no keys remain, the metadata is removed.

### Dependencies

- `addBlocks: ["2"]` on task #1 makes task #1 block task #2.
- `addBlockedBy: ["1"]` on task #2 makes task #1 block task #2.
- Dependencies are stored in both directions, deduplicated, and checked for self-blocking and cycles before anything changes.
- `task_list`, `task_get`, the widget, and the context reminder show only blockers that still exist and are not `completed`.

Deleting a task removes its id from every other task's `blocks` and `blockedBy`.

## Persistence and automatic clearing

The task list is saved in `pi-qol-tasks` session entries and restored on session start, session tree navigation, and reload. Ephemeral chats keep it in memory with the rest of the session.

When every task is `completed`, the list clears automatically at the end of the turn (`agent_end` / `agent_settled`), matching Claude Code. If any task is still `pending` or `in_progress`, the list stays across turns and session reloads.

While tasks exist, a hidden context reminder with the current ids, statuses, subjects, and open blockers is prepended on every request, so compaction cannot make the agent lose track of open tasks. With no tasks, the reminder is omitted.

## Working message

While a task is `in_progress`, the working message uses its `activeForm`, or its subject when no active form is set. The label is flattened to one line and truncated to 60 characters.

- With the working timer on, the editor shows `Running unit tests (12s, esc to interrupt)` and updates as soon as the active form changes.
- With the working timer off (`/qol off working-timer`), the tasks feature sets the working message itself while the agent streams and clears it when the turn ends.
- With no `in_progress` task, the normal `Working for 12s (esc to interrupt)` message remains.

## RPC and host integration

Every task tool (`task_create`, `task_update`, `task_get`, `task_list`) returns a structured snapshot of the current list in `result.details`:

```json
{
  "version": 1,
  "action": "update",
  "taskId": "1",
  "tasks": [
    {
      "id": "1",
      "subject": "Choose a date",
      "status": "in_progress",
      "activeForm": "Choosing a date",
      "blocks": ["2"],
      "blockedBy": []
    }
  ]
}
```

`blockedBy` in `result.details.tasks` contains only incomplete blockers, so hosts such as T3 Code can project a checklist directly from `tool_execution_end` without replaying diffs or scraping prose.

Outside the terminal UI (such as Pi RPC mode), the `pi-qol-tasks` widget emits plain unstyled `string[]` lines through `setWidget` (and `undefined` when cleared or hidden), because Pi's RPC mode forwards string arrays rather than component factories.

## Disable

Run `/qol off tasks` to remove the tools, `/tasks` command, and Alt+T shortcut at the next reload.
