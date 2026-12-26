// 整函数搬出：runSlangResearch（22 行，原 src/bridge.js L6075~L6096）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRunSlangResearch(deps) {
  const slangResearchMaxFails = deps.slangResearchMaxFails;
  const slangResearchBatchSize = deps.slangResearchBatchSize;
  const runSlangResearchBatch = deps.runSlangResearchBatch;
  const cfg = deps.cfg;
  const dshReady = deps.dshReady;
  const slangResearchingIds = deps.slangResearchingIds;
  const slangResearchBackoff = deps.slangResearchBackoff;

  async function runSlangResearch(candidates) {
    if (!candidates || !candidates.length) return;
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    const now = Date.now();
    const due = [];
    for (const e of candidates) {
      if (!e || !e.id) continue;
      if (slangResearchingIds.has(e.id)) continue;
      const b = slangResearchBackoff.get(e.id);
      if (b && (b.fails ?? 0) >= slangResearchMaxFails()) continue; // 这只词多次无望，跳过
      if (b && b.nextAt > now) continue; // 退避冷却未到
      due.push(e);
    }
    if (!due.length) return;
    const size = slangResearchBatchSize();
    // 分批串行：上一批跑完再跑下一批。并行会同时向同一个学习会话排多个 turn，
    // mode:'queue' 下它们彼此排队，反而把等待时间叠上去，更容易整体超时。
    for (let i = 0; i < due.length; i += size) {
      await runSlangResearchBatch(due.slice(i, i + size));
    }
  }

  return runSlangResearch;
}
