#!/usr/bin/env node
// loomy 账号轮转体检（2026-12-02）
// 背景：老大问「loomy 有积分为什么看着只有一个号在动」。查证结论：
//   1. 真正号只有 3 个（key-1 备用号 / key-2 第三号 / key-3 152），凭据库在 ~/.dsh/profiles/desktop/data/auths/credentials.sqlite。
//      status 接口里的 local-session 是本机客户端登录态，不是面板加的号，不计入三号。
//   2. DSH 核心 dsh-router-core/src/router/account-pool.ts 的 pick() 是**会话指纹亲和**：
//      同一会话固定绑一个号（缓存隔离），只有新会话/绑定号失效才按游标铺开。
//      家会话/私聊长期绑 local-session → 三个 key 号几乎不吃调用，这是设计不是 bug。
//   3. 亲和绑定表 affinity 只在内存、不落盘 → DSH 重启会清空，是低成本重新铺开的天然窗口。
//   4. 插件 credits 恒 -1（读不到真实余额），status/last-hit 的 credits 都是 -1，不能当余额用。
//
// 本脚本不碰 DSH 受保护代码，只做观测：
//   - 每次调用读 /router/api/last-hit 拿到真实命中 uid，追加到 state/loomy-hits.jsonl（按天）
//   - 汇总当天三个 key 号命中分布，判定是否 sticky（长期单号）
//   - --snapshot 给余额表/轮换脚本用：输出三号活跃度
//
// 用法：node scripts/loomy-rotation.mjs [--json] [--snapshot] [--record]
//   --record   记录一次当前命中（给启动钩子/手动采样用）
//   --json     机器读全量报告
//   --snapshot 输出单行 JSON（三号命中次数 + 判定），供余额表消费
// 退出码：0=三号都有命中或观察不足  3=明显 sticky（单号占比>90% 且样本>=20）  4=接口不通
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const HITS = path.join(STATE, 'loomy-hits.jsonl');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const base = String(cfg.dsh?.baseUrl || '');
const argv = new Set(process.argv.slice(2));
const KEY_UIDS = ['key-1', 'key-2', 'key-3'];
const KEY_NAMES = { 'key-1': '备用号', 'key-2': '第三号', 'key-3': '152' };
const today = new Date().toLocaleDateString('sv-SE'); // 本地 YYYY-MM-DD

async function getJson(p) {
  const res = await fetch(base + p, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function appendHit(hit) {
  if (!hit || !hit.uid) return false;
  fs.appendFileSync(HITS, JSON.stringify({
    at: new Date().toISOString(), day: today,
    uid: hit.uid, account: hit.account || '', model: hit.model || '',
    requested: hit.requested || '', ok: hit.ok !== false,
  }) + '\n', 'utf8');
  return true;
}

function readHits() {
  if (!fs.existsSync(HITS)) return [];
  return fs.readFileSync(HITS, 'utf8').trim().split('\n').flatMap((l) => {
    try { const o = JSON.parse(l); return o.day === today ? [o] : []; } catch { return []; }
  });
}

function summarize() {
  const hits = readHits();
  const byUid = { 'key-1': 0, 'key-2': 0, 'key-3': 0, 'local-session': 0 };
  for (const h of hits) if (h.uid in byUid) byUid[h.uid]++;
  const keyTotal = KEY_UIDS.reduce((s, u) => s + byUid[u], 0);
  const total = hits.length;
  const top = Math.max(...KEY_UIDS.map((u) => byUid[u]), byUid['local-session']);
  const ratio = total > 0 ? top / total : 0;
  let verdict = 'observing';
  if (total >= 20 && ratio > 0.9) verdict = 'sticky';
  else if (keyTotal > 0 && KEY_UIDS.every((u) => byUid[u] > 0)) verdict = 'rotating';
  return { day: today, samples: total, byUid, keyTotal, localHits: byUid['local-session'], topRatio: Math.round(ratio * 100) / 100, verdict };
}

if (!base) { console.error('[loomy-rotation] 读不到 dsh.baseUrl'); process.exit(4); }

let status = null, lastHit = null;
try {
  [status, lastHit] = await Promise.all([getJson('/router/api/status'), getJson('/router/api/last-hit')]);
} catch (e) {
  console.error(`[loomy-rotation] 接口不可达：${e.message}`);
  process.exit(4);
}

const accounts = (status.accounts || []).filter((a) => a.supplier === 'loomy');
const keys = accounts.filter((a) => KEY_UIDS.includes(a.uid)).map((a) => ({
  uid: a.uid, name: KEY_NAMES[a.uid] || a.nickname, state: a.state || 'ok', cooling: a.cooling === true,
}));

if (argv.has('--record')) appendHit(lastHit?.hit);
const sum = summarize();

if (argv.has('--snapshot')) {
  console.log(JSON.stringify({
    day: sum.day, samples: sum.samples, keyHits: sum.keyTotal, localHits: sum.localHits,
    byUid: sum.byUid, verdict: sum.verdict,
    note: 'credits 恒 -1 读不到余额；三号命中来自 /router/api/last-hit 真实采样',
  }));
} else if (argv.has('--json')) {
  console.log(JSON.stringify({ at: new Date().toISOString(), accounts: accounts.map((a) => ({
    uid: a.uid, nickname: a.nickname, state: a.state, cooling: a.cooling,
  })), keys, currentHit: lastHit?.hit || null, today: sum }, null, 2));
} else {
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
  console.log(`[loomy-rotation] ${stamp}  真实号 3 个（local-session 为本机登录态，不计）`);
  for (const k of keys) {
    const flag = k.cooling ? '冷却' : k.state;
    console.log(`  ${k.uid.padEnd(11)} ${String(k.name).padEnd(8)} ${flag.padEnd(6)} 今日命中 ${sum.byUid[k.uid]}`);
  }
  const h = lastHit?.hit;
  if (h) console.log(`  当前命中：${h.uid}（${h.account || '—'}）· ${h.model || '—'} · credits=${h.credits}`);
  console.log(`  今日采样 ${sum.samples} 次：key 号 ${sum.keyTotal} / 本机登录态 ${sum.localHits} / 最高占比 ${Math.round(sum.topRatio * 100)}% → ${sum.verdict}`);
  if (sum.verdict === 'sticky') console.log('  判定：明显单号粘住——会话亲和绑在单号；新会话或 DSH 重启会重新铺开');
}

process.exit(sum.verdict === 'sticky' ? 3 : 0);
