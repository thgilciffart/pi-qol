# Task reference

Tasks are a Claude Code–style checklist for the current session. The agent creates and updates tasks with tools, and Pi shows the open list above the editor.

Use tasks for genuinely long-running, complex, multi-phase work (such as multi-file features, refactors, migrations, or audit-and-fix workflows) or when you explicitly ask for a task list. Skip them for Q&A, searches, reading/comparing files, quick checks, test runs, and small 1–2 file edits.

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

While tasks exist and the agent runs, the widget shows a live Braille spinner header with elapsed time and live output tokens, attached directly to the task tree above the editor (hiding Pi's duplicate border `Working for …` indicator until tasks finish or are hidden with Alt+T; when no tasks exist, Pi's normal border timer stays shown):

```text
⠋ Comparing Saturday weather & park availability… (14s · ↓ 1.4k tokens · Alt+T to hide)
├  Planning (0/2)
│  ■ Choose a date, time, and location for the picnic
│  □ Plan the food and drink list › blocked by #1
└  Logistics (1/1)
   ✔ Prepare gear and send invitations
```

When no tasks have a `group`, the list renders as a single flat tree (`└  ■ …`, `   □ …`, `   ✔ …`). When tasks set `group`, they appear under section headers with `(done/total)` counts.

The live header summarizes what the agent is doing with **zero extra model calls**:
1. Active tool call (for example `Reading tasks/ui.ts…`, `Editing ui.ts…`, `Running bun test…`),
2. Latest short heading (`**Heading**` or `### Heading`) streamed in the model's thinking block,
3. Active task's `activeForm` (or `subject`),
4. Phase fallback (`Thinking…`, `Responding…`, `Working…`).

| Status | Glyph | Style |
| --- | --- | --- |
| `in_progress` | `■` | Accent color, bold subject |
| `pending` | `□` | Muted glyph, normal subject, dim `› blocked by #1, #2` when incomplete tasks block it |
| `completed` | `✔` | Success color, dim strikethrough subject |

Subjects and group headers are flattened to one line and stripped of terminal controls. Every line fits the widget width, and total rows never exceed 10 (including the live header and any `… +N more (done/open)` overflow row).

When idle with open tasks, the top row shows `Tasks (done/total · Alt+T to hide)`. When idle with no tasks (or hidden via Alt+T), the widget disappears without adding anything to the status line.

## Model tools

| Tool | Parameters | Behavior |
| --- | --- | --- |
| `task_create` | `subject`, optional `description`, `group`, `activeForm`, `metadata` | Creates a pending task with the next sequential id (`"1"`, `"2"`, ...). |
| `task_update` | `taskId`, optional `status`, `subject`, `description`, `group`, `activeForm`, `owner`, `addBlocks`, `addBlockedBy`, `metadata` | Updates fields, status, group, dependencies, or metadata. `status: "deleted"` removes the task. |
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

When the list is empty, Pi appends a hidden tracking hint to the user request. Tool results record task changes without rewriting earlier messages, so providers can reuse the cached conversation prefix. After compaction or branch restoration, Pi supplies a fresh snapshot of any remaining tasks and open blockers.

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
