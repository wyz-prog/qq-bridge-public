#!/usr/bin/env node
// WorkBuddy 每日签到（控制台「账号签到」页的数据源）—— 多账号版（2026-12-02）。
//
// 四个账号各自独立 profile / 独立 cookie / 独立设备指纹，绝不串台：
//   main  → /home/user/.workbuddy-checkin/browser-profile      （key workbuddy:main）
//   sub   → /home/user/.workbuddy-checkin/browser-profile-sub   （key workbuddy:sub）
//   three → /home/user/.workbuddy-checkin/browser-profile-3     （key workbuddy:three，2026-12-03 加）
//   four  → /home/user/.workbuddy-checkin/browser-profile-2     （key workbuddy:four，2026-12-03 加，已有老账号非新注册）
// 实测各 profile 的 client_id2 / signin_scoped_device_id 完全不同，满足「独立设备 id 签到」。
//
// 真正干活的是 dsh-plugin-workbuddy-checkin 的浏览器引擎（同一份登录态），这里只负责
// 逐个跑一次、把结果整理成控制台能读的戳文件：
//   node workbuddy-checkin.mjs            → 两个号都跑：签到 + 成长任务 + 派猫猫 + 连签兑换 + 抽奖
//   node workbuddy-checkin.mjs --check    → 只读体检，不领取
//   node workbuddy-checkin.mjs --account main|sub|three|four → 只跑指定号（其余号保留旧戳，不冲掉）
//   node workbuddy-checkin.mjs --login --account main|sub|three|four → 指定号重新扫码登录（补登录态用）
//
// 幂等：引擎自己会跳过已签/已领的项，重复跑不会重复发分。

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { killByUserDataDirs } from './ms-cdp.mjs';

const NODE = process.env.WB_NODE || '/srv/\tools\\node\\node.exe';
const ENGINE = process.env.WB_ENGINE
  || '/home/user\\.dsh\\profiles\\desktop\\node_modules\\dsh-plugin-workbuddy-checkin\\lib\\engine\\web_checkin.mjs';
const CHROME = process.env.WB_CHROME_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const STATE = process.env.WB_STATE || 'D:/qq-bridge/state/workbuddy-checkin.json';

// 账号清单：profile 与 cookie 都独立，设备指纹天然隔离。
const ACCOUNTS = [
  { key: 'workbuddy:main', label: 'WorkBuddy', profile: '/home/user\\.workbuddy-checkin\\browser-profile' },
  { key: 'workbuddy:sub', label: 'WorkBuddy 小号', profile: '/home/user\\.workbuddy-checkin\\browser-profile-sub' },
  { key: 'workbuddy:three', label: 'WorkBuddy 三号', profile: '/home/user\\.workbuddy-checkin\\browser-profile-3' },
  { key: 'workbuddy:four', label: 'WorkBuddy 四号', profile: '/home/user\\.workbuddy-checkin\\browser-profile-2' },
];

const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const loginOnly = argv.includes('--login');
const ai = argv.indexOf('--account');
const accountArg = ai >= 0 ? String(argv[ai + 1] || '').toLowerCase() : null;

function beijingDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function readJson(p, def = null) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return def; }
}

function runEngine(acc, extra = []) {
  const profile = acc.profile;
  const cookie = join(profile, 'session-cookies.json');
  return new Promise((resolve) => {
    execFile(NODE, [ENGINE, ...extra], {
      // --login 弹窗要等用户扫码/账密登录，引擎自带 12 分钟轮询 deadline，
      // 脚本超时必须大于它，否则会把还没登完的引擎进程掐掉（2026-12-03 三号踩过：240s 掐断 → 登录未完成）
      timeout: 780_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, WB_CHROME_PATH: CHROME, WB_BROWSER_PROFILE: profile, WB_COOKIE_FILE: cookie },
    }, (err, stdout, stderr) => resolve({
      err: err ? String(err.message || err).slice(0, 200) : null,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
    }));
  });
}

function failAccount(acc, text, message) {
  return {
    key: acc.key, label: acc.label, ok: false,
    expired: /not_logged_in|401|login_timeout/.test(String(message || '')),
    text, message: String(message || '').slice(0, 200), at: new Date().toISOString(),
  };
}

function writeState(accounts, only) {
  // 只跑一个号时把另一个号的旧戳原样带回，控制台不会少一行。
  let out = accounts;
  if (only) {
    const prev = readJson(STATE, {});
    const old = Array.isArray(prev?.accounts) ? prev.accounts : [];
    for (const p of old) if (!out.some((x) => x.key === p.key)) out.push(p);
    out = out.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  }
  const state = { date: beijingDate(), at: new Date().toISOString(), checkOnly, accounts: out };
  const dir = dirname(STATE);
  try { mkdirSync(dir, { recursive: true }); } catch { }
  writeFileSync(STATE, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

function parseAccount(acc, r) {
  let data = null;
  try {
    const text = r.stdout.trim();
    if (text.startsWith('{')) data = JSON.parse(text);
  } catch { }

  // --login 的输出是 { status:'logged_in'|'login_timeout', cookies_saved }，不是签到结果。
  if (loginOnly) {
    const status = String(data?.status || '');
    return {
      key: acc.key, label: acc.label,
      ok: status === 'logged_in', expired: status !== 'logged_in',
      text: status === 'logged_in' ? '登录态已保存' : '登录未完成',
      message: status === 'logged_in' ? `Cookie ${data.cookies_saved || 0} 个` : String(data?.status || r.err || r.stderr || '登录超时'),
      at: new Date().toISOString(),
    };
  }

  if (!data) return failAccount(acc, '签到失败', r.err || r.stderr || r.stdout || '引擎没有返回 JSON');

  const steps = data.steps || {};
  const ck = steps.checkin || {};
  const tk = steps.tasks || {};
  const tv = steps.travel || {};
  const rd = steps.redeem || {};
  const status = String(data.status || '');
  const signed = ck.today_checked_in === true || ck.action === 'claimed' || ck.action === 'skip_already_signed';
  const earned = Number(data.earned || 0);
  const totalPoints = data.activity_total_credits ?? ck.activity_total_credits ?? null;
  const streak = ck.streak_days ?? null;

  const bits = [];
  if (totalPoints !== null && totalPoints !== undefined) bits.push(`累计 ${totalPoints}`);
  if (streak !== null && streak !== undefined) bits.push(`连签 ${streak} 天`);
  if (tk.accept_pending || tk.claim_pending) bits.push(`任务待接 ${tk.accept_pending || 0} / 待领 ${tk.claim_pending || 0}`);
  if (Array.isArray(rd.redeemed) && rd.redeemed.length) bits.push(`连签奖励已领 ${rd.redeemed.join('、')}`);
  if (tv.state) bits.push(`派猫猫 ${tv.state}`);

  let text;
  if (status === 'not_logged_in') text = '未登录（需要重新扫码）';
  else if (checkOnly) text = signed ? '今日已签' : '今日未签';
  else if (earned > 0) text = `签到成功 +${earned} 分`;
  else text = signed ? '今日已签（无可再领）' : '未签到';

  return {
    key: acc.key, label: acc.label,
    ok: status === 'ready' || (status === 'ok' && signed) || (checkOnly && signed),
    expired: status === 'not_logged_in' || status === 'auth_failed',
    totalPoints, streak, text,
    message: String(data.message || '').slice(0, 200),
    detail: bits.join(' · '),
    at: new Date().toISOString(),
  };
}

if (!existsSync(ENGINE)) {
  console.log(JSON.stringify(writeState(ACCOUNTS.map((a) => failAccount(a, '签到失败', `找不到签到引擎：${ENGINE}`)), accountArg)));
  process.exit(1);
}
if (!existsSync(NODE)) {
  console.log(JSON.stringify(writeState(ACCOUNTS.map((a) => failAccount(a, '签到失败', `找不到 node：${NODE}`)), accountArg)));
  process.exit(1);
}

const list = accountArg ? ACCOUNTS.filter((a) => a.key === 'workbuddy:' + accountArg || a.key === accountArg) : ACCOUNTS;
if (!list.length) {
  console.error('未知账号：' + accountArg + '（可选 main / sub / three / four）');
  process.exit(2);
}

const accounts = [];
// 2026-12-04 防风控：账号间 20–40s 随机错峰；只签一个号（accountArg）时不触发
for (let i = 0; i < list.length; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, 20_000 + Math.floor(Math.random() * 20_000)));
  const acc = list[i];
  const extra = loginOnly ? ['--login'] : (checkOnly ? ['--check'] : []);
  const r = await runEngine(acc, extra);
  if (loginOnly && !r.err) {
    // 登录窗口关掉后引擎可能晚几秒才落盘；等 Cookie 文件出现再判定。
    const cookie = join(acc.profile, 'session-cookies.json');
    for (let i = 0; i < 10 && !existsSync(cookie); i++) await new Promise((res) => setTimeout(res, 1000));
  }
  accounts.push(parseAccount(acc, r));
}

const state = writeState(accounts, accountArg);
// 2026-12-24：签到引擎退出后，它拉起的 Edge 常常还挂着（实测遗留 3 个进程 ≈100MB，
// user-data-dir 是本脚本的 browser-profile-*，不是日常 Edge 窗口）。这里按目录精确收尾；
// 杀不掉也不影响签到结论（fail-open），下一轮照常。四个目录合成一次 PowerShell 调用。
try { killByUserDataDirs(list.map((a) => a.profile)); } catch { /* fail-open */ }
console.log(JSON.stringify(state));
process.exit(accounts.some((a) => !a.ok) ? 1 : 0);
