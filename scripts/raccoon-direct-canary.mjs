// 小浣熊 chat 直连的唯一试打入口（canary）。
// 规矩：
//   · 一次只打一次，绝不重试（封禁期内重试=延长封禁）；
//   · 被封的号直接拒绝，不浪费一次机会；
//   · 默认用 --account 指定的号；不给就用列表里第一个「没被封」的号；
//   · 成功才允许 --enable 把 state\raccoon-direct.json 打开（桥接随即走直连、失败自动回落内部会话）。
// 用法：
//   node scripts\raccoon-direct-canary.mjs --list
//   node scripts\raccoon-direct-canary.mjs --account=RACCOON_ACCOUNT_2A5B9D05 [--model=sn-sensenova-6-9-flash] [--enable]
import { raccoonDirectChat, listRaccoonAccounts, readRaccoonCredential, raccoonDirectSetEnabled, raccoonDirectEnabled } from '../src/raccoon/raccoon-direct-chat.js';
import { raccoonRiskStatus } from '../src/raccoon/raccoon-risk-guard.js';

const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v === undefined ? true : v];
}));

const accounts = listRaccoonAccounts();
const status = new Map(raccoonRiskStatus().map((s) => [s.accountKey, s]));

if (args.list) {
  console.log('直连开关:', raccoonDirectEnabled() ? '开' : '关');
  for (const a of accounts) {
    const s = status.get(a.ref);
    const ban = s?.restrictedUntil ? `封禁到 ${new Date(s.restrictedUntil).toLocaleString('zh-CN')}` : '未封';
    console.log(`- ${a.ref}  ${a.label || ''}  ${ban}`);
  }
  process.exit(0);
}

const model = String(args.model || 'sn-sensenova-6-9-flash');
let ref = args.account ? String(args.account) : '';
if (!ref) {
  const free = accounts.find((a) => !status.get(a.ref)?.restrictedUntil);
  ref = free?.ref || '';
}
if (!ref) { console.log('CANARY_SKIP 没有可用的号（全部在封禁中）'); process.exit(2); }
const s = status.get(ref);
if (s?.restrictedUntil) { console.log(`CANARY_SKIP ${ref} 封禁到 ${new Date(s.restrictedUntil).toLocaleString('zh-CN')}，这次不打`); process.exit(2); }
if (!readRaccoonCredential(ref)) { console.log(`CANARY_FAIL 读不到 ${ref} 的凭据`); process.exit(1); }

console.log(`[canary] ${ref} / ${model} → 只发一次`);
const r = await raccoonDirectChat({
  model,
  messages: [{ role: 'user', content: '只回两个字：收到' }],
  sessionKey: `canary|${ref}`,
  credentialRef: ref,
  timeoutMs: 45_000,
});
if (r.ok) {
  console.log(`CANARY_OK ${r.ms}ms 回：${String(r.text).slice(0, 40).replace(/\s+/g, ' ')}`);
  if (args.enable) console.log('直连开关 →', raccoonDirectSetEnabled(true) ? '已打开' : '打开失败');
} else {
  console.log(`CANARY_FAIL code=${r.code || '-'} ${String(r.why).slice(0, 300).replace(/\s+/g, ' ')}`
    + (r.banned ? `（已记录封禁 ${Math.round((r.spanMs || 0) / 3600_000)}h）` : ''));
  process.exit(1);
}
