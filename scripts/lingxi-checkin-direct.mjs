#!/usr/bin/env node
// 灵犀直接签到（不依赖 DSH 插件，插件 12-01 已卸载）。
// 接口从 dsh-plugin-lingxi 备份源码逆向确认：
//   GET  /api/public/v1/tasks                          读任务中心
//   POST /api/public/v1/tasks/{key}/claim?date=YYYY-MM-DD  领取（幂等，已签返 already）
// 三号各自独立 cookie + 独立设备指纹（防封），逐号处理，一个失败不影响其它。
// 用法：node scripts/lingxi-checkin-direct.mjs          只读探测（打印每日签到状态）
//       node scripts/lingxi-checkin-direct.mjs --claim  真领取
// 只打印状态与奖励，绝不打印 cookie。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const BASES = ['https://lingxi.wps.cn', 'https://lingxi.kdocs.cn'];
const TASKS_PATH = '/api/public/v1/tasks';
const VAULT = path.join(os.homedir(), '.dsh', 'lingxi-vault', 'accounts');
const OUT = 'D:/qq-bridge/state/lingxi-auto-checkin.json';
const DO_CLAIM = process.argv.includes('--claim');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

function uidOf(c) { for (const p of String(c || '').split(';')) { const it = p.trim(); if (it.startsWith('uid=')) return it.slice(4).trim(); } return ''; }
function devOf(c) { const u = uidOf(c); if (!u) return 'dsh-connect-lingxi-device'; let h = 2166136261; for (let i = 0; i < u.length; i++) { h ^= u.charCodeAt(i); h = Math.imul(h, 16777619); } return `dsh-lx-${(h >>> 0).toString(36)}`; }
function headers(c, base) { return { Cookie: `${c.replace(/;\s*$/, '')}; x-kso-app-name=win-lingxi-desktop; x-kso-app-version=1.3.31; x-kso-device-id=${devOf(c)}`, 'User-Agent': UA, Referer: `${base}/`, Accept: 'application/json' }; }
function beijingDate() { const s = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }); return s.slice(0, 10); }
function dailyTask(tasks) { return tasks.find((t) => t.type === 'daily' && (t.task_key === 'daily_check_in' || t.key === 'daily_check_in')); }
function parseClaim(body, fallback) {
  const result = body?.result; const hint = String(body?.hint || '');
  if (typeof result === 'string' && result && result !== 'ok' && result !== 'Success') {
    const done = /已(?:经)?(?:领取|签到)|already/i.test(hint) || /done|claimed/i.test(result);
    return { ok: done, reward: 0, already: done, msg: hint || `领取失败：${result}` };
  }
  const d = body?.data;
  return { ok: true, reward: Number(d?.extra?.today_reward ?? d?.reward_amount ?? fallback) || 0, already: false, msg: '' };
}

async function api(cookie, ep, method = 'GET', body) {
  for (const base of BASES) {
    try {
      const r = await fetch(base + ep, { method, headers: { ...headers(cookie, base), ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
      const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
      if (!r.ok) return { http: r.status, json: j, txt: t.slice(0, 100) };
      if (j?.result === 'UserUnauthorized') return { http: 401, json: j, txt: 'UserUnauthorized' };
      return { http: r.status, json: j, txt: '' };
    } catch (e) { /* 换下一个 base */ }
  }
  return { http: 0, json: null, txt: 'no-base' };
}

const results = [];
for (const f of fs.readdirSync(VAULT).filter((x) => x.endsWith('.json'))) {
  let doc; try { doc = JSON.parse(fs.readFileSync(path.join(VAULT, f), 'utf8')); } catch { continue; }
  const cookie = String(doc?.cookie || '').trim();
  if (!cookie) continue;
  const id = String(doc?.accountId || f.replace(/\.json$/, ''));
  const short = id.replace('uid-', '').slice(0, 3) + '****' + id.replace('uid-', '').slice(-3);
  try {
    const t = await api(cookie, TASKS_PATH);
    const tasks = t.json?.data?.tasks || t.json?.tasks || (Array.isArray(t.json?.data) ? t.json.data : []);
    const daily = dailyTask(tasks);
    if (!daily) { results.push({ id, short, status: 'no-task', detail: `http=${t.http} tasks=${tasks.length} ${t.txt}` }); continue; }
    const st = daily.status;
    let line = `${short}: ${st}` + (daily.streak ? ` (连续${daily.streak}天)` : '');
    // 上游 daily.status 三态：incomplete(未签) / claimable(可领) / claimed(已签)。
    // incomplete 也能直接 claim（实测 12-04 两号如此：返回 reward_amount 且状态翻 claimed）。
    if (DO_CLAIM && (st === 'claimable' || st === 'incomplete')) {
      const date = beijingDate();
      const taskKey = daily.task_key || daily.key;
      const c = await api(cookie, `${TASKS_PATH}/${encodeURIComponent(taskKey)}/claim?date=${encodeURIComponent(date)}`, 'POST', {});
      const p = parseClaim(c.json, daily.reward_amount ?? 0);
      // 领完复查真实状态，不信脚本自己的推断。
      const t2 = await api(cookie, TASKS_PATH);
      const tasks2 = t2.json?.data?.tasks || t2.json?.tasks || (Array.isArray(t2.json?.data) ? t2.json.data : []);
      const after = dailyTask(tasks2)?.status || 'unknown';
      const got = Number(c.json?.data?.reward_amount ?? p.reward) || 0;
      line += ` -> ${after === 'claimed' ? `领取成功 +${got}` : p.already ? '今日已签' : `失败(status=${after} ${p.msg} http=${c.http})`}`;
      results.push({ id, short, status: after, detail: line });
    } else {
      results.push({ id, short, status: st, detail: line });
    }
  } catch (e) { results.push({ id, short, status: 'error', detail: e.message }); }
}

for (const r of results) console.log(r.detail);
if (DO_CLAIM) {
  const rec = { date: beijingDate(), at: Date.now(), ok: results.every((r) => /claimable|claimed|incomplete|已签|领取成功|今日已签/.test(r.detail)), message: results.map((r) => r.detail).join('；'), why: 'direct', lines: results.map((r) => `${r.id}：${r.detail.split(' -> ').pop()}`) };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(rec, null, 2) + '\n');
  console.log('state updated:', OUT);
}
