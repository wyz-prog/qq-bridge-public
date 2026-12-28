// raccoon-daily-health.mjs — 小浣熊这条链的每日一行体检。
// 目的：用户只要求「每天稳定运行」，所以每天必须有人替他看一眼：
//   1) 四个号有没有被封/慢启动；
//   2) 直连是真在用、回落多不多；
//   3) 官方客户端版本有没有变（社区包一升级就说明指纹可能过期，再直连会被判非官方）。
// 输出：正常一行；异常行带 ⚠（daily-selfcheck-run 会把 ⚠ 弹气泡）。
// 用法：node scripts\raccoon-daily-health.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { raccoonRiskStatus } from '../src/raccoon/raccoon-risk-guard.js';
import { listRaccoonAccounts, raccoonDirectEnabled, readRaccoonCredential } from '../src/raccoon/raccoon-direct-chat.js';
import { main as syncRaccoonAuth } from './raccoon-auth-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(ROOT, 'state', 'bridge.log');
const OUT = path.join(ROOT, 'state', 'raccoon-daily.md');
const FINGERPRINT_BASELINE = '0.9.2'; // 我们照抄指纹的社区包版本（0.9.2 的指纹常量与 0.9.0 相同）
const VERSION_SEEN = path.join(ROOT, 'state', 'raccoon-community-version.json');

const warn = [];

// 0) 先续命：桌面端登录态更早就灌进池里，快到期就用 refresh_token 换一次（2026-12-24 新增）
//    失败不影响体检，只把那一行拼进输出，方便看出「今天到底续没续上」。
let syncLine = '';
try {
  const origLog = console.log;
  const origErr = console.error;
  let syncOut = '';
  const grab = (...a) => { syncOut += `${a.join(' ')}\n`; };
  let code = -1;
  console.log = grab;
  console.error = grab;
  try {
    code = await syncRaccoonAuth(['--apply', '--quiet']);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  const last = syncOut.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
  syncLine = code === 0 ? last : `续命脚本退出 ${code}：${last}`;
} catch (e) {
  syncLine = `续命脚本出错 ${e.message}`;
}

// 1) 各号状态
const accounts = listRaccoonAccounts();
const status = new Map(raccoonRiskStatus().map((s) => [s.accountKey, s]));
const rows = accounts.map((a) => {
  const s = status.get(a.ref);
  const banned = s?.restrictedUntil ? new Date(s.restrictedUntil) : null;
  const slow = s?.slowStartUntil ? new Date(s.slowStartUntil) : null;
  const cred = readRaccoonCredential(a.ref);
  const usable = !!cred;
  const exp = Number(cred?.expires_at || 0);
  const label = String(a.label || a.ref).replace(/^RACCOON_ACCOUNT_/, '');
  if (!usable) warn.push(`${label} 读不到凭据`);
  // 登录态到期是「她整轮报 raccoon: 登录态已过期」的唯一原因，必须提前喊（2026-12-24 踩过）
  else if (exp && exp < Date.now()) warn.push(`${label} 登录态已过期，要重登`);
  else if (exp && exp - Date.now() < 3 * 86400_000) {
    warn.push(`${label} 登录态还剩 ${((exp - Date.now()) / 86400_000).toFixed(1)} 天到期，到期前要重登`);
  }
  return {
    ref: a.ref.replace(/^RACCOON_ACCOUNT_/, ''),
    state: banned ? `封到${banned.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
      : slow ? '慢启动' : '正常',
    today: s ? `${s.used30min}/30min` : '-',
    bans: s?.bans || 0,
  };
});
const allBanned = rows.length > 0 && rows.every((r) => r.state.startsWith('封到'));
if (allBanned) warn.push('四个号全在封禁中');

// 2) 今日直连表现（从桥接日志统计今天）
let directOk = 0;
let directFallback = 0;
let riskHits = 0;
try {
  const lines = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).slice(-40000);
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  for (const line of lines) {
    const m = line.match(/^(\d{2}):(\d{2}):(\d{2}) \[(raccoon-direct|raccoon-risk)\]/);
    if (!m) continue;
    if (m[4] === 'raccoon-direct') {
      if (/直连 \d+ms/.test(line)) directOk += 1;
      else if (/直连未成/.test(line)) directFallback += 1;
    } else riskHits += 1;
  }
} catch { /* 日志读不到不影响判定 */ }
const switchOn = raccoonDirectEnabled();
if (!switchOn) warn.push('直连开关是关的（正在走内部会话）');
if (directFallback >= 3 && directFallback > directOk) warn.push(`直连回落多：回落 ${directFallback} 次 / 成功 ${directOk} 次`);

// 3) 指纹漂移哨兵：社区包有没有新版（说明官方客户端可能又升了版本）
let community = '';
try {
  const res = await fetch('https://registry.npmjs.org/magpie-raccoon-auth/latest', { signal: AbortSignal.timeout(8000) });
  if (res.ok) {
    const j = await res.json();
    community = String(j?.version || '');
    if (community) {
      // 只报「真的出了新版」：记最后一次提示过的版本，避免每天同一句 ⚠ 变成噪音。
      let seen = FINGERPRINT_BASELINE;
      try { seen = JSON.parse(fs.readFileSync(VERSION_SEEN, 'utf8'))?.notified || FINGERPRINT_BASELINE; } catch { /* 首次 */ }
      const cmp = (a, b) => {
        const pa = String(a).split('.').map(Number);
        const pb = String(b).split('.').map(Number);
        for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
          const d = (pa[i] || 0) - (pb[i] || 0);
          if (d) return d > 0 ? 1 : -1;
        }
        return 0;
      };
      if (cmp(community, seen) > 0) {
        warn.push(`社区包出了 ${community}（我们照抄指纹的是 ${seen}），先核对它的 clientHeaders() 有没有变`);
        fs.writeFileSync(VERSION_SEEN, JSON.stringify({ notified: community, at: new Date().toISOString() }, null, 2));
      }
    }
  }
} catch { /* 断网不算异常 */ }

// 4) 输出
const head = `小浣熊：${rows.map((r) => `${r.ref}=${r.state}`).join(' · ')}`;
const body = `直连${switchOn ? '开' : '关'}｜今日成功 ${directOk}／回落 ${directFallback}｜风控命中 ${riskHits}`
  + (community ? `｜社区包 ${community}` : '')
  + (syncLine ? `｜续命 ${syncLine.replace(/^raccoon-auth-sync:\s*/, '')}` : '');
const line = warn.length ? `⚠ ${head}｜${body}｜${warn.join('；')}` : `${head}｜${body}`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.appendFileSync(OUT, `- ${new Date().toLocaleString('zh-CN')} ${line}\n`, 'utf8');
console.log(line);
