#!/usr/bin/env node
/**
 * dsh-session-size-guard.mjs — 单会话体积守卫（2026-12-11）
 *
 * 为什么要有它：
 *   12-10 23:52 host V8 堆 OOM 白屏，根因之一是一条 315MB 的家会话在启动时被整段物化
 *   （main 4s=2720MB → 20s=4333MB）。同目录已有的 archive-old-sessions / auto-clean-sessions
 *   / prune-dsh-sessions 全按「多久没动」清，不看单个文件多大 —— 于是一条天天在写、
 *   月月长大的家会话能一路涨到 300MB，直到撞 4GB 堆线，没有一个脚本会碰它。
 *   本脚本只补这一个维度：看体积、给结论、不动文件。
 *
 * 判定口径：
 *   · >= WARN_MB(80)  该搬家了：让她搬一次家（新会话接手，旧文件原样留着）
 *   · >= CRIT_MB(150) 高危：下次启动大概率被整段读入内存，尽快搬
 *   · 家会话（life.json 的 homeSessionId）单独标注 —— 只有它会在每次启动时被物化
 *
 * 安全边界：
 *   全文只读。不 rename、不 delete、不改任何状态文件；退出码只用来区分「有没有超线」。
 *
 * 用法：
 *   node scripts/dsh-session-size-guard.mjs                    # 人读
 *   node scripts/dsh-session-size-guard.mjs --json             # 机器读
 *   node scripts/dsh-session-size-guard.mjs --threshold-mb=60  # 临时调线
 *   node scripts/dsh-session-size-guard.mjs --quiet            # 只在超线时输出
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const SESSIONS = path.join(DSH_HOME, 'sessions');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');
const LOG = path.join(ROOT, 'logs', 'dsh-session-size-guard.log');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find(a => a.startsWith(name + '='));
  return inline ? inline.slice(name.length + 1) : dflt;
};
const WARN_MB = Math.max(10, Number(argOf('--threshold-mb', 80)) || 80);
const CRIT_MB = Math.max(WARN_MB + 1, Number(argOf('--critical-mb', 150)) || 150);
const JSON_OUT = process.argv.includes('--json');
const QUIET = process.argv.includes('--quiet');
const FILE = 'session.v4.jsonl.zstd';

// 探针/子 agent 工作区（2026-12-16 加）：桥接的 state-agents、plugin-proxy-ws、
// slang-agent、vision-agent 与各类 model-probe 工作区会批量生成短命会话，
// 12-16 实测 598 条里 524 条出自这里。它们不是「她的对话在变胖」，
// 混进 total 会把 77.3MB→121MB 读成一天涨 43.7MB。所以总量拆成 real / probe 两栏。
const PROBE_BUCKET = /state-agents|plugin-proxy-ws|state-slang-agent|state-vision-agent|model-probe|probe-vision|dsh-model-probe|Temp-dsh-|Temp-qq-bridge/;
const isProbeBucket = (b) => PROBE_BUCKET.test(b);

// 触发来源（2026-12-14 加）：manual=有人手工跑（带阈值参数，多半是自测）/ loop-or-scheduled=脚本驱动。
// 同一个日志里有 verify.mjs 每轮、supervisor 09:00、手工自测三种来源，不标出来就会互相污染趋势。
const TRIGGER = process.env.DSH_GUARD_TRIGGER
  || (process.argv.some(a => a.startsWith('--threshold-mb') || a.startsWith('--critical-mb')) ? 'manual' : 'loop-or-scheduled');

/** 上一条日志里的 home=。家换人时必须显式记下来，否则跨天趋势会把「换了个家」读成「一天涨了 XX MB」。 */
function prevHomeFromLog() {
  try {
    const lines = fs.readFileSync(LOG, 'utf8').trimEnd().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /\bhome=(\S+)/.exec(lines[i]);
      if (m) return m[1] === '-' ? undefined : m[1];
    }
  } catch { /* 第一次跑没有日志 */ }
  return undefined;
}
const PREV_HOME = prevHomeFromLog();

function homeSessionId() {
  try {
    const j = JSON.parse(fs.readFileSync(LIFE, 'utf8'));
    return typeof j.homeSessionId === 'string' ? j.homeSessionId : undefined;
  } catch { return undefined; }
}

/** 递归找会话日志，返回 { bucket, id, mb, mtime }。 */
function scan() {
  const out = [];
  const walk = (dir, depth) => {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        // 房间双视图（--C-Users-…-.dsh-worlds-default-room-- 与 --D-agent-data-…-room--）
        // 后者是指向前者的 ReparsePoint，两边都走会把同一批会话算两遍。
        try {
          if (fs.lstatSync(full).isSymbolicLink()) continue;
        } catch { continue; }
        if (depth < 3) walk(full, depth + 1);
        continue;
      }
      if (item.name !== FILE) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      const rel = path.relative(SESSIONS, full).split(path.sep);
      out.push({
        bucket: rel.length >= 2 ? rel[0] : '(根)',
        id: rel.length >= 2 ? rel[1] : path.basename(path.dirname(full)),
        mb: st.size / (1024 * 1024),
        mtime: st.mtime,
      });
    }
  };
  walk(SESSIONS, 0);
  return out;
}

function log(msg) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch { /* 日志失败不影响结论 */ }
}

const home = homeSessionId();
const HOME_CHANGED = Boolean(PREV_HOME && home && PREV_HOME !== home);
const all = scan().sort((a, b) => b.mb - a.mb);
const totalMb = all.reduce((s, x) => s + x.mb, 0);
const realRows = all.filter(x => !isProbeBucket(x.bucket));
const probeRows = all.filter(x => isProbeBucket(x.bucket));
const realMb = realRows.reduce((s, x) => s + x.mb, 0);
const probeMb = probeRows.reduce((s, x) => s + x.mb, 0);
const over = all.filter(x => x.mb >= WARN_MB);
const homeRow = home ? all.find(x => x.id === home) : undefined;

const level = homeRow && homeRow.mb >= CRIT_MB ? 'critical'
  : (homeRow && homeRow.mb >= WARN_MB) || over.some(x => x.mb >= CRIT_MB) ? 'warn'
  : 'ok';

const verdict = {
  ok: '没有会话接近体积线，不用动。',
  warn: `有会话超过 ${WARN_MB}MB，建议让她搬一次家（旧文件留着，记忆不动）。`,
  critical: `家会话已超过 ${CRIT_MB}MB，下次启动有被整段读入的风险，尽快搬家。`,
}[level];

const report = {
  at: new Date().toISOString(),
  level,
  warnMb: WARN_MB,
  critMb: CRIT_MB,
  homeSessionId: home ?? null,
  prevHomeSessionId: PREV_HOME ?? null,
  homeChanged: HOME_CHANGED,
  trigger: TRIGGER,
  home: homeRow ? { id: homeRow.id, mb: +homeRow.mb.toFixed(2) } : null,
  totalSessions: all.length,
  totalMb: +totalMb.toFixed(1),
  realSessions: realRows.length,
  realMb: +realMb.toFixed(1),
  probeSessions: probeRows.length,
  probeMb: +probeMb.toFixed(1),
  over: over.slice(0, 10).map(x => ({
    id: x.id, mb: +x.mb.toFixed(2), bucket: x.bucket,
    isHome: x.id === home, mtime: x.mtime.toISOString(),
  })),
  verdict,
};

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else if (!QUIET || level !== 'ok') {
  console.log(`会话体积检查  ${report.at}`);
  console.log(`  会话总数 ${report.totalSessions} 条，合计 ${report.totalMb}MB，线 ${WARN_MB}/${CRIT_MB}MB`);
  console.log(`  其中真实会话 ${report.realSessions} 条 ${report.realMb}MB ｜ 探针会话 ${report.probeSessions} 条 ${report.probeMb}MB（趋势只看真实那栏）`);
  console.log(`  家会话：${homeRow ? `${homeRow.id}  ${homeRow.mb.toFixed(1)}MB` : '（life.json 未指向任何现存会话）'}`);
  if (HOME_CHANGED) console.log(`  ⚠ 家换人了：上一条日志是 ${PREV_HOME}，现在 ${home} —— 体积趋势从这里断开，别跨这条线算增长`);
  if (!over.length) {
    console.log('  没有会话超过阈值。');
  } else {
    console.log(`  超线 ${over.length} 条：`);
    for (const x of over.slice(0, 10)) {
      console.log(`    ${x.mb.toFixed(1).padStart(7)}MB  ${x.id === home ? '[家] ' : ''}${x.id}  (${x.bucket})`);
    }
  }
  console.log(`  结论：${verdict}`);
}

log(`${level} home=${home ?? '-'} homePrev=${PREV_HOME ?? '-'} homeChanged=${HOME_CHANGED ? 1 : 0} n=${report.totalSessions} ${homeRow ? homeRow.mb.toFixed(1) + 'MB' : '-'} over=${over.length} total=${report.totalMb}MB real=${report.realMb}MB rn=${report.realSessions} probe=${report.probeMb}MB pn=${report.probeSessions} trg=${TRIGGER}`);
process.exit(level === 'ok' ? 0 : level === 'warn' ? 1 : 2);