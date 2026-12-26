// 整函数搬出：isSafeLocalMediaPath（11 行，原 src/bridge.js L10047~L10057）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsSafeLocalMediaPath(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const cfg = deps.cfg;

  function isSafeLocalMediaPath(filePath) {
    try {
      const real = fs.realpathSync(String(filePath));
      const homeDir = cfg.snowluma?.homeDir ? String(cfg.snowluma.homeDir) : null;
      if (!homeDir) return false;
      const realHome = fs.realpathSync(homeDir);
      return real === realHome || real.startsWith(realHome + path.sep);
    } catch {
      return false;
    }
  }

  return isSafeLocalMediaPath;
}

// 2026-12-24：她自己发出去的图（AI 生成图在 state/generated、相册图在 state/album-out）
// 也要能被她自己再取回来看。不能塞进上面那个函数——那个只认 snowluma homeDir，
// 是「入站文件缓存」的口；这里是「我们自己写出去的产物」的口，两个白名单必须分开写，
// 否则为了让她看自己的图，等于把整个入站缓存也放开了。
// 口子很小：只认调用方显式给的 roots，路径必须 realpath 落在 roots 里面。
export function createIsSafeSelfMediaPath(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const roots = (Array.isArray(deps.roots) ? deps.roots : []).filter(Boolean);
  // 2026-12-25：roots 里一旦放了「她自己的 playground」，那目录里还有她的便签/日记 md。
  // 只按目录放行等于把她的笔记也变成可外发——她发张截图顺手把 note 带出去就漏了。
  // 所以再叠一层扩展名闸：deps.allowExt 不传就保持旧行为（只判目录），传了就只认这些后缀。
  const allowExt = typeof deps.allowExt === 'string' && deps.allowExt.trim()
    ? new RegExp(deps.allowExt.trim(), 'i')
    : null;

  function isSafeSelfMediaPath(filePath) {
    const raw = String(filePath ?? '').trim();
    if (!raw) return false;
    let real;
    try { real = fs.realpathSync(raw); } catch { return false; }
    // 后缀闸按 realpath 之后的结果判，不是按传进来的字符串：
    // 否则 `shot.png` 这个软链指向 note.md 时，raw 过闸、读到的却是笔记。
    if (allowExt && !allowExt.test(real)) return false;
    for (const root of roots) {
      try {
        const realRoot = fs.realpathSync(root);
        if (real === realRoot || real.startsWith(realRoot + path.sep)) return true;
      } catch { /* 目录还不存在（比如还没画过图）就当不在白名单里 */ }
    }
    return false;
  }

  return isSafeSelfMediaPath;
}
