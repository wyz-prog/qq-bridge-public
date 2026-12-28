// MODEL_SCOPED_QUOTA（2026-11-11 18:30）回归：模型级额度故障不得连坐同厂
//
// 现场（私聊「报错 / 不理人」的根因）：
//   18:14:14  hfapi/qwen3.8-flash 402 {"message":"余额不足：账户余额为 0，请先充值后调用 qwen3.8-flash",
//            "code":"paid_pool_insufficient"}
//   旧逻辑：quotaish 命中「余额不足」→ targets = tiersOfProvider('hfapi') → 把 hfapi/hy3、hy4、
//           glm-5.3-flash 一起冷却 15 分钟（它们在探针上明明是 ok、真实调用也 200）。
//   后果：私聊链另外三档（modelscope / bailian 两档）都在长隔离期 → advanceModelChain 判
//        「往后无可用档」→ park 5 分钟 → 老大看到「私聊报错、不理人」。
//
// 修：MODEL_SCOPED_QUOTA_RE 命中的（paid_pool_insufficient / model_not_found / 模型下线）
//     只冷却它自己；同厂备胎能不能用交给探针，不靠一条错误文本推断。
//     非保护 provider 的 accountLevel 判定同样收口：被 accountLevelProviders 点名的 provider
//     不会因为「某一个模型下架」被整家封 24 小时。
//
// 负向对照（防过度修复）：
//   · 真·账号级余额不足（没带 paid_pool_insufficient、也没带模型名）→ 连坐照旧；
//   · 受保护 provider（hfapi）的额度耗尽仍只冷却不隔离（11-05 硬约束）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
// 夹具：hfapi 已从生产 config 的受保护名单摘除（2026-12-05 清理），但本测试测的是
// 「受保护 provider 的额度故障只冷却不隔离」这条通用逻辑，与它是否仍在链上无关。
// 所以在喂给 harness 之前注入测试专用夹具，不碰生产 config。
cfg.dsh.modelChainPolicy = cfg.dsh.modelChainPolicy || {};
cfg.dsh.modelChainPolicy.protectedProviders = ['hfapi'];
cfg.dsh.modelChainPolicy.accountLevelProviders = ['hfapi'];
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);
const h = await bridgeHarness({ config: cfg });

const HF_SIBLINGS = ['hfapi/hy3', 'hfapi/hy4', 'hfapi/glm-5.3-flash', 'hfapi/deepseek-v4-pro'];
const cooled = (tier) => h.modelTierCooldown.has(tier);
const quarantined = (tier) => h.modelTierQuarantine.has(tier);

function reset() {
  h.modelTierQuarantine.clear();
  h.modelProviderQuarantine.clear();
  h.modelTierCooldown.clear();
  h.modelChainCapFails.clear();
  h.tierHealth.clear();
  h.modelTierFailAt.clear();
}

console.log('模型级额度不连坐：');

// ── 场景 A：现场原样复现（hfapi 受保护 provider + 该模型付费池没钱）────────────
reset();
h.quarantineTier(
  'hfapi/deepseek-v4-pro',
  '402: {"message":"余额不足：账户余额为 0，请先充值后调用 deepseek-v4-pro","type":"insufficient_quota","code":"paid_pool_insufficient"}',
);
check('A 失败的档自己进冷却', cooled('hfapi/deepseek-v4-pro'));
const cooledSiblings = HF_SIBLINGS.filter((t) => t !== 'hfapi/deepseek-v4-pro' && cooled(t));
check('A 同厂其它档不被连坐冷却', cooledSiblings.length === 0, `被连坐：${cooledSiblings.join(', ')}`);
check('A 受保护 provider 不写档位长隔离', !quarantined('hfapi/deepseek-v4-pro'));
check('A 受保护 provider 不写整家隔离', !h.modelProviderQuarantine.has('hfapi'));

// ── 场景 B：模型下线 / 别名不存在（非保护 provider bailian）────────────────────
reset();
h.quarantineTier(
  'bailian/qwen-flash',
  '404: {"error":{"message":"model is not available on this endpoint","code":"model_not_found"}}',
);
check('B 下线的档被隔离', quarantined('bailian/qwen-flash'));
check('B 不整家隔离 bailian', !h.modelProviderQuarantine.has('bailian'));
check('B 同厂备胎不被隔离', !quarantined('bailian/deepseek-v4.1-flash'));

// ── 场景 C（负向对照）：真·账号级余额不足 → 连坐照旧，不许被这次修复放过 ────────
reset();
h.quarantineTier(
  'bailian/deepseek-v4.1-flash',
  '402: {"message":"账户余额不足，请充值后重试","code":"Arrearage"}',
);
check('C 账号级余额不足：该档隔离', quarantined('bailian/deepseek-v4.1-flash'));
check('C 账号级余额不足：整家隔离 bailian（连坐仍然生效）', h.modelProviderQuarantine.has('bailian'));

// ── 场景 D（负向对照）：hfapi 真·额度耗尽 → 只冷却不隔离，但同厂连坐要保留 ──────
// 2026-11-16：11-15 起 hf 已按老大要求从所有链上摘除，线上链里查不到 hf 档 →
// tiersOfProvider('hfapi') 恒为空 →「同厂连坐冷却」永远冷却不到任何档，断言假红。
// 这里改用夹具链：测的是隔离/连坐行为本身，不该依赖当天线上链长什么样。
// 另外文案里不能带 `429` 前缀：11-11 的 RATE_ONLY 会把它归成「纯限流」，
// 只冷却自己这一档、本来就不连坐——那测的就不是「额度耗尽连坐」这条路了。
reset();
// 注意：要改沙箱里那份 cfg（h.cfg），外面这份 cfg 只是喂进去的源，改它不影响 VM。
const savedModelChain = h.cfg.dsh.modelChain;
h.cfg.dsh.modelChain = [{ provider: 'hfapi', model: 'hy3' }, { provider: 'hfapi', model: 'hy4' }];
h.quarantineTier('hfapi/hy3', '{"error":{"message":"usage limit reached","code":"insufficient_quota"}}');
check('D 受保护 provider 额度耗尽：不写档位长隔离（11-05 硬约束）', !quarantined('hfapi/hy3'));
check('D 受保护 provider 额度耗尽：不写整家隔离', !h.modelProviderQuarantine.has('hfapi'));
check('D 额度耗尽仍按同账号连坐冷却同厂', cooled('hfapi/hy3') && cooled('hfapi/hy4'));
h.cfg.dsh.modelChain = savedModelChain;

// ── 场景 F（2026-12-02）：qoder 上游「引导去充值」不得连坐整厂 ──────────────
// 现场（2026-12-01 22:17）：一个号没额度 → 插件把 403 code 112 套成 invalid_api_key
// → 桥接 TIER_HARD_RE 命中「密钥失效」→ quarantineProvider 把 qoder 整厂封 3 天。
// 代价：群聊链第 2 档、私聊链第 4 档一起消失（一个号的额度问题连坐全厂）。
// 修：判据统一住在 src/quota-scope-policy.js（isUpstreamBillingWall）：
//   · 「引导充值字样 + (401/403 或 112)」两条件同时成立 → 判额度耗尽、只封本档；
//   · 真·凭据失效（403 + code 105、无 pricingUrl）→ 仍照旧连坐整厂（不许被修过头）。
reset();
const BILLING_WALL_112 = '401: {"message":"上游信封错误: HTTP 403 {\"code\":\"112\",\"message\":\"{\\\"pricingUrl\\\":\\\"https://qoder.com.cn/pricing?client=qoder\\\"}\"}","code":"invalid_api_key","type":"qoder_error"}';
h.quarantineTier('qoder/qfmodel', BILLING_WALL_112);
check('F 引导充值：该档被隔离', quarantined('qoder/qfmodel'));
check('F 引导充值：qoder 整厂不隔离（同厂其它号照常可用）', !h.modelProviderQuarantine.has('qoder'));
reset();
h.quarantineTier('qoder/qfmodel', '403 {"code":"105","message":"token expired"}');
check('F 真·凭据失效：qoder 整厂仍隔离（保护没被削弱）', h.modelProviderQuarantine.has('qoder'));

// ── 场景 E：真实链路锚点（2026-11-16 二次改：锁不变量，不锁某一档）─────────────
// 旧写法钉的是「私聊链头 === codearts/openpangu-2.0-pro」，11-15 建链时成立，
// 11-16 18:20 果办临期顶首、21:35 老大定「日常用 loomy」之后就不成立了。
// 链首本来就会被两股力量来回动：① 促销 scheduleAutoPromotion（临期积分顶首）
// ② 老大按当天的积分/配额人工调分工。钉死某一档 = 每次正常调分工都要先红一遍，
// 长期结果是「红的太多就没人看了」。所以这里只锁「不变量」：
//   - 链上不能出现已下线/已明令摘除的档（hfapi、qwen3.8-flash、bailian）
//   - 链首必须落在 11-16 定下的「可用集合」内（loomy 日常 / 果办临期 / 码道兜底）
//   - 链上每一档都得有窗口登记（0 会被 modelWindowOf 当「任何窗口都装得下」）
const gChain = (cfg.dsh?.modelChain || []).map((t) => `${t.provider}/${t.model}`);
const pChain = (cfg.dsh?.privateChain || []).map((t) => `${t.provider}/${t.model}`);
// 私聊可用集合：这三档是 2026-11-16 拍板允许顶首的（老大原话「日常用 loomy，池做备用，
// 临期积分交给群聊/私聊销」）。新增档要顶私聊链首，先把 key 加进这个集合——那是刻意的动作。
const PRIVATE_HEAD_ALLOWED = new Set([
  'router/loomy-glm',
  'officeace/openpangu-2.1-pro',
  'codearts/openpangu-2.0-pro',
  'our-free-model/particle-ai/particle-1:free',
  'wps-lingxi/deepseek-v4.1-flash',
  // 2026-11-28：私聊链首已两次落到 kilo-auto/free（our-free-model 插件 hideFreeModels
  // 关回 false 后实测 PASS、免费、250K 窗口），补进集合，别让口径滞后挡真事。
  'our-free-model/kilo-auto/free',
  // 2026-12-01：私聊链首换成果办池的 glm 档（officeace/glm-5.3）。池子档做链首本来就在
  // 「免费/池子/促销」这个集合的语义里（openpangu 两档一早就在），只是模型名换了，补进来。
  'officeace/glm-5.3',
  // 2026-12-15：私聊链首落到 teleai/xing4.1-preview（1M 窗口）。判定为人工配置、不是促销自动：
  // config.dsh.promotion.private.tiers 为空、state/model-pools.json 里没有 teleai 条目，
  // 链首只可能来自 config.json privateChain 的手写首项（紧接在 dumate 封禁备注之后那段）。
  // 按本测试自己定的规矩「新增档要顶私聊链首，先把 key 加进这个集合——那是刻意的动作」补进来。
  'teleai/xing4.1-preview',
  // 2026-12-28：现役 privateChain 手写首项 modelscope/Qwen/Qwen3.8-27B（魔搭免费池，12-03 裁定
  // 可做私聊兜底，12-15 上游换型 Qwen3.8-27B）；promotion.private.tiers 为空、非促销顶首，
  // 不在 privateExcludeProviders。按手写首项规矩补登。
  'modelscope/Qwen/Qwen3.8-27B',
]);
check('E 群聊链不含已下线的 qwen3.8-flash', !gChain.includes('hfapi/qwen3.8-flash'), gChain.join(' > '));
check('E 私聊链不含已下线的 qwen3.8-flash', !pChain.includes('hfapi/qwen3.8-flash'), pChain.join(' > '));
// 2026-11-20 22:45 改：loomy 组合上游 503，私聊链首改为免费聚合档 particle-ai（1M）；
// 灵犀 1M 档作为长上下文兜底排第 2。原「loomy 日常」语义作废。
check('E 私聊链非空且链首在允许集合内（免费聚合日常 / 果办临期 / 码道兜底）',
  pChain.length > 0 && PRIVATE_HEAD_ALLOWED.has(pChain[0]),
  `链首=${pChain[0] || '（空）'}｜允许=${[...PRIVATE_HEAD_ALLOWED].join(' / ')}`);
check('E 私聊链已按 11-15 要求摘除 hfapi', !pChain.some((t) => t.startsWith('hfapi/')), pChain.join(' > '));
check('E 私聊链不含百炼（11-14 明令：只由老大手动触发）',
  !pChain.some((t) => t.startsWith('bailian/')), pChain.join(' > '));
check('E 私聊链每档都有窗口登记（0 = 不看窗口，长会话直接撞 1261）',
  pChain.every((t) => Number(cfg.dsh?.modelWindows?.[t] || 0) > 0),
  pChain.map((t) => `${t}=${cfg.dsh?.modelWindows?.[t] || 0}`).join(' '));

await h.close?.();

console.log('');
console.log(`结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
