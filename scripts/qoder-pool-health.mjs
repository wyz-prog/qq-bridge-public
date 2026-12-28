#!/usr/bin/env node
// qoder-pool-health.mjs — Qoder CN 账号池健康巡检（纯本地，零上游请求）。
//
// 为什么要有它：
//   自动签到的重试模型是「只要池里还有待办账号，就按退避无限重试」——
//   退避序列 30s/60s/120s/300s/900s，尾部固定在 1800s。
//   所以一个「根本没有资格签到」的账号只要留在 memberAccountIds 里，
//   它就会被一天打 96～288 次活动接口。这不是签到，这是持续刷接口，
//   是账号池里最典型的异常特征。
//   本脚本把「谁在无限重试、重试多快、该不该摘出去」一次算清。
//
// 用法:
//   node scripts/qoder-pool-health.mjs            # 表格式巡检
//   node scripts/qoder-pool-health.mjs --json     # 机器可读
//
// 判定口径（三源并集，与控制台一致）：
//   已签 = doneAccountIds ∪ 本窗 credits 流水（手动领取只写流水，不写 doneAccountIds）
// 只读，不改任何文件、不发任何请求。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const AS_JSON = process.argv.includes('--json');
const P = (f) => path.join(HOME, '.dsh', f);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// ── 插件配置（行扫，不整篇 parse：cordis.patch.yml 带 !!js 标签，parse 会抛）──
function readQoderConfig() {
  const file = path.join(HOME, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
  const out = { memberAccountIds: [], accountId: null, autoCheckin: false, poolEnabled: false, targetModelId: null };
  let src = '';
  try { src = fs.readFileSync(file, 'utf8'); } catch { return out; }
  const lines = src.split(/\r?\n/);
  let inBlock = false, baseIndent = -1, inMembers = false, memberIndent = -1, inPool = false, poolIndent = -1;
  for (const line of lines) {
    if (!inBlock) {
      if (/^\s*-\s*id:\s*dsh-connect-qoder\s*$/.test(line)) { inBlock = true; baseIndent = line.search(/\S/); }
      continue;
    }
    const indent = line.search(/\S/);
    if (line.trim() && indent <= baseIndent) break;
    if (/^\s*pool:\s*$/.test(line)) { inPool = true; poolIndent = indent; continue; }
    if (inPool && line.trim() && indent <= poolIndent) inPool = false;
    let m;
    if ((m = /^\s*accountId:\s*(pat-[0-9a-z]+)/.exec(line))) out.accountId = m[1];
    if (/^\s*autoCheckin:\s*true\s*$/.test(line)) out.autoCheckin = true;
    if (inPool) {
      if (/^\s*enabled:\s*true\s*$/.test(line)) out.poolEnabled = true;
      if ((m = /^\s*targetModelId:\s*(\S+)/.exec(line))) out.targetModelId = m[1];
      if (/^\s*memberAccountIds:\s*$/.test(line)) { inMembers = true; memberIndent = indent; continue; }
      if (inMembers) {
        if ((m = /^\s*-\s*(pat-[0-9a-z]+)\s*$/.exec(line))) { out.memberAccountIds.push(m[1]); continue; }
        if (line.trim() && indent <= memberIndent) inMembers = false;
      }
    }
  }
  return out;
}

// ── 窗口：10:00 → 次日 09:59（上游 endAt 就是这个时刻）──
const now = Date.now();
const windowStartMs = (() => {
  const d = new Date(); d.setHours(10, 0, 0, 0);
  return d.getTime() > now ? d.getTime() - 86400_000 : d.getTime();
})();
const windowEndMs = windowStartMs + 86400_000 - 60_000;

// ── 插件的退避序列（与 lib/index.js 中 AUTO_CHECKIN_BACKOFF_MS 一致）──
const BACKOFF_MS = [30e3, 60e3, 120e3, 300e3, 900e3];
const TAIL_MS = 1800e3;
const delayOf = (f) => (f >= BACKOFF_MS.length ? TAIL_MS : BACKOFF_MS[Math.max(0, f)]);
// 前五拍密集退避累计 30+60+120+300+900 = 1410s，之后固定 1800s 一拍。
const attemptsPerDay = (f) => (f >= BACKOFF_MS.length
  ? BACKOFF_MS.length + Math.round((86400_000 - 1410_000) / TAIL_MS)
  : Math.round(86400_000 / delayOf(f)));

const cfg = readQoderConfig();
const acc = readJson(P('.qoder-accounts.cn.json'), { accounts: [] });
const auto = readJson(P('.qoder-auto-checkin.cn.json'), {});
const pool = readJson(P('.qoder-pool.cn.json'), {});

const cn = auto?.regions?.cn || {};
const doneSet = new Set(Array.isArray(cn.doneAccountIds) ? cn.doneAccountIds : []);
const failures = Number(cn.failures) || 0;
const credits = pool?.credits || {};
const windows = pool?.windows || {};
const probes = pool?.probes || {};
const list = Array.isArray(acc.accounts) ? acc.accounts : [];

const rows = list.map((a) => {
  const id = a.id;
  // 自动签到的账号范围只取 memberAccountIds（lib/index.js:5408 checkinTargetsOf），
  // 主账号可以是 region.accountId 而不在池里 —— 它不参与自动签到重试，
  // 所以「摘出池止损」这条建议只对 inAutoScope 成立。
  const inAutoScope = cfg.memberAccountIds.includes(id);
  const inPool = inAutoScope || id === cfg.accountId;
  const isPrimary = id === cfg.accountId;
  const paidThisWindow = (Array.isArray(credits[id]) ? credits[id] : [])
    .some((x) => Number(x?.atMs) >= windowStartMs);
  const done = doneSet.has(id) || paidThisWindow;
  const winMs = Number(windows[id]) || 0;
  const windowOk = winMs >= windowEndMs - 120_000;
  const probe = probes[id] || null;
  const quotaWall = probe?.outcome === 'out-of-credit';

  let health, advice;
  if (done && !quotaWall) {
    health = 'HEALTHY';
    advice = windowOk ? '—' : '已签但窗口未推进：检查 windows 写入';
  } else if (quotaWall) {
    health = 'QUOTA_WALL';
    // 区分「已签到成功但额度探针仍报日墙」与「根本没资格签到」：
    // 前者不参与重试轮询，不能和后者一起写成「无签到资格」，否则盘点会误判成整池无号能签。
    advice = done
      ? '本窗已签到成功（额度探针仍报日墙）；不参与签到重试轮询，保留观察'
      : inAutoScope
        ? `额度日墙（code 110）+ 本窗未签、无签到资格；签到轮询约 ${attemptsPerDay(failures)} 次/在线日。摘出可止损但会同时失去该号积分可用性，由用户权衡，不自动摘`
        : '额度日墙（code 110），等额度刷新';
  } else if (!done && failures >= 2) {
    health = 'NO_QUALIFY';
    advice = inAutoScope ? `上游不下发签到行，轮询约 ${attemptsPerDay(failures)} 次/在线日；摘出会连带失去积分可用性，需用户拍板` : '已不在池，保持观察';
  } else if (!done) {
    health = 'PENDING';
    advice = '本窗待签（失败次数未达阈值）';
  } else {
    health = 'UNKNOWN'; advice = '—';
  }

  return {
    name: a.accountName || a.name || id.slice(-8),
    id,
    role: isPrimary ? '主账号' : (inAutoScope ? '池成员' : '未入池'),
    inPool,
    inAutoScope,
    done,
    windowOk,
    probeOutcome: probe?.outcome || '(未探测)',
    failures,
    dailyAttempts: inAutoScope && !done ? attemptsPerDay(failures) : 0,
    health,
    advice,
  };
});

// 池里还有没有「待签」成员：没有 → 自动签到走 idle 心跳，根本不发请求。
const poolPending = rows.filter((r) => r.inAutoScope && !r.done).length;
// 落盘 scopeSize 是插件上一拍算出来的（重启前不会重算），与配置不一致就是「内存未热载」。
const scopeStale = cn.scopeSize != null && Number(cn.scopeSize) !== cfg.memberAccountIds.length;

const summary = {
  at: new Date().toLocaleString('zh-CN', { hour12: false }),
  window: `${new Date(windowStartMs).toLocaleString('zh-CN', { hour12: false })} → ${new Date(windowEndMs).toLocaleString('zh-CN', { hour12: false })}`,
  autoCheckin: cfg.autoCheckin,
  poolEnabled: cfg.poolEnabled,
  targetModelId: cfg.targetModelId,
  scopeSize: cn.scopeSize ?? null,
  scopeStale,
  lastAttemptAt: cn.lastAttemptAtMs ? new Date(Number(cn.lastAttemptAtMs)).toLocaleString('zh-CN', { hour12: false }) : null,
  poolMembers: cfg.memberAccountIds.length,
  poolPending,
  failures,
  retryDelaySec: Math.round(delayOf(failures) / 1000),
  members: cfg.memberAccountIds,
  accountId: cfg.accountId,
  rows,
  risks: rows.filter((r) => (r.health === 'NO_QUALIFY' || r.health === 'QUOTA_WALL') && r.inAutoScope),
};

if (AS_JSON) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`巡检时间 ${summary.at}`);
  console.log(`本窗口   ${summary.window}`);
  const retryMsg = poolPending > 0
    ? `待签 ${poolPending} 个 → 每 ${summary.retryDelaySec}s 重试一次`
    : '无待签成员 → 只走 idle 心跳，不发请求';
  console.log(`自动签到 ${cfg.autoCheckin ? '开' : '关'} | 池 ${cfg.poolEnabled ? '开' : '关'}(${cfg.targetModelId || '-'}) | 池成员 ${summary.poolMembers} 个`);
  console.log(`重试口径 ${retryMsg} | 累计 failures=${failures}（历史值，摘出成员不会清零）`);
  if (summary.lastAttemptAt) console.log(`上次尝试 ${summary.lastAttemptAt}（该时间戳若还在往后涨 = 插件仍在按旧池重试，需重启 DSH）`);
  if (scopeStale) console.log(`△ 落盘 scope=${summary.scopeSize} ≠ 配置成员 ${summary.poolMembers}：该值是插件上一拍写的，摘出成员后若进入 idle 就不再写盘、它会一直停在旧值 —— 所以**不能据此判断热载与否**。真判据：看 lastAttemptAtMs 是否还在往后涨。`);
  console.log('');
  console.log(`${pad('账号', 18)}${pad('角色', 8)}${pad('本窗已签', 10)}${pad('窗口', 6)}${pad('探针', 14)}${pad('健康', 11)}日上限`);
  console.log('-'.repeat(88));
  for (const r of rows) {
    console.log(
      pad(r.name, 18) + pad(r.role, 8) + pad(r.done ? '是' : '否', 10) +
      pad(r.windowOk ? 'OK' : '滞后', 6) + pad(r.probeOutcome, 14) +
      pad(r.health, 11) + (r.dailyAttempts ? String(r.dailyAttempts) : '0')
    );
  }
  console.log('');
  if (summary.risks.length) {
    console.log('⚠ 需你拍板（脚本只报、不自动改池）：');
    for (const r of summary.risks) console.log(`  · ${r.name}（${r.id.slice(-8)}）${r.advice}`);
  } else {
    console.log('✓ 池内没有「反复重试仍无资格」的账号');
  }
  const stale = rows.filter((r) => r.done && !r.windowOk);
  if (stale.length) {
    console.log('△ 窗口未推进：' + stale.map((r) => r.name).join('、') + '（已签但 windows 没更新，控制台会显示滞后）');
  }
}
