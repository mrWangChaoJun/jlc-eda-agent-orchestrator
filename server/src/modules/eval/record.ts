import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { evalResults, testCases } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';

export interface RecordCaseResultInput {
  readonly slug: 'case-revise' | 'case-repair';
  readonly prompt: string;
  readonly expected: unknown;
  readonly taskId: string;
  readonly passed: boolean;
  readonly details: Record<string, unknown>;
  readonly provider?: string;
  readonly model?: string;
}

/** 为真机改版/修复写入与普通生成相同的 eval_results 证据，不在验收时临时编造结论。 */
export async function recordCaseResult(input: RecordCaseResultInput): Promise<void> {
  const existing = await db.select().from(testCases).where(eq(testCases.slug, input.slug)).limit(1);
  let caseId: string;
  if (existing[0]) {
    caseId = existing[0].id;
    await db.update(testCases).set({ prompt: input.prompt, expected: input.expected }).where(eq(testCases.id, caseId));
  } else {
    const [row] = await db.insert(testCases).values({
      slug: input.slug, prompt: input.prompt, expected: input.expected, active: true,
    }).returning({ id: testCases.id });
    if (!row) throw new AppError(500, `写入 ${input.slug} 用例失败`, 'TESTCASE_CREATE_FAILED');
    caseId = row.id;
  }
  await db.insert(evalResults).values({
    caseId,
    taskId: input.taskId,
    provider: input.provider ?? 'eda-client',
    model: input.model ?? 'deterministic',
    passed: input.passed,
    details: input.details,
  });
}
