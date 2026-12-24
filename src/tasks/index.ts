import type {
  AgentToolResult,
  ContextEventResult,
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { Key, type TUI } from '@earendil-works/pi-tui';
import { errorMessage } from '../shared.ts';
import {
  appendThinkingTail,
  describeToolActivity,
  extractThinkingSummary,
  isTaskBookkeepingTool,
  resolveHeaderSummary,
  type RunPhase,
} from './activity.ts';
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
  TASK_TRACKING_PROMPT,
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
  TASKS_WIDGET_KEY,
  createTaskWidget,
  renderPlainTaskLines,
  renderTaskCreateCall,
  renderTaskGetCall,
  renderTaskListCall,
  renderTaskToolResult,
  renderTaskUpdateCall,
  type TaskWidgetHeader,
  type TaskWidgetSnapshot,
} from './ui.ts';

export const TASKS_ENTRY = 'pi-qol-tasks';

const SPINNER_INTERVAL_MS = 100;
const HIDE_HINT = 'Alt+T to hide';

function taskResult(text: string, details: TaskToolDetails): AgentToolResult<TaskToolDetails> {
  return { content: [{ type: 'text', text }], details };
}

export default function tasks(pi: ExtensionAPI): void {
  let state: TaskState = clearTasks();
  let canTrack = false;
  let visible = true;
  let widgetShown = false;
  let widgetTui: TUI | undefined;
  let streaming = false;
  let workingSuppressed = false;

  let runStartedAt = 0;
  let completedOutputTokens = 0;
  let streamedChars = 0;
  let streamedUsageOutput = 0;
  let thinkingTail = '';
  let thinkingSummary: string | undefined;
  let phase: RunPhase = 'idle';
  let frameIndex = 0;
  let spinnerTimer: ReturnType<typeof setInterval> | undefined;
  const activeTools = new Map<string, string>();

  function currentOutputTokens(): number {
    const live = streamedUsageOutput > 0 ? streamedUsageOutput : Math.ceil(streamedChars / 4);
    return completedOutputTokens + live;
  }

  function currentToolSummary(): string | undefined {
    let latest: string | undefined;
    for (const label of activeTools.values()) latest = label;
    return latest;
  }

  function currentHeaderSummary(): string {
    return resolveHeaderSummary({
      activeTask: activeTask(state),
      activeTool: currentToolSummary(),
      thinkingSummary,
      phase,
    });
  }

  let widgetTasks: { state: TaskState; tasks: ReturnType<typeof listTasks> } | undefined;

  function buildWidgetSnapshot(): TaskWidgetSnapshot {
    if (widgetTasks?.state !== state) widgetTasks = { state, tasks: listTasks(state) };
    const tasksList = widgetTasks.tasks;
    if (!streaming) {
      return tasksList.length > 0 ? { tasks: tasksList, idleHint: HIDE_HINT } : { tasks: tasksList };
    }
    const header: TaskWidgetHeader = {
      frameIndex,
      summary: currentHeaderSummary(),
      elapsedMs: Math.max(0, performance.now() - runStartedAt),
      outputTokens: currentOutputTokens(),
      ...(tasksList.length > 0 ? { hint: HIDE_HINT } : {}),
    };
    return { tasks: tasksList, header };
  }

  function stopSpinner(): void {
    if (!spinnerTimer) return;
    clearInterval(spinnerTimer);
    spinnerTimer = undefined;
  }

  function ensureSpinner(): void {
    if (spinnerTimer) return;
    spinnerTimer = setInterval(() => {
      if (!streaming || !visible) {
        stopSpinner();
        return;
      }
      frameIndex += 1;
      widgetTui?.requestRender();
    }, SPINNER_INTERVAL_MS);
    spinnerTimer.unref();
  }

  function setWorkingSuppressed(ctx: ExtensionContext, suppress: boolean): void {
    if (!ctx.hasUI || ctx.mode !== 'tui') return;
    if (workingSuppressed === suppress) return;
    workingSuppressed = suppress;
    ctx.ui.setWorkingVisible?.(!suppress);
  }

  function resetRunState(): void {
    streaming = false;
    runStartedAt = 0;
    completedOutputTokens = 0;
    streamedChars = 0;
    streamedUsageOutput = 0;
    thinkingTail = '';
    thinkingSummary = undefined;
    phase = 'idle';
    frameIndex = 0;
    activeTools.clear();
    stopSpinner();
  }

  function persist(): void {
    pi.appendEntry(TASKS_ENTRY, state);
  }

  function refreshUI(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    const isTui = ctx.mode === 'tui';
    const hasTasks = state.tasks.length > 0;

    if (!hasTasks || !visible) {
      stopSpinner();
      setWorkingSuppressed(ctx, false);
      ctx.ui.setWidget(TASKS_WIDGET_KEY, undefined);
      widgetShown = false;
      widgetTui = undefined;
      return;
    }
    if (!isTui) {
      // Pi's RPC mode ignores component factories and only forwards string[] widget lines.
      ctx.ui.setWidget(TASKS_WIDGET_KEY, renderPlainTaskLines(listTasks(state)), {
        placement: 'aboveEditor',
      });
      widgetShown = true;
      widgetTui = undefined;
      return;
    }
    setWorkingSuppressed(ctx, streaming);
    if (!widgetShown || !widgetTui) {
      ctx.ui.setWidget(
        TASKS_WIDGET_KEY,
        (tui, theme) => {
          widgetTui = tui;
          return createTaskWidget({ read: buildWidgetSnapshot, theme });
        },
        { placement: 'aboveEditor' },
      );
      widgetShown = true;
    } else {
      widgetTui.requestRender();
    }
    if (streaming) ensureSpinner();
    else stopSpinner();
  }

  function commit(ctx: ExtensionContext): void {
    persist();
    refreshUI(ctx);
  }

  function maybeAutoClear(ctx: ExtensionContext): void {
    if (!allTasksCompleted(state)) return;
    state = clearTasks();
    persist();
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
        group: params.group,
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
        group: params.group,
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

  pi.on('before_agent_start', ({ systemPromptOptions: options }) => {
    const active = (name: string) => options.selectedTools.includes(name) && !options.hiddenTools.includes(name);
    canTrack = active('task_create') && active('task_update');
  });

  pi.on('session_start', (_event, ctx) => restore(ctx));
  pi.on('session_tree', (_event, ctx) => restore(ctx));
  pi.on('session_shutdown', (_event, ctx) => {
    resetRunState();
    widgetShown = false;
    widgetTui = undefined;
    if (!ctx.hasUI) return;
    setWorkingSuppressed(ctx, false);
    ctx.ui.setWidget(TASKS_WIDGET_KEY, undefined);
  });

  pi.on('context', (event): ContextEventResult | undefined => {
    // Put the policy beside a fresh request, never after a tool result or in persisted history.
    if (state.tasks.length === 0) {
      if (!canTrack || event.messages.at(-1)?.role !== 'user') return undefined;
      return { messages: [...event.messages, {
        role: 'custom', customType: TASKS_ENTRY, display: false, timestamp: 0, content: TASK_TRACKING_PROMPT,
      }] };
    }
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
    resetRunState();
    streaming = true;
    runStartedAt = performance.now();
    phase = 'working';
    refreshUI(ctx);
  });

  pi.on('message_start', (event) => {
    if (!streaming || event.message.role !== 'assistant') return;
    streamedChars = 0;
    streamedUsageOutput = 0;
    thinkingTail = '';
  });

  pi.on('message_update', (event) => {
    if (!streaming || event.message.role !== 'assistant') return;
    const update = event.assistantMessageEvent;
    let shouldRender = false;
    switch (update.type) {
      case 'thinking_start':
        if (phase !== 'thinking') {
          phase = 'thinking';
          shouldRender = true;
        }
        break;
      case 'thinking_delta': {
        if (phase !== 'thinking') {
          phase = 'thinking';
          shouldRender = true;
        }
        streamedChars += update.delta.length;
        thinkingTail = appendThinkingTail(thinkingTail, update.delta);
        const extracted = extractThinkingSummary(thinkingTail);
        if (extracted && extracted !== thinkingSummary) {
          thinkingSummary = extracted;
          shouldRender = true;
        }
        break;
      }
      case 'text_start':
        if (phase !== 'responding') {
          phase = 'responding';
          shouldRender = true;
        }
        break;
      case 'text_delta':
        if (phase !== 'responding') {
          phase = 'responding';
          shouldRender = true;
        }
        streamedChars += update.delta.length;
        break;
      case 'toolcall_delta':
        streamedChars += update.delta.length;
        break;
      default:
        break;
    }
    const usageOutput = 'partial' in update ? update.partial?.usage?.output : undefined;
    if (typeof usageOutput === 'number' && usageOutput > 0) {
      streamedUsageOutput = usageOutput;
    }
    if (shouldRender) widgetTui?.requestRender();
  });

  pi.on('message_end', (event) => {
    if (!streaming || event.message.role !== 'assistant') return;
    const reported = event.message.usage?.output ?? 0;
    completedOutputTokens += reported > 0 ? reported : Math.ceil(streamedChars / 4);
    streamedChars = 0;
    streamedUsageOutput = 0;
    thinkingTail = '';
  });

  pi.on('tool_execution_start', (event) => {
    if (!streaming || isTaskBookkeepingTool(event.toolName)) return;
    activeTools.set(event.toolCallId, describeToolActivity(event.toolName, event.args));
    phase = 'tool';
    widgetTui?.requestRender();
  });

  pi.on('tool_execution_end', (event) => {
    if (!activeTools.delete(event.toolCallId)) return;
    if (activeTools.size === 0 && phase === 'tool') phase = 'working';
    widgetTui?.requestRender();
  });

  pi.on('agent_end', (_event, ctx) => {
    resetRunState();
    setWorkingSuppressed(ctx, false);
    maybeAutoClear(ctx);
    refreshUI(ctx);
  });

  pi.on('agent_settled', (_event, ctx) => {
    maybeAutoClear(ctx);
  });
}
