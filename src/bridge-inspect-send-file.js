// 整函数搬出：inspectSendFile（14 行，原 src/bridge.js L4384~L4397）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createInspectSendFile(deps) {
  const fs = deps.fs;
  const formatBytes = deps.formatBytes;
  const path = deps.path;
  const fileCfg = deps.fileCfg;

  function inspectSendFile(filePath, fc = fileCfg()) {
    let st;
    try { st = fs.statSync(filePath); } catch { return { ok: false, error: '文件不存在' }; }
    if (!st.isFile()) return { ok: false, error: '不是一个普通文件' };
    if (st.size <= 0) return { ok: false, error: '文件是空的（0 字节）' };
    if (st.size > fc.maxBytes) {
      return { ok: false, error: `文件太大：${formatBytes(st.size)}，上限 ${formatBytes(fc.maxBytes)}` };
    }
    const ext = path.extname(filePath).toLowerCase();
    if (fc.allowExt.length && !fc.allowExt.includes(ext)) {
      return { ok: false, error: `不允许的文件类型「${ext || '无扩展名'}」（socialV2.file.allowExt：${fc.allowExt.join(' ')}）` };
    }
    return { ok: true, size: st.size, name: path.basename(filePath), ext, mtimeMs: st.mtimeMs };
  }

  return inspectSendFile;
}
