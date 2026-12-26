// cron-kb-query-watch.mjs —— 原豆包定时任务「检索留痕校准检查」（40 21 * * *）的本地替代（2026-12-22）
//
// 为什么搬走：豆包定时任务每跑一次就在客户端会话里留一条汇报，7 个任务攒出几十条未读。
// 这条本质是「跑 kb-library queries --json → 追加一行样本 → 按 total/reason 出一行状态」，
// 判据全写在原 query 里，不需要模型临场判断，所以改成计划任务 + 脚本，结果只写日志。
//
// 计划任务名：QQBridge-KbQueryWatch（每天 21:40）
// 手工验：node /srv/qq-bridge\scripts\cron-kb-query-watch.mjs
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const KB = 'D:/agent-data/.workbuddy/kb';
const WATCH = `${KB}/.state/query-watch.jsonl`;
const LOG = 'D:/qq-bridge/logs/kb-query-watch.log';
const NEED = 'D:/qq-bridge/logs/cron-failures.log';   // 需要人看的东西统一落这里
mkdirSync(dirname(LOG), { recursive: true });
mkdirSync(dirname(WATCH), { recursive: true });

const r = spawnSync(process.execPath, ['kb-library.mjs', 'queries', '--json'], {
  cwd: KB, encoding: 'utf8', windowsHide: true,
});
const stamp = new Date().toISOString();
let q = null;
try { q = JSON.parse(String(r.stdout || '').trim()); } catch { /* 下面按解析失败处理 */ }

let line;
if (!q) {
  const why = String(r.stderr || r.error?.message || '输出不是 JSON').trim().slice(0, 300).replace(/\s+/g, ' ');
  line = `${stamp} 读数失败 exit=${r.status} ${why}`;
  appendFileSync(NEED, `${stamp} kb-query-watch 读数失败：${why}\n`, 'utf8');
} else {
  const total = Number(q.total) || 0;
  const target = Number(q.target) || 50;
  const reason = String(q.reason || '');
  const gaps = Array.isArray(q.gaps) ? q.gaps : [];
  // 原 query 的判据：total=0 分 reason 三种；0<total<50 静默一行；>=50 出报告
  if (total === 0) {
    if (reason === 'code-stale') {
      // 昨日也是 code-stale 才提醒（同一件事只催一次），用上一行样本判断
      let prev = '';
      try { prev = readFileSync(WATCH, 'utf8').trim().split('\n').pop() || ''; } catch { /* 没有历史 */ }
      const already = prev.includes('"reason":"code-stale"');
      line = `${stamp} 未开表：reason=code-stale${already ? '（昨日同样，需重启豆包或开新会话）' : '（首日，先观察）'}`;
      if (already) appendFileSync(NEED, `${stamp} 检索留痕两天都是 code-stale：需重启豆包或开新会话\n`, 'utf8');
    } else if (reason === 'nobody-searched') {
      line = `${stamp} 未开表（代码已新，没人搜过）`;
    } else if (reason === 'no-mcp-process') {
      line = `${stamp} MCP 未运行，本项无法计数`;
    } else {
      line = `${stamp} 未开表 reason=${reason || '未知'}`;
    }
  } else if (total < target) {
    line = `${stamp} 留痕 ${total}/${target}，零结果 ${q.zero ?? 0}，弱命中 ${q.weak ?? 0}，无异常`;
  } else {
    const d = q.dist || {};
    // 达标后只催一次：目标达成是"一次性待办"，不是每天一条提醒。
    // 上一行样本已经是 ready 就说明报过了，静默一行即可（口径与 code-stale 分支一致）。
    let prev = '';
    try { prev = readFileSync(WATCH, 'utf8').trim().split('\n').pop() || ''; } catch { /* 没有历史 */ }
    const alreadyReady = prev.includes('"ready":true');
    line = `${stamp} 留痕已到 ${total}/${target}（ready${alreadyReady ? '·已报过，不重复催' : ''}），p25=${d.p25} p50=${d.p50} p75=${d.p75} p90=${d.p90} max=${d.max}，缺口簇 ${gaps.length} 个`;
    if (!alreadyReady) {
      appendFileSync(NEED, `${stamp} 检索留痕攒够 ${total} 条：可以定弱命中门槛了（看 logs/kb-query-watch.log 的 p50）\n`, 'utf8');
    }
  }
  appendFileSync(WATCH, JSON.stringify({ at: stamp, total, ready: !!q.ready, reason, gaps }) + '\n', 'utf8');
}

appendFileSync(LOG, line + '\n', 'utf8');
process.exit(0);
