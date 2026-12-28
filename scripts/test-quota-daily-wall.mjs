// 回归测试：日级硬墙 vs 分钟级限流（2026-11-04 老大问「hf 中转站怎么用得这么快」）
//
// 事故现场：
//   11-03 19 点 hfapi 打满 700/700 请求，桥把它当「分钟级限流」处理——
//   2 分钟起步、最长 15 分钟就放行，于是整晚每隔十几分钟再拿真实对话撞一次，
//   日志里 `daily request quota exceeded` 出现 596 次，白烧一晚上。
//
// 守的规则：
//   ① 日级硬墙（daily_requests / 700/700 requests today）→ 冷却 ≥30 分钟，不是 2 分钟；
//   ② 日级硬墙是账号级的 → 同 provider 其它档一起冷却（否则「这档撞完撞下档」）；
//   ③ 分钟级限流仍走短冷却（首轮 2 分钟），不能被一刀切成半小时；
//   ④ 探针确认恢复（充值/换 key/额度提前重置）→ 立刻清冷却，不用等冷却到期；
//   ⑤ usage 探针必须解析 daily_requests_limit（否则请求数硬墙永远看不见）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { readBridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

const h = await bridgeHarness({});
const { cfg, quarantineTier, releaseTierQuarantine, modelTierCooldown, modelTierQuarantine } = h;

// 固定一条含两档 hfapi 的链，保证「同厂连坐」可断言
cfg.dsh.modelChain = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
];
cfg.dsh.modelChainPolicy = {
  restoreMs: 600000, probeRestoreMs: 180000, probeMaxQuietMs: 3600000,
  capFallbackN: 3, probeIntervalMs: 1200000, demotedProbeIntervalMs: 300000,
  allFailCooldownMs: 300000,
  protectedProviders: ['hfapi'],
  accountLevelProviders: ['hfapi', 'bailian'],
  paidTiers: [], paidProviders: [],
};

const clear = () => { modelTierCooldown.clear(); modelTierQuarantine.clear(); };
const cooldownLeftMin = (tier) => {
  const left = Number(modelTierCooldown.get(tier) || 0) - Date.now();
  return left > 0 ? left / 60000 : 0;
};

// ① 日级硬墙：hfapi 撞 700/700 → 冷却 ≥30 分钟
clear();
quarantineTier('hfapi/hy3', '429: {"message":"daily request quota exceeded for this api key (700/700 requests today)","code":"daily_requests"}');
const dailyMin = cooldownLeftMin('hfapi/hy3');
check('日级硬墙 → hfapi/hy3 冷却 ≥30 分钟', dailyMin >= 29 && dailyMin <= 31, `实际 ${dailyMin.toFixed(1)} 分钟`);
check('日级硬墙 → 同账号 hfapi/glm-5.3-flash 一起冷却', cooldownLeftMin('hfapi/glm-5.3-flash') >= 29,
  `实际 ${cooldownLeftMin('hfapi/glm-5.3-flash').toFixed(1)} 分钟`);
check('日级硬墙 → 不走长隔离（保护名单不打脸）', !modelTierQuarantine.has('hfapi/hy3'));

// ② 分钟级限流：仍是短冷却（首轮 2 分钟）
clear();
quarantineTier('hfapi/hy3', '429: {"message":"rate limit exceeded for this api key: 8 requests per minute"}');
const throttleMin = cooldownLeftMin('hfapi/hy3');
// 首轮 2 分钟、连续限流按 2/4/8 分钟指数退避（上限 15 分钟），都远小于日墙的 30 分钟。
check('分钟级限流 → 冷却 ≤15 分钟（不被误判成日墙）', throttleMin > 0 && throttleMin <= 15, `实际 ${throttleMin.toFixed(1)} 分钟`);

// ③ 探针确认恢复 → 立刻清冷却（充值/换 key 不用等到冷却到期）
clear();
quarantineTier('hfapi/hy3', '429: daily request quota exceeded (700/700 requests today)');
const beforeRelease = cooldownLeftMin('hfapi/hy3');
releaseTierQuarantine('hfapi/hy3', '探针通过：today.requests 回落');
check('探针通过 → 日级冷却被清掉', cooldownLeftMin('hfapi/hy3') === 0, `释放前 ${beforeRelease.toFixed(1)} 分钟`);
check('探针通过 → releaseTierQuarantine 返回非 0（触发升档重评估）',
  releaseTierQuarantine('hfapi/glm-5.3-flash', '探针通过：today.requests 回落') >= 1);

// ④ 非保护 provider 的日墙仍按「隔离到次日」处理（原有语义不能被这次改动带偏）
clear();
const { quarantineTierUntil } = h;
quarantineTierUntil('zhipu/glm-4.7-flash', Date.now() + 3600_000, '日额度已用 100%');
check('非保护 provider 日墙 → 仍写入隔离（不是只冷却）',
  Number(modelTierQuarantine.get('zhipu/glm-4.7-flash') || 0) > Date.now());

// ⑤ 静态断言：usage 探针解析了请求数维度
// 2026-12-01：DAILY_HARD_RE / RATE_ONLY 已从 bridge.js 搬到 src/quota-scope-policy.js
// 2026-12-19：这些判据又随拆分散到各模块（daily_requests_limit → bridge-probe-usage-once.js，
//   reqRatio/QUOTA_POOL_BACKED_PROVIDERS → bridge-quota-probe.js，清冷却 → bridge-release-tier-quarantine.js）。
//   逐个文件点名会一路追着搬家跑，改成读「bridge.js + 全部 src 模块」的拼源（readBridgeSource），
//   断言本身（这些判据必须存在）不变。
const src = readBridgeSource();
check('usage 探针解析 daily_requests_limit', /daily_requests_limit/.test(src));
check('usage 探针解析 today\.requests', /today\?\.requests/.test(src));
check('请求数硬墙独立判定（先于 token 池判定）',
  /reqRatio >= QUOTA_USAGE_BLOCK_RATIO/.test(src));
check('日级硬墙正则 DAILY_HARD_RE 存在', /const DAILY_HARD_RE\s*=/.test(src));
check('探针通过会清冷却（兑现「一恢复就放行」）',
  /if \(modelTierCooldown\.delete\(tier\)\) released \+= 1;/.test(src));

// ⑥ 体检脚本要能看见请求数（否则这次修复等于不可观测）
const doc = fs.readFileSync(path.join(ROOT, 'scripts', 'doctor.mjs'), 'utf8');
check('doctor 展示请求数实耗', /请求数实耗/.test(doc));
check('doctor 请求数耗尽会进 issues', /今日请求数已耗尽/.test(doc));

// ⑦ 累计池 provider 的请求数超额不许直接判死（2026-11-09 实测修正）
//
// 现场：hfapi 站点计数 755/700（107.9%），但 hy3 / qwen3.8-flash / glm-5.3-flash
// 三档真实 1-token 调用**全部 200**——请求数上限只是记账口径，并未硬阻断。
// 旧逻辑据此把它按日墙冷却 30 分钟，群聊链里 3 个 hfapi 档同时下线，
// 只剩智谱两个同账号档 → 账号级 2 路并发打满 → 1305，表现就是「又换不动了」。
check('请求数超额判死前先排除累计池 provider',
  /reqRatio >= QUOTA_USAGE_BLOCK_RATIO && !QUOTA_POOL_BACKED_PROVIDERS\.has\(provider\)/.test(src));
check('累计池 provider 超额走「告警但不冷却」分支',
  /quota-req-pool:\$\{provider\}/.test(src));
check('doctor 对累计池 provider 不再判「当日不可用」',
  /rp >= 0\.98 && !poolBacked/.test(doc));

console.log(`\n日级硬墙回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
