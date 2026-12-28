// 回归测试：per-key 专用模型链（私聊优先公益 api、其次百炼、不含本人付费账号）
// + 最后一级 30 分钟自动回链头（回探前面高优先级，不行保持原样）。
// 防止私聊误扣 deepseek-account 余额（2026-10-30 需求）。
//
// 2026-11-04 口径更新：11-02 起专用链耗尽后**继续沿全局链降级**（防小吉卡死），
// 但续接段必须剔除本人付费账号。所以本测试同时守住两条：
//   ① 降级不断链（还能走到全局链剩余档）  ② 永不落 deepseek-account。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name); }
}

const h = await bridgeHarness({});
const {
  resolveModelChain, resolveSessionModel, advanceModelChain,
  modelChainCursor, modelChainDemotedAt, maybeRestoreModelChain,
} = h;

// 全局链：免费 → 公益 → 百炼 → 本人付费账号（末位）
h.cfg.dsh.modelChain = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
  { provider: 'deepseek-account', model: 'deepseek-flash' },
];
// 私聊专用链：优先公益 api(hfapi/hy3)，其次百炼；链中不含 deepseek-account
const privateKey = 'private:<qq-id>';
h.cfg.dsh.modelChainByKey = {
  [privateKey]: [
    { provider: 'hfapi', model: 'hy3' },
    { provider: 'bailian', model: 'deepseek-v4.1-flash' },
  ],
};
const groupKey = 'group:<group-id>';

// 1. per-key 链 = 专用 2 档 + 全局链续接段（本人付费账号已剔除）→ 3 节点
const pk = resolveModelChain(privateKey);
check('私聊链长度=3（专用2 + 全局续接1，本人账号已剔除）', pk.length === 3);
check('私聊链[0]=hfapi/hy3', pk[0].provider === 'hfapi' && pk[0].model === 'hy3');
check('私聊链[1]=bailian/deepseek-v4.1-flash', pk[1].provider === 'bailian' && pk[1].model === 'deepseek-v4.1-flash');
check('私聊链[2]=zhipu/glm-4.5-flash（续接段）', pk[2].provider === 'zhipu' && pk[2].model === 'glm-4.5-flash');
check('私聊链不含 deepseek-account（永不扣本人余额）', !pk.some((e) => e.provider === 'deepseek-account'));

// 2. 未配置的 key 回退全局链（4 节点，含付费账号末位）
check('未配置 key 回退全局链(4节点)', resolveModelChain(groupKey).length === 4);

// 3. resolveSessionModel 对私聊返回链头 hfapi/hy3
const sel = resolveSessionModel(privateKey);
check('私聊 resolveSessionModel 返回 hfapi/hy3', sel.provider === 'hfapi' && sel.model === 'hy3');

// 4. 私聊降级边界：0 → bailian → zhipu(全局续接段) → null；绝不落到 deepseek-account
modelChainCursor.set(privateKey, 0);
let sw = advanceModelChain(privateKey, '容量不足');
check('私聊首次降级→bailian/deepseek-v4.1-flash', !!sw && sw.provider === 'bailian' && sw.model === 'deepseek-v4.1-flash');
sw = advanceModelChain(privateKey, '容量不足');
check('私聊二次降级→zhipu/glm-4.5-flash（续接全局免费档，未扣余额）', !!sw && sw.provider === 'zhipu' && sw.model === 'glm-4.5-flash');
sw = advanceModelChain(privateKey, '容量不足');
check('私聊链尾无更后候选(返回null，绝不落到 deepseek-account)', sw === null);
check('私聊游标停在链尾(2)', modelChainCursor.get(privateKey) === 2);

// 5. 需求②：全局链降到最后一级满 30 分钟，自动回链头（回探高优先级 zhipu）
modelChainCursor.set(groupKey, resolveModelChain(groupKey).length - 1); // 全局链尾=deepseek-account
modelChainDemotedAt.set(groupKey, Date.now() - 31 * 60_000); // 超过 30 分钟
maybeRestoreModelChain(groupKey);
check('全局链最后一级降级满30分钟后回链头(zhipu)', !modelChainCursor.has(groupKey) || modelChainCursor.get(groupKey) === 0);
const gsel = resolveSessionModel(groupKey);
check('回链头后全局链命中 zhipu/glm-4.5-flash（前面高优先级）', gsel.provider === 'zhipu' && gsel.model === 'glm-4.5-flash');

// 6. 私聊链同样支持回链头，且回的是「私聊链头 hfapi」而非全局 zhipu
modelChainCursor.set(privateKey, 1); // 降到 bailian
modelChainDemotedAt.set(privateKey, Date.now() - 31 * 60_000);
maybeRestoreModelChain(privateKey);
const psel = resolveSessionModel(privateKey);
check('私聊链降级满30分钟后回链头(hfapi/hy3，非全局 zhipu)', psel.provider === 'hfapi' && psel.model === 'hy3');

console.log(`\nper-key 模型链回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
