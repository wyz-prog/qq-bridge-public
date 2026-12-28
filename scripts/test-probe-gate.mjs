// PROBE_GATE（2026-11-11 00:20）的回归用例
//
// 现场：modelscope 免费额度耗尽 429 insufficient_quota → 账号级长隔离 24h；
// 18 分钟后 1-token ping 探针偶发返回 200 → releaseTierQuarantine 无条件解禁
// → 群聊链又把 12K 上下文压上去 → 撞 429 → 再隔离。11-10 23:46 与 11-11 00:15
// 一小时循环两次，群聊一直「运行失败」。
//
// 三处修复要钉住：
//   ① 长隔离（账号级额度耗尽）只认 usage 型探针 / 人工 clear / 到期，ping 探针不得放行；
//   ② usage 探针读到「额度正常」时主动清冷却/隔离 → hf 停站恢复后即时自动接回；
//   ③ 受保护 provider（hfapi）绝不写 provider 级隔离（旧路径给 30 分钟，违反硬约束）。
// 负向对照（防过度修复）：短冷却档 ping 探针仍照常放行；非保护 provider 的 401 仍照常隔离。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
// 2026-11-17：Loomy 两档已从生产链全部摘除（免费通道 503 下线、改按积分计费），
// 而 ⑦b 要验证「虚拟 provider router 只封单档、不上浮整厂」，必须有一条确实含该档的链。
// harness 的 config 在创建时就被写进临时 config.json 固化进 vm，外面拿不到可改的引用，
// 所以在这里注入一条 fixture 链；⑦ 也顺带从它取真实样本（codearts），不影响其它用例。
cfg.dsh.modelChainByKey = cfg.dsh.modelChainByKey || {};
cfg.dsh.modelChainByKey['private:<qq-id>'] = [
  { provider: 'codearts', model: 'openpangu-2.0-pro' },
  { provider: 'router', model: 'loomy-glm' },
];
// 夹具：hfapi 已从生产 config 受保护名单摘除（2026-12-05 清理），但 ⑨「受保护 provider
// 历史隔离重启后作废」测的是机制本身，与它是否仍在链上无关 → 注入测试专用夹具。
cfg.dsh.modelChainPolicy = cfg.dsh.modelChainPolicy || {};
cfg.dsh.modelChainPolicy.protectedProviders = ['hfapi'];
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);
const h = await bridgeHarness({ config: cfg });

const MS = 'modelscope/ZhipuAI/GLM-5.2';
const HF = 'hfapi/hy4';
const DAY = 24 * 3600_000;

function reset() {
  h.modelTierQuarantine.clear();
  h.modelProviderQuarantine.clear();
  h.modelTierCooldown.clear();
  h.modelChainCapFails.clear();
  h.tierHealth.clear();
  h.modelTierFailAt.clear();
  // provider 级解禁要求「同厂全部档位探针都 ok」，把监控状态铺成可用。
  // 2026-11-15：不再手写档位清单 —— 杂活链给 modelscope 补了第二档（Qwen3.5）之后，
  // 只铺 GLM-5.2 会让「整厂都 ok」永远不成立，于是 ② 假红。
  // 改成从 config 里所有链自动取档，链怎么调都不用回来改这段。
  const q = h.quotaMonitorState;
  q.tiers = q.tiers || {};
  const seedTiers = new Set(['hfapi/hy3', 'hfapi/glm-5.3-flash', 'hfapi/hy4', 'hfapi/deepseek-v4-pro']);
  for (const value of Object.values(cfg.dsh || {})) {
    if (!Array.isArray(value)) continue;
    for (const e of value) {
      if (e && typeof e === 'object' && e.provider && e.model) seedTiers.add(`${e.provider}/${e.model}`);
    }
  }
  for (const t of seedTiers) {
    q.tiers[t] = { at: Date.now(), kind: 'ok', detail: '可用' };
  }
}

/** 造一个「账号级额度耗尽」的长隔离现场（与 11-10 23:46 日志一致）。 */
function longWall(tier = MS, provider = 'modelscope') {
  h.modelTierQuarantine.set(tier, Date.now() + DAY);
  h.modelProviderQuarantine.set(provider, Date.now() + DAY);
}

const pingOk = { kind: 'ok', detail: '可用' };
const usageNormal = { kind: 'usage', detail: 'ok', ratio: 0.12, reqRatio: 0.1, reqUsed: 70, reqLimit: 700 };

console.log('PROBE_GATE 探针解禁闸门：');

// ① 核心：长隔离档被 ping 探针说「可用」，不许解禁
reset();
longWall();
h.applyProbeResult({ tier: MS, provider: 'modelscope' }, pingOk, 'ping');
check('账号级长隔离：ping 探针不得提前放行（档位隔离仍在）',
  Number(h.modelTierQuarantine.get(MS) || 0) > Date.now() + DAY - 60_000,
  `剩余 ${Math.round((Number(h.modelTierQuarantine.get(MS) || 0) - Date.now()) / 3600_000)}h`);
check('账号级长隔离：ping 探针不得提前放行（provider 隔离仍在）',
  Number(h.modelProviderQuarantine.get('modelscope') || 0) > Date.now() + DAY - 60_000);

// ①b 2026-11-30 老大拍板的配置化例外：loomy credits 恒 -1，读不到真实余额，
//     但赠送达日清零、常被 503 误判长隔离；登记在 pingReleaseTiers 的档 ping 通过即放行。
//     负向对照就是 ①：没登记的档（modelscope）仍然被闸门挡住，不能整厂放开。
const LOOMY = 'router/loomy-glm';
reset();
longWall(LOOMY, 'router');
h.applyProbeResult({ tier: LOOMY, provider: 'router' }, pingOk, 'ping');
check('pingReleaseTiers 例外档：长隔离下 ping 探针可以放行',
  !h.modelTierQuarantine.has(LOOMY), JSON.stringify([...h.modelTierQuarantine.keys()]));

// ② usage 探针读到真实额度正常 → 立刻接回（hf 恢复的核心路径）
reset();
longWall();
h.applyProbeResult({ tier: MS, provider: 'modelscope' }, usageNormal, 'usage');
check('usage 探针额度正常：清掉档位长隔离',
  !h.modelTierQuarantine.has(MS), JSON.stringify([...h.modelTierQuarantine.keys()]));
check('usage 探针额度正常：清掉 provider 级隔离',
  !h.modelProviderQuarantine.has('modelscope'), JSON.stringify([...h.modelProviderQuarantine.keys()]));

// ③ usage 探针走「1-token ok」形态（无日额度上限的 usage 端点）也应放行
reset();
longWall();
h.applyProbeResult({ tier: MS, provider: 'modelscope' }, pingOk, 'usage');
check('usage 端点返回 ok（无上限）：不受 ping 闸门约束，正常放行',
  !h.modelTierQuarantine.has(MS));

// ④ 负向对照：短冷却（受保护 provider 的常态）必须仍能被 ping 探针放行
reset();
h.modelTierCooldown.set(HF, Date.now() + 2 * 60_000);
h.applyProbeResult({ tier: HF, provider: 'hfapi' }, pingOk, 'ping');
check('短冷却档：ping 探针仍照常放行（闸门没有误挡 hf 自动接回）',
  !h.modelTierCooldown.has(HF), `cooldown=${JSON.stringify([...h.modelTierCooldown.entries()])}`);

// ⑤ 负向对照：没有隔离/冷却时 ping 探针不产生副作用
reset();
const before = JSON.stringify([...h.modelTierQuarantine.entries()]);
h.applyProbeResult({ tier: MS, provider: 'modelscope' }, pingOk, 'ping');
check('无隔离时 ping 探针不误建隔离', JSON.stringify([...h.modelTierQuarantine.entries()]) === before);

// ⑥ 受保护 provider 的 401 不再写 provider 级隔离
reset();
h.handleModelFailure('private:<qq-id>', '401: api key sk-wb-78xxxx is disabled (hfapi)', null);
check('受保护 provider（hfapi）401 不写 provider 级隔离',
  !h.modelProviderQuarantine.has('hfapi'), JSON.stringify([...h.modelProviderQuarantine.entries()]));

// ⑦ 负向对照：非保护 provider 的 401 仍照常隔离（不能把真故障一起放过）
// 2026-11-11 20:15：原来拿 modelscope 做样本，按需分配后魔搭退出私聊链 ——
// 失败归因认得出 modelscope 但「链上无此厂」→ 谁都不罚（这是设计好的保护，
// 免得去隔离一个已经不在链上的档）。改用链上确实存在的非保护 provider：bailian。
// 2026-11-15：bailian 也退出了链（现链 = private: router/hfapi、group: zhipu/router），
// 同一原因再次假红。**不再硬编码厂商** —— 硬编码样本会随链调整不断腐化
// （modelscope → bailian → ?），每次都要人回来改一遍。
//
// 样本必须同时满足三个条件，否则这条断言测不到它想测的东西：
//   ① 在**解析后的链**上（config 里的原始数组不算，resolveModelChain 才是真链）
//   ② 非保护 provider（受保护的 hfapi 另有断言覆盖）
//   ③ 能被失败归因的**文本指纹**认出来 —— bridge.js 的 TIER_FINGERPRINTS 只认
//      zhipu/hfapi/modelscope/bailian/longcat/tokenhub；router 没有指纹正则，
//      拿它当样本会「认不出厂商 → 沿用候选档」，测不到整厂隔离这条路。
const bridgeSrc = bridgeSource();
const fingerprintProviders = [...bridgeSrc.matchAll(/\['([a-z]+)',\s*\/(?:[^\n]*?)\/i\]/g)].map((m) => m[1]);
const protectedProviders = new Set(cfg.dsh?.modelChainPolicy?.protectedProviders || []);
// 2026-11-16：**虚拟 provider（router 组合）必须排除在样本外**。
// quarantineProvider() 开头就有一条铁律：provider === 'router' 时直接 return，
// 注释写明「组合级失败只该封那一档，绝不上浮到 provider」（2026-11-15 qoder-light
// 报 no_healthy_supplier 把 router 整厂封了 15 小时，连 loomy-glm/spark 一起废）。
// 上一版样本筛选只看「非保护 + 有指纹」，而 router 11-15 刚被加进 TIER_FINGERPRINTS，
// 于是 private 链头 router/loomy-glm 被选成样本 → 断言恒 false。不是行为退化，是样本腐化。
const VIRTUAL_PROVIDERS = new Set(['router']);
const CHAIN_KEYS = ['private:<qq-id>', 'group:<group-id>'];
let sample = null;
for (const key of CHAIN_KEYS) {
  const chain = h.resolveModelChain(key) || [];
  for (const e of chain) {
    const p = String(e?.provider || '');
    if (!p || p.endsWith('-vision')) continue;
    if (protectedProviders.has(p)) continue;
    if (VIRTUAL_PROVIDERS.has(p)) continue;
    if (!fingerprintProviders.includes(p)) continue;
    if (!sample) sample = { key, provider: p };
  }
}
if (sample) {
  reset();
  h.handleModelFailure(sample.key, `401: invalid api key (${sample.provider})`, null);
  check('非保护 provider 401 仍照常隔离整家',
    Number(h.modelProviderQuarantine.get(sample.provider) || 0) > Date.now(),
    `样本=${sample.provider}（链=${sample.key}）` + JSON.stringify([...h.modelProviderQuarantine.entries()]));
} else {
  console.log(`SKIP 链上没有「非保护 + 非虚拟 + 有失败指纹」的 provider 可做样本`
    + `（链上 provider=${CHAIN_KEYS.flatMap((k) => (h.resolveModelChain(k) || []).map((e) => e.provider)).filter((v, i, a) => a.indexOf(v) === i).join(',')}`
    + ` 保护=${[...protectedProviders].join(',')} 虚拟=${[...VIRTUAL_PROVIDERS].join(',')} 指纹=${fingerprintProviders.join(',')}），⑦ 未验证`);
}

// ⑦b 反向：虚拟 provider（router 组合）的 401 只封单档，绝不上浮整厂。
// 这条与上面互补 —— 上面证明「真 provider 该整厂就整厂」，这条证明「组合不该连坐」。
// 注意失败文本必须带 `loomy`：TIER_FINGERPRINTS 里 router 的正则是
// /loomy|\bspark-x2\.6\b|GLM-5\.3-Flash|\brouter\b.*combo/ —— 裸 `router` 认不出来，
// 认不出就会沿用光标档，这一条就测不到 router（第一次写成 `(router)` 时封的是光标上的 codearts）。
// 2026-11-17：Loomy 两档已从生产链全部摘除（免费通道 503 下线、改按积分计费），
// 本断言原来靠「私聊链恰好含 router/loomy-glm」取到候选档，摘档后必然假红。
// 规则本身（quarantineProvider 对 router 直接 return）没变，所以改成**临时注入**一条
// 含该档的链再打失败 —— 断言测的是规则，不再绑死生产链的形状。
{
  reset();
  // 2026-11-17：⑦ 失败后 switchAway 会把光标推进到下一档，而 ⑦b 的 reset() 不清光标；
  // 恢复 loomy 后私聊 fixture 链是 [codearts, loomy-glm]，光标停在 1 才是 loomy-glm，
  // 停在 0 会把 401 归到 codearts、停在 2 会落到群聊链续接的 loomy-spark（实测就是如此）。
  // 用例必须自己对齐前置状态，不能依赖上个用例留下的光标。
  h.modelChainCursor.set('private:<qq-id>', 1);
  h.handleModelFailure('private:<qq-id>', '401: invalid api key (loomy-glm)', null);
  check('虚拟 provider router 的 401 只封单档、不上浮整厂',
    !h.modelProviderQuarantine.has('router')
      && Number(h.modelTierQuarantine.get('router/loomy-glm') || 0) > Date.now(),
    `provider=${JSON.stringify([...h.modelProviderQuarantine.entries()])} tier=${JSON.stringify([...h.modelTierQuarantine.entries()])}`);
}

// ⑧ 账号级整厂隔离必须跨重启存活（旧版只落盘档位级，重启后整厂隔离蒸发）
reset();
const until = Date.now() + DAY;
h.modelTierQuarantine.set(MS, until);
h.modelProviderQuarantine.set('modelscope', until);
h.saveModelChainState();
const statePath = path.join(h.temp, 'state', 'model-chain-state.json');
const disk = JSON.parse(fs.readFileSync(statePath, 'utf8'));
check('落盘含账号级整厂隔离 providerQuarantine',
  Number(disk.providerQuarantine?.modelscope || 0) > Date.now(),
  JSON.stringify(disk.providerQuarantine || {}));
check('落盘同时含档位级隔离',
  Number(disk.quarantine?.[MS] || 0) > Date.now());
// 模拟重启：清空内存后从磁盘恢复
h.modelTierQuarantine.clear();
h.modelProviderQuarantine.clear();
h.loadModelChainState();
check('重启恢复：账号级整厂隔离不丢',
  Number(h.modelProviderQuarantine.get('modelscope') || 0) > Date.now(),
  JSON.stringify([...h.modelProviderQuarantine.entries()]));
check('重启恢复：档位级隔离不丢',
  Number(h.modelTierQuarantine.get(MS) || 0) > Date.now());
// ⑨ 负向对照：受保护 provider 的历史隔离即使写进磁盘也不恢复
reset();
h.modelProviderQuarantine.set('hfapi', until);
h.saveModelChainState();
h.modelProviderQuarantine.clear();
h.loadModelChainState();
check('受保护 provider（hfapi）历史隔离重启后仍作废',
  !h.modelProviderQuarantine.has('hfapi'));

// ⑩ 老大的核心诉求：hf 停站休整 → 恢复后自动接回，无需人工改配置。
// 现场形态：停站期间 401 只让受保护 provider 进「短冷却」；
// usage 探针一读到额度正常，就必须把冷却清掉，让下一轮选档能回到它。
reset();
// 2026-11-15：hf 三档已按老大要求整体撤出所有对话链（modelChainPolicy.privateExcludeProviders
// 含 hfapi），「档位仍在链上」这个前提过期了。机制本身与「在不在链上」无关 ——
// 冷却/隔离是挂在该档上的状态，applyProbeResult 收到 usage 正常就该清。
// 所以这里断言两件事：①hf 确实不在任何链（守住撤回决定，防止被悄悄加回）；
// ②对一个不在链上的档，短冷却仍能被 usage 探针清掉（接回机制保持可用）。
const CHAIN_KEYS_FOR_HF = ['private:<qq-id>', 'group:<group-id>', 'internal:assistant'];
const hfInAnyChain = CHAIN_KEYS_FOR_HF.some((k) => (h.resolveModelChain(k) || []).some((x) => String(x?.provider ?? '') === 'hfapi'));
check('hf 已撤出全部对话链（2026-11-15 决定，接回机制改按档位验证）', hfInAnyChain === false,
  JSON.stringify(CHAIN_KEYS_FOR_HF.map((k) => (h.resolveModelChain(k) || []).map((x) => `${x?.provider}/${x?.model}`).filter((t) => t.startsWith('hfapi')))));
h.modelTierCooldown.set(HF, Date.now() + 30 * 60_000);
check('停站期 hf 处于短冷却（模拟现场）', h.isTierBlocked(HF) === true || h.modelTierCooldown.has(HF));
h.applyProbeResult({ tier: HF, provider: 'hfapi' }, usageNormal, 'usage');
check('hf 恢复：usage 探针立刻清掉冷却，自动接回',
  !h.modelTierCooldown.has(HF) && !h.modelTierQuarantine.has(HF),
  JSON.stringify([...h.modelTierCooldown.entries()]));
check('hf 恢复：不产生任何新的隔离记录',
  !h.modelProviderQuarantine.has('hfapi') && h.modelTierQuarantine.size === 0);

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
await h.close();
process.exit(fail ? 1 : 0);
