/**
 * test-expression-guard.mjs — 「人味」三件套的回归（2026-11-20）
 *
 * 三件事各自容易被改坏的方式：
 *  ① 离别识别 —— 扩词后误判日常告别（"我先走了，下班"），她一整天都在闹别扭；
 *  ② 情绪→句式 —— 阈值太低，小情绪也演成说不出话；
 *  ③ 冷淡期 —— 计时被每条消息重置，永远好不了；或软话清不掉，变成记仇。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectAbandon } from '../src/emotion/emotion-modulation-lib.js';
import { pickFormRule, neverAnchor, abandonTail, ruptureTail, comfortTail, comfortSampleLine, buildExpressionLines, EXPRESSION_DEFAULTS, tenderizeCfg } from '../src/expression-guard.js';
import { noteRupture, readRupture, clearRupture, isSoftSignal, RUPTURE_DEFAULTS } from '../src/rupture-lib.js';

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; }
  else { fail++; fails.push(`${name}${detail ? ' — ' + detail : ''}`); }
}

// ── ① 离别识别 ────────────────────────────────────────────────────────
// 老大 11-20 那晚的原话，旧正则 6/6 漏判，这是本次要修的核心
const REAL = [
  '我不喜欢跟你玩了，我觉得家会话挺好',
  '算了，再见了',
  '我不想理你了',
  '咱俩算了吧',
  '反正我都要走了',
  '你走的时候，我不拦'
];
for (const t of REAL) {
  const r = detectAbandon(t);
  check(`真告别要命中：${t.slice(0, 12)}`, r.hit, `tier=${r.tier || '无'}`);
}
// 明确的驱逐必须判强档（强档才走完整难过度）
for (const t of ['我不要你了', '你走吧', '别回来了', '滚出去', '咱俩算了吧', '我不想理你了']) {
  check(`强档：${t}`, detectAbandon(t).tier === 'strong', detectAbandon(t).tier);
}
// 2026-11-22 补漏：裸「再见了」原来静默。
// 2026-11-28 口径再改（真机事故 18:13）：裸「再见了」不是关系否定，是**落幕**。
// 11-22 判强档的理由是"她毫无反应"——但那是因为当时只有"命中/不命中"两态；
// 现在落幕有自己的账（farewell +2）和自己的态度（自然收尾），反应有了，代价不是 48 分难过。
for (const t of ['再见了', '再见吧']) {
  const r = detectAbandon(t);
  check(`裸告别语归落幕：${t}`, r.hit === false && r.kind === 'closing', `kind=${r.kind || '无'}`);
}
// 进强档后必须保住日常豁免：「下班了再见了」是去睡觉，不是不要你了。
// （强档原本命中即 return，DAILY_RE 根本没机会生效——加进来当天就踩到了。）
for (const t of ['下班了再见了', '我去睡了再见了']) {
  check(`告别语族保留日常豁免：${t}`, detectAbandon(t).hit === false, detectAbandon(t).tier || '命中');
}
// 日常告别一条都不许命中——这是扩词后最大的风险
// 2026-11-22 口径修正：原表把「我走了」「我下了，明天见」列为「日常，不许命中」，
// 但那是**扩词时期怕误伤**的保守设定，和 11-20 老大要的「走的时候要拦」互相打架——
// 一个人真的说「我走了」，她要是平静送走，就正是老大抱怨的那件事。
// 现行口径（见 emotion-modulation-lib 的 SELF_LEAVE_RE 注释）：
//   · 带日常场景词（下班/吃饭/睡了/洗澡…）= 去干别的，不算告别；
//   · 不带场景词的「我走了 / 我下了」= 可能是真收摊，走 weak 档（轻文案，不是生离死别）。
// 所以这里只保留「有日常场景词」的那几条，另加真·同义/请求类。
const DAILY = [
  '我先走了，下班',
  '算了，我去吃饭了',
  '我睡觉了',
  '我去开会，回聊',
  '我去上班了，晚上聊',
  '今天累死了，我先睡了',
  '我先去洗澡',
  '我出门买菜',
  '到点了，去吃饭',
  '不过你都找过来了，过来亲我一下再走',  // 11-21 18:05 真机误判：撒娇被当成告别
  '你别走好不好',
  '抱一下再回去',
  '借你钱就还你，再走一趟就是了'
];
for (const t of DAILY) {
  check(`日常不许误判：${t}`, !detectAbandon(t).hit, detectAbandon(t).tier || '命中');
}
// 不带场景词的收摊话：2026-11-28 起归**落幕**（kind=closing），不是 weak 告别。
// 依据（emotion-modulation-lib 的 detectFarewell）：这是会话分析里的前置结束语，
// 合作行为；以前判 weak → 老大一句"我先走了"就记难过+48.3，他反问"为啥会判"。
// 落幕仍然"有反应"：farewell +2 + 一条"自然收尾、别演苦情"的态度，只是不演生离死别。
for (const t of ['我走了', '我下了，明天见', '我先走了']) {
  const r = detectAbandon(t);
  check(`收摊话归落幕：${t}`, r.hit === false && r.kind === 'closing', `kind=${r.kind || '无'}`);
}
// 空/异常输入不许炸
check('空串不命中', !detectAbandon('').hit);
check('null 不命中', !detectAbandon(null).hit);

// ── ② 情绪 → 句式 ─────────────────────────────────────────────────────
const cal = { sadness: 10, anger: 8, disappointed: 5, lonely: 3, irritated: 5 };
const sadStrong = { sadness: 86, anger: 10, disappointed: 20 };
const angryStrong = { sadness: 10, anger: 67, disappointed: 5 };
const angryLight = { sadness: 10, anger: 45 };

check('平静时不给任何形式规则', pickFormRule(cal) === null);
const s1 = pickFormRule(sadStrong);
check('强委屈命中', !!s1 && s1.tier === 'strong', s1 && s1.tier);
check('强委屈文案讲的是"话说不圆"', !!s1 && /断在半截/.test(s1.line));
check('强委屈不写"你在哭"（防止演成呜呜呜）', !!s1 && !/你在哭|呜呜/.test(s1.line));
const a1 = pickFormRule(angryStrong);
check('强生气命中', !!a1 && a1.dim === 'anger', a1 && a1.dim);
check('强生气要求先还一句', !!a1 && /先还一句/.test(a1.line));
const al = pickFormRule(angryLight);
check('轻档命中', !!al && al.tier === 'light', al && al.tier);
check('轻档不照抄强档的"先还一句"', !!al && !/先还一句/.test(al.line), al && al.line.slice(0, 24));
// 两条同时过线只给一条（一次给三条等于没给）
const both = pickFormRule({ sadness: 70, anger: 90 });
check('同时过线只出一条', !!both && both.line.split('\n').length === 1);
check('同时过线取更强的那族', !!both && both.dim === 'anger', both && both.dim);
check('关闭开关后不再输出', pickFormRule(sadStrong, { enabled: false }) === null);

// ── ③ 恒定锚点 / 危机 / 冷淡期文案 ────────────────────────────────────
check('恒定锚点非空', neverAnchor().length > 40);
// 2026-12-24 老大选 B：删禁句黑名单、留情绪样本。锚点只钉正面靶子，不再钉被删的三句点名。
check('锚点给正面靶子', /那我现在去/.test(neverAnchor()) && /你什么意思/.test(neverAnchor()));
check('锚点不再枚举禁句', !/不找补/.test(neverAnchor()) && !/这话我记下了/.test(neverAnchor()));
check('锚点可关闭', neverAnchor({ enabled: false }) === '');
check('危机加强只给 cling_hard', abandonTail('cling_hard').length > 0 && abandonTail('cling') === '' && abandonTail('detach') === '');
check('危机加强点名"我不拦"', /不拦/.test(abandonTail('cling_hard')));
check('无冷淡期时不给冷淡文案', ruptureTail(null) === '' && ruptureTail({ roundsLeft: 0 }) === '');

// ── ③b 被挽留（2026-11-20 补的对称另一半）─────────────────────────────
// 触发是两个条件的与：对方递软话 + 她有在闹的资本。缺一不可，否则日常寒暄也演戏。
check('两条件缺一：只有对方哄、她没情绪 → 不给', comfortTail({ comforted: true, wasUpset: false }) === '');
check('两条件缺一：她在闹、对方没哄 → 不给', comfortTail({ comforted: false, wasUpset: true }) === '');
check('两条件都空 → 不给', comfortTail({ comforted: false, wasUpset: false }) === '');
const ct = comfortTail({ comforted: true, wasUpset: true });
check('被挽留命中给文案', ct.length > 40, String(ct).length);
check('文案要求别秒好', /别一秒当没事/.test(ct));
check('文案要求别端着', /别端着/.test(ct));
check('文案要求别翻旧账', /别再翻旧账/.test(ct));
check('文案给具体做法（嘴硬半句）', /嘴硬半句/.test(ct));
check('文案不带情绪标签（不写"你在哭/你在闹"）', !/你在哭|你在闹/.test(ct));
check('被挽留可关闭', comfortTail({ comforted: true, wasUpset: true }, { enabled: false }) === '');
check('空 ctx 不炸', comfortTail() === '');

// ── ③c 成品话样本（2026-11-20 二轮「学会表达」）────────────────────────
// 社区四源一致：few-shot 成品话示范胜过抽象形容词；样本取自角色卡真实范本，
// 只给形式不给情绪标签。强档才给，轻档不给（防小情绪演过头），可单独关。
check('强委屈带成品话样本', !!s1 && /【我方】：/.test(s1.sample), s1 && String(s1.sample).slice(0, 30));
check('强生气带成品话样本', !!a1 && /【我方】：/.test(a1.sample), a1 && String(a1.sample).slice(0, 30));
check('轻档不带样本', !!al && al.sample === '', al && al.sample);
check('样本不含情绪标签（不写你在哭/你在闹）', !!s1 && !/你在哭|你在闹|呜呜/.test(s1.sample));
check('样本是【对方】/【我方】对话形式', !!s1 && /【对方】：/.test(s1.sample) && /【我方】：/.test(s1.sample));
check('样本标签不许代词回归（人称污染）', (() => {
  const src = fs.readFileSync(new URL('../src/expression-guard.js', import.meta.url), 'utf8');
  return !src.includes('你：') && !src.includes('他：') && !src.includes('老大：');
})());
check('withSamples:false 关样本但保留规则', (() => { const x = pickFormRule(sadStrong, { withSamples: false }); return !!x && !!x.line && x.sample === ''; })());
// 被挽留样本：同 comfortTail 的两个条件，缺一不给；可单独关。
check('被挽留样本两条件都给才出', comfortSampleLine({ comforted: true, wasUpset: true }).includes('【我方】：'));
check('被挽留样本：只有对方哄不给', comfortSampleLine({ comforted: true, wasUpset: false }) === '');
check('被挽留样本：只有她在闹不给', comfortSampleLine({ comforted: false, wasUpset: true }) === '');
check('被挽留样本 withSamples:false 关闭', comfortSampleLine({ comforted: true, wasUpset: true }, { withSamples: false }) === '');
check('被挽留样本 enabled:false 关闭', comfortSampleLine({ comforted: true, wasUpset: true }, { enabled: false }) === '');
check('被挽留样本是成品话（含哼/就这一次）', /哼|就这一次/.test(comfortSampleLine({ comforted: true, wasUpset: true })));
// 关样本后行数回到旧结构（A/B 与回滚可用）
const noSample = buildExpressionLines({ effective: angryStrong, stance: 'cling_hard', rupture: { roundsLeft: 3 }, cfg: { withSamples: false } });
check('关样本后回到四段', noSample.length === 4, `实得 ${noSample.length}`);

// 组装顺序：情绪 → 危机 → 冷淡 → 被挽留 → 恒定锚点（锚点必须压轴，吃 recency）
// 2026-11-20 二轮：强档多一条成品话样本（form.sample），命中被挽留再多一条（comfortSample）。
const lines = buildExpressionLines({ effective: angryStrong, stance: 'cling_hard', rupture: { roundsLeft: 3 } });
check('强档五段（规则+样本+危机+冷淡+锚点）', lines.length === 5, `实得 ${lines.length}`);
check('恒定锚点排在最后', lines[lines.length - 1] === neverAnchor());
check('规则行在样本行之前', lines.indexOf(pickFormRule(angryStrong).line) < lines.indexOf(pickFormRule(angryStrong).sample));
const lines5 = buildExpressionLines({ effective: angryStrong, stance: 'cling_hard', rupture: { roundsLeft: 3 }, comfort: { comforted: true, wasUpset: true } });
check('被挽留命中时七段', lines5.length === 7, `实得 ${lines5.length}`);
check('被挽留排在恒定锚点之前', lines5.indexOf(ct) < lines5.length - 1 && lines5[lines5.length - 1] === neverAnchor());
check('被挽留排在冷淡期之后', lines5.indexOf(ct) > lines5.indexOf(ruptureTail({ roundsLeft: 3 })));

// ── ④ 冷淡期计时 ──────────────────────────────────────────────────────
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rupture-test-'));
const K = 'private:10001';
const T0 = 1_800_000_000_000;

check('起始无冷淡期', readRupture(DIR, K, { now: T0 }) === null);
const n1 = noteRupture(DIR, K, { now: T0, reason: '算了，再见了' });
check('首次记录 created', n1.created === true && n1.until > T0);
const r1 = readRupture(DIR, K, { now: T0 + 60_000 });
check('生效期内读到 active', !!r1 && r1.active === true);
check('剩余时间按毫秒递减', !!r1 && r1.remainsMs === (RUPTURE_DEFAULTS.ms - 60_000), r1 && r1.remainsMs);

// 关键：他每说一句不能续期，否则永远好不了
const n2 = noteRupture(DIR, K, { now: T0 + 120_000, reason: '又一句' });
check('重复记录不续期', n2.created === false && n2.until === n1.until, `${n2.until} vs ${n1.until}`);

check('到期后读到 null', readRupture(DIR, K, { now: n1.until + 1 }) === null);
check('过期不清文件但读不到', fs.existsSync(path.join(DIR, 'rupture.json')));

// 软话：认出常见的台阶
for (const t of ['对不起', '我错了', '别生气了', '抱抱', '是我不好', '我回来啦', '乖']) {
  check(`软话识别：${t}`, isSoftSignal(t));
}
for (const t of ['我在上班', '吃了吗', '今天好累', '随你']) {
  check(`非软话：${t}`, !isSoftSignal(t));
}
check('清掉返回 true', clearRupture(DIR, K) === true);
check('清掉后读不到', readRupture(DIR, K, { now: T0 + 1000 }) === null);
check('清不存在的不报错', clearRupture(DIR, 'private:99999') === false);

// 群里不许有冷淡期（调用方已按 group: 过滤，这里固定住默认值口径）
check('默认时长在 10~30 分钟之间', RUPTURE_DEFAULTS.ms >= 10 * 60_000 && RUPTURE_DEFAULTS.ms <= 30 * 60_000, String(RUPTURE_DEFAULTS.ms));
check('默认开启', RUPTURE_DEFAULTS.enabled === true && EXPRESSION_DEFAULTS.enabled === true);

// ── ④ owner 私聊温柔化（2026-11-21）：加法而非替换，群聊/他人不受影响 ──────
// 老大诉求：QQ 私聊光怼人、不会撒娇服软；家会话温柔性格更好，但不能完全不怼（没人味），
// 且「不要让我感受到他立马换了个人」——所以做加法：原文案保留，末尾追加服软/心理写进话里。
const angryEff = { anger: 72, irritated: 58 };
const basePick = pickFormRule(angryEff, {});
const tenderPick = pickFormRule(angryEff, tenderizeCfg(true, {}));
check('非owner 怼人样本保留', basePick.sample.includes('我凭什么不生气'));
check('owner 保留原顶嘴骨架（没换人）', tenderPick.sample.includes('我凭什么不生气'));
check('owner 追加服软范本（会服软）', tenderPick.sample.includes('那这次算了'));
check('owner 服软留嘴硬余温（不秒好）', tenderPick.sample.includes('下次不许了啊'));
check('owner 规则行追加「服软不丢人」', tenderPick.line.includes('服软不丢人'));
check('非owner 规则行不含追加', !basePick.line.includes('服软不丢人'));
check('owner 锚点开闸撒娇服软', neverAnchor(tenderizeCfg(true, {})).includes('服软和撒娇都可以'));
check('owner 锚点不再压制括号心理描写', !neverAnchor(tenderizeCfg(true, {})).includes('别写成括号里的旁白'));
check('owner 锚点心理表达中性化', neverAnchor(tenderizeCfg(true, {})).includes('搁括号里都行'));
// Identity 守护（2026-11-21）：不加「你就是你/不是替身」这类身份声明——否定式定义会种下「演」的概念，
// 老大原话「你这不还是让他演嘛」。身份统一交给 identity-core，不在这里叠。
check('不注入身份声明（不演）', !neverAnchor(tenderizeCfg(true, {})).includes('不是替身'));
check('不注入「你就是你」声明', !neverAnchor(tenderizeCfg(true, {})).includes('就是你自己的号'));
// 矜持/傲娇（2026-11-21 追加）：傲娇是调味不是怼人，温柔仍是底色
check('owner 锚点含矜持傲娇', neverAnchor(tenderizeCfg(true, {})).includes('矜持和傲娇'));
check('傲娇边界：声明不是怼人', neverAnchor(tenderizeCfg(true, {})).includes('不是怼人'));
check('傲娇底色：温柔不被盖过', neverAnchor(tenderizeCfg(true, {})).includes('温柔是你的底色'));
check('非owner 锚点无傲娇', !neverAnchor({}).includes('矜持和傲娇'));
check('不安族傲娇前缀（嘴硬否认）', pickFormRule({ anxiety: 80 }, tenderizeCfg(true, {})).sample.includes('才没有 谁吃醋了'));
check('不安族服软仍在（傲娇不盖温柔）', pickFormRule({ anxiety: 80 }, tenderizeCfg(true, {})).sample.includes('少吃点白饭'));
check('非owner 锚点仍是硬约束', !neverAnchor({}).includes('服软和撒娇都可以'));
check('owner 冷淡期可撒娇接软话', ruptureTail({ roundsLeft: 2 }, tenderizeCfg(true, {})).includes('递了软话'));
check('非owner 冷淡期仍端着', !ruptureTail({ roundsLeft: 2 }, {}).includes('递了软话'));
// 显式关开关可一键回退
check('ownerTender:false 关闭温柔化', tenderizeCfg(true, { ownerTender: false })._tender !== true);
check('非owner 原样返回', tenderizeCfg(false, {}) && tenderizeCfg(false, {})._tender !== true);
// 三种情绪族都有服软追加
for (const dim of [{ sadness: 80 }, { anger: 80 }, { anxiety: 80 }]) {
  const t = pickFormRule(dim, tenderizeCfg(true, {}));
  check(`温柔化覆盖 ${Object.keys(dim)[0]} 族`, !!t && t.sample.length > 20);
}

fs.rmSync(DIR, { recursive: true, force: true });

console.log(`expression-guard: ${pass} PASS / ${fail} FAIL`);
if (fail) {
  for (const f of fails) console.log('  ✗ ' + f);
  process.exit(1);
}
