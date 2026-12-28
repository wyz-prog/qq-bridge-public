// 小浣熊风控闸的查看/手动解除入口。
//   node scripts/raccoon-risk-status.mjs            → 看每个号能不能发、还剩几分钟、慢启动到几点
//   node scripts/raccoon-risk-status.mjs --clear    → 手动解除当前号的封禁（充值/换号/确认解封后）
//   node scripts/raccoon-risk-status.mjs --clear --account=RACCOON_ACCOUNT_xxx
import { raccoonRiskStatus, raccoonRiskClear, resolveRaccoonAccountKey } from '../src/raccoon/raccoon-risk-guard.js';

const args = process.argv.slice(2);
const clear = args.includes('--clear');
const accountArg = args.find((a) => a.startsWith('--account='));
const accountKey = accountArg ? accountArg.slice('--account='.length) : undefined;
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—');

if (clear) {
  const had = raccoonRiskClear(Date.now(), accountKey);
  console.log(had.restrictedUntil
    ? `已手动解除 ${had.accountKey}：原封禁 ${had.restrictedCode} 到 ${had.restrictedUntil}`
    : `${had.accountKey} 当前没有封禁，无需解除（慢启动已一并清零）`);
}

const rows = raccoonRiskStatus(Date.now(), accountKey).map((s) => ({
  账号: `${s.current ? '★ ' : ''}${s.accountKey}`,
  状态: s.restrictedUntil ? `封禁中（${s.restrictedCode}）到 ${fmt(s.restrictedUntil)}` : '可发',
  慢启动到: fmt(s.slowStartUntil),
  累计被拦: s.bans,
  '5分钟用量': `${s.used5min}/${s.limits.per5min}`,
  '30分钟用量': `${s.used30min}/${s.limits.per30min}`,
}));
console.log(JSON.stringify(rows, null, 2));
if (!accountKey) console.log(`当前链上用的号：${resolveRaccoonAccountKey()}`);
