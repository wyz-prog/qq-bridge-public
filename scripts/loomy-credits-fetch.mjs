#!/usr/bin/env node
/**
 * loomy-credits-fetch.mjs — 拉取 loomy 三个 key 号的真实积分余额（只读官方端点）。
 *
 * 端点（社区取证 + 本机实测）：
 *   GET https://loomyad.xunfei.cn/api/v1/points/records?pageNo=1&pageSize=1&recordType=all
 *   鉴权头：token: <32位 session>   ← 与 /chat/completions 的 Authorization: Bearer 不通用
 *   成功：HTTP 200 + body.code === '000000'（失败也是 200 + code 100002，不能按状态码判）
 *   三桶：balance(永久积分) / dailyBalance(每日赠送剩余，日切) / availableBalance(可用总额)
 *
 * 凭据来源：~/.dsh/profiles/desktop/data/auths/credentials.sqlite
 *   supplier='loomy' 的 key-1 / key-2 / key-3（apiKey 即 session）
 *   只读，不打印完整 key，不写入审计文件。
 *
 * 产出：state/loomy-balances.json，供 loomy-balance-drive.mjs 按余额降序排 poolOrder。
 *   格式：{ date, at, source, balances: { "key-1": 4624, ... }, detail: { ... } }
 *
 * 用法：
 *   node scripts/loomy-credits-fetch.mjs            人读报告（实时拉取，不写盘）
 *   node scripts/loomy-credits-fetch.mjs --json     机读报告
 *   node scripts/loomy-credits-fetch.mjs --check    断言自检（含写盘回读）
 *   node scripts/loomy-credits-fetch.mjs --apply    拉余额并写盘
 *   node scripts/loomy-credits-fetch.mjs --auto     每日一次（由 balance-drive 调用）
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const OUT = path.join(STATE, 'loomy-balances.json');
const STAMP = path.join(STATE, 'loomy-credits-fetch-state.json');
const CREDS = '/home/user/.dsh/profiles/desktop/data/auths/credentials.sqlite';
const POINTS_URL = 'https://loomyad.xunfei.cn/api/v1/points/records?pageNo=1&pageSize=1&recordType=all';
const argv = new Set(process.argv.slice(2));

function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } }
function mask(k) { return k ? String(k).slice(0, 6) + '…' + String(k).slice(-4) : '—'; }

/**
 * 按顺序找可用的 Python 解释器（2026-12-17）。
 * 起因：本机 PATH 里没有 python3，只有 Windows 启动器 py.exe，脚本原先写死 'python3'
 * 直接 ENOENT，积分/健康核查全线报「Command failed: python3 -c ...」。
 */
function runPython(code) {
  let lastError = null;
  for (const exe of ['python3', 'py', 'python']) {
    try {
      return execFileSync(exe, ['-c', code], { encoding: 'utf8', timeout: 10000 });
    } catch (error) {
      // Windows 上 python3 常是「应用商店占位符」或干脆不存在，报错形态不止 ENOENT，
      // 一律视为「这个解释器不可用」，继续试下一个。
      lastError = error;
    }
  }
  throw lastError ?? new Error('找不到可用的 Python 解释器（试过 python3 / py / python）');
}

/** 从凭据库只读拿 loomy 的 uid + session（不打印原文）。 */
function credentials() {
  const py = [
    'import sqlite3,json',
    `c=sqlite3.connect(r'${CREDS}')`,
    'out=[]',
    'for u,d in c.execute("select uid,data from credentials where supplier=\'loomy\'"):',
    '  try:',
    '    k=json.loads(d).get("apiKey")',
    '    if k: out.append({"uid":u,"key":k})',
    '  except Exception: pass',
    'print(json.dumps(out))',
  ].join('\n');
  const raw = runPython(py);
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr) || arr.length === 0) throw new Error('凭据库没有 loomy 账号');
  return arr;
}

/** GET 积分端点；平台失败是 HTTP 200 + code!=='000000'，按 code 判。 */
function fetchOne(key) {
  return new Promise((resolve, reject) => {
    const req = https.get(POINTS_URL, { headers: { token: key, Accept: 'application/json' } }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const o = JSON.parse(raw);
          if (o.code !== '000000') return resolve({ ok: false, code: o.code, desc: o.desc });
          const d = o.data || {};
          const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          resolve({
            ok: true,
            permanent: n(d.balance),
            daily: n(d.dailyBalance),
            available: n(d.availableBalance),
            total: n(d.availableBalance) ?? (n(d.balance) + n(d.dailyBalance)),
            records: n(d.total),
          });
        } catch (e) { reject(new Error('响应非 JSON: ' + raw.slice(0, 100))); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('请求超时')));
  });
}

async function collect() {
  const creds = credentials();
  const detail = {};
  const balances = {};
  for (const { uid, key } of creds) {
    try {
      const r = await fetchOne(key);
      if (!r.ok) { detail[uid] = { ok: false, code: r.code, desc: r.desc, key: mask(key) }; continue; }
      detail[uid] = { ...r, key: mask(key) };
      if (typeof r.total === 'number') balances[uid] = r.total; // availableBalance 优先
    } catch (e) {
      detail[uid] = { ok: false, error: String(e && e.message || e).slice(0, 120), key: mask(key) };
    }
  }
  return { date: localToday(), at: new Date().toISOString(), source: 'loomyad.xunfei.cn/api/v1/points/records', balances, detail };
}

function writeOut(result) {
  const tmp = `${OUT}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(result, null, 2), 'utf8');
  fs.renameSync(tmp, OUT);
}

function check(result) {
  const pass = [], fail = [];
  const t = (name, ok) => (ok ? pass : fail).push(name);
  const okUids = Object.keys(result.detail).filter((u) => result.detail[u].ok);
  t('至少读到 1 个账号余额', okUids.length > 0);
  t('余额值为非负数字', Object.values(result.balances).every((v) => typeof v === 'number' && v >= 0));
  t('日期为本地今天', result.date === localToday());
  const back = readJson(OUT, null);
  if (back) t('写盘回读一致', JSON.stringify(back.balances) === JSON.stringify(result.balances));
  console.log(`${pass.length}/${pass.length + fail.length} PASS`);
  for (const f of fail) console.log('  ✗ ' + f);
  return fail.length === 0;
}

function report(r) {
  console.log(`loomy 真实积分（${r.date} ${r.at.slice(11, 19)}，源：${r.source}）`);
  for (const [uid, d] of Object.entries(r.detail)) {
    if (d.ok) console.log(`  ${uid.padEnd(9)} ${d.key}  永久 ${String(d.permanent).padStart(6)}  每日剩 ${String(d.daily).padStart(6)}  可用 ${String(d.available).padStart(6)}  流水 ${d.records}`);
    else console.log(`  ${uid.padEnd(9)} ${d.key}  失败 ${d.code || ''} ${d.desc || d.error || ''}`);
  }
  const ranked = Object.entries(r.balances).sort((a, b) => b[1] - a[1]).map(([u, v]) => `${u}=${v}`).join(' > ');
  console.log(`  按余额排序：${ranked || '无可用余额'}`);
}

async function main() {
  const result = await collect();
  if (argv.has('--check')) {
    writeOut(result);
    const ok = check(result);
    report(result);
    process.exit(ok ? 0 : 1);
  }
  if (argv.has('--json')) { console.log(JSON.stringify(result, null, 2)); return; }
  if (argv.has('--apply') || argv.has('--auto')) {
    if (argv.has('--auto')) {
      const st = readJson(STAMP, {});
      if (st.lastDate === result.date) { console.log(`[auto] ${result.date} 已采集过，跳过`); return; }
    }
    writeOut(result);
    if (argv.has('--auto')) fs.writeFileSync(STAMP, JSON.stringify({ lastDate: result.date, at: result.at, ok: Object.keys(result.balances).length }, null, 2), 'utf8');
    console.log(`[${argv.has('--auto') ? 'auto' : 'apply'}] 已写 ${OUT}：${Object.entries(result.balances).map(([u, v]) => u + '=' + v).join('  ') || '无可用余额'}`);
    return;
  }
  report(result);
}

main().catch((e) => { console.error('[loomy-credits-fetch] ' + (e && e.message ? e.message : e)); process.exit(1); });
