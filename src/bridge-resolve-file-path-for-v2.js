// 整函数搬出：resolveFilePathForV2（23 行，原 src/bridge.js L4499~L4521）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveFilePathForV2(deps) {
  const path = deps.path;
  const normalizeLocalFilePath = deps.normalizeLocalFilePath;
  const voicePathInsideLibrary = deps.voicePathInsideLibrary;
  const fileLibraryLookup = deps.fileLibraryLookup;
  const fs = deps.fs;
  const fileCfg = deps.fileCfg;

  // 文案里的目录名：POSIX 的 path.basename 不认反斜杠，Linux 上会把「盘符 + 反斜杠目录」整串吐给用户（CI 上就红在这里）。
  // 用 win32 语义取末段 —— 它对 / 和 \ 都当分隔符，两种写法都给出 files。
  const dirLabel = (p) => path.win32.basename(String(p ?? '').replace(/[\\/]+$/, '')) || String(p ?? '');

  function resolveFilePathForV2(input) {
    const fc = fileCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少文件：给文件库里的文件名');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('文件只接受本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    // 2026-12-19：跨平台口径。path.isAbsolute 在 Linux 上不认盘符开头的 Windows 路径（POSIX 只认 / 开头），
    // 但本机（Windows）传进来的就是盘符路径；CI 上因此整批判成「文件库里找不到」。
    // 盘符/UNC 用 win32 语义补上 —— 路径判定不该跟着跑代码的机器变。
    const isAbs = path.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^file:\/\//i.test(raw) || raw.startsWith('~');
    if (isAbs) {
      const abs = normalizeLocalFilePath(raw);
      const confined = voicePathInsideLibrary(fc, abs);
      if (confined) return { path: confined, via: 'file-dir-confined', resolvedFrom: raw };
      throw new Error(`文件只能从文件库取（文件库目录：${dirLabel(fc.dir)}）；即使是绝对路径也必须位于文件库之内。请把文件放进文件库，或用操作者通道（CLI / 控制台）发送库外文件。`);
    }
    const hit = fileLibraryLookup(fc, raw);
    if (hit) return { path: hit, via: 'file-dir-safe', resolvedFrom: raw };
    const looksLikeEscape = /(^|[\\/])\.\.([\\/]|$)/.test(raw);
    if (looksLikeEscape) throw new Error('文件只能从文件库取：路径里出现了「..」，已拒绝（防止读到库外的本机文件）');
    let library = [];
    try { library = fs.readdirSync(fc.dir).filter((x) => fs.statSync(path.join(fc.dir, x)).isFile()); } catch {}
    const hint = library.length ? `文件库里现有：${library.slice(0, 12).join('、')}` : `文件库（${dirLabel(fc.dir)}）目前是空的，先把文件放进去`;
    throw new Error(`文件库里找不到「${raw}」。${hint}`);
  }

  return resolveFilePathForV2;
}
