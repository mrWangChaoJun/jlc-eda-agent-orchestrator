import { eq } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { db } from '../../db/client.js';
import { evalResults, tasks, testCases } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';
import { runCheckReport } from '../checks/service.js';
import type { CheckSection } from '../checks/types.js';
import { runErcCheck } from '../checks/editor.js';
import { invokeSource } from '../eda/invoke.js';
import { runTaskOperation } from '../eda/instrumentation.js';
import { closeSession, openSession } from '../eda/session.js';
import type { ArtifactRow } from '../tasks/types.js';
import { buildPlan } from './plan.js';
import { GENERATE_SOURCE } from './script.js';
import type { CircuitSpec, GenerationResult } from './types.js';

export const CASE_SLUG = 'case-generate';

export interface GenerationSummary {
  readonly project: {
    readonly name: string;
    readonly uuid: string;
    readonly pageUuid: string;
    /** 工程落盘绝对路径（已用 fs 复核存在）；查不到时为 null，调用方需自行提供 */
    readonly path: string | null;
  };
  readonly components: number;
  readonly netCount: number;
  readonly unmappedPins: readonly { readonly designator: string; readonly pins: readonly string[] }[];
  readonly erc: CheckSection;
  readonly drc: CheckSection | null;
  readonly netcheck: CheckSection | null;
  readonly artifacts: readonly { readonly kind: string; readonly row: ArtifactRow }[];
  readonly passed: boolean;
  readonly durationMs: number;
}

async function upsertTestCase(spec: CircuitSpec): Promise<string> {
  const existing = await db.select().from(testCases).where(eq(testCases.slug, CASE_SLUG)).limit(1);
  if (existing.length > 0) {
    await db.update(testCases).set({ prompt: spec.name, expected: spec }).where(eq(testCases.slug, CASE_SLUG));
    return existing[0]!.id;
  }
  const [row] = await db
    .insert(testCases)
    .values({ slug: CASE_SLUG, prompt: spec.name, expected: spec, active: true })
    .returning({ id: testCases.id });
  if (!row) throw new AppError(500, '写入用例失败', 'TESTCASE_CREATE_FAILED');
  return row.id;
}

/**
 * 端到端生成：需求 → 选型 → 原理图（器件 + 网络桩）→ ERC → 网表/BOM → 网表检查 → 记录评测。
 * PCB 布局按既定决策不做（人工后续完成），因此不产出 Gerber，
 * 这一限制会写进结果里，避免"看起来全流程通过"的错觉。
 */
export async function runGeneration(
  userId: string,
  taskId: string,
  spec: CircuitSpec,
  label: { readonly provider: string; readonly model: string } = { provider: 'eda-client', model: 'deterministic' },
): Promise<GenerationSummary> {
  const startedAt = Date.now();
  const plan = buildPlan(spec);
  const projectName = `jlc-agent-${taskId.slice(0, 8)}-${Date.now()}`;
  // 工程目录按"友好名"落盘，重名会让 createProject 静默失败，因此友好名也带上任务短 id。
  const friendlyName = `${spec.name} [${taskId.slice(0, 8)}]`;

  const session = await openSession({ userId, headless: true, reuse: false });
  const artifacts: { kind: string; row: ArtifactRow }[] = [];

  try {
    const generated = await invokeSource({
      sessionId: session.sessionId,
      source: GENERATE_SOURCE,
      args: { projectName, friendlyName, plan },
      timeoutMs: 420_000,
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      // 器件库检索依赖客户端登录态；未登录时给出可执行的指引，而不是笼统 502。
      if (message.includes('尚未登录')) {
        throw new AppError(409, 'EDA 客户端未登录，器件库不可用；请先在客户端登录后重试', 'EDA_CLIENT_NOT_LOGGED_IN');
      }
      throw error;
    });
    const result = generated.value as GenerationResult;
    if (!result || !Array.isArray(result.parts)) {
      throw new AppError(502, '生成脚本未返回器件清单', 'GENERATE_BAD_RESPONSE');
    }

    const erc = await runErcCheck(session.sessionId);

    // 新工程默认带一页空白图页，器件放在新建的那一页上；导出必须显式指定 documentUuid，
    // 否则导出脚本会打开 pages[0]（空页），得到 0 个元件的"成功"结果。
    const netlist = await runTaskOperation(
      { taskId },
      { sessionId: session.sessionId, operation: 'export_netlist', args: { documentUuid: result.pageUuid } },
    );
    if (netlist.artifactRow) artifacts.push({ kind: 'export_netlist', row: netlist.artifactRow });

    const bom = await runTaskOperation(
      { taskId },
      { sessionId: session.sessionId, operation: 'export_bom', args: { fileType: 'csv', documentUuid: result.pageUuid } },
    );
    if (bom.artifactRow) artifacts.push({ kind: 'export_bom', row: bom.artifactRow });

    // 三件套的第三件：Gerber。工程新建时自带一页空白 PCB，因此可以导出制造文件；
    // 布局/布线仍由人工完成（既定决策），这里不会伪造成"PCB 已设计好"。
    const gerber = await runTaskOperation({ taskId }, { sessionId: session.sessionId, operation: 'export_gerber' }).catch(
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new AppError(502, `生成工程已创建，但导出 Gerber 失败：${message}`, 'GENERATE_GERBER_FAILED');
      },
    );
    if (gerber.artifactRow) artifacts.push({ kind: 'export_gerber', row: gerber.artifactRow });

    let netcheck: CheckSection | null = null;
    if (netlist.artifactRow) {
      const checkRun = await runCheckReport(userId, {
        taskId,
        kinds: ['netcheck'],
        netlistArtifactId: netlist.artifactRow.id,
      });
      netcheck = checkRun.report.sections[0] ?? null;
      // check_report 已在 runCheckReport 内部登记为产物，这里不重复登记。
    }

    // 不做 PCB 布局，因此没有 DRC；Gerber 只是空板制造文件，不能据此宣称布线完成。
    const drc: CheckSection | null = null;

    const passed = erc.ok && (netcheck?.ok ?? false);
    const caseId = await upsertTestCase(spec);
    await db.insert(evalResults).values({
      caseId,
      taskId,
      provider: label.provider,
      model: label.model,
      passed,
      details: {
        projectName: result.projectName,
        components: result.parts.length,
        netCount: result.netCount,
        unmappedPinCount: result.unmappedPinCount,
        ercOk: erc.ok,
        ercErrorCount: erc.detail.errorCount,
        netcheckOk: netcheck?.ok ?? null,
        netcheckErrorCount: netcheck?.detail?.errorCount ?? null,
        generatesPcb: false,
        // Gerber 已导出，但布局/布线仍为人工，验收表据此分开表述。
        gerberExported: Boolean(gerber.artifactRow),
      },
    });

    await db.update(tasks).set({ spec, updatedAt: new Date() }).where(eq(tasks.id, taskId));

    // 工程路径由编辑器给出候选值，这里用 fs 复核，只有真实存在才对外返回。
    const candidate = result.projectPathCandidate;
    const projectPath = candidate && existsSync(candidate) ? candidate : null;

    return {
      project: { name: result.projectName, uuid: result.projectUuid, pageUuid: result.pageUuid, path: projectPath },
      components: result.parts.length,
      netCount: result.netCount,
      unmappedPins: result.parts
        .filter((part) => part.unmappedPins.length > 0)
        .map((part) => ({ designator: part.designator, pins: part.unmappedPins })),
      erc,
      drc,
      netcheck,
      artifacts,
      passed,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await closeSession(userId, session.sessionId).catch(() => undefined);
  }
}
