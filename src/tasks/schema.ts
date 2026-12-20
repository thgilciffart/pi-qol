import { Type, type Static } from 'typebox';

export const TASK_ID_PATTERN_SOURCE = '^[1-9][0-9]*$';

export const TaskIdSchema = Type.String({ pattern: TASK_ID_PATTERN_SOURCE });

export const TaskStatusSchema = Type.Union([
  Type.Literal('pending'),
  Type.Literal('in_progress'),
  Type.Literal('completed'),
]);

export const TaskUpdateStatusSchema = Type.Union([
  Type.Literal('pending'),
  Type.Literal('in_progress'),
  Type.Literal('completed'),
  Type.Literal('deleted'),
]);

export const TaskMetadataSchema = Type.Record(Type.String(), Type.Unknown());

export const TaskItemSchema = Type.Object({
  id: TaskIdSchema,
  subject: Type.String(),
  description: Type.String(),
  status: TaskStatusSchema,
  group: Type.Optional(Type.String()),
  activeForm: Type.Optional(Type.String()),
  owner: Type.Optional(Type.String()),
  blocks: Type.Array(TaskIdSchema),
  blockedBy: Type.Array(TaskIdSchema),
  metadata: Type.Optional(TaskMetadataSchema),
});

export const TaskStateSchema = Type.Object({
  version: Type.Literal(1),
  nextId: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  tasks: Type.Array(TaskItemSchema),
});

export const TaskCreateParamsSchema = Type.Object({
  subject: Type.String({
    minLength: 1,
    description: 'Short imperative title of the task, for example "Run unit tests".',
  }),
  description: Type.Optional(
    Type.String({ description: 'What needs to be done. Optional.' }),
  ),
  activeForm: Type.Optional(
    Type.String({
      description: 'Present-continuous label shown while the task is in progress, for example "Running unit tests".',
    }),
  ),
  group: Type.Optional(
    Type.String({
      description: 'Optional short section header to group related tasks, for example "Planning" or "Verification".',
    }),
  ),
  metadata: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: 'Arbitrary string-keyed metadata for the task.',
    }),
  ),
});

export const TaskUpdateParamsSchema = Type.Object({
  taskId: Type.String({
    minLength: 1,
    description: 'ID of the task to update, for example "1".',
  }),
  status: Type.Optional(
    Type.Union([
      Type.Literal('pending'),
      Type.Literal('in_progress'),
      Type.Literal('completed'),
      Type.Literal('deleted'),
    ], { description: 'New status. "deleted" removes the task and clears references to it.' }),
  ),
  subject: Type.Optional(Type.String({ description: 'New imperative title.' })),
  description: Type.Optional(Type.String({ description: 'New description.' })),
  activeForm: Type.Optional(
    Type.String({ description: 'New present-continuous label shown while in progress.' }),
  ),
  group: Type.Optional(
    Type.String({ description: 'Section header for grouping tasks. Pass an empty string to clear.' }),
  ),
  owner: Type.Optional(Type.String({ description: 'Agent or person that owns the task.' })),
  addBlocks: Type.Optional(
    Type.Array(Type.String(), { description: 'Task IDs this task blocks.' }),
  ),
  addBlockedBy: Type.Optional(
    Type.Array(Type.String(), { description: 'Task IDs that block this task.' }),
  ),
  metadata: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: 'Metadata to shallow-merge into the task. A null value deletes the key.',
    }),
  ),
});

export const TaskGetParamsSchema = Type.Object({
  taskId: Type.String({
    minLength: 1,
    description: 'ID of the task to read, for example "1".',
  }),
});

export const TaskListParamsSchema = Type.Object({});

export const TaskActionSchema = Type.Union([
  Type.Literal('create'),
  Type.Literal('update'),
  Type.Literal('delete'),
  Type.Literal('get'),
  Type.Literal('list'),
]);

export const TaskSnapshotSchema = Type.Object({
  id: TaskIdSchema,
  subject: Type.String(),
  status: TaskStatusSchema,
  group: Type.Optional(Type.String()),
  activeForm: Type.Optional(Type.String()),
  owner: Type.Optional(Type.String()),
  blocks: Type.Array(TaskIdSchema),
  blockedBy: Type.Array(TaskIdSchema),
});

export const TaskToolDetailsSchema = Type.Object({
  version: Type.Literal(1),
  action: TaskActionSchema,
  taskId: Type.Optional(TaskIdSchema),
  tasks: Type.Array(TaskSnapshotSchema),
});

export type StoredTask = Static<typeof TaskItemSchema>;
export type StoredTaskState = Static<typeof TaskStateSchema>;
export type TaskStatus = Static<typeof TaskStatusSchema>;
export type TaskUpdateStatus = Static<typeof TaskUpdateStatusSchema>;
export type TaskAction = Static<typeof TaskActionSchema>;
export type TaskSnapshot = Static<typeof TaskSnapshotSchema>;
export type TaskToolDetails = Static<typeof TaskToolDetailsSchema>;
export type TaskCreateParams = Static<typeof TaskCreateParamsSchema>;
export type TaskUpdateParams = Static<typeof TaskUpdateParamsSchema>;
export type TaskGetParams = Static<typeof TaskGetParamsSchema>;
export type TaskListParams = Static<typeof TaskListParamsSchema>;
