// 回归测试：模型链「容量错误先退避重试、连续 N 次才降级；硬路由错误立即降级」（2026-10-30 修复）
// 防止高峰瞬时 503/429 被误判成「这家不行」而一连串滑到本人付费账号。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name); }
}

const h = await bridgeHarness({});
const {
  handleModelFailure, modelChainCursor, modelChainCapFails,
  MODEL_CHAIN_CAP_FALLBACK_N, resolveSessionModel, resolveModelChain,
  modelTierQuarantine, modelProviderQuarantine, modelTierCooldown, modelTierFailAt,
} = h;

// 注入一条 4 节点链：免费 → 公益 → 百炼 → 本人付费账号（末位）
h.cfg.dsh.modelChain = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
  { provider: 'deepseek-account', model: 'deepseek-flash' },
];
check('注入的模型链长度=4 且被 handleModelFailure 读取', resolveModelChain().length === 4);

const key = 'test:modelchain-cap';
// 清「链路状态」而不只是游标：前面某条用例（如 401）会把链头真隔离/冷却，
// 后一条用例再想让链头降级就会被 isTierBlocked 拦住——那是测试串味，不是代码错。
function reset() {
  modelChainCursor.delete(key);
  modelChainCapFails.delete(key);
  modelTierQuarantine.clear();
  modelProviderQuarantine.clear();
  modelTierCooldown.clear();
  if (modelTierFailAt) modelTierFailAt.clear();
}
const capMsg = () => '503: 服务器资源已被占满 (capacity_full)';

reset();
// 1. 首次容量错误：不应降级，应停在原模型重试
let r = handleModelFailure(key, capMsg());
check('首次容量错误不降级 (switched=null)', r.switched === null);
check('首次容量错误后游标仍在链头(0)', modelChainCursor.get(key) === 0 || modelChainCursor.get(key) === undefined);
check('容量失败计数=1', modelChainCapFails.get(key) === 1);

// 2. 第二次容量错误：仍不降级
r = handleModelFailure(key, '429 Too Many Requests');
check('第二次容量错误不降级', r.switched === null);
check('容量失败计数=2', modelChainCapFails.get(key) === 2);

// 3. 第三次容量错误：达阈值，沿链降级到 chain[1]
r = handleModelFailure(key, '503 Service Unavailable: overloaded');
check('第三次容量错误触发降级到 hfapi/hy3', !!r.switched && r.switched.provider === 'hfapi' && r.switched.model === 'hy3');
check('降级后游标=1', modelChainCursor.get(key) === 1);
check('降级后容量计数清零', !modelChainCapFails.has(key));

// 4. 硬路由错误（401 密钥失效）：无论计数立即降级
reset();
modelChainCursor.set(key, 0);
r = handleModelFailure(key, '401 invalid api key');
check('硬路由错误(401)立即降级', !!r.switched && r.switched.provider === 'hfapi' && r.switched.model === 'hy3');
check('硬错误后游标=1', modelChainCursor.get(key) === 1);
check('硬错误后容量计数清零', !modelChainCapFails.has(key));

// 5. 成功回复后清零：模拟一次成功后新容量错误从计数1开始
reset();
modelChainCapFails.set(key, 2); // 先累计到 2
modelChainCapFails.delete(key); // 模拟「成功回复」清零
r = handleModelFailure(key, capMsg());
check('成功清零后，新容量错误从计数1开始(仍不降级)', r.switched === null && modelChainCapFails.get(key) === 1);

// 6. 已在链尾（付费账号）：连续容量错误不崩溃，也不无限降级
reset();
modelChainCursor.set(key, resolveModelChain().length - 1);
r = handleModelFailure(key, capMsg());
check('链尾容量错误不崩溃 (switched=null)', r.switched === null);

// 7. 阈值常量应为 3（与本次修复意图一致）
check('MODEL_CHAIN_CAP_FALLBACK_N === 3', MODEL_CHAIN_CAP_FALLBACK_N === 3);

// 8. 1302「速率限制」属于硬限流：必须立刻换档，不能当容量错误白烧 3 个真实回合
//    （2026-11-04 实测踩到：hfapi 返回 `429 code 1302`，旧正则只认 1305，误判成容量不足）
reset();
modelChainCursor.set(key, 0);
r = handleModelFailure(key, '429: {"code":"1302","message":"您的账户已达到速率限制，请您控制请求频率"}');
check('1302 速率限制立即降级(不等 3 次)', !!r.switched && r.switched.provider === 'hfapi' && r.switched.model === 'hy3');
check('1302 未写入容量失败计数', !modelChainCapFails.has(key));

// 9. 1303 访问量过大 / 1304 并发数过高 / 英文 Throttling —— 同一桶
for (const [label, msg] of [
  ['1303 访问量过大', '429: {"code":"1303","message":"该模型当前访问量过大"}'],
  ['1304 并发数过高', '429: {"code":"1304","message":"您的账户当前并发数过高"}'],
  ['英文 Throttling', 'Throttling.RateQuota: Requests rate limit exceeded'],
]) {
  reset();
  modelChainCursor.set(key, 0);
  r = handleModelFailure(key, msg);
  check(label + ' 立即降级', !!r.switched && r.switched.model === 'hy3');
}

// 10. 反向确认：裸 429 / 503 仍留在容量桶（不能因为这次修复被顺手放宽）
for (const [label, msg] of [
  ['裸 429', '429 Too Many Requests'],
  ['503 overloaded', '503 Service Unavailable: overloaded'],
]) {
  reset();
  modelChainCursor.set(key, 0);
  r = handleModelFailure(key, msg);
  check(label + ' 仍为容量错误(首次不降级)', r.switched === null && modelChainCapFails.get(key) === 1);
}

// 11. 组合级 503「all models unavailable / no_healthy_supplier」不是容量抖动：
//     DSH router 已经明说整条组合没有健康供应商，同档重试必挂（2026-12-09 群聊实测
//     18:44:29/49/50 连撞三次才换档）。必须像「上游连不上」一样一次就换，不进容量计数。
//     归因靠错误文本里的 loomy 指纹认出 router，所以链上必须真有 router 档。
h.cfg.dsh.modelChain = [
  { provider: 'router', model: 'loomy-glm' },
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
];
check('切链后链头=router/loomy-glm', resolveModelChain()[0]?.provider === 'router');
for (const [label, msg] of [
  ['combo all models unavailable', 'dsh-router /v1 returned 503: {"error":{"message":"combo \\"loomy-glm\\": all models unavailable","type":"api_error","code":"no_healthy_supplier"}}'],
  ['裸 no_healthy_supplier', '503 no_healthy_supplier'],
]) {
  reset();
  modelChainCursor.set(key, 0);
  r = handleModelFailure(key, msg);
  check(label + ' 立即降级', !!r.switched && r.switched.provider === 'zhipu' && r.switched.model === 'glm-4.5-flash');
  check(label + ' 未写入容量失败计数', !modelChainCapFails.has(key));
  check(label + ' 失败档进入冷却', Number(modelTierCooldown.get('router/loomy-glm') || 0) > Date.now());
}

console.log(`\n模型链容量降级回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
