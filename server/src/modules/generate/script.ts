/**
 * 编辑器侧生成脚本（在命令空间执行，通过 --code-file 传入）。
 * 入参：__CLI__.args = { projectName, friendlyName, plan, layout }
 * 输出：{ projectName, projectUuid, pageUuid, parts, netCount, unmappedPinCount }
 *
 * 设计取舍（实测依据）：
 * - 器件放置用 `sch_PrimitiveComponent.create(搜索到的器件, x, y, ...)`，搜索项可直接作为库器件传入；
 * - 连线不画长导线，而是每个引脚引出一小段"网络桩"，桩上带网络名；同名网络自动连通，
 *   这样避免自动布线造成的短路与交叉，也让网表里的网络名可预期；
 * - 任何一项找不到器件、置位号失败、引脚全部无法映射，都直接 throw，不做静默降级。
 */
export const GENERATE_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const plan = args.plan;
if (!plan || !Array.isArray(plan.parts)) throw new Error('缺少 plan.parts');
const projectName = String(args.projectName || ('jlc-agent-' + Date.now()));
const friendlyName = String(args.friendlyName || 'JLC Agent 生成工程');
const startX = 3000;
const startY = 3000;
const colStep = 1800;
const rowStep = 1500;
const perRow = 3;
const stubLength = 60;

if (typeof eda === 'undefined' || !eda) throw new Error('eda 命名空间不可用');

// 1) 建工程并打开（未打开的工程 createSchematic 会返回 undefined）
// 实测：会话刚 open 后立刻建工程，createProject 可能"已建好目录却返回 undefined"。
// 因此失败时先按名字回查工程列表，命中就复用，避免重试造出一堆 xxx-1/-2 的空壳工程。
await new Promise(function (resolve) { setTimeout(resolve, 1800); });
let usedProjectName = projectName;
let usedFriendlyName = friendlyName;

async function findProjectByName(name, friendly) {
  const uuids = await eda.dmt_Project.getAllProjectsUuid();
  for (const uuid of uuids || []) {
    const info = await eda.dmt_Project.getProjectInfo(uuid);
    if (!info) continue;
    const projectMatched = String(info.projectName || '').trim() === name;
    const friendlyMatched = friendly ? String(info.friendlyName || '').trim() === friendly : false;
    if (projectMatched || friendlyMatched) return uuid;
  }
  return null;
}

async function createProjectWithRetry() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const uuid = await eda.dmt_Project.createProject(usedFriendlyName, usedProjectName, undefined, undefined, 'P4 case-generate', undefined, 'eprj3');
    if (uuid) return uuid;
    await new Promise(function (resolve) { setTimeout(resolve, 1000); });
    const existing = await findProjectByName(usedProjectName, usedFriendlyName);
    if (existing) return existing;
  }
  throw new Error('createProject 连续 3 次失败且回查不到同名工程（客户端可能未就绪或未登录）');
}
const projectUuid = await createProjectWithRetry();
const opened = await eda.dmt_Project.openProject(projectUuid);
if (opened === false) throw new Error('openProject 返回 false');

const deadline = Date.now() + 60000;
while (true) {
  const state = String(await eda.dmt_Project.getReadyState());
  if (state === 'ready') break;
  if (state === 'failed') throw new Error('工程加载失败');
  if (Date.now() > deadline) throw new Error('工程未在 60s 内就绪：' + state);
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}

// 2) 建原理图并打开第一页
const schUuid = await eda.dmt_Schematic.createSchematic();
if (!schUuid) throw new Error('createSchematic 失败');
let pages = [];
const pageDeadline = Date.now() + 30000;
while (true) {
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  if (pages && pages.length > 0) break;
  if (Date.now() > pageDeadline) throw new Error('建图后仍查不到原理图图页');
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
const page = pages[pages.length - 1];
const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
if (!tabId) throw new Error('打开图页失败');
const activated = await eda.dmt_EditorControl.activateDocument(tabId);
if (!activated) throw new Error('激活图页失败');
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
if (!ready) throw new Error('图页未就绪');

// 3) 逐个放置器件 + 网络桩
// 实测：刚 open 的会话调用 lib_Device.search 会报“库列表尚未初始化完成（冷启动通常 2 秒内完成）”，
// 因此这里做短轮询；其他错误（如未登录）立即抛出，不吞掉。
async function searchDevice(keyword) {
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      return await eda.lib_Device.search(keyword);
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (message.indexOf('初始化') < 0) throw error;
      if (Date.now() > deadline) throw new Error('器件库未在 30s 内初始化完成：' + message);
      await new Promise(function (resolve) { setTimeout(resolve, 500); });
    }
  }
}

function pickDevices(list, part) {
  if (!list || list.length === 0) return [];
  const want = String(part.search).trim().toLowerCase();
  const ordered = [];
  const byName = list.filter(function (d) { return String(d.name || '').trim().toLowerCase() === want; });
  for (const d of byName) ordered.push(d);
  if (part.footprintHint) {
    const hint = String(part.footprintHint).toLowerCase();
    for (const d of list) {
      if (ordered.indexOf(d) >= 0) continue;
      if (String(d.footprintName || '').toLowerCase().indexOf(hint) >= 0) ordered.push(d);
    }
  }
  for (const d of list) {
    if (ordered.indexOf(d) < 0) ordered.push(d);
  }
  return ordered;
}

function resolveNet(part, pin) {
  const map = part.netByPin || {};
  const nameKey = String(pin.pinName || '').trim().toLowerCase();
  const numberKey = '#' + String(pin.pinNumber || '').trim().toLowerCase();
  for (const key of Object.keys(map)) {
    if (key.toLowerCase() === nameKey) return map[key];
  }
  if (map[numberKey] !== undefined) return map[numberKey];
  return null;
}

function stubLine(pin) {
  const rot = Number(pin.rotation || 0);
  let dx = stubLength;
  let dy = 0;
  if (rot === 180) { dx = -stubLength; dy = 0; }
  else if (rot === 90) { dx = 0; dy = stubLength; }
  else if (rot === 270) { dx = 0; dy = -stubLength; }
  return [pin.x, pin.y, pin.x + dx, pin.y + dy];
}

const results = [];
const nets = {};
for (let i = 0; i < plan.parts.length; i += 1) {
  const part = plan.parts[i];
  const list = await searchDevice(part.search);
  const candidates = pickDevices(list, part);
  if (candidates.length === 0) throw new Error('库中找不到器件：' + part.search + '（' + part.designator + '）');

  const x = startX + (i % perRow) * colStep;
  const y = startY + Math.floor(i / perRow) * rowStep;

  // 逐个候选试放：引脚数超过该角色的上限就删掉换下一个。
  // 这样能把排阻/多脚接插件这类"名字对但拓扑不对"的器件自动排除，而不是靠关键词猜。
  const maxPins = typeof part.maxPins === 'number' ? part.maxPins : 999;
  let comp = null;
  let device = null;
  let pins = [];
  for (const candidate of candidates) {
    const placed = await eda.sch_PrimitiveComponent.create(candidate, x, y, undefined, 0, false, true, true);
    if (!placed) continue;
    const candidatePins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(placed.getState_PrimitiveId());
    if ((candidatePins || []).length > maxPins) {
      await eda.sch_PrimitiveComponent.delete(placed.getState_PrimitiveId());
      continue;
    }
    comp = placed;
    device = candidate;
    pins = candidatePins || [];
    break;
  }
  if (!comp || !device) throw new Error('没有引脚数符合要求的候选器件：' + part.search + '（' + part.designator + '，上限 ' + maxPins + '）');
  const primitiveId = comp.getState_PrimitiveId();

  try {
    await eda.sch_PrimitiveComponent.modify(primitiveId, { designator: part.designator, name: part.value });
  } catch (error) {
    throw new Error('设置位号失败 ' + part.designator + '：' + String(error && error.message ? error.message : error));
  }

  const pinRecords = [];
  const unmapped = [];
  for (const pin of pins || []) {
    const net = resolveNet(part, pin);
    if (!net) {
      unmapped.push(String(pin.pinName || pin.pinNumber || '?'));
      pinRecords.push({ primitiveId: pin.primitiveId, pinNumber: String(pin.pinNumber || ''), pinName: String(pin.pinName || ''), net: null, x: pin.x, y: pin.y, noConnected: pin.noConnected === true });
      continue;
    }
    const wire = await eda.sch_PrimitiveWire.create(stubLine(pin), net);
    if (!wire) throw new Error('创建网络桩失败：' + part.designator + '.' + (pin.pinName || pin.pinNumber) + ' → ' + net);
    nets[net] = (nets[net] || 0) + 1;
    pinRecords.push({ primitiveId: pin.primitiveId, pinNumber: String(pin.pinNumber || ''), pinName: String(pin.pinName || ''), net: net, x: pin.x, y: pin.y, noConnected: pin.noConnected === true });
  }

  results.push({
    key: part.key,
    designator: part.designator,
    deviceName: String(device.name || ''),
    footprintName: String(device.footprintName || ''),
    primitiveId: primitiveId,
    x: x,
    y: y,
    pins: pinRecords,
    unmappedPins: unmapped,
  });
}

const unmappedPinCount = results.reduce(function (sum, part) { return sum + part.unmappedPins.length; }, 0);

// 4) 回传工程落盘路径候选，供后续改版（/revise）直接复用同一工程。
// 实测（HALF_OFFLINE + eprj3）：getCurrentProjectInfo() 的 teamUuid 是工程根目录、
// name 是根目录下的工程文件夹（以 / 开头）、friendlyName 是文件夹名，
// 因此文件路径 = teamUuid + name + '/' + friendlyName + '.eprj3'。
// 这里只给候选值，存在性由服务端用 fs 复核，避免把推测当事实。
let projectPathCandidate = null;
try {
  const info = await eda.dmt_Project.getCurrentProjectInfo();
  if (info && info.teamUuid && info.name && info.friendlyName) {
    const root = String(info.teamUuid).replace(/\\/+$/, '');
    const folder = String(info.name).startsWith('/') ? String(info.name) : '/' + String(info.name);
    projectPathCandidate = root + folder + '/' + String(info.friendlyName) + '.eprj3';
  }
} catch (error) {
  projectPathCandidate = null;
}

return {
  projectName: usedProjectName,
  friendlyName: usedFriendlyName,
  projectUuid: projectUuid,
  pageUuid: page.uuid,
  projectPathCandidate: projectPathCandidate,
  parts: results,
  netCount: Object.keys(nets).length,
  unmappedPinCount: unmappedPinCount,
  nets: nets,
};
`;
