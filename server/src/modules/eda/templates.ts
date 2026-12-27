// 运行在编辑器命令空间里的脚本模板（async 函数体，通过 --code-file 传入）。
// 约束：编辑器侧只有 `eda` 命名空间与 `__CLI__.args`，没有 Node API；
// 业务失败必须在脚本内 throw，否则 CLI 的 ok:true 会掩盖未完成的导出。
//
// 真机实测结论（v4.1.140，示例工程_快速入门.eprj2）：
// 1) 导出类接口要求目标文档已打开、已激活且就绪，否则 getNetlistFile 静默返回 undefined（不抛错）。
// 2) getNetlistFile 的 netlistType 收的是枚举值（JLCEDA / EasyEDA / Protel2...），传键名 JLCEDA_PRO 会返回 undefined。
// 3) getBomFile 传 [{property:'Add into BOM', includeValue:'yes'}] 会把普通工程全部过滤掉，只剩表头，默认必须不过滤。
// 4) BOM 的 csv 是 UTF-16LE 且带 BOM；xlsx 与 gerber 都是 zip。

/** 公共前置：入参、体积上限、文档打开就绪、二进制转 base64 回传。 */
const PRELUDE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const DOC_READY_TIMEOUT_MS = 60000;
if (typeof eda === 'undefined' || !eda) {
  throw new Error('eda 命名空间不可用：会话可能尚未就绪，请重新 open 或检查会话状态');
}

function __toBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

// 刚 open 完的工程，文档树是异步构建的：不等待就查 getAllSchematicPagesInfo 会误判“工程为空”。
// 实测 waitForReady() 在 notLoaded 阶段会立即返回 false（不阻塞），因此这里改为轮询 getReadyState。
async function __ensureProjectReady(timeoutMs) {
  const project = eda.dmt_Project;
  if (!project || typeof project.getReadyState !== 'function') return;
  const budget = typeof timeoutMs === 'number' ? timeoutMs : 60000;
  const deadline = Date.now() + budget;
  let state = null;
  while (true) {
    state = String(await project.getReadyState());
    if (state === 'ready') return;
    if (state === 'failed') throw new Error('工程加载失败（getReadyState 返回 failed），请检查工程文件是否完好');
    if (Date.now() > deadline) throw new Error('工程未在 ' + budget + 'ms 内就绪，当前状态：' + state);
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
  }
}

// 工程 ready 之后文档树仍会晚一步建好（实测 ready 约 1.4s、文档可读约 1.9s），这里做短轮询。
async function __listDocuments(loader, emptyMessage, timeoutMs) {
  const budget = typeof timeoutMs === 'number' ? timeoutMs : 60000;
  const deadline = Date.now() + budget;
  while (true) {
    const list = await loader();
    if (list && list.length > 0) return list;
    if (Date.now() > deadline) throw new Error(emptyMessage);
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
  }
}

// 导出类接口只对“已打开、已激活、已就绪”的文档有效，这一步不能省。
async function __ensureDocument(kind, documentUuid) {
  await __ensureProjectReady();
  const control = eda.dmt_EditorControl;
  let target = documentUuid;
  if (!target) {
    if (kind === 'pcb') {
      const boards = await __listDocuments(function () { return eda.dmt_Pcb.getAllPcbsInfo(); }, '当前工程没有 PCB，无法导出 Gerber');
      target = boards[0].uuid;
    } else {
      const pages = await __listDocuments(function () { return eda.dmt_Schematic.getAllSchematicPagesInfo(); }, '当前工程没有原理图图页，无法导出');
      target = pages[0].uuid;
    }
  }
  const tabId = await control.openDocument(target);
  if (!tabId) throw new Error('打开文档失败：' + target);
  const activated = await control.activateDocument(tabId);
  if (!activated) throw new Error('激活文档失败：' + tabId + '（lazy 标签页未激活时不会加载数据）');
  const ready = await control.waitForDocumentReady(tabId, DOC_READY_TIMEOUT_MS);
  if (!ready) throw new Error('文档未在 ' + DOC_READY_TIMEOUT_MS + 'ms 内就绪：' + tabId);
  return { documentUuid: target, tabId: tabId };
}

async function __readFile(file, fallbackName) {
  if (!file) throw new Error('客户端未返回文件');
  if (typeof file.size === 'number' && file.size > MAX_PAYLOAD_BYTES) {
    throw new Error('产物大小 ' + file.size + ' 超过上限 ' + MAX_PAYLOAD_BYTES + ' 字节');
  }
  const buffer = await file.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) throw new Error('产物内容为空');
  if (buffer.byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error('产物大小 ' + buffer.byteLength + ' 超过上限 ' + MAX_PAYLOAD_BYTES + ' 字节');
  }
  return {
    fileName: file.name || fallbackName,
    buffer: buffer,
    bytes: new Uint8Array(buffer)
  };
}

function __isZip(bytes) {
  return bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function __decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > 1 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer);
  }
  return new TextDecoder('utf-8').decode(buffer);
}
`.trim();

/** 探测命名空间是否可用，作为桥接链路的健康检查。 */
export const PROBE_SOURCE = `
${PRELUDE}
const namespaces = Object.keys(eda).sort();
const required = ['sch_ManufactureData', 'pcb_ManufactureData', 'sys_Environment', 'sys_FileSystem', 'dmt_EditorControl'];
const missing = required.filter(function (key) { return namespaces.indexOf(key) === -1; });
if (missing.length > 0) {
  throw new Error('缺少关键命名空间：' + missing.join(', '));
}
return {
  namespaces: namespaces,
  argEcho: args,
  checkedAt: new Date().toISOString()
};
`.trim();

/** 导出网表：产物按原始字节 base64 回传，由服务端落盘。 */
export const EXPORT_NETLIST_SOURCE = `
${PRELUDE}
const doc = await __ensureDocument('sch', args.documentUuid);
const api = eda.sch_ManufactureData;
if (!api || typeof api.getNetlistFile !== 'function') {
  throw new Error('当前客户端不支持 sch_ManufactureData.getNetlistFile');
}
const fileName = typeof args.fileName === 'string' && args.fileName ? args.fileName : 'netlist';
const netlistType = typeof args.netlistType === 'string' && args.netlistType ? args.netlistType : null;
const file = netlistType
  ? await api.getNetlistFile(fileName, netlistType)
  : await api.getNetlistFile(fileName);
if (!file) {
  throw new Error(
    '网表导出返回空' + (netlistType
      ? '：netlistType「' + netlistType + '」可能不是有效枚举值（应为 JLCEDA / EasyEDA / Protel2 / PADS / Allegro / DISA / ISDN）'
      : '：请确认原理图图页已打开并就绪')
  );
}
const read = await __readFile(file, fileName + '.enet');
if (!netlistType) {
  let parsed = null;
  try {
    parsed = JSON.parse(__decodeText(read.buffer));
  } catch (error) {
    throw new Error('网表不是合法 JSON：' + String(error && error.message));
  }
  if (!parsed || !parsed.components) {
    throw new Error('网表缺少 components 字段，导出结果不可信');
  }
}
return {
  fileName: read.fileName,
  size: read.buffer.byteLength,
  mimeType: 'application/json',
  encoding: 'base64',
  netlistType: netlistType || 'default',
  documentUuid: doc.documentUuid,
  content: __toBase64(read.buffer)
};
`.trim();

/** 导出 BOM：默认 xlsx 且不做属性过滤（实测过滤会导致普通工程只剩表头）。 */
export const EXPORT_BOM_SOURCE = `
${PRELUDE}
const doc = await __ensureDocument('sch', args.documentUuid);
const api = eda.sch_ManufactureData;
if (!api || typeof api.getBomFile !== 'function') {
  throw new Error('当前客户端不支持 sch_ManufactureData.getBomFile');
}
const fileName = typeof args.fileName === 'string' && args.fileName ? args.fileName : 'bom';
const fileType = args.fileType === 'csv' ? 'csv' : 'xlsx';
// filterInBomOnly 默认 false：实测带上该规则会把没有对应属性的元件全部排除。
const filterOptions = args.filterInBomOnly === true
  ? [{ property: 'Add into BOM', includeValue: 'yes' }]
  : undefined;
const file = await api.getBomFile(fileName, fileType, undefined, filterOptions);
if (!file) throw new Error('BOM 导出返回空：请确认原理图图页已打开并就绪');
const read = await __readFile(file, fileName + '.' + fileType);

if (fileType === 'csv') {
  const text = __decodeText(read.buffer);
  const rows = text.split(/\\r?\\n/).filter(function (line) { return line.trim().length > 0; });
  if (rows.length < 2) throw new Error('BOM 只有表头没有数据行：请检查筛选规则或工程内是否有元件');
} else if (!__isZip(read.bytes)) {
  throw new Error('BOM xlsx 不是合法 zip（前两字节应为 PK），导出结果不可信');
}

return {
  fileName: read.fileName,
  size: read.buffer.byteLength,
  mimeType: fileType === 'csv'
    ? 'text/csv'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  encoding: 'base64',
  fileType: fileType,
  documentUuid: doc.documentUuid,
  content: __toBase64(read.buffer)
};
`.trim();

/** 导出 PCB 制版文件（Gerber zip），默认参数与编辑器一键导出一致。 */
export const EXPORT_GERBER_SOURCE = `
${PRELUDE}
const doc = await __ensureDocument('pcb', args.documentUuid);
const api = eda.pcb_ManufactureData;
if (!api || typeof api.getGerberFile !== 'function') {
  throw new Error('当前客户端不支持 pcb_ManufactureData.getGerberFile');
}
const fileName = typeof args.fileName === 'string' && args.fileName ? args.fileName : 'gerber';
const file = await api.getGerberFile(fileName);
if (!file) throw new Error('Gerber 导出返回空：请确认 PCB 文档已打开并就绪');
const read = await __readFile(file, fileName + '.zip');
if (!__isZip(read.bytes)) {
  throw new Error('Gerber 产物不是合法 zip（前两字节应为 PK），导出结果不可信');
}
return {
  fileName: read.fileName.indexOf('.') === -1 ? read.fileName + '.zip' : read.fileName,
  size: read.buffer.byteLength,
  mimeType: 'application/zip',
  encoding: 'base64',
  documentUuid: doc.documentUuid,
  content: __toBase64(read.buffer)
};
`.trim();
