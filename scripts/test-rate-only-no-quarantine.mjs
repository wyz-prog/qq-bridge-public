#!/usr/bin/env node
// RATE_ONLY（2026-11-11 19:00）回归：纯限流/过载不得升级成账号级隔离
//
// 现场：群聊链按老大要求收敛成「纯智谱」4 档后，智谱 1305
//   {"code":"1305","message":"该模型当前访问量过大，请您稍后再试"}
// 被写进 providerQuarantine.zhipu（封到 23:47）——
// 整条群聊链 4 档全是智谱 → 一撞限流，群聊全员停摆，且 PROBE_GATE 还挡住 ping 探针
// 提前放行（要等 2 小时或日切），表现就是「群聊彻底不回话」。
//
// 规则：1305 / 访问量过大 / rate limit / too many requests / 429 这类**纯限流**文案，
//   · 只走 coolDownTier（分钟级指数退避）；
//   · 绝不写档位长隔离，也绝不写 provider 级隔离；
// 负向对照（防过度修复）：真·额度耗尽（insufficient_quota / 余额不足 / 欠费）照旧按账号级处理。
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
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);
const h = await bridgeHarness({ config: cfg });

const TIER = 'zhipu/glm-4.7-flash';
const MSG_1305 = '429: {"error":{"code":"1305","message":"该模型当前访问量过大，请您稍后再试"}}';
const DAY = 24 * 3600_000;

function reset() {
  h.modelTierQuarantine.clear();
  h.modelProviderQuarantine.clear();
  h.modelTierCooldown.clear();
  h.modelChainCapFails.clear();
  h.tierHealth.clear();
  h.modelTierFailAt.clear();
}
const cooled = (t) => h.modelTierCooldown.has(t);
const quarantined = (t) => h.modelTierQuarantine.has(t);

console.log('纯限流不升级成账号级隔离：');

// ── A：现场原样（1305 走 quarantineTier）──────────────────────────────────
reset();
h.quarantineTier(TIER, MSG_1305);
check('A 1305 只给短冷却', cooled(TIER));
check('A 1305 不写档位长隔离', !quarantined(TIER));
check('A 1305 不写 provider 级隔离（否则群聊全哑）', !h.modelProviderQuarantine.has('zhipu'),
  JSON.stringify([...h.modelProviderQuarantine.keys()]));

// ── B：1305 走「按日解禁」入口也不许封到明天 ──────────────────────────────
reset();
h.quarantineTierUntil(TIER, Date.now() + DAY / 4, MSG_1305);
check('B 按日入口收到 1305 → 降级为短冷却', cooled(TIER));
check('B 按日入口收到 1305 → 不写长隔离', !quarantined(TIER));

// ── C：其它纯限流文案（rate limit / too many requests）同样不隔离 ──────────
for (const msg of ['429 rate limit exceeded for this api key: 8 requests per minute (limit 8)',
  '429: {"error":{"message":"Too Many Requests","type":"rate_limit_error"}}']) {
  reset();
  h.quarantineTier(TIER, msg);
  check(`C 纯限流不隔离：${msg.slice(0, 28)}…`, cooled(TIER) && !quarantined(TIER) && !h.modelProviderQuarantine.has('zhipu'));
}

// ── D（负向对照）：真·额度耗尽仍然按账号级处理 ─────────────────────────────
reset();
h.quarantineTier('bailian/deepseek-v4.1-flash', '402: {"message":"账户余额不足，请充值后重试","code":"insufficient_quota"}');
check('D 真额度耗尽：该档长隔离', quarantined('bailian/deepseek-v4.1-flash'));
check('D 真额度耗尽：整家隔离 bailian（连坐仍在）', h.modelProviderQuarantine.has('bailian'));

// ── E：线上锚点——群聊链主体是智谱，跨厂兜底只允许链尾一个免费档，且智谱档不能被一次 1305 打成全链不可用 ─
// 2026-11-16：老大把群聊兜底改成 loomy-spark 后，旧断言「全是智谱」不再成立（11-13 起本来
// 就允许链尾一个跨厂兜底）。这里改钉「主体智谱 + 跨厂兜底只许链尾一档」。
// 2026-11-17：Loomy 两档全线下线（上游 503 no_healthy_supplier），兜底换成
// our-free-model/kilo-auto/free（免费聚合档）。「主体必须智谱三档」「付费档不许进群聊链」不变，
// 只把「跨厂 = loomy」放宽成「跨厂 = 链尾这一档」。
reset();
const GROUP_CROSS_VENDOR = 'our-free-model';
const gChain = h.resolveModelChain('group:<group-id>');
// 2026-11-24 23:20：口径由「恰好 3 档智谱」改为「链头是智谱 + 跨厂档只允许免费/积分档 + 链尾是免费兜底」。
// 为什么改：glm-4-flash / glm-4-flash-250414 实测只回 text 不产 tool_calls（11-24 21:40 群聊复发），
// 已进 noToolTiers 撤出聊天主档；glm-4.5-flash 是死档。「3 档」凑不出来，硬凑只能把不会调工具的
// 档塞回聊天链 —— 那比少一档更糟。原意「主体是智谱、跨厂只留免费兜底」由下面三条继续守。
// 2026-11-29 口径再校：群聊链现为 kilo > zhipu > router/loomy-glm。
// router 属「限免积分兜底」（limitedFreeTiers，2030-11-04 前按赠送积分，不扣现金），
// 与 our-free-model / wps-lingxi 同列允许的跨厂档；链尾允许免费聚合或 router 兜底。
// qoder 2026-12-01 补：老大令「qoder接」接回群聊第 2 位，它是免费日额度（code110 日计数），
// 不是付费档，符合「跨厂只放免费/积分档」的边界。
// 2026-12-02 补：modelscope（每日刷新免费档 + 魔粒）与 raccoon（运行期注册免费档）
// 已在 12-01/12-02 先后进群聊链，二者都是免费/积分档，符合「跨厂只放免费/积分档」边界。
// 11-29 写的白名单没跟上链组成变化，断言才会因为链上出现这两个免费厂而误红。
const GROUP_CROSS_ALLOWED = new Set(['our-free-model', 'router', 'wps-lingxi', 'qoder', 'modelscope', 'raccoon',
  // 2026-12-19 补：12-18 老大令「Loomy 进群聊」，loomy-direct 是讯飞 loomy 积分池直连
  // （零现金，账号 3 个 key 池内轮换），与 router/loomy-glm 同性质，只是绕开了 0.3 端口 405 那条死路。
  'loomy-direct']);
// 2026-12-03 口径说明：本文件守的是「链上每一档都是免费/积分档」这条**成本边界**——
// modelscope/raccoon 出现在群聊链上不违反这条（它们都是免费/赠送额度档）。
// 「这两档凭什么进群聊链」是**授权问题**：2026-12-03 16:2x 老大裁定「追认现状并补 note」，
// 授权出处已补进 config.json > dsh.modelChainNote，由 test-model-allocation.mjs 的
// 「跨厂档只允许有入链授权的档」那条守着。
// 2026-12-03 修断言口径：原断言把「链头」「链尾」都钉死成具体 provider，但群聊链头由轮换器
// （scripts/chain-rotation.mjs，按健康分每日换头，state/chain-rotation-audit.jsonl 留痕）改写——
// 12-03 现场链头已是 router/loomy-glm、链尾是 modelscope → 位置类断言必假红。
// 原意是「群聊只走免费/积分档，不烧老大现金」，改成与轮换无关的不变量：
//   ① 每一档的 provider 都在免费/积分白名单里（zhipu 或 GROUP_CROSS_ALLOWED）；
//   ② 链上不许出现付费厂商（付费档进群聊链由 kindCeiling.group=before-paid 挡，这里做配置侧兜底）。
const GROUP_PAID_PROVIDERS = new Set(['bailian', 'hfapi', 'officeace', 'codearts', 'wps-lingxi', 'dumate', 'deepseek-account']);
check(`E 群聊链每一档都是免费/积分档（跨厂只允许 ${[...GROUP_CROSS_ALLOWED].join('/')}），链上不许有付费厂商`,
  gChain.length > 0
  // 2026-12-16：gwchat 是桥自己（127.0.0.1:3100）的聚合网关别名 —— 转发层、不产生第三方费用，
  // 钱记在它换上的真档上（ADR-0032 已实测核对 privateChain 无按量付费档）。
  // 群聊链头当前就是 gwchat/group，此前白名单只认 zhipu 与跨厂名单，网关层被误判成付费厂商。
  && gChain.every((e) => e.provider === 'zhipu' || e.provider === 'gwchat' || GROUP_CROSS_ALLOWED.has(e.provider))
  && !gChain.some((e) => GROUP_PAID_PROVIDERS.has(e.provider)),
  gChain.map((e) => `${e.provider}/${e.model}`).join(' > '));
h.quarantineTier('zhipu/glm-4.7-flash', MSG_1305);
const stillUsable = gChain.some((e) => !h.modelTierQuarantine.has(`${e.provider}/${e.model}`)
  && !h.modelProviderQuarantine.has(e.provider));
check('E 头档撞 1305 后，群聊链仍有可用档', stillUsable);

await h.close?.();
console.log(`\n纯限流不隔离回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
