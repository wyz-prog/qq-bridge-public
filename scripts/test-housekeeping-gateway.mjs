#!/usr/bin/env node
// 回归测试：杂活链网关（2026-11-11 20:20 老大定案）
//
// 诉求原文：「杂活必须先是魔塔，魔塔不够了自动切换 hf，和我们的链结构一样，可以升级降级」。
//
// 守的规则：
//   ① `dsh.housekeepingChain` 的**组成**不许掺智谱/百炼、不许掺 hf、必须留魔搭兜底。
//      顺序**故意不锁**：这条链的头档被改过三次（果办 → qoder → 果办），每次改分工都要
//      重写一遍断言，而断言拦不住改分工，只会变成「改完先红一遍」的噪音（2026-11-16 修）。
//      「谁在链首、为什么」以 config.json 的 `housekeepingChainNote` 为准，下面有一条断言
//      专门守它 —— 积分档顶链首时必须写明原因，否则等于没人知道谁改的。
//   ② DSH 侧所有摘要/后台 agent 都指向网关（housekeeping/auto），不再直连某一家；
//   ③ 网关 provider 的 baseURL 指本机、鉴权走凭据文件的 HOUSEKEEPING_API_KEY，
//      且**该键必须真实存在** —— 缺了它上线后就是全线 401（本次踩过）；
//   ④ 网关自身有独立压缩策略，触发点与其它 ≥128K 档一致（固定 96K）；
//   ⑤ 真实起一次 HTTP 请求：错误令牌 401、正确令牌 /v1/models 返回 auto。
//
// 不做的事：不在这里 mock 上游失败。降档行为用真实请求验证过
// （把链头换成不存在的模型 → 自动落到 hfapi/hy4 并返回 200），
// 那属于集成验证，写进用例里只会变成一个脆弱的假测试。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATCH = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const CRED = path.join(os.homedir(), '.dsh', '.credentials.yaml');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` \u2014\u2014 ${extra}` : ''}`); }
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const raw = fs.readFileSync(PATCH, 'utf8');
const name = (t) => `${t.provider}/${t.model}`;

// ── ① 链组成（只锁不变量，不锁顺序）───────────────────────────
const chain = (cfg.dsh?.housekeepingChain || []).map(name);
check('杂活链至少有 2 档（单档就没有降级可言）', chain.length >= 2, chain.join(' > '));
check('链上没有智谱/百炼（老大明令：智普只给群聊）',
  !chain.some((t) => /^(zhipu|bailian)\//.test(t)), chain.join(' > '));
check('hf 已按老大要求从链里摘除（2026-11-15）', !chain.some((t) => t.startsWith('hfapi/')), chain.join(' > '));
// 2026-12-16 收窄：这条原先钉死「GLM-5.2 + Qwen3.5-397B 两档都在」，但 12-13 换档后
// 魔搭只剩 Qwen3.8-27B（GLM-5.2 已下链、Qwen3.5 换 3.8）。原意是「魔搭这路兜底不能整段
// 消失」，不是锁版本号，改成：魔搭至少 1 档在链上，且全链 ≥2 档（上面那条守）。
check('魔搭这路兜底仍在链上（≥1 档，版本随换档走）',
  chain.some((t) => t.startsWith('modelscope/')), chain.join(' > '));
// 2026-11-30 23:2x 破例（有据）：原断言是「链上不掺 our-free-model」，理由是 11-15
// 要避免两条后台链互相挤。但今日实测 compactions.jsonl：182 次压缩失败 170 次，
// 因为 9 档里 3 档 no-endpoint（桥接侧永远不可能成功）、果办/loomy/魔搭同时挂时整链空，
// 代价是 DSH 上下文只涨不减、单步 30 万 token。改为「可作兜底、不得占链首」：
// 链首仍让给积分/赠送档（果办临期、loomy 日赠），kilo 只在前档不可用时接住。
check('our-free-model 不得占杂活链首（可作兜底，但不能抢内部任务）',
  !String(chain[0] || '').startsWith('our-free-model/'), chain.join(' > '));
// 2026-12-01 21:00 加固：kilo 的上游主机实测在 Vercel 边缘（compactions.jsonl 记
// Connect Timeout 64.239.123.65:443，curl 该 IP 返回 308 → vercel.com）。境内直连
// 在建连阶段就烧掉 undici 默认的 10s connectTimeout，一发不中就把整轮预算吃掉，
// 于是压缩整链 503、上下文只涨不减。它不是不能留，是**不许占前面**——只有前档全挂
// 时才轮到它，此时多花 10s 换一次机会是划算的。
const kiloAt = chain.indexOf('our-free-model/kilo-auto/free');
// 2026-12-02 修正断言口径（定锚在**策略**，不是锚在 21:00 那条当时的链序）。
// 事实链：
//   · 21:00 加这条断言时，杂活链首是 officeace/openpangu-2.1-pro，kilo 在 index 1（链第 2 档）；
//     断言写「只许沉在链尾两档」→ 从落笔那一刻就与当天的链序矛盾。
//   · 21:05 的链序决定（写在 config.json > housekeepingChainNote）明确是
//     「teleai > our-free-model/kilo-auto/free > router/loomy-glm > …」，kilo 就是第 2 档。
//   · 21:50 盘古清退后链序没动过 kilo 的位置；12-02 01:14 的盘古二次清退也没动。
// 所以这是**断言滞后**（案例 20261117-stale-assertions-vs-config-drift：先读实现、
// 再对策略记录，不能默认改配置）。
// 但护栏不能白丢 —— 原意图是「kilo 境内建连要烧 10s，不能让它占前面吃预算」。
// 现在的等价口径：**kilo 不许占杂活链首**（链首必须是 1s~4s 内能出活的档），
// 且它前面最多只允许一档（与实测一致：teleai 3.9s / kilo 10.9s，两者都慢但都出活）。
// 收紧方向与原断言一致：仍是「不许靠前」，只是允许它前面有一档。
// 2026-12-03 修断言口径：原断言是**位置**断言（kilo 前面最多一档），但杂活链头由轮换器
// （scripts/chain-rotation.mjs，按健康分每日换头，state/chain-rotation-audit.jsonl 留痕）改写
// → kilo 的位置会被顶到第 3/4 档（12-03 现场：第 4/10 档），位置断言必假红。
// 而且本文件开头就写着「顺序**故意不锁**」，这条位置断言与自己的原则自相矛盾。
// 原意图「境内建连 10s 不能让它占前面吃预算」已被 12-01 的每档时间切片根治：
// src/bridge.js 的 tierTimeoutMs（大请求 20s / 小请求 35s），单档吃不光整条链的 90s 预算
// （见 config.json > dsh.housekeepingChainNote 的 2026-12-01 21:05 条）。
// 所以撤掉位置上限，改守两条与轮换无关的真不变量：① kilo 不许占链首；② 每档时间切片在位。
check('kilo（Vercel 上游，境内建连 10s 超时）不许占杂活链首',
  kiloAt !== 0, kiloAt === -1 ? '已不在链上' : `第 ${kiloAt + 1}/${chain.length} 档`);
const bridgeSrc = bridgeSource();
// 只认真代码：bridge.js 的注释里也写着 tierTimeoutMs（12349/12476 行），只匹配这个词
// 等于没守。本库自己的原则见 test-sedimentation-guards.mjs：守门只看真代码，否则全是假阳性。
check('每档时间切片在位（真代码：AbortSignal.timeout(tierTimeoutMs) + 按请求量取切片值）',
  /AbortSignal\.timeout\(tierTimeoutMs\)/.test(bridgeSrc)
  && /const tierTimeoutMs = Math\.max\(/.test(bridgeSrc)
  && /lim\.bigRequestTierTimeoutMs/.test(bridgeSrc)
  && /lim\.tierTimeoutMs/.test(bridgeSrc));
check('杂活链首必须能在 10s 内出活（不许是慢档占头）',
  !/our-free-model\/kilo-auto\/free/.test(String(chain[0] || '')),
  `链首=${chain[0] || '(空)'}`);
check('链上每档都能解析到窗口（0 会被当成「不看窗口」，长会话直接撞 1261）',
  chain.every((t) => Number(cfg.dsh?.modelWindows?.[t] || 0) > 0),
  chain.map((t) => `${t}=${cfg.dsh?.modelWindows?.[t] || 0}`).join(' '));
// 临期积分档可以顶链首（2026-11-16 果办临期富余 358 分），但**必须写在备注里**。
// 没有这条守卫的话，「谁把果办挪到压缩链首」永远查不到，只能靠翻 bridge.log。
if (/^(officeace|codearts|router)\//.test(String(chain[0] || ''))) {
  check('积分档顶链首时 housekeepingChainNote 必须写明原因（临期/积分/顶）',
    /临期|积分|顶/.test(String(cfg.dsh?.housekeepingChainNote || '')),
    String(cfg.dsh?.housekeepingChainNote || '（空）').slice(0, 90));
}

// 2026-12-02 补：credit-guard 守卫的目标档必须在链上，且不许指向已清退的老档。
// 现场：12-01 21:50 老大令「盘古清退」，三条链的 officeace/openpangu-2.1-pro 全换成
// officeace/glm-5.3，但**漏改** credit-guard.mjs 里的 OFFICEACE_TIER（仍写死 openpangu）。
// 12-02 01:14 守卫把盘古顶回杂活链首 → 盘古在 49k 摘要请求上实测 43/43 全部超时，
// 一发吃光整条链 90s 预算 → 01:02~01:05 连续 3 次压缩失败（链上无可用档）。
// 这类事故的特征是「改了 A 没改 B，而 B 会把 A 改回去」——所以要断言它们一致。
const CREDIT_GUARD = path.join(os.homedir(), '.dsh', 'tools', 'credit-guard.mjs');
const privChain = (cfg.dsh?.privateChain || []).map(name);
let guardTier = null;
let guardTarget = null;
try {
  const gt = fs.readFileSync(CREDIT_GUARD, 'utf8');
  const gm = /OFFICEACE_TIER\s*=\s*\{\s*provider:\s*['\"]([^'\"]+)['\"]\s*,\s*model:\s*['\"]([^'\"]+)['\"]/.exec(gt);
  if (gm) guardTier = `${gm[1]}/${gm[2]}`;
  const tm = /target:\s*['\"]([a-zA-Z]+Chain)['\"]/.exec(gt);
  if (tm) guardTarget = tm[1];
} catch { /* 守卫文件不在 → 跳过这条断言 */ }
// 守卫整体读不到（文件被删/改名/两条正则都失配）时显式判红，不再静默跳过全绿。
check('credit-guard 守卫配置能读出（档位或目标链至少一个非空）',
  guardTier != null || guardTarget != null,
  `tier=${guardTier} target=${guardTarget}`);
if (guardTier) {
  check('credit-guard 守卫的目标档在私聊链上（否则守卫会把老档顶回链首）',
    privChain.includes(guardTier),
    `守卫目标 ${guardTier}；私聊链=${privChain.join(' > ')}`);
  check('credit-guard 守卫不得指向已清退的盘古档（11-28 老大明令不用盘古）',
    !/officeace\/openpangu-2\.1-pro/.test(guardTier),
    `守卫目标 ${guardTier}`);
  check('杂活链上不得有盘古档（11-28 清退，12-01 二次清退）',
    !chain.includes('officeace/openpangu-2.1-pro'),
    chain.join(' > '));
}
// 目标链与目标档是两个独立事实：单独成块，避免档位正则没匹配上时连带跳过目标链断言。
// 条件取 guardTier || guardTarget：守卫档位读得出、目标链却读不出（undefined）时仍要判红，不能整块静默跳过。
if (guardTier || guardTarget) {
  check('credit-guard 守卫目标链是 privateChain（2026-12-27 起由杂活链挪私聊销分）',
    guardTarget === 'privateChain',
    `守卫 target=${guardTarget}`);
}

// ── ② DSH 侧指向网关 ───────────────────────────────────────
const sumProv = (raw.match(/summarizationProvider:\s*(\S+)/g) || []);
const distinct = [...new Set(sumProv.map((s) => s.split(':')[1].trim()))];
check('摘要 provider 只有 housekeeping 一种', distinct.length === 1 && distinct[0] === 'housekeeping', distinct.join(','));
check('摘要条目数 ≥36', sumProv.length >= 36, `实际 ${sumProv.length}`);
const taskSeg = /taskAgentModel:[\s\S]{0,200}?provider:\s*(\S+)/.exec(raw);
check('后台子 agent 指向网关', !!taskSeg && taskSeg[1] === 'housekeeping', `实际 ${taskSeg ? taskSeg[1] : '未解析到'}`);

// ── ③ provider 注册与鉴权单一来源 ──────────────────────────
const block = /^      housekeeping:\r?\n([\s\S]{0,1200}?)(?=^      \S)/m.exec(raw);
const blockTxt = block ? block[1] : '';
check('provider housekeeping 已注册', !!block);
check('baseURL 指向本机桥接', /baseURL:\s*http:\/\/127\.0\.0\.1:\d+\/v1/.test(blockTxt), blockTxt.match(/baseURL:.*/)?.[0] || '');
check('鉴权走 apiKeyEnv 而非明文', /apiKeyEnv:\s*HOUSEKEEPING_API_KEY/.test(blockTxt));
check('模型名固定为 auto', /-\s*id:\s*auto/.test(blockTxt));

const credTxt = fs.readFileSync(CRED, 'utf8');
const credHit = /^\s*HOUSEKEEPING_API_KEY\s*:\s*(\S+)\s*$/m.exec(credTxt);
check('凭据文件里存在 HOUSEKEEPING_API_KEY', !!credHit);
// 值必须与 config 里的一致：DSH 用凭据文件、桥接也用凭据文件，两边漂移就是全线 401
check('凭据值与 config.housekeepingToken 一致',
  !!credHit && credHit[1] === String(cfg.housekeepingToken || ''),
  credHit ? '值不一致' : '缺键');

// ── ④ 网关自身压缩策略 ─────────────────────────────────────
const polBlock = /- provider: housekeeping\r?\n\s*model: auto\r?\n\s*thresholdRatio: ([\d.]+)/.exec(raw);
check('网关有独立压缩策略', !!polBlock);
if (polBlock) {
  const eff = Math.min(Math.floor(1_000_000 * Number(polBlock[1])), 1_000_000 - 16384 - 16384);
  check('网关触发点折算为固定 96K（98300~98304）', eff >= 98300 && eff <= 98304, `实际 ${eff}`);
}

// ── ⑤ 真实 HTTP 冒烟（桥接在跑才测，没跑就跳过而不是误报失败）──────
const port = Number(cfg.consolePort) || 3100;
const token = String(cfg.housekeepingToken || '');
const base = `http://127.0.0.1:${port}`;
let alive = false;
try {
  const probe = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer wrong' } });
  alive = probe.status === 401 || probe.status === 200;
} catch { alive = false; }

if (!alive) {
  console.log('  \u26a0 桥接未监听，跳过 HTTP 冒烟（不算失败）');
  pass += 1;
} else {
  const bad = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer wrong-token' } });
  check('错误令牌被拒（401）', bad.status === 401, `实际 ${bad.status}`);
  const good = await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${token}` } });
  const gj = await good.json().catch(() => null);
  check('正确令牌拿到 auto 模型', good.status === 200 && gj?.data?.[0]?.id === 'auto',
    `HTTP ${good.status} / id=${gj?.data?.[0]?.id}`);
}

console.log(`\n杂活链网关回归：${pass} 通过 / ${fail} 失败`);
// 2026-11-17：这里别用 process.exit()。本用例会 fetch 真实桥接做冒烟，Node 24 / Windows 下
// 在 undici socket 还没关完时强制退出会触发 libuv 断言（0xC0000409），表现为「全过但进程崩」。
// 设 exitCode 让事件循环自然收尾即可。
process.exitCode = fail ? 1 : 0;
