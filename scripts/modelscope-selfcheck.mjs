#!/usr/bin/env node
/**
 * 魔搭积分自测（2026-12-02）：用本机数据核实「每日积分有没有用起来」。
 * 不联网、不碰上游、只读 state/ 下的快照与池状态。
 *
 * 用法：
 *   node scripts/modelscope-selfcheck.mjs          # 人读报告
 *   node scripts/modelscope-selfcheck.mjs --json   # 机器可读
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const read = (f, fb) => {
  try { return JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8')); } catch { return fb; }
};

const checkin = read('modelscope-checkin.json', {}) || {};
const pool = read('ms-pool.json', {}) || {};
const snaps = read('credit-snapshots.json', {}) || {};
// 链位感知：魔搭是否已进私聊/群聊高频链（决定建议是否还该提「插链」）
const cfg = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { return {}; }
})();
const dsh = cfg.dsh || {};
const hotChains = ['privateChain', 'modelChain']
  .filter((k) => (dsh[k] || []).some((e) => String(e.provider).includes('modelscope')));
const inHot = hotChains.length > 0;

// 模型级调用：魔搭是「每个模型独立额度」，必须按 model 分开看，不能只看厂商合计。
// 账本键格式：gateway|provider|account|model
const LEDGER = '/home/user/.dsh/channel-pack/token-ledger.json';
const localDay = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();
const ledger = (() => { try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch { return { days: {} }; } })();
const modelCalls = {};
for (const [key, v] of Object.entries(ledger.days?.[localDay] || {})) {
  if (!/modelscope/i.test(key)) continue;
  const parts = key.split('|');
  const model = parts[3] || '?';
  modelCalls[model] = (modelCalls[model] || 0) + (Number(v.requests) || 0);
}
const modelCaps = cfg.dsh?.modelChainPolicy?.rotationGuard?.providerLimits?.modelscope?.perModelDailyCap || {};
const days = Object.keys(snaps).sort();
const today = days[days.length - 1] || '';
const yest = days[days.length - 2] || '';

const accounts = (checkin.accounts || []).map((a) => {
  const use = (pool.accounts || {})[a.key] || {};
  return {
    key: a.key,
    label: a.label || a.key,
    balance: Number(a.balance) || 0,
    prev: Number(a.prevBalance) || 0,
    delta: Number(a.delta) || 0,
    earnedToday: (Number(a.dailyActive?.earned) || 0) + (Number(a.dailyBind?.earned) || 0),
    okCount: Number(use.okCount) || 0,
    failCount: Number(use.failCount) || 0,
    lastOkAt: use.lastOkAt || null,
    lastFailAt: use.lastFailAt || null,
    healthy: a.ok !== false,
  };
});

const earned = accounts.reduce((s, a) => s + a.earnedToday, 0);
const spent = accounts.reduce((s, a) => s + Math.max(0, -a.delta), 0);
const balance = accounts.reduce((s, a) => s + a.balance, 0);
const rate = earned > 0 ? Math.round((spent / earned) * 1000) / 10 : null;
const lastOks = accounts.map((a) => String(a.lastOkAt || '').slice(0, 16)).filter(Boolean); // 到分钟：同日不同刻也算交替
const rotated = accounts.length > 1 && new Set(lastOks).size > 1;

const verdict = rate == null ? '无今日领取数据'
  : rate < 10 ? '积分严重闲置（用不完）'
    : rate < 40 ? '利用偏低'
      : rate < 85 ? '利用健康'
        : '利用充分（注意别见底）';

const advice = [];
if (rate != null && rate < 10) {
  if (inHot) advice.push(`魔搭已在 ${hotChains.join('/')} 链，继续观察明后日利用率是否上升（今日刚插入，消耗尚未体现）`);
  else advice.push('把 modelscope/Qwen/Qwen3.8-27B 插进私聊/群聊链第 2 位（链首不动），让高频链降级时消耗魔粒');
  advice.push('内部/杂活链调用量太低，单靠它们吃不完每日 750 魔粒');
}
if (!rotated) advice.push('三号 lastOk 不交替，检查 ms-pool.pickKeys() 是否仍 sticky');
if (balance > 700) advice.push('余额堆积超过 700，说明近几日魔粒持续没被用掉');

const report = {
  generatedAt: new Date().toISOString(),
  snapshotDate: today,
  prevDate: yest || null,
  accounts,
  totals: { accounts: accounts.length, earnedToday: earned, spentToday: spent, balance, utilizationPct: rate },
  poolRotation: { lastOkDays: [...new Set(lastOks)], rotated },
  hotChainPlacement: hotChains,
  modelCalls,
  modelCaps,
  verdict,
  advice,
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log('════ 魔搭积分自测（本机数据）════');
console.log(`快照 ${today || '无'} ｜ 对照 ${yest || '无'} ｜ 账号 ${accounts.length} 个`);
console.log('');
console.log('账号'.padEnd(8), '余额'.padEnd(8), '今日领'.padEnd(9), '今日耗'.padEnd(9), '累计调用'.padEnd(10), '最后成功');
for (const a of accounts) {
  console.log(
    a.label.padEnd(9),
    String(a.balance).padEnd(9),
    String(a.earnedToday).padEnd(10),
    String(Math.max(0, -a.delta)).padEnd(10),
    `${a.okCount}/${a.failCount}`.padEnd(11),
    String(a.lastOkAt || '—').slice(0, 16)
  );
}
console.log('');
console.log(`今日共领 ${earned} 魔粒 ｜ 共耗 ${spent} 魔粒 ｜ 利用率 ${rate == null ? '—' : rate + '%'} ｜ 现存 ${balance}`);
console.log(`判定：${verdict}`);
console.log(`轮转：${rotated ? '三号 lastOk 交替正常' : '未观察到交替（可能 sticky）'}（${[...new Set(lastOks)].join(', ') || '无'})`);
console.log(`链位：${inHot ? '已在 ' + hotChains.join('/') + ' 高频链' : '不在私聊/群聊高频链（曝光不足）'}`);
console.log('模型级调用（单模型独立额度）：');
const models = [...new Set([...Object.keys(modelCalls), ...Object.keys(modelCaps)])];
if (!models.length) console.log('  今日无模型级调用记录');
for (const m of models) {
  const n = modelCalls[m] || 0;
  const cap = modelCaps[m] || 500;
  console.log(`  ${m}: ${n} 次 / 上限 ${cap} 次 (${Math.round((n / cap) * 100)}%)`);
}
if (advice.length) {
  console.log('\n建议：');
  for (const a of advice) console.log('  → ' + a);
}
