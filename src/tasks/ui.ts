import type { AgentToolResult, Theme } from '@earendil-works/pi-coding-agent';
import { Text, truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui';
import { sanitizeInline } from '../status-line/sanitize.ts';
import { formatHeaderMeta } from './activity.ts';
import { describeTaskUpdate } from './commands.ts';
import type { Task } from './model.ts';
import type { TaskCreateParams, TaskGetParams, TaskListParams, TaskUpdateParams } from './schema.ts';

export const TASKS_WIDGET_KEY = 'pi-qol-tasks';
export const MAX_VISIBLE_TASKS = 8;
export const MAX_WIDGET_LINES = 10;

// Braille frames match Pi's built-in Loader: uniform 1-cell width with no fallback-font jitter.
export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

const TREE_FIRST = '└  ';
const TREE_BRANCH = '├  ';
const TREE_PIPE = '│  ';
const TREE_REST = '   ';
const DEFAULT_GROUP = 'General';

export interface TaskWidgetHeader {
  frameIndex: number;
  summary: string;
  elapsedMs: number;
  outputTokens: number;
  hint?: string;
}

export interface TaskWidgetSnapshot {
  tasks: readonly Task[];
  header?: TaskWidgetHeader;
  idleHint?: string;
}

function renderTaskBody(task: Task, theme: Theme): string {
  const subject = sanitizeInline(task.subject, false);
  switch (task.status) {
    case 'in_progress':
      return `${theme.fg('accent', '■')} ${theme.bold(subject)}`;
    case 'pending': {
      const blockers = task.blockedBy.map(id => `#${id}`).join(', ');
      const suffix = blockers ? theme.fg('dim', ` › blocked by ${blockers}`) : '';
      return `${theme.fg('muted', '□')} ${subject}${suffix}`;
    }
    case 'completed':
      return `${theme.fg('success', '✔')} ${theme.strikethrough(theme.fg('dim', subject))}`;
    default: {
      const _exhaustive: never = task.status;
      return _exhaustive;
    }
  }
}

function renderTaskLine(task: Task, prefix: string, theme: Theme): string {
  return `${prefix}${renderTaskBody(task, theme)}`;
}

function renderPlainTaskItem(task: Task): string {
  const subject = sanitizeInline(task.subject, false);
  switch (task.status) {
    case 'in_progress':
      return `■ ${subject}`;
    case 'pending': {
      const blockers = task.blockedBy.map(id => `#${id}`).join(', ');
      return `□ ${subject}${blockers ? ` › blocked by ${blockers}` : ''}`;
    }
    case 'completed':
      return `✔ ${subject}`;
    default: {
      const _exhaustive: never = task.status;
      return _exhaustive;
    }
  }
}

function prioritizeTasks(tasks: readonly Task[]): Task[] {
  const inProgress = tasks.filter(task => task.status === 'in_progress');
  const pending = tasks.filter(task => task.status === 'pending');
  const completed = tasks.filter(task => task.status === 'completed').reverse();
  return [...inProgress, ...pending, ...completed];
}

function selectVisibleTasks(
  tasks: readonly Task[],
  limit = MAX_VISIBLE_TASKS,
): { visible: Task[]; hidden: Task[] } {
  if (tasks.length <= limit) {
    return { visible: [...tasks], hidden: [] };
  }
  const ordered = prioritizeTasks(tasks);
  return {
    visible: ordered.slice(0, limit),
    hidden: ordered.slice(limit),
  };
}

interface TaskGroupBucket {
  name: string;
  tasks: Task[];
  done: number;
  total: number;
}

function hasGroups(tasks: readonly Task[]): boolean {
  return tasks.some(task => Boolean(task.group));
}

function groupTasks(tasks: readonly Task[]): TaskGroupBucket[] {
  const buckets = new Map<string, TaskGroupBucket>();
  for (const task of tasks) {
    const name = task.group ? sanitizeInline(task.group, false) || DEFAULT_GROUP : DEFAULT_GROUP;
    let bucket = buckets.get(name);
    if (!bucket) {
      bucket = { name, tasks: [], done: 0, total: 0 };
      buckets.set(name, bucket);
    }
    bucket.tasks.push(task);
    bucket.total += 1;
    if (task.status === 'completed') bucket.done += 1;
  }
  return [...buckets.values()];
}

function formatOverflowSummary(hidden: readonly Task[]): string {
  const done = hidden.filter(task => task.status === 'completed').length;
  const open = hidden.length - done;
  return `… +${hidden.length} more (${done} done/${open} open)`;
}

function renderGroupedTaskLines(
  tasks: readonly Task[],
  maxLines: number,
  theme: Theme,
): string[] {
  if (maxLines <= 0) return [];
  const fullBuckets = groupTasks(tasks);
  const fullLineCount = fullBuckets.reduce((sum, bucket) => sum + 1 + bucket.tasks.length, 0);

  let renderBuckets: TaskGroupBucket[] = fullBuckets;
  let hidden: Task[] = [];

  if (fullLineCount > maxLines) {
    const totals = new Map<string, { done: number; total: number }>();
    for (const bucket of fullBuckets) {
      totals.set(bucket.name, { done: bucket.done, total: bucket.total });
    }
    // Budget 1 line for the overflow summary row, then pick tasks by priority while
    // accounting for the header line each newly represented group needs.
    const prioritized = prioritizeTasks(tasks);
    const selectedByGroup = new Map<string, Task[]>();
    const selectedSet = new Set<Task>();
    let usedLines = 0;
    const contentBudget = Math.max(1, maxLines - 1);
    for (const task of prioritized) {
      const name = task.group ? sanitizeInline(task.group, false) || DEFAULT_GROUP : DEFAULT_GROUP;
      const needed = selectedByGroup.has(name) ? 1 : 2;
      if (usedLines + needed > contentBudget) continue;
      const list = selectedByGroup.get(name) ?? [];
      list.push(task);
      selectedByGroup.set(name, list);
      selectedSet.add(task);
      usedLines += needed;
    }
    hidden = tasks.filter(task => !selectedSet.has(task));
    renderBuckets = [];
    for (const bucket of fullBuckets) {
      const chosen = selectedByGroup.get(bucket.name);
      if (!chosen || chosen.length === 0) continue;
      const counts = totals.get(bucket.name);
      renderBuckets.push({
        name: bucket.name,
        tasks: chosen,
        done: counts?.done ?? 0,
        total: counts?.total ?? chosen.length,
      });
    }
  }

  const lines: string[] = [];
  for (const [groupIndex, bucket] of renderBuckets.entries()) {
    const isLastGroup = groupIndex === renderBuckets.length - 1;
    const headerPrefix = theme.fg('dim', isLastGroup ? TREE_FIRST : TREE_BRANCH);
    const childPrefix = isLastGroup ? TREE_REST : theme.fg('dim', TREE_PIPE);
    const headerText = `${theme.fg('muted', theme.bold(bucket.name))} ${theme.fg('dim', `(${bucket.done}/${bucket.total})`)}`;
    lines.push(`${headerPrefix}${headerText}`);
    for (const task of bucket.tasks) {
      lines.push(renderTaskLine(task, childPrefix, theme));
    }
  }
  if (hidden.length > 0) {
    lines.push(`${TREE_REST}${theme.fg('dim', formatOverflowSummary(hidden))}`);
  }
  return lines;
}

function renderFlatTaskLines(
  tasks: readonly Task[],
  maxVisible: number,
  theme: Theme,
): string[] {
  const { visible, hidden } = selectVisibleTasks(tasks, maxVisible);
  const lines: string[] = [];
  for (const [index, task] of visible.entries()) {
    const prefix = index === 0 ? theme.fg('dim', TREE_FIRST) : TREE_REST;
    lines.push(renderTaskLine(task, prefix, theme));
  }
  if (hidden.length > 0) {
    lines.push(`${TREE_REST}${theme.fg('dim', formatOverflowSummary(hidden))}`);
  }
  return lines;
}

export function renderHeaderLine(
  header: TaskWidgetHeader,
  theme: Theme,
  width?: number,
): string {
  const frame = SPINNER_FRAMES[Math.abs(header.frameIndex) % SPINNER_FRAMES.length] ?? SPINNER_FRAMES[0];
  const rawSummary = sanitizeInline(header.summary, false) || 'Working…';
  const meta = formatHeaderMeta({
    elapsedMs: header.elapsedMs,
    outputTokens: header.outputTokens,
    hint: header.hint,
  });
  let summary = rawSummary;
  if (width !== undefined && width > 0) {
    const reserved = visibleWidth(frame) + 1 + 1 + visibleWidth(meta);
    const budget = width - reserved;
    if (budget >= 8 && visibleWidth(rawSummary) > budget) {
      summary = truncateToWidth(rawSummary, budget, '…');
    }
  }
  const line = `${theme.fg('accent', frame)} ${theme.fg('accent', theme.bold(summary))} ${theme.fg('dim', meta)}`;
  return width !== undefined && width > 0 ? truncateToWidth(line, width) : line;
}

function renderIdleHeaderLine(tasks: readonly Task[], hint: string, theme: Theme): string {
  const done = tasks.filter(task => task.status === 'completed').length;
  return `${theme.fg('muted', theme.bold('Tasks'))} ${theme.fg('dim', `(${done}/${tasks.length} · ${hint})`)}`;
}

/** Plain text lines (no ANSI escapes) for non-TUI hosts such as Pi RPC mode. */
export function renderPlainTaskLines(tasks: readonly Task[]): string[] {
  if (tasks.length === 0) return [];
  if (hasGroups(tasks)) {
    const buckets = groupTasks(tasks);
    const lines: string[] = [];
    for (const bucket of buckets) {
      lines.push(`${bucket.name} (${bucket.done}/${bucket.total})`);
      for (const task of bucket.tasks) {
        lines.push(`  ${renderPlainTaskItem(task)}`);
      }
    }
    return lines;
  }
  const { visible, hidden } = selectVisibleTasks(tasks);
  const lines = visible.map(renderPlainTaskItem);
  if (hidden.length > 0) lines.push(formatOverflowSummary(hidden));
  return lines;
}

/** Per-frame render helper, so arguments stay positional to avoid per-line allocations. */
export function renderTaskWidgetLines(
  snapshot: TaskWidgetSnapshot,
  width: number,
  theme: Theme,
): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  if (snapshot.header) {
    lines.push(renderHeaderLine(snapshot.header, theme, width));
  } else if (snapshot.idleHint && snapshot.tasks.length > 0) {
    lines.push(renderIdleHeaderLine(snapshot.tasks, snapshot.idleHint, theme));
  }
  if (snapshot.tasks.length > 0) {
    const bodyBudget = Math.max(1, MAX_WIDGET_LINES - lines.length);
    const body = hasGroups(snapshot.tasks)
      ? renderGroupedTaskLines(snapshot.tasks, bodyBudget, theme)
      : renderFlatTaskLines(snapshot.tasks, Math.min(MAX_VISIBLE_TASKS, Math.max(1, bodyBudget - 1)), theme);
    lines.push(...body);
  }
  return lines.map(line => truncateToWidth(line, width));
}

/** Per-frame render helper for a flat or grouped task list without a live header. */
export function renderTaskLines(tasks: readonly Task[], width: number, theme: Theme): string[] {
  return renderTaskWidgetLines({ tasks }, width, theme);
}

export function createTaskWidget({
  read,
  theme,
}: {
  read: () => TaskWidgetSnapshot;
  theme: Theme;
}): Component & { dispose(): void } {
  return {
    render(width: number): string[] {
      return renderTaskWidgetLines(read(), width, theme);
    },
    invalidate(): void {},
    dispose(): void {},
  };
}

function callTitle(name: string, theme: Theme): string {
  return theme.fg('toolTitle', theme.bold(`${name} `));
}

export function renderTaskCreateCall(args: TaskCreateParams, theme: Theme): Text {
  const subject = sanitizeInline(args.subject, false);
  let text = callTitle('task_create', theme) + theme.fg('muted', subject || '…');
  const group = sanitizeInline(args.group ?? '', false);
  if (group) text += theme.fg('dim', ` [${group}]`);
  const activeForm = sanitizeInline(args.activeForm ?? '', false);
  if (activeForm) text += theme.fg('dim', ` · ${activeForm}`);
  return new Text(text, 0, 0);
}

export function renderTaskUpdateCall(args: TaskUpdateParams, theme: Theme): Text {
  let text = callTitle('task_update', theme) + theme.fg('accent', `#${args.taskId}`);
  const changes = describeTaskUpdate(args).map(change => sanitizeInline(change, false));
  if (changes.length > 0) text += theme.fg('dim', ` · ${changes.join(' · ')}`);
  return new Text(text, 0, 0);
}

export function renderTaskGetCall(args: TaskGetParams, theme: Theme): Text {
  return new Text(callTitle('task_get', theme) + theme.fg('accent', `#${args.taskId}`), 0, 0);
}

export function renderTaskListCall(_args: TaskListParams, theme: Theme): Text {
  return new Text(callTitle('task_list', theme) + theme.fg('muted', 'tasks'), 0, 0);
}

export function renderTaskToolResult(result: AgentToolResult<unknown>, theme: Theme): Text {
  const first = result.content[0];
  const text = first && first.type === 'text' ? first.text : '';
  return new Text(result.isError ? theme.fg('error', text) : text, 0, 0);
}
