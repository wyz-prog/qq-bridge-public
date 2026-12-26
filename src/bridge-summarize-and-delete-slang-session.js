// 整函数搬出：summarizeAndDeleteSlangSession（24 行，原 src/bridge.js L5970~L5993）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSummarizeAndDeleteSlangSession(deps) {
  const locateSlangSessionFile = deps.locateSlangSessionFile;
  const fs = deps.fs;
  const summarizeSessionRecord = deps.summarizeSessionRecord;
  const appendJsonLine = deps.appendJsonLine;
  const lastJsonLineMatches = deps.lastJsonLineMatches;
  const log = deps.log;
  const deleteSlangSessionFiles = deps.deleteSlangSessionFiles;
  const archiveMachineSession = deps.archiveMachineSession;
  const buildSlangMeaningMap = deps.buildSlangMeaningMap;
  const SLANG_SUMMARY_FILE = deps.SLANG_SUMMARY_FILE;
  const SLANG_PURGE_MANIFEST = deps.SLANG_PURGE_MANIFEST;
  const api = deps.api;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;

  async function summarizeAndDeleteSlangSession(sessionId) {
    try {
      const file = locateSlangSessionFile(sessionId);
      if (!file) { archiveMachineSession(sessionId, 'slang-agent'); return false; }
      const rec = JSON.parse(fs.readFileSync(file, 'utf8'))?.record;
      const summary = summarizeSessionRecord({ record: rec, sessionId });
      const meaningMap = buildSlangMeaningMap();
      if (meaningMap.size) {
        summary.candidates = summary.candidates.map((c) => (meaningMap.has(c) ? `${c}（${meaningMap.get(c)}）` : c));
      }
      appendJsonLine(SLANG_SUMMARY_FILE, summary);
      if (!lastJsonLineMatches(SLANG_SUMMARY_FILE, sessionId)) throw new Error('摘要回读校验未通过');
      appendJsonLine(SLANG_PURGE_MANIFEST, { sessionId, purgedAt: new Date().toISOString(), why: 'session-invalidated', summaryShown: summary.summary });
      try {
        await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
      } catch (e) { log(`归档黑话会话失败（仍继续删除）${sessionId}: ${e?.message ?? e}`); }
      deleteSlangSessionFiles(sessionId, file);
      log(`黑话会话作废 → 已摘要入库并删除 ${sessionId}（候选 ${summary.candidates.length} / 考究 ${summary.researched.length}）`);
      return true;
    } catch (e) {
      log(`黑话会话摘要删除失败 ${sessionId}: ${e?.message ?? e}`);
      return false;
    }
  }

  return summarizeAndDeleteSlangSession;
}
