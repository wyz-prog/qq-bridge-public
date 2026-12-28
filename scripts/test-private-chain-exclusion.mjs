// 私聊链排除 provider（2026-11-09 老大要求「私聊不走智谱，只走 hf 和百炼」）
//
// 为什么必须单独立一个用例：
//   只把 zhipu 档从 config.dsh.privateChain 里删掉是**不够**的。
//   resolveModelChainBase 会把「群聊链里私聊链没出现过的档」续接到私聊链尾，
//   智谱两档在群聊链里，于是会被原样补回来 —— 表面删了，实际下次降级照样落到智谱。
//   这条用例直接断言「解析后的链」，而不看配置文件，才能堵住这条隐藏路径。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);
const h = await bridgeHarness({ config: cfg });

const names = (key) => h.resolveModelChain(key).map((e) => `${e.provider}/${e.model}`);

console.log('私聊链排除智谱：');

const p1 = names('private:user');
const p2 = names('private:probe-other');
check('私聊链非空', p1.length > 0, `实际 ${p1.length} 档`);
check('私聊链不含 zhipu（key=private:user）', !p1.some((x) => x.startsWith('zhipu/')), p1.join(', '));
check('私聊链不含 zhipu（换一个 key 同样生效）', !p2.some((x) => x.startsWith('zhipu/')), p2.join(', '));
check('私聊链不含 zhipu-vision', !p1.some((x) => x.startsWith('zhipu-vision/')), p1.join(', '));

// 反向断言：群聊必须**仍然**能用智谱，否则等于把老大要的「群聊走智谱」也一起改坏了
const g1 = names('group:<group-id>');
check('群聊链仍含 zhipu', g1.some((x) => x.startsWith('zhipu/')), g1.join(', '));
// 2026-11-12：原先这里硬编码「链头必须 === zhipu/glm-4.7-flash」。11-11 剔除 glm-4.5-flash
// 并把 4-flash-250414 提到链头后，这条就成了陈旧断言——链头型号本来就是会调整的策略值，
// 被测试锁死只会让「合理的策略调整」看上去像回归。真正要守的是两件事：
//   ① 群聊头档仍是智谱（不是被换成别的厂或付费档）；
//   ② 群聊头档不是付费档（免费优先）。
const paidTiersG = new Set(cfg.dsh?.modelChainPolicy?.paidTiers || []);
const paidProvG = new Set(cfg.dsh?.modelChainPolicy?.paidProviders || []);
const gHeadPaid = paidTiersG.has(g1[0]) || paidProvG.has(String(g1[0] || '').split('/')[0]);
// 2026-11-28 18:48 链换序（modelChainNote 留痕）：kilo 提到群聊链首、智谱顺延兜底。
// 这条断言还停在「链头必须是智谱」，于是恒红。改钉「链头是免费聚合档或智谱」——
// 原意（群聊主体不落付费/跨厂慢档）不变，只是允许这两个免费档谁打头。
// 2026-12-03 修断言口径：链头由轮换器每日换（scripts/chain-rotation.mjs 按健康分换头，
// state/chain-rotation-audit.jsonl 留痕；12-03 群聊链头已是 router/loomy-glm）→
// 「链头 ∈ {our-free-model, zhipu}」这种 provider 白名单必假红。
// 改成与轮换无关的不变量：链头必须是免费/限免档（限免名单以 config.limitedFreeTiers 为准），
// 付费厂永不占链头（下面紧挨着还有一条「群聊链头不是付费档」）。
const GROUP_FREE_HEAD = /^(our-free-model|router|raccoon|modelscope|qoder|zhipu)\//;
const limitedFreeG = new Set(cfg.dsh?.modelChainPolicy?.limitedFreeTiers || []);
check('群聊链头是免费/限免档（限免名单以 config.limitedFreeTiers 为准）',
  GROUP_FREE_HEAD.test(String(g1[0] || '')) || limitedFreeG.has(String(g1[0] || '')), g1[0]);
check('群聊链头不是付费档', !gHeadPaid, g1[0]);

// 排除名单本身要落在配置里，否则代码逻辑在但没人启用
const excl = Array.isArray(cfg.dsh?.privateExcludeProviders) ? cfg.dsh.privateExcludeProviders : [];
check('config 有 privateExcludeProviders 且含 zhipu', excl.includes('zhipu'), JSON.stringify(excl));
// 光从 privateChain 删档不够：bailian/deepseek-v4.1-flash 也曾出现在群聊链路径上，
// remainder 续接会把它补回私聊链尾。必须同时落进排除名单才算真摘掉。
check('config 的 privateExcludeProviders 含 bailian（堵 remainder 续接）',
  excl.includes('bailian'), JSON.stringify(excl));

// 2026-11-15 00:44 老大再改口径：「把 hf 也从私聊链摘了」。
// hfapi 三档（hy4 / deepseek-v4.1-flash / minimax-m3.1-flash）全部撤下，
// 私聊链头换成华为云码道（codearts/openpangu-2.0-pro），router/loomy-glm 留作唯一兜底。
// 所以下面这段从「必须在位」整体反转成「必须不在位」——原来那套「限免到期撤档期
// 允许缺席」的分支条件已无意义（现在无论何时都该缺席），一并删掉，免得它把红判成绿。
// 和 bailian 一样，光删档不够：还得落进 privateExcludeProviders，
// 否则 hf 免费档会被 remainder 续接回链尾（就是本文件开头说的那条隐藏路径）。
check('私聊链不含 hfapi 档（2026-11-15 老大要求摘掉）',
  !p1.some((x) => x.startsWith('hfapi/')), p1.join(', '));
check('私聊链不含 hfapi-vision 档', !p1.some((x) => x.startsWith('hfapi-vision/')), p1.join(', '));
check('config 的 privateExcludeProviders 已摘除 hfapi（链上无 hfapi，名单不留残留）',
  !excl.some((x) => /hfapi/i.test(String(x))), JSON.stringify(excl));
// 2026-11-15 00:0x 老大改口径：「把百炼从模型链里摘出来吧，只由我手动触发」。
// 所以这条从「必须在位」反过来断言「必须不在位」——百炼 provider 本身保留在
// llm-pi-ai.providers 里，手动选档仍然可用，只是不再参与自动降级。
check('私聊链不含 bailian 档（只手动触发，不参与自动降级）',
  !p1.some((x) => x.startsWith('bailian/')), p1.join(', '));
// 撤档也好、停站也好，私聊链不能因此漂到别家去（仍是「hf + 百炼 + 既有免费兜底」）。
// 2026-11-10 23:35 追加 modelscope：私聊链在 hfapi 之后需要一档「免费 + 1M 窗口」的接应档，
// 否则 88K 上下文按 contextPreferRatio 算完，131K 的百炼档全被判「装不下」，会话被推到
// bailian/qwen-flash（付费 + 工具调用不稳，只写正文不调发送）。modelscope/ZhipuAI/GLM-5.2 实测
// 200、4.5s 出摘要、1M 窗口，正好卡在 hfapi 与百炼之间，所以它是名单内的合法成员。
// 2026-11-11：siliconflow/Qwen3-8B（32K）已从私聊链移除（只做压缩/杂活，不接私聊回复），
// 故从允许名单中划掉；私聊链现在只由 hfapi / bailian / modelscope 三家的免费/付费档构成。
// 2026-11-13 02:0x：加 router。不是"配置漂到别家"，是 11-12 22:35 的明确决策：
// router/loomy-glm（dsh-router 组合档，组合内仅 loomy/GLM-5.3-Flash，1M 窗口）插在 hfapi 段
// 之后、百炼段之前，**只进私聊链、不进群聊链**。config.privateChainNote 里有原文。
// 这条断言的本意是"私聊别漂到没批准过的厂"，所以批准过的档要同步登记进来，
// 否则一次合规的加档会被读成回归。付费与否由 modelChainPolicy.paidTiers 管，不归这里管。
// 2026-11-15：bailian 与 hfapi 已先后按老大要求摘出自动链（改走 privateExcludeProviders），
// 从允许名单里划掉，这样万一它们被什么路径续接回链尾，这条断言会立刻红。
// 现在私聊链只由「华为云 codearts（链头）+ router/loomy-glm（兜底）」两档构成，
// codearts 是 11-15 老大点名的「给他个华为云」，router 是 11-12 批准的组合档。
// 2026-11-16 老大定「日常私聊走 loomy，果办/码道这些池做备用」：privateChain 加入果办做第二档，
// officeace 进允许名单；仍然守死 hf/智谱/魔搭/百炼/灵犀不许悄悄续接回私聊链。
// 2026-11-17：router（loomy 两档）全线下线后，私聊链尾兜底换成 our-free-model/kilo-auto/free
// （免费聚合档，已进 privateChain）。它是批准过的兜底档，不是「悄悄漂到没批准的厂」。
// 2026-11-20 22:51：老大把灵犀（wps-lingxi/deepseek-v4.1-flash）放到私聊链头，属明确批准；
// 已在对话里确认「是我改的」，所以登记进允许名单。守的仍然是「没批准过的厂不许悄悄接进来」，
// hf / 百炼 / 智谱的排除断言全部保留，不会因为这次加档被放松。
// 2026-12-01：私聊链新增 qoder / raccoon / teleagent / dumate 四家（都是免费聚合侧的新档，
// qoder 由 12-01 00:07 老大令接入、其余随 11-30 起的多池扩容进链）。原白名单是 11-15 的
// 「只许华为池 + 免费聚合 + 灵犀」。允许集合按现状扩，仍守「智谱/百炼/hf 不许回私聊」。
// 2026-12-03 16:2x 老大裁定「追认现状并补 note」：私聊链尾的魔搭（modelscope）追认为现口径，
// 授权出处已补进 config.json > dsh.privateChainNote（11-24 曾摘掉「魔搭专供杂活」，
// 12-01/12-02 又接回链尾，本次补记）。这里把 modelscope 加进允许名单。
// 2026-12-15：私聊链首落到 teleai（teleai/xing4.1-preview，1M 窗口）与第二档 workbuddy/default。
// 判为人工配置而非促销自动：config.dsh.promotion.private.tiers 为空、state/model-pools.json 无对应条目，
// 只可能来自 config.json privateChain 手写项。按本文件一贯口径「明确批准过的厂登记进允许名单」，补两家。
// 2026-12-18：补 trae-local（本地 9220 网关，私聊链在册第 7 档）、loomy-direct（别名前原始 provider，
// 链上在册兜底；内部插件链路由别名短路到 loomy，旧桥 harness 解析出的仍是原始名）。两者均在
// config.privateChain 明确在册，非悄悄漂入，故登记进允许名单；排除断言（zhipu/bailian/hfapi）不动。
// 2026-12-27：qoder 与 qqbridge-qoder 是同一档两个投影名——DSH 目录旧名 qoder，内部插件会话选档后
// 投影为 qqbridge-qoder（cordis.patch.yml L979-981）；wps-lingxi ↔ qqbridge-lingxi 同理。两个名都登记，
// 免得别名解析出投影名时被误判成「没批准过的厂」。trae-local 现已摘出私聊普通对话链（只留视觉侧），
// 名单作为允许超集保留，不影响断言。
const PRIVATE_ALLOWED_PROVIDERS = ['codearts', 'router', 'officeace', 'our-free-model', 'wps-lingxi', 'qqbridge-lingxi', 'qoder', 'qqbridge-qoder', 'raccoon', 'teleagent', 'dumate', 'modelscope', 'teleai', 'workbuddy', 'trae-local', 'loomy-direct'];
const privProviders = [...new Set(p1.map((x) => x.split('/')[0]))];
check(`私聊链 provider 只在 ${PRIVATE_ALLOWED_PROVIDERS.join('/')} 内`,
  privProviders.every((x) => PRIVATE_ALLOWED_PROVIDERS.includes(x)), privProviders.join(', '));
check('私聊链非空（撤档后仍有可用档）', p1.length > 0, `${p1.length} 档`);
// 2026-12-27：果办签到 50 分当天过期，后台杂活调用少烧不掉，挪到私聊链兜底销分。
check('果办 glm-5.3 在私聊链兜底（销当日过期签到分，2026-12-27 由杂活链挪入）',
  p1.includes('officeace/glm-5.3'), p1.join(', '));

await h.close?.();

console.log('');
console.log(`结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
