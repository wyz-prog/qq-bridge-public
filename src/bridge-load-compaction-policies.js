// 整函数搬出：loadCompactionPolicies（35 行，原 src/bridge.js L14346~L14380）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLoadCompactionPolicies(deps) {
  const path = deps.path;
  const os = deps.os;
  const fs = deps.fs;
  const setCompactionPolicyCache = deps.setCompactionPolicyCache;

  const getCompactionPolicyCache = deps.getCompactionPolicyCache;
  function loadCompactionPolicies() {
    const now = Date.now();
    if (getCompactionPolicyCache() && now - getCompactionPolicyCache().at < 5 * 60_000) return getCompactionPolicyCache().map;
    const map = new Map();
    try {
      const file = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      let inPolicies = false;
      let baseIndent = -1;
      let cur = null;
      for (const line of lines) {
        if (!inPolicies) {
          if (/^\s*modelPolicies:\s*$/.test(line)) {
            inPolicies = true;
            baseIndent = line.search(/\S/);
          }
          continue;
        }
        const indent = line.search(/\S/);
        if (line.trim() && indent >= 0 && indent <= baseIndent) { inPolicies = false; cur = null; continue; }
        const p = /^\s*-\s*provider:\s*(\S+)/.exec(line);
        if (p) { cur = { provider: p[1], model: '', ratio: 0 }; continue; }
        if (!cur) continue;
        const m = /^\s*model:\s*(\S+)/.exec(line);
        if (m) { cur.model = m[1]; continue; }
        const r = /^\s*thresholdRatio:\s*([\d.]+)/.exec(line);
        if (r) {
          cur.ratio = Number(r[1]);
          if (cur.provider && cur.model && cur.ratio > 0) map.set(`${cur.provider}/${cur.model}`, cur.ratio);
        }
      }
    } catch { /* 读不到就当作没有策略：压缩规避整体跳过，绝不猜 */ }
    setCompactionPolicyCache({ at: now, map });
    return map;
  }

  return loadCompactionPolicies;
}
