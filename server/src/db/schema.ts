import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const userRole = pgEnum('user_role', ['admin', 'member']);

// 自建账号体系的最小用户表；后续运行记录、证据、矩阵等业务表另建文件。
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 254 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  role: userRole('role').notNull().default('member'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

// ---------------------------------------------------------------------------
// 观测层（P1）：任务 → 步骤 → 模型调用 / 工具调用 → 产物，全部可回放
// ---------------------------------------------------------------------------

export const taskStatus = pgEnum('task_status', ['pending', 'running', 'succeeded', 'failed', 'aborted']);
export const stepStatus = pgEnum('step_status', ['running', 'succeeded', 'failed']);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    status: taskStatus('status').notNull().default('pending'),
    // 结构化需求（指标、供电、接口、板框、成本上限），由 spec 节点产出
    spec: jsonb('spec'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('tasks_user_created_idx').on(table.userId, table.createdAt)],
);

export const taskSteps = pgTable(
  'task_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    // 节点名暂用字符串，等 P4 节点集合稳定后再收成枚举
    node: varchar('node', { length: 64 }).notNull(),
    status: stepStatus('status').notNull().default('running'),
    inputDigest: varchar('input_digest', { length: 64 }),
    outputDigest: varchar('output_digest', { length: 64 }),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [index('task_steps_task_started_idx').on(table.taskId, table.startedAt)],
);

export const modelRuns = pgTable(
  'model_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    stepId: uuid('step_id')
      .notNull()
      .references(() => taskSteps.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    model: varchar('model', { length: 128 }).notNull(),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    latencyMs: integer('latency_ms'),
    // 成本按微美元存整数，避免浮点误差
    costMicros: integer('cost_micros'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('model_runs_task_idx').on(table.taskId)],
);

export const toolCalls = pgTable(
  'tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    stepId: uuid('step_id').references(() => taskSteps.id, { onDelete: 'cascade' }),
    tool: varchar('tool', { length: 64 }).notNull(),
    args: jsonb('args'),
    ok: boolean('ok').notNull(),
    errorCode: varchar('error_code', { length: 64 }),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('tool_calls_task_idx').on(table.taskId)],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 }).notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    relativePath: varchar('relative_path', { length: 512 }).notNull(),
    size: integer('size').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    mimeType: varchar('mime_type', { length: 128 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('artifacts_task_sha_idx').on(table.taskId, table.sha256),
    index('artifacts_task_idx').on(table.taskId),
  ],
);

export const designConstraints = pgTable(
  'design_constraints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    // boardOutline / layers / criticalNet / footprint / position
    kind: varchar('kind', { length: 32 }).notNull(),
    targetRef: varchar('target_ref', { length: 255 }).notNull(),
    payload: jsonb('payload').notNull(),
    locked: boolean('locked').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('design_constraints_task_idx').on(table.taskId)],
);

export const testCases = pgTable('test_cases', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  prompt: text('prompt').notNull(),
  expected: jsonb('expected'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const evalResults = pgTable(
  'eval_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    model: varchar('model', { length: 128 }).notNull(),
    passed: boolean('passed').notNull(),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('eval_results_case_idx').on(table.caseId)],
);

export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;
export type TaskStep = typeof taskSteps.$inferSelect;
export type NewTaskStep = typeof taskSteps.$inferInsert;
export type Artifact = typeof artifacts.$inferSelect;
export type NewArtifact = typeof artifacts.$inferInsert;
