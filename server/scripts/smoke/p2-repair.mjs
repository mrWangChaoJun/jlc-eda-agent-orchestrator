// P2/P5 case-repair 真机冒烟：注入断线、错接、封装错配 → 检出 → 定点修复 → 与基线零差异。
// 用法：npm --prefix server run build && node server/scripts/smoke/p2-repair.mjs
// 前置：本地 Postgres、嘉立创EDA 已登录；不需要 3001 HTTP 服务。

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../..');
const dist = join(serverRoot, 'dist');
const envText = await readFile(join(serverRoot, '.env'), 'utf8');
for (const line of envText.split('\n')) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match && !line.trim().startsWith('#')) process.env[match[1]] = match[2];
}

const { eq } = await import(join(serverRoot, 'node_modules/drizzle-orm/index.js'));
const { db, pool } = await import(join(dist, 'db/client.js'));
const { users } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask, getTask } = await import(join(dist, 'modules/tasks/service.js'));
const { runGeneration } = await import(join(dist, 'modules/generate/service.js'));
const { openSession, closeSession } = await import(join(dist, 'modules/eda/session.js'));
const { invokeSource } = await import(join(dist, 'modules/eda/invoke.js'));
const { runTaskOperation } = await import(join(dist, 'modules/eda/instrumentation.js'));
const { runCheckReport } = await import(join(dist, 'modules/checks/service.js'));
const { diffArtifacts } = await import(join(dist, 'modules/revision/service.js'));
const { runRepair } = await import(join(dist, 'modules/repair/service.js'));
const { buildAcceptanceReport } = await import(join(dist, 'modules/eval/service.js'));

const DEFECT_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const deadline = Date.now() + 60000;
while (true) {
  const state = String(await eda.dmt_Project.getReadyState());
  if (state === 'ready') break;
  if (state === 'failed') throw new Error('工程加载失败');
  if (Date.now() > deadline) throw new Error('工程未在 60s 内就绪：' + state);
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
let tabId = null;
for (let attempt = 0; attempt < 4; attempt += 1) {
  tabId = await eda.dmt_EditorControl.openDocument(args.documentUuid);
  if (tabId && (await eda.dmt_EditorControl.activateDocument(tabId)) &&
      (await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000))) break;
  tabId = null;
  await new Promise(function (resolve) { setTimeout(resolve, 500); });
}
if (!tabId) throw new Error('注入缺陷时打开图页失败');
async function findComponent(designator) {
  const ids = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
  for (const id of ids || []) {
    const comp = await eda.sch_PrimitiveComponent.get(id);
    if (comp && String(comp.getState_Designator() || '') === designator) return comp;
  }
  throw new Error('找不到位号 ' + designator);
}
function segments(line) {
  if (!Array.isArray(line)) return [];
  return Array.isArray(line[0]) ? line : [line];
}
function touches(wire, pin) {
  for (const line of segments(wire.getState_Line())) {
    for (let i = 0; i + 1 < line.length; i += 2) {
      if (Math.abs(Number(line[i]) - Number(pin.x)) < 0.0001 &&
          Math.abs(Number(line[i + 1]) - Number(pin.y)) < 0.0001) return true;
    }
  }
  return false;
}
async function deleteWires(pins) {
  const wires = await eda.sch_PrimitiveWire.getAll();
  const ids = [];
  for (const wire of wires || []) {
    if (pins.some(function (pin) { return touches(wire, pin); })) ids.push(wire.getState_PrimitiveId());
  }
  if (ids.length > 0 && !(await eda.sch_PrimitiveWire.delete(ids))) throw new Error('删除导线失败');
}
function stub(pin) {
  const rot = Number(pin.rotation || 0);
  let dx = 60; let dy = 0;
  if (rot === 180) dx = -60;
  else if (rot === 90) { dx = 0; dy = 60; }
  else if (rot === 270) { dx = 0; dy = -60; }
  return [pin.x, pin.y, pin.x + dx, pin.y + dy];
}
async function createStub(pin, net) {
  const wire = await eda.sch_PrimitiveWire.create(stub(pin), net);
  if (!wire) throw new Error('创建导线失败 ' + net);
}
const mutations = [];
for (const mutation of args.pinMutations || []) {
  const comp = await findComponent(mutation.designator);
  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(comp.getState_PrimitiveId());
  const pin = (pins || []).find(function (item) { return String(item.pinNumber || '') === mutation.pinNumber; });
  if (!pin) throw new Error('找不到引脚 ' + mutation.designator + '.' + mutation.pinNumber);
  await deleteWires([pin]);
  if (mutation.newNet) await createStub(pin, mutation.newNet);
  mutations.push({ designator: mutation.designator, pin: mutation.pinNumber, net: mutation.newNet || null });
}
if (args.footprintMutation) {
  const mutation = args.footprintMutation;
  const oldComp = await findComponent(mutation.designator);
  const oldId = oldComp.getState_PrimitiveId();
  const oldPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(oldId);
  const devices = await eda.lib_Device.search(mutation.search);
  const device = (devices || []).find(function (item) {
    return String(item.footprintName || '') !== mutation.fromFootprint &&
      String(item.footprintName || '').toLowerCase().indexOf(mutation.toFootprint.toLowerCase()) >= 0;
  });
  if (!device) throw new Error('找不到用于注入的异封装器件：' + mutation.search);
  const original = { x: oldComp.getState_X(), y: oldComp.getState_Y(), rotation: oldComp.getState_Rotation(), mirror: oldComp.getState_Mirror() };
  await deleteWires(oldPins || []);
  if (!(await eda.sch_PrimitiveComponent.delete(oldId))) throw new Error('删除原元件失败');
  const comp = await eda.sch_PrimitiveComponent.create(device, original.x, original.y, undefined, original.rotation, original.mirror, true, true);
  if (!comp) throw new Error('异封装元件放置失败');
  const id = comp.getState_PrimitiveId();
  await eda.sch_PrimitiveComponent.modify(id, { designator: mutation.designator, name: mutation.name });
  const newPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
  for (const expected of mutation.pins) {
    const pin = (newPins || []).find(function (item) { return String(item.pinNumber || '') === expected.pinNumber; });
    if (!pin) throw new Error('异封装器件引脚不一致：' + expected.pinNumber);
    await createStub(pin, expected.net);
  }
  mutations.push({ designator: mutation.designator, from: mutation.fromFootprint, to: String(device.footprintName || '') });
}
if (args.removeDesignator) {
  const comp = await findComponent(args.removeDesignator);
  if (!(await eda.sch_PrimitiveComponent.delete(comp.getState_PrimitiveId()))) throw new Error('删除元件失败');
  mutations.push({ removed: args.removeDesignator });
}
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
if (!consistent || consistent.ok !== true) throw new Error('缺陷注入后原理图未收敛');
return { mutations: mutations };
`;

const spec = {
  name: '锂电池 Type-C 充电 + 555 呼吸灯', inputVoltage: 5, batteryNominalVoltage: 3.7,
  chargeCurrentMa: 1000, chargeIndicator: true, breathIndicator: true, pcbLayers: 2,
};
const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const session = await register({ email: `smoke-repair-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const task = await createTask({ userId, title: 'case-repair 真机冒烟' });
let edaSessionId = null;

try {
  const baseline = await runGeneration(userId, task.id, spec);
  check('基线生成通过', baseline.passed === true, baseline.passed);
  const baselineArtifact = baseline.artifacts.find((item) => item.kind === 'export_netlist').row;
  const projectPath = baseline.project.path;
  const documentUuid = baseline.project.pageUuid;
  const opened = await openSession({ userId, projectPath, headless: true, reuse: false });
  edaSessionId = opened.sessionId;

  const injected = await invokeSource({
    sessionId: edaSessionId,
    source: DEFECT_SOURCE,
    args: {
      documentUuid,
      pinMutations: [
        { designator: 'R5', pinNumber: '1', newNet: null },
        { designator: 'R5', pinNumber: '2', newNet: 'GND' },
      ],
      footprintMutation: {
        designator: 'R1', search: 'RES 1.2K 0805', fromFootprint: 'R0603', toFootprint: '0805',
        name: '1.2k', pins: [{ pinNumber: '1', net: 'PROG' }, { pinNumber: '2', net: 'GND' }],
      },
    },
    timeoutMs: 180_000,
  });
  check('三类缺陷均真实注入', injected.value?.mutations?.length === 3, injected.value);

  const defectiveExport = await runTaskOperation({ taskId: task.id }, {
    sessionId: edaSessionId, operation: 'export_netlist', args: { documentUuid },
  });
  const defectiveArtifact = defectiveExport.artifactRow;
  const beforeCheck = await runCheckReport(userId, {
    taskId: task.id, kinds: ['netcheck'], netlistArtifactId: defectiveArtifact.id,
  });
  check('修复前网表检查真实失败', beforeCheck.report.summary.ok === false, beforeCheck.report);
  check('修复前检出悬空引脚', (beforeCheck.report.sections[0]?.detail.floatingPinCount ?? 0) >= 1, beforeCheck.report.sections[0]);
  const beforeDiff = await diffArtifacts(userId, task.id, {
    beforeArtifactId: baselineArtifact.id, afterArtifactId: defectiveArtifact.id,
  });
  check('修复前检出 R1 封装错配', beforeDiff.diff.footprintChanged.some((item) => item.designator === 'R1'), beforeDiff.diff.footprintChanged);
  check('修复前检出 R5.1 断线', beforeDiff.diff.pinNetChanged.some((item) => item.designator === 'R5' && item.pin === '1' && item.before === 'OUT' && item.after === ''), beforeDiff.diff.pinNetChanged);
  check('修复前检出 R5.2 错接', beforeDiff.diff.pinNetChanged.some((item) => item.designator === 'R5' && item.pin === '2' && item.before === 'LED_A' && item.after === 'GND'), beforeDiff.diff.pinNetChanged);

  const repaired = await runRepair({
    userId, taskId: task.id, projectPath, baselineArtifactId: baselineArtifact.id,
    documentUuid, sessionId: edaSessionId,
  });
  check('自动修复整体通过', repaired.passed === true, { afterDiff: repaired.afterDiff, checks: repaired.checks });
  check('修复了 2 个引脚', repaired.repairedPins.length === 2, repaired.repairedPins);
  check('修复了 1 个封装', repaired.repairedFootprints.length === 1 && repaired.repairedFootprints[0].designator === 'R1', repaired.repairedFootprints);
  check('修复后与基线结构化零差异', repaired.afterDiff.summary.changeCount === 0, repaired.afterDiff);
  check('修复后 ERC 与网表检查通过', repaired.checks.summary.ok === true, repaired.checks);
  check('修复前后产物哈希不同', repaired.beforeArtifact.sha256 !== repaired.afterArtifact.sha256, {
    before: repaired.beforeArtifact.sha256, after: repaired.afterArtifact.sha256,
  });

  const noOp = await runRepair({
    userId, taskId: task.id, projectPath, baselineArtifactId: baselineArtifact.id,
    documentUuid, sessionId: edaSessionId,
  });
  check('重复运行修复保持幂等', noOp.passed === true && noOp.repairedPins.length === 0 && noOp.repairedFootprints.length === 0, noOp.afterDiff);

  // 反例：整体删除元件无法安全推断，必须拒绝，不得伪造修复成功。
  await invokeSource({
    sessionId: edaSessionId, source: DEFECT_SOURCE,
    args: { documentUuid, removeDesignator: 'C3' }, timeoutMs: 120_000,
  });
  let unsupported = null;
  try {
    await runRepair({
      userId, taskId: task.id, projectPath, baselineArtifactId: baselineArtifact.id,
      documentUuid, sessionId: edaSessionId,
    });
  } catch (error) {
    unsupported = { code: error?.code, message: error instanceof Error ? error.message : String(error) };
  }
  check('整体删除元件被拒绝', unsupported?.code === 'REPAIR_UNSUPPORTED', unsupported);

  const finalTask = await getTask(userId, task.id);
  check('任务证据仍可读', finalTask.id === task.id, finalTask.id);
  const acceptance = await buildAcceptanceReport(userId, task.id);
  check('验收表包含 case-repair 实测记录', acceptance.markdown.includes('| case-repair | eda-client | deterministic | PASS |'), acceptance.markdown);
  console.log(JSON.stringify({
    ok: true, passed: results.length,
    repairedPins: repaired.repairedPins, repairedFootprints: repaired.repairedFootprints,
    afterChangeCount: repaired.afterDiff.summary.changeCount,
  }, null, 2));
  console.log('[smoke] case-repair OK');
} finally {
  if (edaSessionId) await closeSession(userId, edaSessionId).catch(() => undefined);
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
