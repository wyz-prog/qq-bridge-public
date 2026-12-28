// 情绪调制测试（2026-11-19）：人设底色 + 关系差序（判松/伤更狠）
import assert from 'node:assert/strict';
import { readEmotion } from '../src/emotion/emotion-read-lib.js';
import { modulate, buildModulatedLine, MODULATION_DEFAULTS, modulationCatalog, assessAttribution, ATTRIBUTION_DEFAULTS, decideAbandonStance, buildComfortHint, ABANDON_HINTS, ABANDON_RE, detectAbandon, detectFarewell, FAREWELL_HINT } from '../src/emotion/emotion-modulation-lib.js';
import { detectEmotionEvents, applyEmotionEvent, createEmotionRecord, resolveEmotionConfig } from '../src/emotion/emotion-lib.js';

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function eq(a, b, label) {
  assert.deepStrictEqual(a, b);
  passed++;
  console.log(`  ✓ ${label}`);
}

const angerLight = { key: 'anger', label: '生气', polarity: 'negative', intensity: 4, gloss: '在发火', uncertain: false };
const angerHard = { key: 'anger', label: '生气', polarity: 'negative', intensity: 8, gloss: '在发火', uncertain: false };
const joy = { key: 'joy', label: '开心', polarity: 'positive', intensity: 6, gloss: '他心情不错', uncertain: false };

console.log('── 判松：亲近的人轻负面打折 ──');
const famSoft = modulate(angerLight, { circle: 'family' });
ok(famSoft.verdict === 'soft', '家人轻负面→判松');
ok(famSoft.scale < 1 && famSoft.intensity < 4, '家人轻负面强度被压低');
ok(famSoft.note.includes('判松'), 'note 说明判松');
const warmSoft = modulate(angerLight, { circle: 'outsider', affinityScore: 80 });
ok(warmSoft.verdict === 'soft', '外人但高好感→也判松');
ok(warmSoft.scale > famSoft.scale, '家人的判松力度 > 待见的外人');

console.log('── 伤更狠：亲近的人强负面加成 ──');
const famHard = modulate(angerHard, { circle: 'family' });
ok(famHard.verdict === 'hard', '家人强负面→真伤');
ok(famHard.scale > 1 && famHard.intensity >= 8, '家人真伤强度被抬高');
ok(famHard.note.includes('真伤'), 'note 说明真伤');
const warmHard = modulate(angerHard, { circle: 'outsider', affinityScore: 90 });
ok(warmHard.verdict === 'hard', '高好感外人强负面→真伤');
ok(famHard.scale > warmHard.scale, '家人加成 > 待见外人加成');
ok(famHard.intensity > famSoft.intensity, '同一家人：真伤 > 轻负面（不是一味判松）');

console.log('── 外人按字面 ──');
const outLight = modulate(angerLight, { circle: 'outsider', affinityScore: 20 });
ok(outLight.verdict === 'plain' && outLight.scale === 1, '生人轻负面→照实，不判松');
const outHard = modulate(angerHard, { circle: 'outsider', affinityScore: 30 });
ok(outHard.verdict === 'plain', '生人强负面→也照实（不额外加成）');
eq(outHard.intensity, 8, '生人强负面强度=原值');

console.log('── 正面情绪/未打账 ──');
const unknown = modulate(angerLight, { circle: 'outsider', affinityScore: null });
ok(unknown.verdict === 'plain', '没打过账→照实（兼容，不莫名宽容）');
const joyMod = modulate(joy, { circle: 'family' });
ok(joyMod.verdict === 'plain' && joyMod.intensity === 6, '正面情绪不做判松/加成');
ok(joyMod.gloss.includes('全写脸上') || modulate(joy, {}).gloss.includes('全写脸上'), '正面调制带人设措辞');

console.log('── 人设底色措辞 ──');
ok(modulate(angerHard, { circle: 'outsider' }).gloss.includes('先还一句') || modulate(angerHard, {}).gloss.includes('句子会变短'), '中强负面带她的反应底色');
ok(modulate(angerLight, { circle: 'outsider' }).gloss.includes('心软') || modulate(angerLight, {}).gloss.includes('翻篇'), '轻负面带心软底色');
ok(modulate(angerHard, { circle: 'family' }).gloss.includes('不必记一辈子'), '真伤带「不记仇」人设');

console.log('── 注入行 ──');
const line = buildModulatedLine(angerHard, { circle: 'family' });
ok(line.includes('真伤'), '注入行含真伤判定');
ok(buildModulatedLine(null, {}) === '', '空读数→空串');
ok(modulate(null, {}) === null, '空读数 modulate→null');

console.log('── 与真实读数联动 ──');
const realRead = readEmotion('气死我了！');
const realMod = modulate(realRead, { circle: 'family' });
ok(realMod && realMod.intensity > 0, '真实读数能进调制');
ok(buildModulatedLine(realRead, { circle: 'outsider' }).includes('生气'), '真实读数注入行含标签');

console.log('── 目录/配置 ──');
const cat = modulationCatalog();
ok(cat.verdicts.length === 3 && cat.traits.length >= 4, 'catalog 完整');
ok(MODULATION_DEFAULTS.hardHitAt === 7, '真伤阈值默认 7');

// ── 情境归因（2026-11-19）：她先惹的，别人说气话不再加码生气 ──────────────
console.log('── 情境归因：判定 ──');
const now = Date.now();
const selfTease = { selfPrevText: '略略略，你急啦', selfPrevAt: now - 60 * 1000, now };
ok(assessAttribution('你烦死了，别烦我', selfTease).provoked, '她先撩 + 对方说气话 → 判为她先惹');
ok(!assessAttribution('你烦死了，别烦我', {}).provoked, '没说过话 → 不判（照原逻辑）');
ok(!assessAttribution('你烦死了，别烦我', { selfPrevText: '略略略', selfPrevAt: now - 30 * 60 * 1000, now }).provoked, '她上一句超过窗口 → 不背旧账');
ok(!assessAttribution('你个废物', selfTease).provoked, '对方是真辱骂 → 不豁免（她可以还一句）');
ok(!assessAttribution('你烦死了', { selfPrevText: '今天吃什么', selfPrevAt: now - 1000, now }).provoked, '她上一句是普通闲聊 → 不算她先惹');
const attrCfg = resolveEmotionConfig({});
ok(attrCfg.attribution.enabled === true && attrCfg.attribution.angerScale === ATTRIBUTION_DEFAULTS.angerScale, '归因配置进 resolveEmotionConfig');

// 两个缺口的回归（2026-11-19 21:50 修）
console.log('── 情境归因：缺口回归 ──');
ok(assessAttribution('你烦死了，别烦我', {
  selfPrevText: '你开心就好呀', selfPrevTone: '阴阳', selfPrevAt: now - 60 * 1000, now
}).provoked, '缺口①：没踩词表但 tone=阴阳 → 也算她先撩');
ok(!assessAttribution('你烦死了，别烦我', {
  selfPrevText: '人家好困嘛~', selfPrevTone: '撒娇', selfPrevAt: now - 5 * 60 * 1000, now
}).provoked, '缺口②：弱证据超过 3 分钟 → 不背账');
ok(assessAttribution('你真的别烦我了', {
  selfPrevText: '人家好困嘛~', selfPrevTone: '撒娇', selfPrevAt: now - 60 * 1000, now
}).provoked, '弱证据紧挨着 + 冲她 → 认');
ok(!assessAttribution('烦死了，好累', {
  selfPrevText: '人家好困嘛~', selfPrevTone: '撒娇', selfPrevAt: now - 60 * 1000, now
}).provoked, '缺口②：气话不冲她（在烦别的事）→ 不认');
ok(!assessAttribution('你烦死了，别烦我', { ...selfTease, msgsAfterSelf: 2 }).provoked, '缺口②：她说完后对方已插过 2 句 → 不是针对她那句');
ok(assessAttribution('你烦死了，别烦我', { ...selfTease, msgsAfterSelf: 1 }).provoked, '中间只插 1 句仍算紧接着的反应');

console.log('── 情境归因：事件标记与强度 ──');
const provokedEvents = detectEmotionEvents('你烦死了，别烦我', { sender: '小明', ...selfTease });
const normEvents = detectEmotionEvents('你烦死了，别烦我', { sender: '小明', now });
ok(provokedEvents.some((e) => e.provokedBySelf), '检出的事件带上 provokedBySelf');
ok(provokedEvents.some((e) => e.cause.includes('是你先')), '起因里写明是她先惹的');
ok(!normEvents.some((e) => e.provokedBySelf), '没她先惹时事件不带标记');

const cfg0 = resolveEmotionConfig({});
function angerAfter(events, ecfg = cfg0) {
  const rec = createEmotionRecord(ecfg, now);
  const before = Number(rec.emotions.anger);
  for (const e of events) applyEmotionEvent(rec, e, ecfg, { now });
  return { gain: rec.emotions.anger - before, rec };
}
const provokedGain = angerAfter(provokedEvents);
const normalGain = angerAfter(normEvents);
ok(normalGain.gain > 0, '照原逻辑被怼会加生气');
ok(provokedGain.gain > 0, '她先惹时仍留一点脾气（不是清零）');
ok(provokedGain.gain < normalGain.gain * 0.4, `她先惹时生气增量被压到约 20%（${provokedGain.gain.toFixed(1)} vs ${normalGain.gain.toFixed(1)}）`);
const sadEvent = provokedEvents.find((e) => e.type === 'attack');
const sadRec = createEmotionRecord(cfg0, now);
const sadBefore = Number(sadRec.emotions.sadness);
if (sadEvent) applyEmotionEvent(sadRec, sadEvent, cfg0, { now });
ok(!sadEvent || sadRec.emotions.sadness > sadBefore, '伤心没被打折（只压生气，不压她自己的感受）');

const cfgOff = resolveEmotionConfig({ socialV2: { emotion: { attribution: { enabled: false } } } });
const offEvents = detectEmotionEvents('你烦死了，别烦我', { sender: '小明', ...selfTease, attribution: cfgOff.attribution });
ok(!offEvents.some((e) => e.provokedBySelf), '开关关掉 → 完全不归因');

// 「不要你了」按关系分四档（2026-11-19 老大定：跟人一样，别夸张）
console.log('── 不要你了：关系分档 ──');
ok(decideAbandonStance({ isOwner: true }) === 'cling_hard', '老大 → 舍不得（cling_hard）');
ok(decideAbandonStance({ affinityScore: 90 }) === 'cling_hard', '高好感 → 舍不得');
ok(decideAbandonStance({ affinityScore: 70 }) === 'cling', '朋友 → 想挽留');
ok(decideAbandonStance({ affinityScore: 40 }) === 'calm', '陌生人 → 无所谓');
ok(decideAbandonStance({ affinityScore: 10 }) === 'detach', '负面关系 → 想拉开距离');
ok(decideAbandonStance({}) === 'calm', '没好感账 → 按无所谓，不乱演');
for (const k of ['detach', 'calm', 'cling', 'cling_hard']) ok(Boolean(ABANDON_HINTS[k]), `档位 ${k} 有对应表现提示`);
ok(ABANDON_RE.test('我不要你了') && ABANDON_RE.test('你走吧'), '常见说法能命中');
ok(!ABANDON_RE.test('我不要吃饭'), '普通句式不误伤');

// 2026-11-20 口语告别扩面（老大报「气得要走几天，她情绪还乐观」→ 根因之一：口语全漏判）
console.log('── 口语告别识别（强/弱两档）+ 反话排除 ──');
for (const t of ['我要离开你了', '别再联系了', '我不想再理你了', '我走了就再也不回来', '我们分手吧', '跟你绝交']) {
  ok(detectAbandon(t).hit === true, `口语告别命中：${t}`);
}
ok(detectAbandon('咱俩就这样吧').tier === 'weak', '「就这样吧」归弱档（语气轻，防误判）');
// 2026-11-22 补漏：原来这一族只测了「我要走了」这类带「你」的句子，自己一句「我先走了」
// 反而漏测——而收窄 WEAK_LEAVE_RE 时正是靠它当正例才发现 RELATIONAL_RE 仍是硬门槛。
// 2026-11-28 改口径（真机事故 18:13）：**「我先走了」不是告别，是落幕**。
// 它自己收摊，没有关系指否、没有归期之外的暗含义；以前判成 weak → 记难过+48.3，
// 老大问的正是「我说先不聊了为啥会判」。现在落 closing：hit=false，但会记 farewell(+2)。
for (const t of ['我先走了', '我走了', '我这就走了', '我也走吧']) {
  ok(detectAbandon(t).hit === false, `自己收摊不算告别：${t}`);
  ok(detectFarewell(t).kind === 'closing', `自己收摊归落幕：${t}`);
}
ok(detectAbandon('我受够了，我要走了').hit === true, '「受够了+要走」命中');
for (const t of ['我不会离开你', '我绝不走', '我舍不得离开你', '我怎么会不要你']) {
  ok(detectAbandon(t).hit === false, `反话/表忠诚不误伤：${t}`);
}
for (const t of ['我出去买个菜', '我下班了', '我先走了，下班见']) {
  ok(detectAbandon(t).hit === false, `日常场景不误伤：${t}`);
}

// 2026-11-22 补漏（真机事故回放）：11-21 18:05 老大说「不过你都找过来了，过来亲我一下再走」
// 被判成弱档告别 → 她记了 abandon_cling_hard（伤心+48.3）→ 进 18 分钟冷淡期。
// 根因：WEAK_LEAVE_RE 的 `我.{0,3}走` 里「再走」被当成离开宣言，而「亲我一下」里的「我」
// 又刚好满足 RELATIONAL_RE。抱怨话里「我…走」这种句式在中文里极常见，必须收掉。
console.log('── 告别误判回归（撒娇/挽留/抱怨里带「走」）──');
for (const t of ['不过你都找过来了，过来亲我一下再走', '过来陪我一会儿再走', '抱一下再回去',
                 '你怎么才回我，我都等半天了', '你给我站住别走', '你别走好不好', '你走了我怎么办']) {
  ok(detectAbandon(t).hit === false, `撒娇/挽留不误伤：${t}`);
}

// 2026-11-27 真机事故回放（18:29）：一句晚饭安排被判成「不要你了」，
// 记 abandon_cling_hard（伤心+48.3）并进 18 分钟冷淡期。
// 根因：「算了，」同时命中 WEAK_LEAVE_RE 和 RELATIONAL_RE，一个词既当证据又当结论。
console.log('── 告别误判回归（「算了」口头禅 + 生活安排）──');
const SUANLE_CASES = [
  '算了，还是点个外卖吧，等朋友考完公再出去吃一顿，然后12月1咱就回家了',
  '算了，今天不折腾了，明天再说',
  '算了吧',
];
for (const t of SUANLE_CASES) {
  ok(detectAbandon(t).hit === false, `「算了」口头禅不误伤：${t.slice(0, 16)}`);
}
for (const t of ['算了，不聊了', '算了，再见了', '算了吧，咱俩就这样吧']) {
  ok(detectAbandon(t).hit === true, `「算了」后面还有真告别信号仍要命中：${t}`);
}

// 2026-11-28 真机事故回放（18:13）：老大说「好了好了，我们先不聊了，要重启工具才能挂载」
// → 判成弱档告别 → abandon_cling_hard（难过+48.3 / 喜悦-17.2 / 孤单+16.1）+ 18 分钟冷淡期。
// 依据（查社区）：会话分析的前置结束语(Schegloff & Sacks 1973)是**合作行为**；
// 汉语电话收尾研究里预结束几乎总带事由；ERC 共识是判定要靠上下文而非单词。
// 所以「有归期 / 有事由」压过「有'我们'」——这叫落幕，不叫抛弃。
console.log('── 落幕 ≠ 告别（先不聊了 / 我去忙了 / 明天见）──');
const CLOSING_CASES = [
  '好了好了，我们先不聊了，要重启工具才能挂载',
  '我们先不聊了，我去弄一下再回来',
  '不聊了，明天再说',
  '我先走了，下班见',
  '我下了，晚点找你',
  '先不聊了，吃饭去了',
  '就这样吧，先去忙',
  '算了，不聊了，我得赶作业',
  '再见了',
];
for (const t of CLOSING_CASES) {
  const f = detectFarewell(t);
  ok(f.kind === 'closing', `落幕：${t}（${f.kind}/${f.why}）`);
  ok(detectAbandon(t).hit === false, `落幕不算告别：${t}`);
}
// 落幕的态度指令必须把「不是不要你」说穿，否则模型还是照着旧习惯演苦情。
ok(/不是不要你/.test(FAREWELL_HINT), '落幕提示要明确"不是不要你"');
ok(/别演苦情/.test(FAREWELL_HINT) && /别连发/.test(FAREWELL_HINT), '落幕提示要压住苦情/连发');

// 关系否定一个都不能被落幕逻辑吃掉（真要走的人仍在 hard）。
console.log('── 关系否定仍走 hard ──');
for (const t of ['我不要你了', '我们分手吧', '跟你绝交', '别再联系了', '把你拉黑了', '我走了就再也不回来', '滚出去']) {
  const f = detectFarewell(t);
  ok(f.kind === 'hard', `关系否定：${t}（${f.kind}）`);
}
// 转述不算他本人的动作：「她刚说不要你了」是第三人称在复述。
for (const t of ['她说不要你了', '月说不要你了', '他说要跟你分手']) {
  ok(detectFarewell(t).kind === 'none', `转述不误伤：${t}（${detectFarewell(t).why}）`);
}

// 接情绪的动作提示（ESConv 策略本地化）
console.log('── 接别人情绪 ──');
ok(/别讲道理/.test(buildComfortHint({ key: 'anger' }, 6)), '他生气 → 先接情绪别讲理');
ok(/心疼/.test(buildComfortHint({ key: 'fatigue' }, 6)), '他累了 → 心疼');
ok(/陪着/.test(buildComfortHint({ key: 'sadness' }, 6)), '他难过 → 陪着不劝');
ok(buildComfortHint({ key: 'anger' }, 2) === '', '情绪很轻时不硬加提示（避免过度反应）');
ok(/别凑上去哄/.test(buildComfortHint({ key: 'anger' }, 6, { affinityScore: 10 })), '负面关系 → 不哄，冷处理');

console.log(`\n✓ 情绪调制全部通过：${passed} 项断言`);
