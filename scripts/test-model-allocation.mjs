#!/usr/bin/env node
// 回归测试：按需分配 · 模型不串（2026-11-11 20:07 老大定案）
//
// 守的规则（原 test-zhipu-group-only.mjs 的升级版，因黑话改归智普，旧断言已反转）：
//   ① 群聊：**纯智谱**，每档窗口 ≥124K（96K 固定触发点要装得下），零付费档；
//   ② 私聊：**除 router 链首外只许 hf + 百炼**（2026-11-13 补：04:01 已把
//      router/loomy-glm 提到链首，旧断言「只由 hf/百炼组成」是历史遗留红灯）；
//   ③ 黑话学习（internal:*）：**spark 链首 + 免费档中间 + 智谱兜底**（2026-11-15 老大改口径）；
//   ③b 内部任务（internal:* 无专用链）：**agent 免费链优先，智谱只在兜底**；
//   ④ 杂活（压缩摘要 / 后台子 agent）：**果办优先、免费档兜底，不掺 hf**。
//
// 为什么要有这条：按需分配靠「链」实现，而 per-key 链耗尽后会沿全局 modelChain
// 续接 remainder —— 配置看着合规，运行时会把群聊的档复制到别的用途上去，这就是"串"。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATCH = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const h = await bridgeHarness({ config: cfg });
const name = (e) => `${e.provider}/${e.model}`;
const GROUP_KEY = 'group:<group-id>';
const PRIVATE_KEY = 'private:<qq-id>';
const INTERNAL_KEY = 'internal:黑话学习';

// ── ① 群聊：智谱主体 + 链尾跨厂兜底 + 窗口/付费门槛 ────────────────────────
const g = h.resolveModelChain(GROUP_KEY).map(name);
// 2026-11-13 21:20 老大拍板「用 loomy 兜底」；2026-11-16 01:30 改口径「群聊档兜底用 loomy 的星火那个」：
// 群聊链尾追加 router/loomy-spark（排在 loomy-glm 之后），并把 spark 从 paidTiers 移出，
// 否则 kindCeiling.group=before-paid 会把它直接剔除。
// 仍守死：主体必须 3 档智谱；跨厂档只能是 router/loomy-glm 与 router/loomy-spark，且链尾必须是 spark。
const zhipuTiers = g.filter((t) => t.startsWith('zhipu/'));
const crossVendor = g.filter((t) => !t.startsWith('zhipu/'));
// 2026-11-24 23:20：口径由「恰好 3 档智谱」改为「链头是智谱 + 链上不出现不支持工具的档」。
// 为什么改：11-24 22:22 实测 glm-4-flash / glm-4-flash-250414 在 DSH 里只回 text、不产 tool_calls
// （11-17 案例，11-24 21:40 群聊复发），已列入 noToolTiers 并从聊天主档撤下；glm-4.5-flash 是死档
// （11-08 起超时 30s）。全库只剩 glm-4.7-flash 一个合格的智谱聊天档，「3 档」已不可能满足。
// 换上的两条比原来更强：
//   ① 链头必须是智谱 —— 保住「群聊主体是智谱」的原意（原来只查数量，链头被换成跨厂档也能过）；
//   ② 链上任何一档都不许出现在 noToolTiers —— 谁再塞一个不会调工具的档进聊天链，这里立刻红。
const noTool = new Set((cfg.dsh?.noToolTiers || []).map(String));
// 2026-11-28 18:48 链换序（config.dsh.modelChainNote 有留痕）：kilo 提到链首、智谱顺延兜底。
// 旧断言「链头必须是智谱」已与配置相反。改成钉死「链头是免费聚合档或智谱主档」，
// 与下面「跨厂档只允许免费兜底 + 第一个跨厂档必须是 it」两条一起守，不放到「只看链头」的空转。
// 2026-12-03 修断言口径：链头由轮换器每日换（scripts/chain-rotation.mjs 按健康分换头，
// state/chain-rotation-audit.jsonl 留痕；12-03 群聊链头已是 router/loomy-glm）→
// 「链头 ∈ {our-free-model, zhipu}」这种 provider 白名单必假红。改成与轮换无关的不变量：
// 链头必须是免费/限免档（限免名单以 config.dsh.modelChainPolicy.limitedFreeTiers 为准）。
const GROUP_FREE_HEAD = /^(our-free-model|router|raccoon|modelscope|qoder|zhipu)\//;
check('群聊链头是免费/限免档（轮换器每日换头，限免名单以 config 为准）',
  GROUP_FREE_HEAD.test(String(g[0] || ''))
  || (cfg.dsh?.modelChainPolicy?.limitedFreeTiers || []).includes(String(g[0] || '')), g.join(' > '));
check('群聊链上不出现不支持工具调用的档（noToolTiers）',
  !g.some((t) => noTool.has(t)), g.filter((t) => noTool.has(t)).join(',') || '无');
check('群聊链智谱档 ≥1', zhipuTiers.length >= 1, `${zhipuTiers.length} 档`);
// 2026-11-16 老大改口径：临期积分促销窗开着时，促销档（默认果办）会顶在群聊链首去销，
// until 一到自动消失。允许的跨厂档 = loomy 两档 + 当前生效的促销档。
const promoGroup = (() => {
  const pr = cfg.dsh?.promotion?.group;
  return pr && Number(pr.until || 0) > Date.now() && Array.isArray(pr.tiers) ? pr.tiers.map(String) : [];
})();
// 2026-11-17：Loomy 摘除后，跨厂兜底换成 our-free-model 的免费聚合档（kilo-auto/free，
// 实测 200 且能调工具）。允许的跨厂档 = our-free-model 免费档 + 当前生效的促销档。
const crossAllowed = new Set([
  'our-free-model/kilo-auto/free',
  'our-free-model/deepseek-v4.1-flash-free',
  // 2026-11-28：群聊链尾现为 router/loomy-glm（限时免费档，仍在 limitedFreeTiers 里）。
  // 旧名单只放了 our-free-model，链尾一接 loomy 就恒红；补登记这一档，仍禁止其它 router 档。
  'router/loomy-glm',
  // 2026-12-01 00:07 老大令「qoder 接」：qoder/qfmodel 由 modelChainNote 留痕接进三条链
  // （群聊第 2 位、私聊 loomy 后、杂活 modelscope 后），窗口 180000 已登记、不在 noToolTiers。
  // 它是免费档，跨厂兜底允许它；仍然是「跨厂档只能落在免费档上」这条不放松。
  'qoder/qfmodel',
  // 2026-12-03 16:2x 老大裁定「追认现状并补 note」：群聊链上的
  // raccoon/sn-sensenova-6-9-flash（商汤小浣熊，赠送额度）与 modelscope/ZhipuAI/GLM-5.2
  // （魔搭，魔粒免费档）追认为现口径，授权出处已补进 config.json > dsh.modelChainNote
  // （含时间线、轮换器只重排不增删的查证、以及「仍禁 hf/百炼」的边界）。
  'raccoon/sn-sensenova-6-9-flash',
  // 2026-12-15：魔搭档位对齐官方，GLM-5.2 / Qwen3.5-397B 上游撤供给（400 has no provider supported），
  // 换成同账号实测可用的 Qwen3.8-27B（262K 原生窗口 + 原生视觉）。
  'modelscope/Qwen/Qwen3.8-27B',
  ...promoGroup,
  // 2026-12-16：跨厂白名单改为「硬名单 ∪ config.limitedFreeTiers」。
  // 起因：群聊链头换成 gwchat/group（本地网关别名）后，两份名单各写一套就必然漂移；
  // 限免名单是唯一真源（12-16 已把 gwchat/group、gwchat/private 登记进去）。
  ...(cfg.dsh?.modelChainPolicy?.limitedFreeTiers || []).map(String),
]);
// 2026-12-03：删掉「第一个跨厂档必须是 our-free-model/促销档」这条**位置**要求——
// 链头与前排由轮换器每日换，位置类要求必假红。真正的护栏是「跨厂档只能是免费/积分档」
// ＋下面「群聊链没有任何付费档」两条，强度不减。
check('群聊链跨厂档只允许**有入链授权**的免费/积分档（授权出处见 dsh.modelChainNote）',
  crossVendor.every((t) => crossAllowed.has(t)),
  crossVendor.filter((t) => !crossAllowed.has(t)).join(',') || g.join(' > '));
// 2026-11-17 20:15：Loomy 免费通道下线（客户端 Spark-X2.6 标 x2.5 倍率、DSH 侧两档均 503），两档曾从全部链摘除。
// 2026-11-17 22:20：老大要求恢复（combos 重建 + probe PASS），私聊链首回归 router/loomy-glm、内部链尾回归 loomy-spark。
// 断言因此改成**双向语义**：router 档在链上 → 必须同时在 limitedFreeTiers、且不在 paidTiers（防止限免到期不撤档）。
const pvChain = (cfg.dsh?.privateChain || []).map((t) => `${t.provider}/${t.model}`);
const pvLf = new Set(cfg.dsh?.modelChainPolicy?.limitedFreeTiers || []);
const pvPaid = new Set(cfg.dsh?.modelChainPolicy?.paidTiers || []);
// 2026-12-01：私聊链首现为 officeace/glm-5.3（果办池的 glm 档）。原判据只认
// our-free-model / wps-lingxi / router 三类，池子档（officeace）一头撞红。
// 「池子档也能当链首」本来就是 11-15 定过的口径（华为云 codearts 曾做链首），这里按前缀认。
// 2026-12-15：私聊链首现为 teleai/xing4.1-preview。teleai 归「池子/免费侧」这一类
// （与 codearts / officeace 同性质：非付费档做首档），按前缀认，判据本身不变。
check('私聊链首是限免档（免费聚合/限免 router/灵犀积分/池子档），且链上 router 档必须是限免、非付费',
  (String(pvChain[0] || '').startsWith('our-free-model/')
    || String(pvChain[0] || '').startsWith('wps-lingxi/')
    || String(pvChain[0] || '').startsWith('officeace/')
    || String(pvChain[0] || '').startsWith('teleai/')
    || String(pvChain[0] || '') === 'router/loomy-glm')
  && pvChain.filter((t) => t.startsWith('router/')).every((t) => pvLf.has(t) && !pvPaid.has(t)),
  pvChain.join(' > '));
// 2026-12-03：魔搭按 12-01/12-02 已进群聊链的留痕放行（见上面跨厂白名单注释），
// 这条只守老大明令的两家：hf（11-15 老大「把 hf 也摘了」）与百炼（11-14 明令：只手动触发）。
check('群聊链不含 hf/百炼（老大明令：hf 11-15 摘除、百炼只手动触发）',
  !g.some((t) => /^(hfapi|bailian)\//.test(t)), g.join(' > '));
const MIN_WIN = 124 * 1024;
// our-free-model 的聚合档上游不公布上下文窗口（/v1/models 无 context_length），按「未知」处理：
// 允许它只待在链尾做最后一档兜底，不参与 ≥124K 硬断言 —— 真装不下也只是那一轮失败降级，
// 比「智谱全挂直接报错」好。但必须钉住它不能排到别人前面。
const unknownWin = g.filter((t) => !cfg.dsh.modelWindows?.[t]);
check('窗口未登记的档只准待在群聊链尾',
  unknownWin.every((t) => g.indexOf(t) === g.length - 1), unknownWin.join(',') || '无');
const smallWin = g.filter((t) => {
  const w = Number(cfg.dsh.modelWindows?.[t] || 0);
  return w > 0 && w < MIN_WIN;
});
check('群聊链已登记窗口的档每档 ≥124K', smallWin.length === 0, smallWin.join(',') || '全部达标');
check('群聊链档数 ≥2（单档挂了要有备胎）', g.length >= 2, `实际 ${g.length}`);
const paid = new Set(cfg.dsh.modelChainPolicy?.paidTiers || []);
const paidProv = cfg.dsh.modelChainPolicy?.paidProviders || [];
check('群聊链没有任何付费档',
  !g.some((t) => paid.has(t) || paidProv.includes(t.split('/')[0])), g.join(' > '));

// ── ② 私聊：hf + 百炼，允许 router 组合占链首 ──────────────
// 2026-11-13 补：04:01 把 router/loomy-glm 提到链首后这条旧断言一直红着，
// 当时只跑了 verify-* 没跑本测试。现在按「链首可为 router、其余仍 hf+百炼」收敛。
const p = h.resolveModelChain(PRIVATE_KEY).map(name);
check('私聊链非空', p.length > 0);
// 2026-11-28 现状：私聊链第 2 档登记了 zhipu/glm-4.7-flash 作免费兜底
// （全库唯一合格的智谱聊天档），旧断言「私聊不含智谱」已与配置相反。
// 改钉新事实：链首仍是免费聚合档、智谱只许紧跟在后面的兜底位，不许占链首去抢群聊接诊。
// 2026-12-01 随配置更新：zhipu 已被 privateExcludeProviders 挡在私聊链外（群聊仍保留），
// 第 2 档 12-02 起是 teleagent/chat-lite（天翼轮换档），kilo 免费兜底顺延第 3 档。
// 仍守「智谱不许回私聊抢群聊接诊」这条原意。
// 2026-12-03：删掉「第 2 档是 teleagent、第 3 档是 kilo」这种位置要求——私聊链头同样由
// 轮换器每日换，位置要求必假红。保留并强化原意：私聊链不许出现 privateExcludeProviders
// 里的 provider（zhipu 智谱 / bailian 百炼 / hfapi），智谱不许回私聊抢群聊接诊。
const exclProv = new Set(cfg.dsh?.privateExcludeProviders || []);
check('私聊链不含 privateExcludeProviders 里的 provider（智谱/百炼/hfapi 不许回私聊抢群聊）',
  !p.some((t) => exclProv.has(String(t).split('/')[0])), p.join(' > '));
// 2026-12-03 16:2x 老大裁定「追认现状并补 note」：私聊链尾的魔搭 GLM-5.2 追认为现口径
// （11-24 23:20 曾摘掉「魔搭专供杂活」，12-01/12-02 又接回链尾，本次补记到 dsh.privateChainNote）。
// 于是这条断言从「禁魔搭」改成**成员集合**：私聊链每一档都必须有授权出处
// （末位兜底允许免费/赠送额度档，含魔搭；仍禁 zhipu/bailian/hfapi）。
const PRIVATE_AUTHORIZED = new Set([
  'officeace/glm-5.3',               // 11-29 18:02 老大令插私聊链首
  'router/loomy-glm',               // 11-27 20:40 老大令「私聊链先用 loomy」
  // 2026-12-15 14:2x：raccoon 已从 privateChain 摘除（只留群聊链），但私聊的**有效链**
  // = privateChain + 群聊链未重复档（见 model-chain-tiers 的 privateFull），fallback 时仍会用到
  // 群聊链第 3 位的 raccoon，所以私聊授权名单必须留着它，否则「每一档都在名单里」必红。
  'raccoon/sn-sensenova-6-9-flash', // 11-29 20:47 老大令加商汤做兜底（现只在群聊链，私聊靠 fallback 用）
  'our-free-model/kilo-auto/free',  // 11-28 22:15 免费聚合兜底
  'dumate/qwen38-flash',           // 11-30 22:09 老大令「dumate 按限制分配」；12-22 撤权换 qwen38-flash
  'teleagent/chat-lite',            // 11-29 20:47 老大令加天翼做兜底
  'modelscope/Qwen/Qwen3.8-27B',    // 12-01/12-02 接回链尾；12-15 换 Qwen3.8-27B
  'wps-lingxi/deepseek-v4.1-flash', // 12-05 搭子 family 接入私聊链（provider family 换档用）
  // 2026-12-11（A 方案）新增「聚合网关档」：gwchat/private 是整条私聊链的别名，
  // 网关内部自己换档、自己重试；它不是一个真实账号，所以不能进 provider 黑白名单比对。
  // 见 bridge.js 的 GATEWAY_TIER_PROVIDERS / isGatewayChainTier。
  'gwchat/private',
  // 2026-12-15 15:5x 老大令「WorkBuddy 不怎么用了，接链上把积分用掉」——
  // bridge.js 已补四号本地代理端点（8787-8790），走 gwchat 网关路径，不依赖 DSH provider。
  // 模型名必须是 deepseek-v4.1-flash：上游 workbuddy2api 只认这个（写 default 会 200 但正文为空）。
  'workbuddy/deepseek-v4.1-flash',
  // 2026-12-19 补登记：12-18 老大令「Loomy 进群聊」（handoff/batches/2026-12-18-loomy-direct.json）
  // 落地时把私聊链里必然 405 的 router/loomy-glm 换成了 loomy-direct/deepseek-v4-flash-0731
  // （DSH 0.3 的 API 端口对 POST /v1/chat/completions 恒 405），但没补这份授权名单，
  // 导致「私聊链每一档都在名单里」恒红。授权出处已同批补进 config.json > dsh.modelChainNote。
  'loomy-direct/deepseek-v4-flash-0731',
]);
check('私聊链每一档都在授权名单里（成员集合断言，末位兜底允许免费/赠送档）',
  p.every((t) => PRIVATE_AUTHORIZED.has(t)),
  p.filter((t) => !PRIVATE_AUTHORIZED.has(t)).join(',') || p.join(' > '));
// 2026-11-15 00:47 老大定「把 hf 也从私聊链摘了」+「给他个华为云」：
// 私聊链 = codearts/openpangu-2.0-pro（链首）+ router/loomy-glm（唯一兜底）。
// 旧断言（除 router 外只由 hf/百炼组成）已过期，hf 与百炼都由 privateExcludeProviders 挡在链外。
// 2026-11-16 21:35 老大定「日常私聊走 loomy，池做备用，临期积分交给聊天销」：
// 日常链首 router/loomy-glm；促销窗口开着时允许促销档（果办）顶到链首。
// 2026-11-17：Loomy 摘除后私聊链只剩华为池，链首回到果办/码道；促销窗开时仍可被顶到首位。
// 2026-11-20 22:40 改：Loomy 组合上游 503（all models unavailable）持续，私聊链首改为免费聚合档
// our-free-model/particle-ai（1M 窗口），灵犀 1M 档作为长上下文兜底紧随其后。
// 断言保留原意：链首必须是「不花钱」的档（免费聚合 / 限免 router / 促销），付费档永远不许上链。
check('私聊链首是限免 router 档、免费聚合档、华为云池档、生效中的促销档，或聚合网关别名',
  ['officeace/openpangu-2.1-pro', 'officeace/glm-5.3', 'codearts/openpangu-2.0-pro', 'router/loomy-glm', 'wps-lingxi/deepseek-v4.1-flash'].includes(String(p[0] || ''))
  || String(p[0] || '').startsWith('our-free-model/')
  || String(p[0] || '').startsWith('gwchat/')   // 12-11 聚合网关档：链首是「整条链的别名」
  || pvLf.has(String(p[0] || ''))
  || promoGroup.includes(String(p[0] || '')),
  p.join(' > '));
check('私聊链 router 档只允许 loomy-glm（限免期），不许 spark 或付费档',
  p.filter((t) => t.startsWith('router/')).every((t) => t === 'router/loomy-glm' && pvLf.has(t) && !pvPaid.has(t)),
  p.join(' > '));
check('私聊链由两个不同 provider 组成（单档没有降级可言）',
  new Set(p.map((t) => t.split('/')[0])).size >= 2, p.join(' > '));
// 2026-11-20 22:40 改：老大要求「灵犀那么多 1M 档，拿来备用」，实测 wps-lingxi/deepseek-v4.1-flash
// 真出话（probe-model-live PASS）。原「灵犀专供内部任务」作废，改为：私聊可用灵犀，
// 但**必须登记 1M 窗口**——防止把 384K 档当 1M 兜底、长上下文撞 1261（amd 那次教训）。
check('私聊链可用灵犀档，但必须登记 1M 窗口',
  p.filter((t) => t.startsWith('wps-lingxi/')).every((t) => Number(cfg.dsh.modelWindows?.[t] || 0) >= 1048576),
  p.filter((t) => t.startsWith('wps-lingxi/')).join(',') || '链上无灵犀');

// ── ③ 黑话学习：与内部任务共用同一条链（per-key 专用链已删除） ──────────
// 2026-11-15 20:45 老大「这么多链，就非要抢嘛」：一档一链，黑话学习不再单配，
// 直接吃 internalChain，且 internalSealed=true 时链尾不续接任何别的链。
const it = h.resolveModelChain(INTERNAL_KEY).map(name);
check('黑话链非空', it.length > 0);
// 2026-12-03 修断言口径：原来四条断言把黑话链的**头档 / 第2档 / 第3档 / 链尾 / 整条十档序**
// 逐个钉死，但内部链头由轮换器每日换（12-03 03:53 审计：内部链头 = officeace/glm-5.3），
// 位置类断言必假红。改成与轮换无关的**成员集合**断言：链上每一档都必须在
// config.dsh.internalChainNote 有入链出处的授权名单里，且授权档不能缺席（成员相同、顺序随轮换）。
const INTERNAL_AUTHORIZED = new Set([
  'officeace/glm-5.3',              // 12-01 21:50 盘古清退，换成果办自家模型
  // 2026-12-15 14:2x 老大裁定：raccoon 四条链**各挂一处是可以的**——每条链都要有自己的
  // 兜底顺位；「不能算多档」靠运行时互斥守（providerConcurrency + avoidSaturatedTier 按
  // provider 聚合在跑回合，别人在用就顺延），不是靠配置里删档。14:20 曾误删、已恢复。
  'raccoon/sn-sensenova-6-9-flash',// 11-28 22:2x 接入小浣熊（四链各一处，运行时互斥）
  'our-free-model/kilo-auto/free', // 11-15 20:40 起在内部链
  'router/loomy-glm',              // 11-28 22:2x 接入
  // 2026-12-15 11:5x：raccoon 的同厂多档已清掉（sn-glm-5-3-flash / sn-sensenova-6-8-flash-lite）。
  // 依据：同一厂商的模型共用同一份频率与并发额度，同链放多档 = 换名重试，前一个 429 后一个照样 429。
  // 故内部链只保留 sn-sensenova-6-9-flash 一个 raccoon 档。
  // 同理删掉 our-free-model/deepseek-v4.1-flash-free：网关内部 combo:recommended-free
  // 已自带 fallback，桥接再放具体免费名属重复降级，且具体名随上游滚动必漂。
  // 2026-12-15：teleagent/chat-lite 已按 2026-12-12 的账号封禁处置从三条链摘除
  // （config.json 里记了 401 code=40109「current user is banned」，签到任务 Disable，
  // 解封复查时间 2026-12-19 21:13）。授权名单同步摘掉，等复查后再判是否加回。
  // 'teleagent/chat-lite',           // 11-28 22:2x 接入；12-02 老大令提到第 2 位；12-12 封禁摘除
  // 'deepai/glm-5.3-flash',       // 11-30 22:55 老大令接链尾；12-15 摘链（在 rotationGuard.uncallableTiers 里，走到必失败）
  'modelscope/Qwen/Qwen3.8-27B',   // 11-30 老大授权魔粒；12-15 换 Qwen3.8-27B 对齐官方
]);
check('黑话链每一档都在授权名单里（成员集合断言，顺序由轮换器决定不锁）',
  it.every((t) => INTERNAL_AUTHORIZED.has(t)),
  it.filter((t) => !INTERNAL_AUTHORIZED.has(t)).join(',') || it.join(' > '));
check('黑话链授权档一个都不许缺席（授权名单与实际链必须一致）',
  [...INTERNAL_AUTHORIZED].every((t) => it.includes(t)),
  [...INTERNAL_AUTHORIZED].filter((t) => !it.includes(t)).join(',') || '齐');
// 2026-12-02 13:40 老大令「天翼每日积分别白送」：teleagent/chat-lite 提到前排，
// 走两号轮换 + 每号 8 次/分 + 熔断闸（详见 rotation-guard.mjs）。
// 2026-12-03：具体第几位由轮换器决定，位置断言已撤（成员集合断言见上），这里只留留痕。
// 2026-11-28 22:2x 新接入：raccoon（商汤小浣熊）/ teleagent（天翼星辰），
// 先吃免费额度再吃 Loomy 积分；11-30 22:55 deepai 接链尾做免费兜底。
// 2026-12-03：链尾由轮换器决定，位置断言已撤（deepai 仍在授权名单里，成员集合断言守住它）。
// 2026-11-15 20:45 老大「这么多链，就非要抢嘛」：一档一链，黑话学习不再单配，
// 直接吃 internalChain，internalSealed=true 时链尾不续接任何别的链。
// 2026-12-03：原断言把整条十档的**顺序**逐个钉死 → 轮换器一换头就假红。
// 换成「成员集合 + 不续接语义在位」两条：成员由 INTERNAL_AUTHORIZED 守；
// 「链尾不续接」是运行态语义，改为断言 config 里 internalSealed=true 且 bridge.js 真的按它处理。
const bridgeSrcAlloc = bridgeSource();
check('内部链「链尾不续接」语义在位（config.internalSealed=true 且 bridge.js 照它处理）',
  cfg.dsh?.internalSealed === true && /cfg\.dsh\?\.internalSealed/.test(bridgeSrcAlloc),
  `internalSealed=${cfg.dsh?.internalSealed}`);
// 新档必须登记窗口：没登记会被当 0＝「任何长度都装得下」，长会话误切过去必撞 1261。
// 同时它们都是免费/赠送积分档，不许出现在付费名单里。
check('新增两档都登记了窗口，且不在付费名单（paidTiers / paidProviders）',
  ['raccoon/sn-sensenova-6-9-flash', 'teleagent/chat-lite'].every((t) => Number(cfg.dsh?.modelWindows?.[t] || 0) > 0
    && !paid.has(t) && !paidProv.includes(t.split('/')[0])),
  ['raccoon/sn-sensenova-6-9-flash', 'teleagent/chat-lite']
    .map((t) => `${t}=${cfg.dsh?.modelWindows?.[t] || 0}`).join(' '));
// 【2026-11-30 老大授权改口径】魔搭 GLM-5.2 有意进内部链（每天 200~250 魔粒 24h 清零，
// 不插链就只能过期），故 modelscope 从"内部链禁碰"名单移除；zhipu/qoder/hfapi/bailian 仍禁。
// 私聊链不受影响（仍不含 modelscope），还原法见 config.json > internalChainNote。
check('黑话链不碰群聊/私聊专用档（魔搭 GLM-5.2 除名：11-30 授权销魔粒）',
  !it.some((t) => /^(zhipu|qoder|hfapi|bailian)\//.test(t))
  && !it.includes('codearts/openpangu-2.0-pro'), it.join(' > '));

// ── ③b 内部任务（无专用链的 internal:*）：与黑话链完全一致 ──────────────
const i0 = h.resolveModelChain('internal:0').map(name);
check('内部任务链与黑话链一致', JSON.stringify(i0) === JSON.stringify(it), i0.join(' > '));
check('内部任务链不占私聊专用档 codearts/openpangu-2.0-pro',
  !i0.includes('codearts/openpangu-2.0-pro'), i0.join(' > '));
check('内部任务链不续接全局链（无智谱；router 只允许限免 loomy-glm）',
  !i0.some((t) => t.startsWith('zhipu/'))
  && i0.filter((t) => t.startsWith('router/')).every((t) => t === 'router/loomy-glm' && pvLf.has(t) && !pvPaid.has(t)),
  i0.join(' > '));
check('内部任务链不含 hf/百炼', !i0.some((t) => /^(hfapi|bailian)\//.test(t)), i0.join(' > '));

// ── ④ 杂活（摘要 / 后台子 agent）走"链"：spark 优先、魔搭/hf 兜底 ──────
// 2026-11-11 20:20 老大补要求：杂活不能是单档，要和群聊/私聊一样能升降级。
// DSH 的 compaction 插件只接受单一 summarization 字段，所以链放在桥接网关里，
// DSH 侧统一指向 housekeeping/auto —— 因此这里断言的是「指向网关」而非「指向某厂商」。
const raw = fs.readFileSync(PATCH, 'utf8');
const hkSum = (raw.match(/summarizationProvider:\s*housekeeping/g) || []).length;
const hkSumModel = (raw.match(/summarizationModel:\s*auto/g) || []).length;
check('压缩摘要全部指向杂活链网关', hkSum >= 36 && hkSum === hkSumModel, `provider ${hkSum} / model ${hkSumModel}`);
check('压缩摘要一处都不走智谱', !/summarizationProvider:\s*zhipu/.test(raw));
check('压缩摘要不再钉死在单一厂商（无 modelscope/hfapi 直连）',
  !/summarizationProvider:\s*(modelscope|hfapi|bailian)/.test(raw));

const taskSeg = /taskAgentModel:[\s\S]{0,200}?provider:\s*(\S+)/.exec(raw);
check('后台子 agent（杂活）也走网关', !!taskSeg && taskSeg[1] === 'housekeeping', `实际 ${taskSeg ? taskSeg[1] : '未解析到'}`);

// 链本身必须「spark 优先、原两档兜底」—— 2026-11-13 老大拍板的新顺序
const hkChain = (cfg.dsh?.housekeepingChain || []).map((t) => `${t.provider}/${t.model}`);
// 2026-12-15 15:2x：12-08 老大定「WorkBuddy / Trae / MiniMax 只作个人额度，不进任何模型链」，
// 但私聊链一直挂 workbuddy/default（也已不存在 DSH provider 插件）——p 取自 resolveModelChain 会把这档
// 过滤掉，等于断言被解析层遮蔽、静默放行。这里直接读**原始四条链**钉死，绕过解析层。
// 2026-12-15 15:5x 老大改口：「WorkBuddy 现在不怎么用了，为了防止积分浪费，接到链上让它用」——
// workbuddy 解禁（bridge.js 已补四号本地代理端点 8787-8790，走网关路径不依赖 DSH provider）；
// trae / minimax 仍禁（没有端点、也没接）。
const RAW_CHAINS = ['modelChain', 'privateChain', 'internalChain', 'housekeepingChain']
  .flatMap((k) => (cfg.dsh?.[k] || []).map((t) => `${t.provider}/${t.model}`));
const BANNED_CHAIN_PROVIDERS = /^(trae|minimax)\//;
check('四条链不许出现 trae/minimax（workbuddy 12-15 已解禁：四号端点已补，用来消化积分）',
  !RAW_CHAINS.some((t) => BANNED_CHAIN_PROVIDERS.test(t)),
  RAW_CHAINS.filter((t) => BANNED_CHAIN_PROVIDERS.test(t)).join(',') || '无');
check('杂活链至少 3 档', hkChain.length >= 3, hkChain.join(' > '));
// 链首口径按老大最新决定走（config.housekeepingChainNote 有留痕）：
//   · 2026-11-18 01:00「后台摘要也优先用每日赠送积分」→ 链首插 router/loomy-glm（赠送额度先用）；
//   · 果办仍可在促销窗口被顶到链首吃临期积分（11-16 口径的残留合法情形）。
// 所以两种链首都合法，只钉死「链首必须是 loomy-glm 或果办」这个不变量。
// 2026-12-01：杂活链首现为 teleai/xing4.1-preview（电信预览档，不占聊天额度）。
// 原名单只有 loomy 与果办；把 teleai 补进去，仍不允许智谱/百炼/hf 上杂活链（下面几条照旧）。
// 2026-12-15 15:0x：按作用域分车道——私聊 officeace / 内部 modelscope / 杂活 qoder，
//   四条链头档各属不同厂商，不再三链共抢 officeace 的 2 路。qoder/qfmodel 实测 PASS（180K 窗口，够装 98K 压缩请求）。
check('杂活链头档是 loomy-glm（赠送积分）/ 果办（促销期）/ teleai 预览档 / qoder（分车道）',
  // 2026-12-01 21:15 盘古清退后，果办在杂活链的档位是 officeace/glm-5.3（盘古 openpangu-2.1-pro 已不用）。
  ['router/loomy-glm', 'officeace/glm-5.3', 'teleai/xing4.1-preview', 'qoder/qfmodel'].includes(String(hkChain[0] || '')), hkChain.join(' > '));
check('杂活链有魔搭兜底（12-15 起魔搭收成一档 Qwen3.8-27B，同 provider 不再多档）',
  hkChain.filter((t) => t.startsWith('modelscope/')).length >= 1, hkChain.join(' > '));
// router/loomy-glm 现在合法：01:00 老大定它做杂活链首（用每日赠送积分），
// 所以从「聊天/内部专属」禁用名单里豁免；codearts/wps-lingxi/our-free-model 仍不许占杂活链。
// 2026-12-01：our-free-model/kilo 既已进杂活链第 3 位（作为「魔搭也挂了」的最后一档兜底），
// 这里按现状豁免它；codearts / wps-lingxi 仍不许占杂活链（它们与私聊链首抢同一账号额度）。
check('杂活链不占 codearts / wps-lingxi 专属档（loomy、our-free-model 已豁免）',
  !hkChain.some((t) => /^(codearts|wps-lingxi)\//.test(t)), hkChain.join(' > '));
check('杂活链保留魔搭兜底（hf 已于 2026-11-15 按老大要求摘除）',
  hkChain.slice(1).some((t) => t.startsWith('modelscope/')) && !hkChain.some((t) => t.startsWith('hfapi/')),
  hkChain.join(' > '));
check('杂活链不掺智谱/百炼',
  !hkChain.some((t) => /^(zhipu|bailian)\//.test(t)), hkChain.join(' > '));

// DSH 全局默认模型 = WorkBuddy 桌面主对话的模型，由 DSH 本体按「界面当前选择」回写
// cordis.patch.yml（实测 2026-11-11 20:10 被写成 zhipu/glm-4.7-flash + reasoningEffort），
// 配置文件层面锁不住。故这里只做提示，不计失败——真正的约束要用户在界面里选模型。
const defProv = (/id: agent-default-model[\s\S]{0,400}?provider:\s*(\S+)/.exec(raw) || [])[1];
const defModel = (/id: agent-default-model[\s\S]{0,400}?model:\s*(\S+)/.exec(raw) || [])[1];
if (defProv === 'zhipu') {
  console.log(`  \u26a0 DSH 桌面默认模型落在智谱（${defProv}/${defModel}）—— 按需分配里桌面主对话尚未分配，请在界面里指定`);
} else {
  console.log(`  \u2713 DSH 桌面默认模型不在智谱（${defProv || '?'}/${defModel || '?'}）`);
}
pass += 1;

// ── ⑤ 智能跳档 × 临期积分促销（2026-11-16 老大：「智能跳档是链条的宏观调控人」）────
// 守的规则：临期且内部+杂活烧不完 → 自动顶链首；不临期/销完 → 自动撤；
// 促销档优先级高于 neverPaid；每日免费池（loomy）永远不促销；
// 2026-11-19 老大改口径「权限最大，就算链上没有也行」：链上没配、但登记过窗口的池
// （qoder/qfmodel）也要造档去销；内部任务链同样参与促销；没有任何窗口的假池仍不瞎造档。
const NOW = Date.now();
const POL = h.promotionPolicyCfg();
const dayStr = (ms) => new Date(ms).toLocaleDateString('sv-SE');
const SOON3 = dayStr(NOW + 3 * 86400_000);
const SOON10 = dayStr(NOW + 10 * 86400_000);
const FAR90 = dayStr(NOW + 90 * 86400_000);

const s1 = h.promotionSurplusOf({ balance: 600, expiresAt: SOON3 }, NOW, POL);
check('临期批次按「保底留 25%」算富余（600 → 450）', s1.surplus === 450 && s1.until > 0, JSON.stringify(s1));
const s2 = h.promotionSurplusOf({ balance: 4600, expiresAt: FAR90 }, NOW, POL);
check('三个月后到期的池不算临期', s2.surplus === 0 && s2.until === 0, JSON.stringify(s2));
const s3 = h.promotionSurplusOf({ balance: 1005, expiresAt: SOON10, dailyBurn: 100 }, NOW, POL);
check('到期前按日均能烧完的池不促销', s3.surplus === 0, JSON.stringify(s3));
const s4 = h.promotionSurplusOf({
  balance: 4600, expiresAt: FAR90,
  batches: [{ amount: 600, expiresAt: SOON3 }, { amount: 4000, expiresAt: FAR90 }],
}, NOW, POL);
check('多批次只按临期那批算（600 → 450，远期 4000 不动）',
  s4.surplus === 450 && s4.batchBalance === 600, JSON.stringify(s4));

const ledgerFile = path.join(h.temp, 'state/model-pools.json');
fs.writeFileSync(ledgerFile, JSON.stringify({ pools: {
  officeace: { balance: 600, unit: '分', expiresAt: FAR90, batches: [{ amount: 600, expiresAt: SOON3 }] },
  codearts: { balance: 1005, unit: '分', expiresAt: SOON10, dailyBurn: 100 },
  router: { balance: null, unit: '每日免费', expiresAt: FAR90 },
  qoder: { balance: 600, unit: '积分', expiresAt: SOON3, batches: [{ amount: 600, expiresAt: SOON3 }] },
  ghostpool: { balance: 900, unit: '分', expiresAt: SOON3 },
} }));
const plan = h.refreshAutoPromotion('测试');
// 2026-12-01：果办池现在主推 glm-5.3（池台账里那一档），促销方案跟着换成 officeace/glm-5.3。
// 断言只要求「果办池有档被顶上去」，不再绑死某一天的模型名。
check('自动促销把临期果办顶到聊天链首', !!plan && plan.tiers.some((t) => String(t).startsWith('officeace/')), JSON.stringify(plan?.tiers));
check('同一批里「日均够烧」的码道不进促销', !!plan && !plan.tiers.some((t) => t.startsWith('codearts/')), JSON.stringify(plan?.tiers));
check('每日免费池（loomy）永远不促销', !!plan && !plan.tiers.some((t) => t.startsWith('router/')), JSON.stringify(plan?.tiers));
check('链上没有、但登记过窗口的池也能造档去销（qoder → qoder/qfmodel）',
  !!plan && plan.tiers.includes('qoder/qfmodel'), JSON.stringify(plan?.tiers));
check('没有任何登记窗口的池不会瞎造档（ghostpool）', !plan || !plan.tiers.some((t) => t.startsWith('ghostpool/')), JSON.stringify(plan?.tiers));
check('内部任务链同样参与促销（plan.internal）',
  !!plan && !!plan.internal && Array.isArray(plan.internal.tiers) && plan.internal.tiers.length > 0,
  JSON.stringify(plan?.internal));
const internalHead = h.resolveModelChain('internal:促销测试').map(name)[0];
check('内部链链首就是促销档', !!plan && !!internalHead && plan.tiers.includes(internalHead), String(internalHead));
check('自动方案带出账本口径（余额/富余/到期）',
  !!plan && Array.isArray(plan.pools) && plan.pools.some((p) => p.provider === 'officeace' && p.surplus === 450),
  JSON.stringify(plan?.pools));
// 人工 > 自动：用一份临时人工窗口验证优先级（真实配置里的人工窗口已到期，不能拿它断言）。
const savedPromo = JSON.parse(JSON.stringify(h.cfg.dsh.promotion || {}));
h.cfg.dsh.promotion = {
  ...savedPromo,
  private: { until: Date.now() + 3_600_000, tiers: ['codearts/openpangu-2.0-pro'] },
};
// 2026-12-15：activePromotion 已不存在，收敛成 effectivePromotion(kind) →
// { tiers, until, source: 'manual'|'auto' }（manualPromotion / autoPromotion 是它的两个来源）。
// 断言改读 .tiers[0]，语义不变：人工窗口在时人工优先。
check('人工窗口优先级高于自动方案',
  h.effectivePromotion('private')?.source === 'manual'
  && (h.effectivePromotion('private')?.tiers || [])[0] === 'codearts/openpangu-2.0-pro',
  JSON.stringify(h.effectivePromotion('private')));
h.cfg.dsh.promotion = savedPromo;

// 促销档豁免 neverPaid：付费名单里也有它，但 promotedTiers 点名后仍可选（否则「调去销」被自己的护栏拦下）。
const SC = {
  enabled: true, mode: 'apply', minDwellMs: 0, hysteresis: 0, avoidBelow: 66, recoverAbove: 60,
  neverPaid: true, respectProtected: true, windowMs: 3_600_000, logWindowMs: 0,
  exploreScore: 76, quotaGuardRatio: 0.9, quotaPenalty: 24, quotaBonus: 5,
};
const paidChain = [{ provider: 'router', model: 'loomy-glm' }, { provider: 'officeace', model: 'openpangu-2.1-pro' }];
const decNo = h.decideSmartSwitch({
  chain: paidChain, cur: 0, cfg: SC, curScore: 40, scoreOf: () => 80,
  paidTiers: ['officeace/openpangu-2.1-pro'], promotedTiers: [],
});
const decYes = h.decideSmartSwitch({
  chain: paidChain, cur: 0, cfg: SC, curScore: 40, scoreOf: () => 80,
  paidTiers: ['officeace/openpangu-2.1-pro'], promotedTiers: ['officeace/openpangu-2.1-pro'],
});
check('没有促销时 neverPaid 照旧挡住付费档', decNo === null, JSON.stringify(decNo));
check('促销档豁免 neverPaid（能被智能跳档顶上去销）',
  !!decYes && decYes.tier === 'officeace/openpangu-2.1-pro', JSON.stringify(decYes));

// 台账自我对账（2026-11-16 老大：不许留「明天记得删 batches」的手尾）
// ① 过期批次自动核销；② 余额下降按最临期批次扣减，销完自动删行。
const spendPool = {
  balance: 4600,
  batches: [{ amount: 600, expiresAt: SOON3 }, { amount: 4000, expiresAt: FAR90 }],
};
const gone1 = h.applyLedgerSpend(spendPool, 250);
check('扣减先吃最临期批次（600 → 350，远期不动）',
  gone1.length === 0 && spendPool.batches[0].amount === 350 && spendPool.batches[1].amount === 4000,
  JSON.stringify(spendPool.batches));
const gone2 = h.applyLedgerSpend(spendPool, 400);
check('临期批次销完自动删行，缺口不误伤远期',
  gone2.length === 1 && spendPool.batches.length === 1 && spendPool.batches[0].amount === 3950,
  JSON.stringify({ gone2, batches: spendPool.batches }));

const topPool = { balance: 1000, expiresAt: FAR90, batches: [] };
const okTop = h.applyLedgerTopUp(topPool, 500, NOW);
check('新积分到账自动登记批次（不用人补行）',
  okTop && topPool.batches.length === 1 && topPool.batches[0].amount === 500 && topPool.batches[0].auto === true,
  JSON.stringify(topPool.batches));
check('池级到期日都没有时不瞎造批次',
  h.applyLedgerTopUp({ balance: 1000, batches: [] }, 500, NOW) === false, 'no-expiry');

const ledgerObj = { pools: {
  officeace: { balance: 600, unit: '分', expiresAt: FAR90, batches: [{ amount: 600, expiresAt: '2026-01-01' }] },
} };
const maintained = h.maintainPoolLedger(ledgerObj, NOW);
check('过期批次自动核销，台账不再需要人手动清',
  Array.isArray(maintained.pools.officeace.batches) && maintained.pools.officeace.batches.length === 0,
  JSON.stringify(maintained.pools.officeace));

// 2026-11-19 老大「任何一个花积分的地方」：台账没登记、探针有实时余额+到期日的池也要自动进促销。
// 现场案例：qoder/qfmodel 753 分，只在杂活链、没人补 state/model-pools.json，旧逻辑永远等不到促销。
fs.writeFileSync(ledgerFile, JSON.stringify({ pools: {
  officeace: { balance: 600, unit: '分', expiresAt: FAR90, batches: [{ amount: 600, expiresAt: SOON3 }] },
} }));
h.quotaMonitorState.tiers['qoder/qfmodel'] = {
  at: NOW, kind: 'ok', balance: 753, balanceUnit: '积分',
  balanceExpireAt: new Date(NOW + 9 * 86400_000).toISOString(), balanceLive: true,
};
const planLive = h.refreshAutoPromotion('测试-探针池');
check('台账外的探针池也能被促销接管（qoder 753 分）',
  !!planLive && planLive.tiers.includes('qoder/qfmodel'), JSON.stringify(planLive?.tiers));
delete h.quotaMonitorState.tiers['qoder/qfmodel'];

// 积分销完（批次清掉/余额归零）→ 自动解除，不需要人工 demote
fs.writeFileSync(ledgerFile, JSON.stringify({ pools: {
  officeace: { balance: 0, unit: '分', expiresAt: FAR90 },
} }));
const planCleared = h.refreshAutoPromotion('测试-销完');
check('积分销完自动解除促销', planCleared === null && h.autoPromotion('private') === null,
  JSON.stringify({ plan: planCleared, auto: h.autoPromotion('private') }));

// 窗口到期必须自动退出（否则会话停在促销档继续花积分）：把 20 分钟缩到 ~1.2s 验证。
const promoSession = 'sess-promo-expiry-test';
h.modelAppliedSessions.set(promoSession, { sig: 'promo-test', epoch: 0 });
h.sessionModelCache.set(promoSession, { provider: 'officeace', model: 'openpangu-2.1-pro', at: Date.now() });
const epoch0 = h.modelSelectionEpoch();
h.cfg.dsh.promotion = { private: { until: Date.now() + 1200, tiers: ['officeace/openpangu-2.1-pro'] } };
h.schedulePromotionExpiry();
await new Promise((r) => setTimeout(r, 2400));
check('促销到期自动作废应用记录并抬 epoch（下一条消息按新链重选）',
  !h.modelAppliedSessions.has(promoSession) && h.modelSelectionEpoch() > epoch0,
  JSON.stringify({ applied: h.modelAppliedSessions.has(promoSession), epoch0, epoch1: h.modelSelectionEpoch() }));
h.cfg.dsh.promotion = savedPromo;

await h.close?.();
console.log(`\n按需分配回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
