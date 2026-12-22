import { Value } from 'typebox/value';
import {
  TASK_ID_PATTERN_SOURCE,
  TaskStateSchema,
  type StoredTask,
  type StoredTaskState,
  type TaskAction,
  type TaskSnapshot,
  type TaskToolDetails,
  type TaskUpdateStatus,
} from './schema.ts';

export type { TaskAction, TaskSnapshot, TaskStatus, TaskToolDetails, TaskUpdateStatus } from './schema.ts';

export type TaskId = string & { readonly __brand: 'TaskId' };

const TASK_ID_PATTERN = new RegExp(TASK_ID_PATTERN_SOURCE);

/** Verifying guard: task ids are positive base-10 integers without leading zeros. */
export function isTaskId(input: string): input is TaskId {
  return TASK_ID_PATTERN.test(input);
}

export function parseTaskId(input: string): TaskId {
  if (!isTaskId(input)) {
    throw new Error(`Invalid task id ${JSON.stringify(input)}. Task ids look like "1", "2", ...`);
  }
  return input;
}

export type Task = Omit<StoredTask, 'id' | 'blocks' | 'blockedBy'> & {
  id: TaskId;
  blocks: TaskId[];
  blockedBy: TaskId[];
};

export type TaskState = Omit<StoredTaskState, 'tasks'> & {
  tasks: Task[];
};

export interface CreateTaskInput {
  subject: string;
  description?: string;
  group?: string;
  activeForm?: string;
  metadata?: Readonly<Record<string, unknown>>;
}

export interface TaskUpdateInput {
  taskId: TaskId;
  status?: TaskUpdateStatus;
  subject?: string;
  description?: string;
  group?: string;
  activeForm?: string;
  owner?: string;
  addBlocks?: readonly string[];
  addBlockedBy?: readonly string[];
  metadata?: Readonly<Record<string, unknown>>;
}

export type TaskUpdateResult =
  | { kind: 'updated'; state: TaskState; task: Task }
  | { kind: 'deleted'; state: TaskState; taskId: TaskId };

export interface TaskCreateResult {
  state: TaskState;
  task: Task;
}

export function clearTasks(): TaskState {
  return { version: 1, nextId: 1, tasks: [] };
}

function cloneTask(task: Task): Task {
  const next: Task = {
    id: task.id,
    subject: task.subject,
    description: task.description,
    status: task.status,
    blocks: [...task.blocks],
    blockedBy: [...task.blockedBy],
  };
  if (task.group !== undefined) next.group = task.group;
  if (task.activeForm !== undefined) next.activeForm = task.activeForm;
  if (task.owner !== undefined) next.owner = task.owner;
  if (task.metadata !== undefined) next.metadata = { ...task.metadata };
  return next;
}

export function getTask(state: TaskState, id: TaskId): Task | undefined {
  return state.tasks.find(task => task.id === id);
}

export function createTask(state: TaskState, input: CreateTaskInput): TaskCreateResult {
  const subject = input.subject.trim();
  if (!subject) throw new Error('Task subject must not be empty.');
  const id = parseTaskId(String(state.nextId));
  const task: Task = {
    id,
    subject,
    description: input.description?.trim() ?? '',
    status: 'pending',
    blocks: [],
    blockedBy: [],
  };
  const group = input.group?.trim();
  if (group) task.group = group;
  const activeForm = input.activeForm?.trim();
  if (activeForm) task.activeForm = activeForm;
  if (input.metadata !== undefined) task.metadata = { ...input.metadata };
  return {
    state: { version: 1, nextId: state.nextId + 1, tasks: [...state.tasks, task] },
    task,
  };
}

function applyMetadata(task: Task, patch: Readonly<Record<string, unknown>>): void {
  const merged: Record<string, unknown> = task.metadata ? { ...task.metadata } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  if (Object.keys(merged).length === 0) delete task.metadata;
  else task.metadata = merged;
}

function collectDependencyIds(
  state: TaskState,
  raw: readonly string[] | undefined,
  field: string,
): TaskId[] {
  if (!raw) return [];
  const ids: TaskId[] = [];
  for (const value of raw) {
    const id = parseTaskId(value);
    if (!getTask(state, id)) throw new Error(`Task #${id} not found (${field}).`);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function addBlocksEdge({
  byId,
  blockerId,
  blockedId,
}: {
  byId: Map<TaskId, Task>;
  blockerId: TaskId;
  blockedId: TaskId;
}): void {
  const blocker = byId.get(blockerId);
  const blocked = byId.get(blockedId);
  if (!blocker || !blocked) return;
  if (!blocker.blocks.includes(blockedId)) blocker.blocks.push(blockedId);
  if (!blocked.blockedBy.includes(blockerId)) blocked.blockedBy.push(blockerId);
}

function hasCycle(adjacency: ReadonlyMap<TaskId, ReadonlySet<TaskId>>): boolean {
  const visiting = new Set<TaskId>();
  const visited = new Set<TaskId>();
  const visit = (id: TaskId): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const next of adjacency.get(id) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  for (const id of adjacency.keys()) {
    if (visit(id)) return true;
  }
  return false;
}

function withoutDependency(task: Task, removedId: TaskId): Task {
  const hasBlocks = task.blocks.includes(removedId);
  const hasBlockedBy = task.blockedBy.includes(removedId);
  if (!hasBlocks && !hasBlockedBy) return task;
  const next = cloneTask(task);
  next.blocks = next.blocks.filter(id => id !== removedId);
  next.blockedBy = next.blockedBy.filter(id => id !== removedId);
  return next;
}

export function updateTask(state: TaskState, input: TaskUpdateInput): TaskUpdateResult {
  const existing = getTask(state, input.taskId);
  if (!existing) throw new Error(`Task #${input.taskId} not found.`);

  if (input.status === 'deleted') {
    const taskId = input.taskId;
    const tasks = state.tasks
      .filter(task => task.id !== taskId)
      .map(task => withoutDependency(task, taskId));
    return { kind: 'deleted', state: { ...state, tasks }, taskId };
  }

  const updated = cloneTask(existing);
  if (input.subject !== undefined) {
    const subject = input.subject.trim();
    if (!subject) throw new Error('Task subject must not be empty.');
    updated.subject = subject;
  }
  if (input.description !== undefined) updated.description = input.description;
  if (input.group !== undefined) {
    const group = input.group.trim();
    if (group) updated.group = group;
    else delete updated.group;
  }
  if (input.activeForm !== undefined) {
    const activeForm = input.activeForm.trim();
    if (activeForm) updated.activeForm = activeForm;
    else delete updated.activeForm;
  }
  if (input.owner !== undefined) {
    const owner = input.owner.trim();
    if (owner) updated.owner = owner;
    else delete updated.owner;
  }
  if (input.status !== undefined) updated.status = input.status;
  if (input.metadata !== undefined) applyMetadata(updated, input.metadata);

  const addBlocks = collectDependencyIds(state, input.addBlocks, 'addBlocks');
  const addBlockedBy = collectDependencyIds(state, input.addBlockedBy, 'addBlockedBy');
  for (const target of addBlocks) {
    if (target === updated.id) throw new Error(`Task #${updated.id} cannot block itself.`);
  }
  for (const target of addBlockedBy) {
    if (target === updated.id) throw new Error(`Task #${updated.id} cannot be blocked by itself.`);
  }

  if (addBlocks.length > 0 || addBlockedBy.length > 0) {
    const byId = new Map<TaskId, Task>();
    for (const task of state.tasks) {
      byId.set(task.id, task.id === updated.id ? updated : cloneTask(task));
    }
    for (const target of addBlocks) addBlocksEdge({ byId, blockerId: updated.id, blockedId: target });
    for (const blocker of addBlockedBy) addBlocksEdge({ byId, blockerId: blocker, blockedId: updated.id });
    const adjacency = new Map<TaskId, Set<TaskId>>();
    for (const task of byId.values()) adjacency.set(task.id, new Set(task.blocks));
    if (hasCycle(adjacency)) throw new Error('Adding these dependencies would create a cycle.');
    const tasks: Task[] = [];
    for (const task of state.tasks) {
      const next = byId.get(task.id);
      if (next) tasks.push(next);
    }
    return { kind: 'updated', state: { ...state, tasks }, task: updated };
  }

  const tasks = state.tasks.map(task => (task.id === updated.id ? updated : task));
  return { kind: 'updated', state: { ...state, tasks }, task: updated };
}

function openBlockersFrom(byId: ReadonlyMap<TaskId, Task>, task: Task): TaskId[] {
  if (!task.blockedBy.length) return [];
  const blockers = new Set<TaskId>();
  for (const id of task.blockedBy) {
    const blocker = byId.get(id);
    if (blocker && blocker.status !== 'completed') blockers.add(id);
  }
  return [...blockers];
}

function taskIndex(state: TaskState) {
  const byId = new Map<TaskId, Task>();
  for (const item of state.tasks) byId.set(item.id, item);
  return byId;
}

export function openBlockers(state: TaskState, task: Task): TaskId[] {
  return task.blockedBy.length ? openBlockersFrom(taskIndex(state), task) : [];
}

export function listTasks(state: TaskState): Task[] {
  const byId = taskIndex(state);
  return state.tasks.map(task => ({ ...task, blockedBy: openBlockersFrom(byId, task) }));
}

function toTaskSnapshot(task: Task): TaskSnapshot {
  const snapshot: TaskSnapshot = {
    id: task.id,
    subject: task.subject,
    status: task.status,
    blocks: [...task.blocks],
    blockedBy: [...task.blockedBy],
  };
  if (task.group !== undefined) snapshot.group = task.group;
  if (task.activeForm !== undefined) snapshot.activeForm = task.activeForm;
  if (task.owner !== undefined) snapshot.owner = task.owner;
  return snapshot;
}

export function taskToolDetails({
  action,
  state,
  taskId,
}: {
  action: TaskAction;
  state: TaskState;
  taskId?: TaskId;
}): TaskToolDetails {
  const details: TaskToolDetails = {
    version: 1,
    action,
    tasks: listTasks(state).map(toTaskSnapshot),
  };
  if (taskId !== undefined) details.taskId = taskId;
  return details;
}

export function activeTask(state: TaskState): Task | undefined {
  return state.tasks.find(task => task.status === 'in_progress');
}

export function allTasksCompleted(state: TaskState): boolean {
  return state.tasks.length > 0 && state.tasks.every(task => task.status === 'completed');
}

function filterRestoredIds(
  values: readonly string[],
  existing: ReadonlySet<TaskId>,
  self: TaskId,
): TaskId[] {
  const result: TaskId[] = [];
  for (const value of values) {
    if (!isTaskId(value) || value === self || !existing.has(value) || result.includes(value)) continue;
    result.push(value);
  }
  return result;
}

/** Boundary validator for session entries. Invalid or corrupted data restores as an empty list. */
export function readTaskState(raw: unknown): TaskState {
  if (!Value.Check(TaskStateSchema, raw)) return clearTasks();
  const entries: Array<{ stored: StoredTask; id: TaskId }> = [];
  const seen = new Set<TaskId>();
  for (const stored of raw.tasks) {
    const id = stored.id;
    if (!isTaskId(id) || seen.has(id)) continue;
    seen.add(id);
    entries.push({ stored, id });
  }
  const tasks: Task[] = [];
  for (const { stored, id } of entries) {
    const task: Task = {
      id,
      subject: stored.subject,
      description: stored.description,
      status: stored.status,
      blocks: filterRestoredIds(stored.blocks, seen, id),
      blockedBy: filterRestoredIds(stored.blockedBy, seen, id),
    };
    if (stored.group !== undefined) {
      const group = stored.group.trim();
      if (group) task.group = group;
    }
    if (stored.activeForm !== undefined) task.activeForm = stored.activeForm;
    if (stored.owner !== undefined) task.owner = stored.owner;
    if (stored.metadata !== undefined) task.metadata = { ...stored.metadata };
    tasks.push(task);
  }
  const byId = new Map<TaskId, Task>();
  for (const task of tasks) byId.set(task.id, task);
  for (const task of tasks) {
    for (const blockedId of task.blocks) {
      const blocked = byId.get(blockedId);
      if (blocked && !blocked.blockedBy.includes(task.id)) blocked.blockedBy.push(task.id);
    }
    for (const blockerId of task.blockedBy) {
      const blocker = byId.get(blockerId);
      if (blocker && !blocker.blocks.includes(task.id)) blocker.blocks.push(task.id);
    }
  }
  let maxId = 0;
  for (const task of tasks) {
    const numeric = Number(task.id);
    if (Number.isSafeInteger(numeric) && numeric > maxId) maxId = numeric;
  }
  return {
    version: 1,
    nextId: Math.max(raw.nextId, maxId + 1),
    tasks,
  };
}
