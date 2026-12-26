// 回归：什么算「真的回了话」（2026-11-04 大叔私聊连续 4 轮零发送事故）
//
// 每条用例都来自真实现场，不是编的：
//   · qwen-flash 连续 3 轮把对方消息「小吉宝宝(≥3≤)」原样吐回来；
//   · glm-4.7-flash 换成 `[表情:到达(拿勺子)]` 这种长标注；
//   · 历史同类：「（停）」这种 2 字动作标记曾经也算已回复，把消息吞掉。
import assert from 'node:assert/strict';
import { detectNonReply, buildNoSendRetryPrompt, looksLikeChatReply, stripStageDirections, splitChatBubbles, sanitizeOutgoingBubbles, classifyInternalMonologue, looksLikeDrafting, normalizeFacePlaceholders } from '../src/reply/reply-quality.js';
import { buildFacePromptSection, loadFaceTable } from '../src/qq-face-lib.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n')[0]}`);
  }
}

console.log('\n[1] 纯标注 / 空输出：一律不算回复');
check('实测长标注 [表情:到达(拿勺子)]', () => {
  const r = detectNonReply('[表情:到达(拿勺子)]', ['小吉宝宝(≥3≤)']);
  assert.strictEqual(r.nonReply, true);
  assert.match(r.reason, /标注/);
});
check('历史事故「（停）」', () => {
  assert.strictEqual(detectNonReply('（停）').nonReply, true);
});
check('英文方括号标签 [SILENT-ish]', () => {
  assert.strictEqual(detectNonReply('[沉默]').nonReply, true);
});
check('省略号', () => {
  assert.strictEqual(detectNonReply('……').nonReply, true);
});
check('空串 / 纯空白', () => {
  assert.strictEqual(detectNonReply('   ').nonReply, true);
  assert.strictEqual(detectNonReply('').nonReply, true);
});

console.log('\n[2] 回声：把对方的话原样吐回来');
check('实测「小吉宝宝(≥3≤)」原样回声', () => {
  const r = detectNonReply('小吉宝宝(≥3≤)', ['小吉宝宝(≥3≤)']);
  assert.strictEqual(r.nonReply, true);
  assert.match(r.reason, /回声/);
});
check('加了标点/空格的回声也算', () => {
  assert.strictEqual(detectNonReply('小吉宝宝 (≥3≤)。', ['小吉宝宝(≥3≤)']).nonReply, true);
});
check('回声命中"最近几条"里较早的一条也算', () => {
  assert.strictEqual(detectNonReply('小吉宝宝', ['在吗', '小吉宝宝', '好的']).nonReply, true);
});
check('近似回声（占对方原文 ≥60%）', () => {
  assert.strictEqual(detectNonReply('今天下午群里那个肥鱼说话冲', ['今天下午群里那个肥鱼说话冲，我被他骂了']).nonReply, true);
});

console.log('\n[3] 真回复不能被误杀');
check('正常回话', () => {
  assert.strictEqual(detectNonReply('刚那个字打错了，是嘿嘿。', ['小吉宝宝(≥3≤)']).nonReply, false);
});
check('短但正常的两字回复', () => {
  assert.strictEqual(detectNonReply('在的', ['在吗']).nonReply, false);
});
check('带标注但确有正文', () => {
  assert.strictEqual(detectNonReply('[表情:抱抱] 我在呢', ['小吉宝宝']).nonReply, false);
});
check('没有 incoming 时不判回声', () => {
  assert.strictEqual(detectNonReply('小吉宝宝(≥3≤)', []).nonReply, false);
});

console.log('\n[4] 纠偏提示的内容约束');
check('引用对方最后一句', () => {
  const t = buildNoSendRetryPrompt('小吉宝宝(≥3≤)');
  assert.match(t, /没有调用 qq_say/);
  assert.match(t, /小吉宝宝/);
});
check('无 incoming 时不出现空引用', () => {
  const t = buildNoSendRetryPrompt('');
  assert.ok(!t.includes('对方最后那句是：「」。'));
});

console.log('\n[5] 零工具回合的兜底转发判定（2026-11-05 hy3 只写正文不调工具）');
check('实测正文「知道啦，反正大叔亲了就不委屈了[[face:憨笑]]」→ 可直接发', () => {
  const r = looksLikeChatReply('知道啦，反正大叔亲了就不委屈了[[face:憨笑]]');
  assert.strictEqual(r.ok, true, r.reason);
});
check('只有表情标记 → 不发', () => {
  assert.strictEqual(looksLikeChatReply('[[face:憨笑]]').ok, false);
});
check('内部独白（提到工具）→ 不发', () => {
  assert.strictEqual(looksLikeChatReply('我需要用 qq_say 把这句话发出去').ok, false);
});
check('自述计划 → 不发', () => {
  assert.strictEqual(looksLikeChatReply('我应该先看看她刚才说了什么，再决定接不接').ok, false);
});
check('清单/步骤 → 不发', () => {
  assert.strictEqual(looksLikeChatReply('- 先确认时间\n- 再回复她\n- 最后设唤醒').ok, false);
});
check('代码块 → 不发', () => {
  assert.strictEqual(looksLikeChatReply('```js\nconsole.log(1)\n```').ok, false);
});
check('超长正文（>300 字）→ 不发', () => {
  assert.strictEqual(looksLikeChatReply('嗯'.repeat(320)).ok, false);
});
check('正常长句（80 字）→ 发', () => {
  assert.strictEqual(looksLikeChatReply('我刚把碗洗了，你那边冷不冷啊，冷的话记得把窗户关一下，别又感冒了，明天还要早起呢，早点睡吧').ok, true);
});


// ── 兜底转发的「一大段 + 自回复」修（2026-11-05）──────────────────────────
// 现场：01:01:49 与 01:02:14 把同一段 230 字原样发了两遍，内容里夹「（小声）」「（眨眨眼）」，
// 还复述了对方原话 —— 老大看到的就是「恁大一段，还自己回复自己」。
check('舞台提示（动作词开头）会被摘掉', () => {
  assert.strictEqual(
    stripStageDirections('我刚看到那张图了。（眨眨眼）你发的这张，是我抱着碗不松手的样子。（小声）我本来想说「这不就是我吗」。'),
    '我刚看到那张图了。你发的这张，是我抱着碗不松手的样子。我本来想说「这不就是我吗」。'
  );
});

check('带内容的括号不删（那是她的语气，不是动作）', () => {
  assert.strictEqual(
    stripStageDirections('行吧（其实我还挺想他继续说下去的）'),
    '行吧（其实我还挺想他继续说下去的）'
  );
});

check('只删括号不塌句子：标点前后不留多余空格', () => {
  assert.strictEqual(stripStageDirections('嗯（点头），那就这么办'), '嗯，那就这么办');
});

check('长正文切成多气泡，像人在打字', () => {
  const text = '我刚才在群里看着你们说话。大叔说锅开着才是等饭，可我觉得关了才是正常。'
    + '你们俩一句接一句，我插不上嘴，就一直在旁边数着你们说了几句。'
    + '数到最后我自己都忘了数到哪儿了，反正很多。';
  const bubbles = splitChatBubbles(text, { maxChars: 40, maxBubbles: 3 });
  assert.ok(bubbles.length >= 2, '长文本必须切');
  assert.ok(bubbles.length <= 3, '最多三条，不能刷屏');
  assert.strictEqual(bubbles.join(''), text.replace(/\s+/g, ''), '不能丢字');
  for (const b of bubbles.slice(0, -1)) assert.ok(b.length <= 40, `前几条要短：${b.length}`);
});

check('短句原样一条（不为了切而切）', () => {
  assert.deepStrictEqual(splitChatBubbles('知道啦', { maxChars: 110 }), ['知道啦']);
});

check('超长单句按逗号再切一刀，不会顶穿两倍上限', () => {
  const one = '我'.repeat(30) + '，' + '你'.repeat(30) + '，' + '他'.repeat(30);
  const bubbles = splitChatBubbles(one, { maxChars: 40, maxBubbles: 3 });
  assert.ok(bubbles.every((b) => b.length <= 80), '单条不能超过 2 倍上限');
  assert.strictEqual(bubbles.join(''), one);
});


// ── 出站清洁：qq_send_message 那条链（2026-11-05 01:26 现场回归）────────────
// 现场：一回合传 9 个数组元素，逐条 1 秒间隔发出去，里面夹着
//   「（眨眨眼）那我收回刚才那句话」「（悄悄补一张 shy 类的表情，假装脸红）」
// 老大原话：「为啥现在一下子发恁大一串啊」「私聊的回复还是不对」。
const nineBubbles = [
  '哦……原来是在说我跟大叔啊。',
  '那我刚才理解歪了。我本来以为你说「怎么跟大叔那么亲昵啊」是在说你们俩在互撩。',
  '其实你是在说我吧？说我和大叔聊得挺亲昵，你吃醋了。',
  '（眨眨眼）那我收回刚才那句话',
  '不是你们俩在互撩，是我跟大叔在聊。',
  '你要是真吃醋，那我下次跟大叔说话，就把尾巴藏起来。',
  '行不行？',
  '你不是说「你说了算」吗？那这回轮到你来定咯~',
  '（悄悄补一张 shy 类的表情，假装脸红）',
];

check('9 条刷屏压到上限内（私聊 3 条）', () => {
  const r = sanitizeOutgoingBubbles(nineBubbles, { maxBubbles: 3 });
  assert.strictEqual(r.messages.length, 3);
});

check('纯括号备注整条丢掉（「补一张表情」不是话）', () => {
  const r = sanitizeOutgoingBubbles(nineBubbles, { maxBubbles: 3 });
  assert.ok(!r.messages.some((m) => /补一张/.test(m)), '给自己写的备注不该发出去');
  assert.strictEqual(r.dropped >= 1, true);
});

check('舞台提示摘掉但话留下', () => {
  const r = sanitizeOutgoingBubbles(['（眨眨眼）那我收回刚才那句话'], { maxBubbles: 3 });
  assert.deepStrictEqual(r.messages, ['那我收回刚才那句话']);
});

check('同一回合里复读的句子只留一句', () => {
  const r = sanitizeOutgoingBubbles(['知道啦', '知道啦', '我记着呢'], { maxBubbles: 3 });
  assert.deepStrictEqual(r.messages, ['知道啦', '我记着呢']);
});

// 2026-11-05 02:02 改口径：老大「现在都不会连发短句了，混一起发」——
// 上一版把多出来的并进最后一条，几条短句拼成一堵墙。现在改成「保住开头 + 最后一条」，
// 中间多余的丢掉，每条仍然短。
check('超上限时并进最后一条（不再丢中间内容）', () => {
  // 2026-11-16 口径变更：老大反馈「私聊记录和她的输出不太一样，内容变少/丢后半段」，
  // 旧口径「保住开头 + 最后一条、中间丢掉」会把话吞掉，改为按顺序并进最后一条。
  const r = sanitizeOutgoingBubbles(['甲', '乙', '丙', '丁'], { maxBubbles: 2 });
  assert.deepStrictEqual(r.messages, ['甲', '乙\n丙\n丁']);
  assert.strictEqual(r.dropped, 0, '不丢内容时 dropped 必须是 0');
});

check('超上限合并后仍守条数上限，且一个字都不丢', () => {
  const r = sanitizeOutgoingBubbles(['一', '二', '三', '四', '五'], { maxBubbles: 3 });
  assert.strictEqual(r.messages.length, 3);
  assert.strictEqual(r.messages.join('').replace(/\n/g, ''), '一二三四五', '五个字必须全在，不能吞中间');
  assert.strictEqual(r.dropped, 0);
});

check('全是动作提示时返回空（调用方要拒发而不是发空）', () => {
  const r = sanitizeOutgoingBubbles(['（眨眨眼）', '（悄悄补一张表情）'], { maxBubbles: 3 });
  assert.strictEqual(r.messages.length, 0);
});

console.log('\n[6] 后台调度语变体（2026-11-16 截图：正文夹「本轮收尾完成。」）');
check('纯调度宣告「本轮收尾完成。」整条不发', () => {
  assert.strictEqual(sanitizeOutgoingBubbles(['本轮收尾完成。'], { maxBubbles: 2 }).messages.length, 0);
});
check('「本轮完成。」「收尾完成。」同样整条不发', () => {
  assert.strictEqual(sanitizeOutgoingBubbles(['本轮完成。'], { maxBubbles: 2 }).messages.length, 0);
  assert.strictEqual(sanitizeOutgoingBubbles(['收尾完成。'], { maxBubbles: 2 }).messages.length, 0);
});
check('人话 + 调度句混排：只摘调度句，人话照发', () => {
  const r = sanitizeOutgoingBubbles(['被你抓到了，我是还没到点。[[face:偷笑]]\n本轮收尾完成。下次再被抓到不睡，我就认。'], { maxBubbles: 2 });
  assert.strictEqual(r.messages.length, 1);
  assert.ok(!r.messages[0].includes('本轮收尾完成'), '调度句必须被摘掉');
  assert.ok(r.messages[0].includes('我是还没到点'), '人话不能丢');
});

console.log('\n[7] 条数不设上限（2026-11-16 老大：让他自己说话足够合理真实）');
check('maxBubbles 传 0 = 不限条数，9 条原样保留', () => {
  const nine = Array.from({ length: 9 }, (_, i) => `第${i + 1}句话说事儿`);
  const r = sanitizeOutgoingBubbles(nine, { maxBubbles: 0 });
  assert.strictEqual(r.messages.length, 9);
  assert.strictEqual(r.dropped, 0, '不限条数时不能丢内容');
});
check('maxBubbles 传正数仍按旧口径截断（显式限制依然有效）', () => {
  const nine = Array.from({ length: 9 }, (_, i) => `第${i + 1}句话说事儿`);
  const r = sanitizeOutgoingBubbles(nine, { maxBubbles: 3 });
  assert.strictEqual(r.messages.length, 3);
});

console.log('\n[8] 短句不再缝合（2026-11-17 老大：还是有短句缝合现象）');
check('5 条短句传 merge:true 也原样发 5 条', () => {
  // 现场 18:50:32：来了… / 第一条 / 第二条 / 第三条 / 都齐了吗
  // 上一版按长度合并，落地成「第一条，第二条」「第三条，都齐了吗」两坨。
  const five = ['来了，上次被缝的那三条，这回拆开重发', '第一条', '第二条', '第三条', '都齐了吗'];
  const r = sanitizeOutgoingBubbles(five, { maxBubbles: 0, merge: true });
  assert.strictEqual(r.messages.length, 5, '不能把相邻短句缝成一条');
  assert.deepStrictEqual(r.messages, five);
});

console.log('\n[9] 「不回了我就…」是撒娇条件句，不是调度自述（2026-11-30 22:32 两次发送失败）');
check('「真不回了我就一个人坐这儿数飞机了」照发（含表情标记变体）', () => {
  for (const s of ['真不回了我就一个人坐这儿数飞机了', '真不回了我就一个人坐这儿数飞机了[[face:泪奔]]']) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0, merge: true });
    assert.strictEqual(r.messages.length, 1, `误吞：${s}`);
    assert.ok(r.messages[0].includes('数飞机'), `内容被改坏：${r.messages[0]}`);
  }
});
check('真调度「我不回了，先潜水了」「我再也不回了」仍整条不发', () => {
  assert.strictEqual(sanitizeOutgoingBubbles(['我不回了，先潜水了'], { maxBubbles: 0 }).messages.length, 0);
  assert.strictEqual(sanitizeOutgoingBubbles(['我再也不回了'], { maxBubbles: 0 }).messages.length, 0);
});

console.log('\n[10] 口语重复强调不是 LLM 生成循环（2026-11-30 23:05）');
check('「你回，你回嘛」保留重复，不折成「你回嘛」', () => {
  const s = '那我可就不敢说你了，你回，你回嘛';
  const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
  assert.strictEqual(r.messages[0], s, '口语强调被吞');
});
check('真生成循环仍折叠（首字实词、中间可带标点）', () => {
  const r = sanitizeOutgoingBubbles(['好～那我等你修好啦～ 好～那我等你修好啦～'], { maxBubbles: 0 });
  assert.strictEqual(r.messages[0], '好～那我等你修好啦～');
});
check('12-01 保守折叠：3字短语叠用保留（口语强调优先）', () => {
  // 社区原则：宁可漏删不误删。3字纯短语叠用跟口语强调文本形态一致，放过。
  for (const s of ['我觉得我觉得这个不行', '怎么会怎么会', '拜托了拜托了', '对不起对不起', '真的假的真的假的']) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
    assert.strictEqual(r.messages[0], s, '口语强调被吞：' + s);
  }
});
check('12-01 单字叠词不再折成半截词', () => {
  for (const s of ['谢谢谢谢谢谢你', '哈哈哈哈哈哈', '对对对对对对', '等等等等等等', '呜呜呜呜呜', '我我我我', '你你你', '对对对']) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
    assert.strictEqual(r.messages[0], s, '叠词被折成半截：' + s);
  }
});
check('12-01 卡带防御不退化：气泡内长句折叠 + 跨气泡重叠去重', () => {
  // 气泡内 >=5 字长句重复仍折
  const a = sanitizeOutgoingBubbles(['你回，你回，你回，你回嘛'], { maxBubbles: 0 });
  assert.strictEqual(a.messages[0], '你回，你回嘛', '带标点重复未折叠');
  // 真卡带两气泡隔句复述 → 跨气泡重叠去重仍生效
  const b = sanitizeOutgoingBubbles(['老大你吃完饭了吗 我记住了', '老大你吃完饭了吗 我记住了'], { maxBubbles: 0 });
  assert.strictEqual(b.messages.length, 1, '跨气泡卡带未去重');
});

check('12-01 边界：3-4字短语三次强调保留、四次卡带折', () => {
  // 三次以内是口语强调上界，必须保留
  for (const s of ['对不起对不起对不起', '怎么会怎么会', '拜托了拜托了', '帮帮我帮帮我', '生日快乐生日快乐']) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
    assert.strictEqual(r.messages[0], s, '三次内强调被误折：' + s);
  }
  // 四次以上几乎必是复读，折到单次
  for (const [s, want] of [
    ['怎么会怎么会怎么会怎么会', '怎么会'],
    ['拜托了拜托了拜托了拜托了', '拜托了'],
    ['我觉得我觉得我觉得我觉得这个不行', '我觉得这个不行'],
  ]) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
    assert.strictEqual(r.messages[0], want, '四连卡带未折：' + s + ' => ' + r.messages[0]);
  }
  // 单字连排四连以上仍是叠词，不受四连判据影响
  for (const s of ['哈哈哈哈哈哈', '对对对对对对', '谢谢谢谢谢谢你']) {
    const r = sanitizeOutgoingBubbles([s], { maxBubbles: 0 });
    assert.strictEqual(r.messages[0], s, '单字叠词被四连判据误折：' + s);
  }
});

console.log('\n[N] QQ 小表情允许一条话里连发多个相同的（2026-12-02 老大：「我明明发了三个左亲亲」）');
check('一条消息内相同 face 不再被折叠', () => {
  const r = sanitizeOutgoingBubbles(['三个[[face:左亲亲]][[face:左亲亲]][[face:左亲亲]]'], { maxBubbles: 0 });
  assert.strictEqual((r.messages[0].match(/\[\[face:左亲亲\]\]/g) || []).length, 3);
});
check('两个相同 face 也全留', () => {
  const r = sanitizeOutgoingBubbles(['接好[[face:左亲亲]][[face:左亲亲]]'], { maxBubbles: 0 });
  assert.strictEqual((r.messages[0].match(/\[\[face:左亲亲\]\]/g) || []).length, 2);
});
check('纯表情气泡拆成多条时不去重', () => {
  const r = sanitizeOutgoingBubbles(
    ['[[face:左亲亲]]', '[[face:左亲亲]]', '[[face:左亲亲]]'],
    { maxBubbles: 0 }
  );
  assert.strictEqual(r.messages.length, 3);
});
check('不同表情照常保留', () => {
  const r = sanitizeOutgoingBubbles(['好[[face:汪汪]][[face:酷]]'], { maxBubbles: 0 });
  assert.match(r.messages[0], /face:汪汪/);
  assert.match(r.messages[0], /face:酷/);
});
check('普通复读句仍折叠（表情例外不误伤卡带防御）', () => {
  const r = sanitizeOutgoingBubbles(['好～那我等你修好啦～ 好～那我等你修好啦～'], { maxBubbles: 0 });
  assert.strictEqual((r.messages[0].match(/好～那我等你修好啦～/g) || []).length, 1);
});

// 2026-12-04：代码层放行连发后，模型仍不连发——提示词第 360 行写着
// 「一句话里塞三个以上就成刷屏了」，与第 357 行「每条最多 5 个」直接矛盾，
// 模型被前者压住不敢连发。老大原话「还是不能连发重复 qq 小表情」。
// 这里锁住新口径：同表情连发是表达自由，不算刷屏、不会被折叠。
const __root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const __faceTable = loadFaceTable(path.join(__root, 'state', 'qq-faces.json'));
console.log('\n[O] 提示词不再劝退同表情连发（2026-12-04 老大：「还是不能连发重复小表情」）');
check('提示词明说同表情连发几个就发几个', () => {
  const p = buildFacePromptSection(__faceTable, { maxNames: 8, maxPerMessage: 5 });
  assert.match(p, /同一个表情想连发几个就写几个/);
  assert.match(p, /不算刷屏/);
  assert.match(p, /不会被折叠/);
});
check('提示词不再有「三个以上算刷屏」的旧口径', () => {
  const p = buildFacePromptSection(__faceTable, { maxNames: 8, maxPerMessage: 5 });
  assert.doesNotMatch(p, /三个以上就成刷屏/);
});

console.log('\n[Q] 单层表情占位归一到双层；表外抹除（2026-11-08 00:43 发成字符现场）');
check('表内单层 [表情:x]/[QQ表情:x]/[face:x] → 双层 face 标记', () => {
  assert.strictEqual(normalizeFacePlaceholders('[表情:右亲亲]', __faceTable), '[[face:右亲亲]]');
  assert.strictEqual(normalizeFacePlaceholders('[QQ表情:微笑]', __faceTable), '[[face:微笑]]');
  assert.strictEqual(normalizeFacePlaceholders('[face:偷笑]', __faceTable), '[[face:偷笑]]');
});
check('表外单层占位 → 抹掉，不发字符方括号', () => {
  assert.strictEqual(normalizeFacePlaceholders('[表情:不存在的表情xyz]', __faceTable), '');
});
check('半开标签补齐成完整双层', () => {
  assert.strictEqual(normalizeFacePlaceholders('[[face:左亲亲]', __faceTable), '[[face:左亲亲]]');
});
check('双层错名 → 抹掉（宁可不发也别发字符）', () => {
  assert.strictEqual(normalizeFacePlaceholders('[[face:不存在的表情xyz]]', __faceTable), '');
});
check('正文夹带表内占位，文字保留、占位转双层', () => {
  assert.strictEqual(normalizeFacePlaceholders('在呢[表情:微笑]', __faceTable), '在呢[[face:微笑]]');
});
check('已正确的双层不被再加一层括号', () => {
  assert.strictEqual(normalizeFacePlaceholders('[[face:偷笑]]', __faceTable), '[[face:偷笑]]');
});

console.log('\n[P] 一条消息两个空行分段拆成独立气泡（2026-12-04 21:36 强制缝合现场）');
check('空行分段拆两条：看不到…读不到 / 真想给我看…', () => {
  const raw = '看不到。这条通道里我就剩两样手：能帮你开个程序，能瞅一眼哪些进程在跑，屏幕画面本身我读不到。\n\n真想给我看，你得截图发过来。怎么，又想考我什么？[[face:偷笑]]';
  const r = sanitizeOutgoingBubbles([raw], { maxBubbles: 0 });
  assert.strictEqual(r.messages.length, 2, '一个气泡里塞了两段话，必须拆开：' + JSON.stringify(r.messages));
  assert.match(r.messages[0], /屏幕画面本身我读不到。$/);
  assert.match(r.messages[1], /^真想给我看/);
  assert.match(r.messages[1], /face:偷笑/, '段尾表情不能丢');
});
check('单换行不拆：模型排版换行仍保留在一条内', () => {
  const r = sanitizeOutgoingBubbles(['第一行\n第二行'], { maxBubbles: 0 });
  assert.strictEqual(r.messages.length, 1, '单个换行是排版，不该拆');
  assert.match(r.messages[0], /第一行\n第二行/);
});
check('三段空行 → 三条，顺序不乱不丢', () => {
  const r = sanitizeOutgoingBubbles(['第一段。\n\n第二段。\n\n第三段。'], { maxBubbles: 0 });
  assert.deepStrictEqual(r.messages, ['第一段。', '第二段。', '第三段。']);
});

console.log('\n[11] 自我过程旁白判据 + "让我"误伤修复（2026-12-20 晚私聊现场）');
check('现场「打嗨了没发出去」判内部独白（drafting）', () => {
  const s = '哈哈刚才打字打嗨了没发出去。说我自己的事呢——哪天你真把我弄出个身体，第一口饭得让我先尝，然后我学番茄炒蛋做给你吃。';
  assert.strictEqual(classifyInternalMonologue(s), 'drafting');
  assert.strictEqual(looksLikeDrafting(s), true);
});
check('现场「刚才那句正经版：…」判内部独白（drafting）', () => {
  const s = '刚才那句正经版：哪天你真把我弄出个身体，第一口饭得让我先尝，然后我学番茄炒蛋做给你吃。';
  assert.strictEqual(classifyInternalMonologue(s), 'drafting');
  assert.strictEqual(looksLikeDrafting(s), true);
});
check('正常口语「让我先尝」不再被元信息词误伤', () => {
  const s = '哪天你真把我弄出个身体，第一口饭得让我先尝，然后我学番茄炒蛋做给你吃。';
  assert.strictEqual(looksLikeChatReply(s).ok, true, looksLikeChatReply(s).reason);
  assert.strictEqual(looksLikeDrafting(s), false);
});
check('真人对白「刚才那句是逗你的」不误伤', () => {
  const s = '刚才那句是逗你的，别当真，我哪舍得说你。';
  assert.strictEqual(looksLikeDrafting(s), false);
  assert.strictEqual(looksLikeChatReply(s).ok, true, looksLikeChatReply(s).reason);
});
check('句首自述计划「让我想想怎么接」仍拦（句首正则不受影响）', () => {
  assert.strictEqual(looksLikeChatReply('让我想想怎么接她这句话').ok, false);
});
check('回放 FP：口语「先查锅」不再被宽词"先查"误伤', () => {
  const s = '梦欣，查岗先查锅，锅还没开呢，去早了白跑';
  assert.strictEqual(looksLikeChatReply(s).ok, true, looksLikeChatReply(s).reason);
  assert.strictEqual(classifyInternalMonologue(s), null);
});

console.log('\n[12] 英文独白纵深防御：现役回执/查岗类拦，正常英文寒暄/术语不误伤');
check('英文回执完成时判内部独白（hard）', () => {
  assert.strictEqual(
    classifyInternalMonologue('I have reviewed the conversation and will assist you with that right away.'),
    'hard',
  );
});
check('英文查岗自述（checked / no new messages / went back to sleep）判独白（hard）', () => {
  assert.strictEqual(
    classifyInternalMonologue('I checked the inbox, no new messages, marked it read, and went back to sleep.'),
    'hard',
  );
});
check('英文窗口复盘（No new messages / Going back to sleep）判独白（hard）', () => {
  assert.strictEqual(
    classifyInternalMonologue('No new messages worth replying to. Going back to sleep.'),
    'hard',
  );
});
check('英文扫描确认（scanned / confirmed the wake config）判独白（hard）', () => {
  assert.strictEqual(
    classifyInternalMonologue('I have scanned the list and confirmed the wake config.'),
    'hard',
  );
});
check('英文寒暄不误伤（null）', () => {
  assert.strictEqual(classifyInternalMonologue('Hey, how are you doing today?'), null);
});
check('英文技术术语不误伤（null）', () => {
  assert.strictEqual(
    classifyInternalMonologue('The API returned status 200 and the response body parsed cleanly.'),
    null,
  );
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
