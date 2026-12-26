import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// 整函数搬出：summarizeAndPurgeSlangSessions（106 行，原 src/bridge.js L8035~L8140）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSummarizeAndPurgeSlangSessions(deps) {
  const listDshSessionDirs = deps.listDshSessionDirs;
  const summarizeSessionRecord = deps.summarizeSessionRecord;
  const appendJsonLine = deps.appendJsonLine;
  const lastJsonLineMatches = deps.lastJsonLineMatches;
  const log = deps.log;
  const locateSlangSessionFile = deps.locateSlangSessionFile;
  const readArchivedSessionIds = deps.readArchivedSessionIds;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const buildSlangMeaningMap = deps.buildSlangMeaningMap;
  const SLANG_SUMMARY_FILE = deps.SLANG_SUMMARY_FILE;
  const SLANG_PURGE_MANIFEST = deps.SLANG_PURGE_MANIFEST;
  const api = deps.api;
  const state = deps.state;
  const SLANG_SESSION_FILE = deps.SLANG_SESSION_FILE;
  const STATE_DIR = deps.STATE_DIR;

  async function summarizeAndPurgeSlangSessions({ apply = false, minAgeMs = 2 * 3600 * 1000, limit = 50 } = {}) {
    const archived = readArchivedSessionIds();
    const active = new Set(Object.values(state.sessions || {}));
    let liveSlangSessionId = null;
    try {
      const raw = JSON.parse(fs.readFileSync(SLANG_SESSION_FILE, 'utf8'));
      liveSlangSessionId = String(raw?.sessionId ?? '').trim() || null;
    } catch {}
    const slangCwd = path.join(STATE_DIR, 'slang-agent');
    const now = Date.now();
    const found = [];
    for (const dir of listDshSessionDirs()) {
      if (!dir.includes('session_projcache')) continue; // 另一侧是「每个会话一个原始目录」，不是平面 json
      let names = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const rawId = name.slice(0, -5);
        const sessionId = rawId.startsWith('session-') ? rawId : `session-${rawId}`;
        if (active.has(sessionId)) continue;
        if (sessionId === liveSlangSessionId) continue;
        let rec;
        try { rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))?.record; } catch { continue; }
        if (!String(rec?.identity?.cwd ?? '').startsWith(slangCwd)) continue; // 只动黑话工作区
        const createdAt = Number(rec?.identity?.createdAt ?? 0) || 0;
        if (!createdAt || now - createdAt < minAgeMs) continue;
        found.push({ sessionId, file: path.join(dir, name), createdAt });
        if (found.length >= limit) break;
      }
      if (found.length >= limit) break;
    }

    const meaningMap = buildSlangMeaningMap();
    const items = [];
    let summarized = 0, verified = 0, purged = 0;
    const failed = [];
    for (const item of found) {
      try {
        const rec = JSON.parse(fs.readFileSync(item.file, 'utf8'))?.record;
        const summary = summarizeSessionRecord({ record: rec, sessionId: item.sessionId });
        // 候选词条补释义：库里已有定义的直接带上，避免摘要留下一堆无意义的裸词
        if (meaningMap.size) {
          summary.candidates = summary.candidates.map((c) => (meaningMap.has(c) ? `${c}（${meaningMap.get(c)}）` : c));
          summary.researched = summary.researched.map((r) => (r.meaning ? r : { ...r, ...(meaningMap.has(r.content) ? { meaning: meaningMap.get(r.content) } : {}) }));
        }
        const entry = { sessionId: item.sessionId, candidates: summary.candidates.length, researched: summary.researched.length, turns: summary.turns?.total ?? 0 };
        // 试运行必须真的无副作用：只算出摘要给你看，一个字节都不写盘（否则多跑几次就灌重复行）
        if (!apply) {
          items.push({ ...entry, wouldDelete: true, bytes: fs.statSync(item.file).size, preview: summary.summary, candidatesList: summary.candidates.slice(0, 10), researchedList: summary.researched.slice(0, 6) });
          continue;
        }
        // ① 摘要先落盘
        appendJsonLine(SLANG_SUMMARY_FILE, summary);
        // ② 回读校验：确认这一条真的写进去了（不校验就删 = 摘要丢了都不知道）
        if (!lastJsonLineMatches(SLANG_SUMMARY_FILE, item.sessionId)) {
          throw new Error('摘要回读校验未通过，已停止删除');
        }
        verified += 1;
        summarized += 1;
        // ③ 摘要在盘上了 → 写删除清单（留痕，事后知道删过什么）
        appendJsonLine(SLANG_PURGE_MANIFEST, { sessionId: item.sessionId, purgedAt: new Date().toISOString(), summaryShown: summary.summary });
        // ④ 先让 DSH 隐藏，再删文件；隐藏失败且本就没归档过的，宁可不删（避免 GUI 留下断链条目）
        try {
          await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        } catch (e) {
          if (!archived.has(item.sessionId)) throw new Error(`归档失败，放弃删除：${e?.message ?? e}`);
        }
        const rawName = item.sessionId.replace(/^session-/, '');
        const rawDir = path.join(os.homedir(), '.dsh', 'sessions', '--D-qq-bridge-state-slang-agent--', rawName);
        try { fs.rmSync(rawDir, { recursive: true, force: true }); } catch {}
        fs.unlinkSync(item.file);
        purged += 1;
        items.push({ ...entry, deleted: true });
        log(`黑话会话已摘要并删除 ${item.sessionId}（候选 ${summary.candidates.length} / 考究 ${summary.researched.length} 已入库）`);
      } catch (e) {
        failed.push({ sessionId: item.sessionId, error: e?.message ?? String(e) });
        log(`黑话会话处理失败 ${item.sessionId}: ${e?.message ?? e}`);
      }
    }
    // ── 第二阶段：只剩原始目录、连投影都没留下的死残留 ──
    // 这类东西 DSH 也没登记（不在 workspace.json 的工作区 sessionIds 里），GUI 看不见、
    // 内容只是一个几百字节的会话头，没有任何可摘要的信息，纯粹占磁盘。
    // 判断标准很硬：**没有任何投影文件 + 不在活跃映射里**才会被收走。
    const deadRaw = [];
    try {
      const rawRoot = path.join(os.homedir(), '.dsh', 'sessions', '--D-qq-bridge-state-slang-agent--');
      for (const name of fs.readdirSync(rawRoot)) {
        const id = name.startsWith('session-') ? name : `session-${name}`;
        if (active.has(id)) continue;
        if (locateSlangSessionFile(id)) continue; // 还有投影 = 还在服役，别碰
        deadRaw.push({ id, dir: path.join(rawRoot, name) });
      }
    } catch {}
    let deadPurged = 0;
    if (apply) {
      const deadNote = [];
      for (const d of deadRaw) {
        try { fs.rmSync(d.dir, { recursive: true, force: true }); deadPurged += 1; deadNote.push(d.id); } catch {}
      }
      if (deadPurged) {
        appendJsonLine(SLANG_PURGE_MANIFEST, { kind: 'dead-raw-dirs', count: deadPurged, purgedAt: new Date().toISOString(), ids: deadNote });
        log(`已清理黑话原始死残留 ${deadPurged} 个目录（无投影、DSH 未登记，无内容可摘要）`);
      }
    }
    return { ok: failed.length === 0, dryRun: !apply, count: found.length, summarized, verified, purged, deadRawFound: deadRaw.length, deadRawPurged: deadPurged, items, failed, summaryFile: SLANG_SUMMARY_FILE, manifest: SLANG_PURGE_MANIFEST };
  }

  return summarizeAndPurgeSlangSessions;
}
