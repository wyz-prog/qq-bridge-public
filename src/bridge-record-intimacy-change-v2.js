// 整函数搬出：recordIntimacyChangeV2（18 行，原 src/bridge.js L15282~L15299）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordIntimacyChangeV2(deps) {
  const fs = deps.fs;
  const INTIMACY_HISTORY_FILE = deps.INTIMACY_HISTORY_FILE;

  function recordIntimacyChangeV2(st, key, from, to, target) {
    try {
      const d = Math.round((to - from) * 10) / 10;
      if (!Number.isFinite(d) || Math.abs(d) < 0.1) return;
      const rec = {
        at: Date.now(),
        key: String(key || ''),
        name: String(st?.displayName || key || ''),
        from: Math.round(from * 10) / 10,
        to: Math.round(to * 10) / 10,
        d,
        target: Math.round(Number(target) * 10) / 10,
      };
      fs.appendFileSync(INTIMACY_HISTORY_FILE, JSON.stringify(rec) + '\n');
      const lines = fs.readFileSync(INTIMACY_HISTORY_FILE, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 500) fs.writeFileSync(INTIMACY_HISTORY_FILE, lines.slice(-500).join('\n') + '\n');
    } catch {}
  }

  return recordIntimacyChangeV2;
}
