// 整函数搬出：recordWakeScoreShadow（24 行，原 src/bridge.js L15346~L15369）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordWakeScoreShadow(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const wakeScoreConfig = deps.wakeScoreConfig;
  const STATE_DIR = deps.STATE_DIR;

  function recordWakeScoreShadow(key, scene, d, via) {
    try {
      if (String(wakeScoreConfig().mode) !== 'shadow') return;
      const file = path.join(STATE_DIR, 'wake-score-shadow.jsonl');
      try {
        if (fs.statSync(file).size > 8 * 1024 * 1024) fs.renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'));
      } catch {}
      const why = (d?.scored?.reasons ?? [])
        .filter((r) => r.k !== 'jitter')
        .map((r) => `${r.k}${r.delta > 0 ? '+' : ''}${r.delta}`)
        .join(' ');
      fs.appendFileSync(file, JSON.stringify({
        t: new Date().toISOString(),
        key,
        scene,
        via,
        score: d?.scored?.score ?? null,
        verdict: d?.scored?.verdict ?? null,
        legacy: !!d?.legacyTrigger,
        would: !!d?.trigger,
        why
      }) + '\n', 'utf8');
    } catch {}
  }

  return recordWakeScoreShadow;
}
