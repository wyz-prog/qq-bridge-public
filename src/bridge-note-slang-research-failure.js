// 整函数搬出：noteSlangResearchFailure（11 行，原 src/bridge.js L5792~L5802）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createNoteSlangResearchFailure(deps) {
  const log = deps.log;
  const slangResearchBackoffMs = deps.slangResearchBackoffMs;
  const slangResearchMaxFails = deps.slangResearchMaxFails;
  const slangResearchBackoff = deps.slangResearchBackoff;

  function noteSlangResearchFailure(ids, errorMessage) {
    const nextAt = Date.now();
    for (const id of ids) {
      const prev = slangResearchBackoff.get(id) ?? { fails: 0 };
      const fails = prev.fails + 1;
      slangResearchBackoff.set(id, { fails, nextAt: nextAt + slangResearchBackoffMs(fails), lastError: errorMessage });
      if (fails >= slangResearchMaxFails()) {
        log(`黑话研究：候选 ${id} 已连续失败 ${fails} 次，暂时放弃（重启后重新计数）`);
      }
    }
  }

  return noteSlangResearchFailure;
}
