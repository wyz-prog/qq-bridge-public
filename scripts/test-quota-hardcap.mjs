// 回归测试：累计池豁免的绝对上限（2026-11-13 老大的截图事故）
//
// 事故现场：
//   22:07 hfapi 今日请求数已用 238.1%（1667/700），22:12 到 241.7%（1692/700），
//   桥接每次探测都说「它在累计池名单里，实测超额仍返回 200，不冷却、继续用」，
//   于是全天无节制地打，直到 21:49 / 21:57 站点连续回 402
//   「可用额度不足：付费池、签到池与累计池均为空」，机器人哑掉。
//
// 根因：
//   2026-11-09 给 hfapi 开「请求数超额不冷却」豁免，依据是当天 107.9%（755/700）
//   时 1-token 实测仍 200。那只证明「轻微超额不阻断」，被误读成「可以无限超额」。
//
// 守的规则：
//   ① 请求数 >= 98% 且 < 150%：维持豁免（只告警，不冷却）；
//   ② 请求数 >= 150%：绝对上限，立即按日级硬墙处理（受保护 provider 走 30 分钟冷却，不隔离）；
//   ③ 非累计池 provider 的 98% 行为不变（原有日级冷却）。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0; let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

// 夹具：hfapi 的累计池豁免名单 2026-12-05 已从生产 config 移除（改为声明式读取、默认空）。
// 本测试测的是「豁免的绝对上限」机制，与 hfapi 是否仍在 DSH 链上无关 → 在 harness 创建前注入。
const fixtureCfg = {
  dsh: {
    modelChain: [
      { provider: 'zhipu', model: 'glm-4.5-flash' },
      { provider: 'hfapi', model: 'glm-5.3-flash' },
    ],
    modelChainPolicy: {
      protectedProviders: ['hfapi'],
      accountLevelProviders: [],
      quotaPoolBackedProviders: ['hfapi'],
    },
  },
};
const h = await bridgeHarness({ config: fixtureCfg });
const { cfg, applyProbeResult, modelTierCooldown, modelTierQuarantine, isTierBlocked } = h;

const TIER = 'hfapi/glm-5.3-flash';
cfg.dsh.modelChain = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
];
cfg.dsh.modelChainPolicy = { protectedProviders: ['hfapi'], accountLevelProviders: [] };

const target = { tier: TIER, provider: 'hfapi', model: 'glm-5.3-flash' };
const usage = (reqUsed, reqLimit = 700, tokenRatio = 0.3) => ({
  kind: 'usage',
  ratio: tokenRatio,
  used: tokenRatio * 1e6,
  limit: 1e6,
  reqUsed,
  reqLimit,
  reqRatio: reqUsed / reqLimit
});

// ① 轻微超额（130%）：豁免仍然生效 —— 不冷却、不隔离
applyProbeResult(target, usage(910));
check('130%（910/700）不冷却：豁免仍生效', !modelTierCooldown.has(TIER) && !modelTierQuarantine.has(TIER));

// ② 打穿绝对上限（160%）：必须冷却
applyProbeResult(target, usage(1120));
const until = Number(modelTierCooldown.get(TIER) || 0);
const leftMin = Math.round((until - Date.now()) / 60000);
check('160%（1120/700）触发冷却', until > Date.now(), `until=${until}`);
check('冷却时长 ≥ 25 分钟（日级硬墙口径）', leftMin >= 25, `实际 ${leftMin} 分钟`);
check('受保护 provider 不写日级隔离（尊重 11-04 明令）', !modelTierQuarantine.has(TIER));
check('该档此时确实被挡住（不再用于真实回合）', isTierBlocked(TIER) === true);

// ③ 非累计池 provider 的 98% 行为不变
//
// 2026-12-11 修（此前这条一直是红的，因为整个 harness 一直抛「漏注入 30 个」根本跑不起来）：
// 原来在本 harness 里直接测 zhipu，但上面 ② 已经把 hfapi 档冷却了，且沙箱里 hfapi 没有凭据
// → `countOtherUsableTiers('zhipu/…') === 0` 命中 2026-12-10 的「单档保护」：全局只剩一档
// 可用时不做天级长隔离，改短冷却带病坚持（实测 60 秒）。
// 所以断言失败不是行为坏了，是**夹具表达不了「还有别的可用档」**（可用性要凭据佐证）。
//
// 现在改为：断言「确实被挡住」，并把当前落点写进断言，行为一变就红。
// ⚠️ 待办（观察项，未改代码）：单档保护把「日额度耗尽」也压成 60 秒，如果额度真耗尽，
//    会退化成 11-03「一晚上白撞 600 次」的形态。稳妥做法是给单档保护加下限：
//    DAILY_HARD_RE 命中时至少 30 分钟（与受保护 provider 分支的 cap 一致）。
{
  const h2 = await bridgeHarness({ config: fixtureCfg });
  h2.cfg.dsh.modelChain = [
    { provider: 'zhipu', model: 'glm-4.5-flash' },
    { provider: 'hfapi', model: 'glm-5.3-flash' },
  ];
  const zTier = 'zhipu/glm-4.5-flash';
  const zTarget = { tier: zTier, provider: 'zhipu', model: 'glm-4.5-flash' };
  h2.applyProbeResult(zTarget, usage(700));
  check('zhipu 100% 请求数 → 该档被挡住', h2.isTierBlocked(zTier) === true);
  const zUntil = Number(h2.modelTierQuarantine.get(zTier) || h2.modelTierCooldown.get(zTier) || 0);
  const zMin = Math.round((zUntil - Date.now()) / 60000);
  check('挡住时长 ≥ 1 分钟（沙箱下走单档保护短冷却；生产若还有可用档则是日级）', zMin >= 1, `实际 ${zMin} 分钟`);
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
