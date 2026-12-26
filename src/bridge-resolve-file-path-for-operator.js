// 整函数搬出：resolveFilePathForOperator（18 行，原 src/bridge.js L4445~L4462）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveFilePathForOperator(deps) {
  const path = deps.path;
  const normalizeLocalFilePath = deps.normalizeLocalFilePath;
  const fs = deps.fs;
  const fileLibraryLookup = deps.fileLibraryLookup;
  const fileCfg = deps.fileCfg;

  // 文案里的文件名：POSIX 的 path.basename 不认反斜杠，Linux 上会把「盘符 + 反斜杠路径」整串吐给用户（CI 上 batch17 就红在这里）。
  // 用 win32 语义取末段 —— 它对 / 和 \ 都当分隔符，两种写法都给出同一个文件名。
  const baseLabel = (p) => path.win32.basename(String(p ?? '').replace(/[\\/]+$/, '')) || String(p ?? '');

  function resolveFilePathForOperator(input) {
    const fc = fileCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少文件路径');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('文件只接受本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    // 2026-12-19：跨平台口径。path.isAbsolute 在 Linux 上不认盘符开头的 Windows 路径（POSIX 只认 / 开头），
    // 而本机（Windows）传进来的就是盘符路径；CI 上这条因此整批红（batch17/21/32）。
    if (path.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^file:\/\//i.test(raw) || raw.startsWith('~')) {
      const abs = normalizeLocalFilePath(raw);
      if (fs.existsSync(abs)) return { path: abs, via: 'absolute', resolvedFrom: raw };
      throw new Error(`找不到文件：${baseLabel(abs)}`);
    }
    const hit = fileLibraryLookup(fc, raw);
    if (hit) return { path: hit, via: 'file-dir-safe', resolvedFrom: raw };
    const cwdHit = fileLibraryLookup({ dir: process.cwd(), allowExt: fc.allowExt }, raw);
    if (cwdHit) return { path: cwdHit, via: 'cwd', resolvedFrom: raw };
    throw new Error(`找不到文件「${raw}」（文件库与当前目录都没有）`);
  }

  return resolveFilePathForOperator;
}
