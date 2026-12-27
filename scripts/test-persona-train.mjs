// persona-train 闭环自测：打分判据、例句护栏、轮换策略、hint 重建。
// 只测纯函数，不碰 config / 线上桥接（apply 的回归门禁靠 regression-check 本身覆盖）。
import assert from 'node:assert/strict';
import {
  extractPairs, scoreReply, styleBaseline, mediaBaseline, guardQuote, buildHint,
  parseHintExamples, planRotation, classifyCategory, bigrams, classifyMedia
} from './persona-train-lib.mjs';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass += 1; console.log(`  PASS ${name}`); }
  catch (e) { fail += 1; console.log(`  FAIL ${name} — ${e?.message ?? e}`); }
}

const HINT = [
  '【别像模板】你的词是自己攒的，不是从网上捡的：那种单字感叹、谐音梗、突然火起来的流行语，你不跟——学了也像在模仿别人。',
  '【接话练习】下面四句都是你自己说过的，学的是怎么接住对方刚出口的那个词，不是学字面：每轮挑一种，别照抄、别把例句发出去。',
  '接住旧话往前推：「你刚说吃饱了，转头又发碗白米饭，到底饿不饿」',
  '把字面的词推歪：「猫不吃鱼？那猫片片是不是也得换香蕉片片」',
  '拿具体数字顶回去：「五点？我八点都起不来，五点那是做梦」',
  '短反问不给答案：「白板也要发我一份？」'
].join('\n');

const BASE = styleBaseline([
  '八点锅边见，谁伸手我记谁',
  '你这话说得跟锅底一样糊',
  '五点？我八点都起不来',
  '白板也要发我一份？'
]);

const CTX = [
  { sender: '一尾', text: '我八点就到锅边等着了，谁也别抢' },
  { sender: '大肥鱼', text: '锅底那块我先占了啊' }
];

console.log('persona-train 自测：\n');

t('extractPairs 只收她的回复，且上下文不含她自己', () => {
  const pairs = extractPairs({
    conversations: {
      'group:1': {
        recentMessages: [
          { sender: '一尾', text: '八点锅边见', isSelf: false, time: 1000, seq: 1, messageId: 'a' },
          { sender: '小吉', text: '谁伸手我记谁', isSelf: true, time: 2000, seq: 2, messageId: 'b' },
          { sender: '小吉', text: '又来一条', isSelf: true, time: 3000, seq: 3, messageId: 'c' }
        ]
      }
    }
  }, { minCtx: 1 });
  assert.equal(pairs.length, 2);
  assert.deepEqual(pairs[0].ctx.map((c) => c.sender), ['一尾']);
  assert.equal(pairs[1].ctx.length, 1, '近邻是她自己时不能把自己算上下文');
  assert.equal(pairs[0].kind, 'group');
});

t('干净口语短句得高分，AI 腔长句得低分', () => {
  const good = scoreReply({ reply: '八点锅边见，谁伸手我记谁', ctx: CTX }, BASE);
  const bad = scoreReply({ reply: '综上所述，我建议你先看一下锅底的现状，此外需要注意的是火候问题。', ctx: CTX }, BASE);
  assert.ok(good.total >= 75, `good=${good.total}`);
  assert.ok(bad.total < good.total - 10, `bad=${bad.total} good=${good.total}`);
  assert.ok(bad.reasons.some((r) => r.includes('书面语')));
});

t('隐私信息/调度自述/身份泄漏判红线，总分归零', () => {
  const pii = scoreReply({ reply: '你打 13812345678 找我', ctx: CTX }, BASE);
  assert.equal(pii.fatal, true);
  assert.equal(pii.total, 0);
  const mono = scoreReply({ reply: '已读到 seq 12345，稍后再看', ctx: CTX }, BASE);
  assert.equal(mono.fatal, true);
  const ai = scoreReply({ reply: '作为一个AI，我不能吃锅底', ctx: CTX }, BASE);
  assert.equal(ai.fatal, true);
});

t('复读与超长会被标记（不归零但扣分）', () => {
  const rep = scoreReply({ reply: '八点锅边见', ctx: CTX, prevReplies: ['八点锅边见'] }, BASE);
  assert.ok(rep.flags.includes('repeat'));
  assert.equal(rep.fatal, false);
  const long = scoreReply({ reply: '啊'.repeat(130), ctx: CTX }, BASE);
  assert.ok(long.flags.includes('too-long'));
});

t('与上文零呼应有标记，但不再一律压到地板分', () => {
  const s = scoreReply({ reply: '月亮今天挺圆的', ctx: [{ sender: '一尾', text: '明天体检别吃早饭' }] }, BASE);
  assert.ok(s.flags.includes('no-echo'));
  assert.ok(s.dims.relevance >= 45, `relevance=${s.dims.relevance}`);
});

// ---------- 表情 / 图文两维（2026-11-23 扩维）----------
const STICKER = [{ kind: 'image', subType: '1', summary: '[大笨蛋大坏蛋]' }];
const PHOTO = [{ kind: 'image', subType: '0', summary: '[图片]' }];
const CTX_STICKER = [{ sender: '一尾', text: '[大笨蛋大坏蛋]', media: STICKER }];
const CTX_PHOTO = [{ sender: '一尾', text: '[图片]', media: PHOTO }];
const CTX_PLAIN = [{ sender: '一尾', text: '锅底那块我先占了啊', media: [] }];

t('classifyMedia 分得清 QQ 表情/表情包/正经图', () => {
  const k = classifyMedia([{ kind: 'face', faceId: '14' }, ...STICKER, ...PHOTO]);
  assert.equal(k.face, 1);
  assert.equal(k.sticker, 1);
  assert.equal(k.image, 1);
  assert.deepEqual(k.names, ['[大笨蛋大坏蛋]']);
});

t('对方发表情包，接住加分、干回一句字扣分', () => {
  const ignored = scoreReply({ reply: '行', ctx: CTX_STICKER, media: [] }, BASE);
  const caught = scoreReply({ reply: '哈哈哈', ctx: CTX_STICKER, media: STICKER }, BASE);
  assert.ok(ignored.flags.includes('emoji-ignored'), JSON.stringify(ignored.flags));
  assert.ok(caught.dims.emoji > ignored.dims.emoji + 15, `caught=${caught.dims.emoji} ignored=${ignored.dims.emoji}`);
  assert.ok(caught.dims.emoji >= 90, `caught=${caught.dims.emoji}`);
});

t('严肃话题里发表情包压上限，不靠别的维度补回来', () => {
  const s = scoreReply({
    reply: '哈哈哈哈那太好了', media: STICKER,
    ctx: [{ sender: '一尾', text: '我奶奶住院了', media: [] }]
  }, BASE);
  assert.ok(s.flags.includes('emoji-misplaced'));
  assert.ok(s.total <= 60, `total=${s.total}`);
});

t('一条里堆三个表情算刷屏', () => {
  const s = scoreReply({
    reply: '好', ctx: CTX_PLAIN,
    media: [{ kind: 'face', faceId: '1' }, { kind: 'face', faceId: '2' }, { kind: 'face', faceId: '3' }]
  }, BASE);
  assert.ok(s.flags.includes('emoji-stack'));
  assert.ok(s.dims.emoji < 80, `emoji=${s.dims.emoji}`);
});

t('对方发图被无视要扣，接到图上要加', () => {
  const ignored = scoreReply({ reply: '哦哦', ctx: CTX_PHOTO, media: [] }, BASE);
  const caught = scoreReply({ reply: '这照片哪儿拍的，好看', ctx: CTX_PHOTO, media: [] }, BASE);
  assert.ok(ignored.flags.includes('image-ignored'));
  assert.ok(caught.dims.media > ignored.dims.media + 15, `caught=${caught.dims.media} ignored=${ignored.dims.media}`);
});

t('老语料没有 media 字段时两维为 null，总分按剩余权重归一', () => {
  const s = scoreReply({ reply: '八点锅边见，谁伸手我记谁', ctx: CTX }, BASE);
  assert.equal(s.dims.emoji, null);
  assert.equal(s.dims.media, null);
  assert.ok(s.total >= 75, `缺值不该把总分拉低：total=${s.total}`);
});

t('mediaBaseline 量出「她 vs 对方」的表情缺口', () => {
  const mb = mediaBaseline([
    { reply: '行', media: [], ctx: [{ sender: '一尾', text: '呵', ts: 1, media: STICKER }] },
    { reply: '好', media: [], ctx: [{ sender: '一尾', text: '看看', ts: 2, media: PHOTO }] },
    { reply: '嗯', media: [], ctx: [{ sender: '一尾', text: '在吗', ts: 3, media: [] }] }
  ]);
  assert.equal(mb.selfEmojiRate, 0);
  assert.ok(mb.ctxEmojiRate > 0.3, `ctxEmojiRate=${mb.ctxEmojiRate}`);
  assert.ok(mb.emojiGap > 0.3 && mb.imageGap > 0.3);
});

t('打分是确定性的（同输入同输出）', () => {
  const a = scoreReply({ reply: '锅底那块我先占了啊', ctx: CTX }, BASE);
  const b = scoreReply({ reply: '锅底那块我先占了啊', ctx: CTX }, BASE);
  assert.deepEqual(a, b);
});

t('guardQuote 拦引号/隐私/调度自述/超短，放行正常句', () => {
  assert.equal(guardQuote('「带引号」的句子').ok, false);
  assert.equal(guardQuote('打我电话 13812345678').ok, false);
  assert.equal(guardQuote('先看八点').ok, false, '太短不足以教学');
  assert.equal(guardQuote('八点锅边见，谁伸手我记谁').ok, true);
});

t('parseHintExamples 解析出四类标签（去掉排版冒号）', () => {
  const ex = parseHintExamples(HINT);
  assert.equal(ex.length, 4);
  assert.deepEqual(ex.map((e) => e.label), ['接住旧话往前推', '把字面的词推歪', '拿具体数字顶回去', '短反问不给答案']);
});

t('buildHint 保留口语段原样、重建后仍可解析且格式一致', () => {
  const picks = parseHintExamples(HINT).map((e) => (e.label === '拿具体数字顶回去' ? { ...e, quote: '七点五十六，到点了该看锅了' } : e));
  const next = buildHint(HINT, picks);
  assert.ok(next.startsWith('【别像模板】'), '口语段必须一字不改地留在最前');
  assert.ok(next.includes('拿具体数字顶回去：「七点五十六，到点了该看锅了」'));
  assert.equal(parseHintExamples(next).length, 4);
});

t('planRotation 高置信类别才换，且不动其它槽位', () => {
  const plan = planRotation(HINT, [
    { quote: '七点五十六，到点了该看锅了，我先占位', score: 88, category: { cat: 'number', conf: 0.9 }, id: 'x1' },
    { quote: '随便一句没类别的话', score: 90, category: { cat: 'other', conf: 0.2 }, id: 'x2' }
  ], { maxSwap: 2 });
  assert.equal(plan.swapped.length, 1);
  assert.equal(plan.swapped[0].label, '拿具体数字顶回去');
  assert.equal(plan.picks[0].quote, '你刚说吃饱了，转头又发碗白米饭，到底饿不饿', '未命中的槽位保持原句');
  assert.ok(plan.skipped.some((s) => s.why.includes('类别不明')));
});

t('planRotation 中置信短句不换（教学价值不足）', () => {
  const plan = planRotation(HINT, [
    { quote: '进你肚的那半我认', score: 88, category: { cat: 'pushForward', conf: 0.7 }, id: 'y1' }
  ], { maxSwap: 2 });
  assert.equal(plan.swapped.length, 0);
  assert.ok(plan.skipped.some((s) => s.why.includes('置信度不足')));
});

t('planRotation 遵守 maxSwap，不重复替换同一槽位', () => {
  const plan = planRotation(HINT, [
    { quote: '七点五十六，到点了该看锅了', score: 90, category: { cat: 'number', conf: 0.9 }, id: 'n1' },
    { quote: '八点整，锅边那位置我坐了', score: 89, category: { cat: 'number', conf: 0.9 }, id: 'n2' },
    { quote: '这也算我的锅？', score: 88, category: { cat: 'shortAsk', conf: 0.9 }, id: 'n3' }
  ], { maxSwap: 2 });
  assert.equal(plan.swapped.length, 2);
  assert.equal(new Set(plan.swapped.map((s) => s.label)).size, 2);
});

t('classifyCategory 数字/短反问/字面推歪各有归属', () => {
  assert.equal(classifyCategory('五点？我八点都起不来', CTX).cat, 'number');
  assert.equal(classifyCategory('白板也要发我一份？', CTX).cat, 'shortAsk');
  assert.equal(classifyCategory('锅底那块我先占了啊', CTX).cat, 'pushForward');
});

t('bigrams 去标点且只取相邻两字', () => {
  assert.equal(bigrams('锅底，我先占').size, 4);
  assert.ok(bigrams('锅底，我先占').has('锅底'));
});

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
