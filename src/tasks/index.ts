import type {
  AgentToolResult,
  ContextEventResult,
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { Key, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import { getWorkingLabel, isWorkingTimerActive, setWorkingLabel } from '../working-label.ts';
import {
  describeTaskUpdate,
  formatTaskDetails,
  formatTaskList,
  parseTasksCommand,
  tasksCompletions,
} from './commands.ts';
import {
  activeTask,
  allTasksCompleted,
  clearTasks,
  createTask,
  getTask,
  listTasks,
  parseTaskId,
  readTaskState,
  taskToolDetails,
  updateTask,
  type TaskState,
  type TaskToolDetails,
} from './model.ts';
import {
  TASK_CREATE_DESCRIPTION,
  TASK_CREATE_SNIPPET,
  TASK_GET_DESCRIPTION,
  TASK_GET_SNIPPET,
  TASK_LIST_DESCRIPTION,
  TASK_LIST_SNIPPET,
  TASK_PROMPT_GUIDELINES,
  TASK_UPDATE_DESCRIPTION,
  TASK_UPDATE_SNIPPET,
  tasksContext,
} from './prompts.ts';
import {
  TaskCreateParamsSchema,
  TaskGetParamsSchema,
  TaskListParamsSchema,
  TaskUpdateParamsSchema,
} from './schema.ts';
import {
  TASKS_STATUS_KEY,
  TASKS_WIDGET_KEY,
  createTaskWidget,
  renderPlainTaskLines,
  renderTaskCreateCall,
  renderTaskGetCall,
  renderTaskListCall,
  renderTaskToolResult,
  renderTaskUpdateCall,
  taskStatusText,
} from './ui.ts';

export const TASKS_ENTRY = 'pi-qol-tasks';

function taskResult(text: string, details: TaskToolDetails): AgentToolResult<TaskToolDetails> {
  return { content: [{ type: 'text', text }], details };
}

export default function tasks(pi: ExtensionAPI): void {
  let state: TaskState = clearTasks();
  let visible = true;
  let widgetShown = false;
  let widgetTui: TUI | undefined;
  let streaming = false;
  let workingMessageOwned = false;

  function persist(): void {
    pi.appendEntry(TASKS_ENTRY, state);
  }

  function refreshUI(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    if (state.tasks.length === 0 || !visible) {
      ctx.ui.setWidget(TASKS_WIDGET_KEY, undefined);
      widgetShown = false;
      widgetTui = undefined;
    } else if (ctx.mode !== 'tui') {
      // Pi's RPC mode ignores component factories and only forwards string[] widget lines.
      ctx.ui.setWidget(TASKS_WIDGET_KEY, renderPlainTaskLines(listTasks(state)), {
        placement: 'aboveEditor',
      });
      widgetShown = true;
      widgetTui = undefined;
    } else if (!widgetShown || !widgetTui) {
      ctx.ui.setWidget(
        TASKS_WIDGET_KEY,
        (tui, theme) => {
          widgetTui = tui;
          return createTaskWidget({ read: () => listTasks(state), theme });
        },
        { placement: 'aboveEditor' },
      );
      widgetShown = true;
    } else {
      widgetTui.requestRender();
    }
    ctx.ui.setStatus(TASKS_STATUS_KEY, taskStatusText({ tasks: state.tasks, visible }));
  }

  function syncWorkingLabel(ctx: ExtensionContext): void {
    const active = activeTask(state);
    const label = active ? active.activeForm?.trim() || active.subject : undefined;
    setWorkingLabel(label);
    if (!ctx.hasUI) return;
    if (streaming && !isWorkingTimerActive()) {
      const current = getWorkingLabel();
      if (current) {
        ctx.ui.setWorkingMessage(current);
        workingMessageOwned = true;
      } else if (workingMessageOwned) {
        ctx.ui.setWorkingMessage();
        workingMessageOwned = false;
      }
    }
  }

  function commit(ctx: ExtensionContext): void {
    persist();
    syncWorkingLabel(ctx);
    refreshUI(ctx);
  }

  function maybeAutoClear(ctx: ExtensionContext): void {
    if (!allTasksCompleted(state)) return;
    state = clearTasks();
    persist();
    setWorkingLabel(undefined);
    refreshUI(ctx);
  }

  function toggle(ctx: ExtensionContext, notifyEmpty = false): void {
    if (state.tasks.length === 0) {
      if (notifyEmpty) ctx.ui.notify('No tasks.', 'info');
      return;
    }
    visible = !visible;
    refreshUI(ctx);
  }

  function restore(ctx: ExtensionContext): void {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast(item => item.type === 'custom' && item.customType === TASKS_ENTRY);
    state = entry?.type === 'custom' ? readTaskState(entry.data) : clearTasks();
    widgetShown = false;
    widgetTui = undefined;
    syncWorkingLabel(ctx);
    refreshUI(ctx);
  }

  pi.registerCommand('tasks', {
    description: 'Show, hide, list, or clear the task list',
    getArgumentCompletions: prefix => tasksCompletions(prefix),
    handler: async (args, ctx) => {
      try {
        const command = parseTasksCommand(args);
        switch (command.kind) {
          case 'toggle':
            toggle(ctx, true);
            break;
          case 'show':
            visible = true;
            refreshUI(ctx);
            break;
          case 'hide':
            visible = false;
            refreshUI(ctx);
            break;
          case 'list':
            ctx.ui.notify(formatTaskList(state), 'info');
            break;
          case 'clear': {
            const hadTasks = state.tasks.length > 0;
            state = clearTasks();
            persist();
            syncWorkingLabel(ctx);
            refreshUI(ctx);
            ctx.ui.notify(hadTasks ? 'Tasks cleared.' : 'No tasks.', 'info');
            break;
          }
          default: {
            const _exhaustive: never = command;
            void _exhaustive;
          }
        }
      } catch (error) {
        ctx.ui.notify(errorMessage(error), 'error');
      }
    },
  });

  pi.registerShortcut(Key.alt('t'), {
    description: 'Show or hide the task list',
    handler: ctx => toggle(ctx),
  });

  pi.registerTool<typeof TaskCreateParamsSchema, TaskToolDetails>({
    name: 'task_create',
    label: 'Create task',
    description: TASK_CREATE_DESCRIPTION,
    promptSnippet: TASK_CREATE_SNIPPET,
    promptGuidelines: [...TASK_PROMPT_GUIDELINES],
    parameters: TaskCreateParamsSchema,
    executionMode: 'sequential',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const result = createTask(state, {
        subject: params.subject,
        description: params.description,
        activeForm: params.activeForm,
        metadata: params.metadata,
      });
      state = result.state;
      commit(ctx);
      return taskResult(
        `Created task #${result.task.id}: ${result.task.subject}`,
        taskToolDetails({ action: 'create', state, taskId: result.task.id }),
      );
    },
    renderCall: (args, theme) => renderTaskCreateCall(args, theme),
    renderResult: (result, _options, theme) => renderTaskToolResult(result, theme),
  });

  pi.registerTool<typeof TaskUpdateParamsSchema, TaskToolDetails>({
    name: 'task_update',
    label: 'Update task',
    description: TASK_UPDATE_DESCRIPTION,
    promptSnippet: TASK_UPDATE_SNIPPET,
    promptGuidelines: [...TASK_PROMPT_GUIDELINES],
    parameters: TaskUpdateParamsSchema,
    executionMode: 'sequential',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const taskId = parseTaskId(params.taskId);
      const result = updateTask(state, {
        taskId,
        status: params.status,
        subject: params.subject,
        description: params.description,
        activeForm: params.activeForm,
        owner: params.owner,
        addBlocks: params.addBlocks,
        addBlockedBy: params.addBlockedBy,
        metadata: params.metadata,
      });
      state = result.state;
      commit(ctx);
      if (result.kind === 'deleted') {
        return taskResult(
          `Deleted task #${result.taskId}.`,
          taskToolDetails({ action: 'delete', state, taskId: result.taskId }),
        );
      }
      const changes = describeTaskUpdate(params);
      return taskResult(
        changes.length > 0
          ? `Updated task #${result.task.id}: ${changes.join(', ')}.`
          : `Task #${result.task.id} unchanged.`,
        taskToolDetails({ action: 'update', state, taskId: result.task.id }),
      );
    },
    renderCall: (args, theme) => renderTaskUpdateCall(args, theme),
    renderResult: (result, _options, theme) => renderTaskToolResult(result, theme),
  });

  pi.registerTool<typeof TaskGetParamsSchema, TaskToolDetails>({
    name: 'task_get',
    label: 'Get task',
    description: TASK_GET_DESCRIPTION,
    promptSnippet: TASK_GET_SNIPPET,
    promptGuidelines: [...TASK_PROMPT_GUIDELINES],
    parameters: TaskGetParamsSchema,
    executionMode: 'sequential',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    execute: async (_toolCallId, params) => {
      const taskId = parseTaskId(params.taskId);
      const task = getTask(state, taskId);
      if (!task) throw new Error(`Task #${taskId} not found.`);
      return taskResult(
        formatTaskDetails({ state, task }),
        taskToolDetails({ action: 'get', state, taskId: task.id }),
      );
    },
    renderCall: (args, theme) => renderTaskGetCall(args, theme),
    renderResult: (result, _options, theme) => renderTaskToolResult(result, theme),
  });

  pi.registerTool<typeof TaskListParamsSchema, TaskToolDetails>({
    name: 'task_list',
    label: 'List tasks',
    description: TASK_LIST_DESCRIPTION,
    promptSnippet: TASK_LIST_SNIPPET,
    promptGuidelines: [...TASK_PROMPT_GUIDELINES],
    parameters: TaskListParamsSchema,
    executionMode: 'sequential',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    execute: async () =>
      taskResult(formatTaskList(state), taskToolDetails({ action: 'list', state })),
    renderCall: (args, theme) => renderTaskListCall(args, theme),
    renderResult: (result, _options, theme) => renderTaskToolResult(result, theme),
  });

  pi.on('session_start', (_event, ctx) => restore(ctx));
  pi.on('session_tree', (_event, ctx) => restore(ctx));
  pi.on('session_shutdown', (_event, ctx) => {
    const ownedWorkingMessage = workingMessageOwned;
    streaming = false;
    workingMessageOwned = false;
    widgetShown = false;
    widgetTui = undefined;
    setWorkingLabel(undefined);
    if (!ctx.hasUI) return;
    ctx.ui.setWidget(TASKS_WIDGET_KEY, undefined);
    ctx.ui.setStatus(TASKS_STATUS_KEY, undefined);
    if (ownedWorkingMessage) ctx.ui.setWorkingMessage();
  });

  pi.on('context', (event): ContextEventResult | undefined => {
    if (state.tasks.length === 0) return undefined;
    const messages = event.messages.filter(
      message => message.role !== 'custom' || message.customType !== TASKS_ENTRY,
    );
    return {
      messages: [
        {
          role: 'custom',
          customType: TASKS_ENTRY,
          display: false,
          timestamp: 0,
          content: tasksContext(state),
        },
        ...messages,
      ],
    };
  });

  pi.on('agent_start', (_event, ctx) => {
    streaming = true;
    syncWorkingLabel(ctx);
  });

  pi.on('agent_end', (_event, ctx) => {
    streaming = false;
    maybeAutoClear(ctx);
    if (workingMessageOwned && !isWorkingTimerActive()) ctx.ui.setWorkingMessage();
    workingMessageOwned = false;
  });

  pi.on('agent_settled', (_event, ctx) => {
    maybeAutoClear(ctx);
  });
}
