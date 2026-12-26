// message-aim.js 语义标注测试（2026-11-01）
// 守两类标签：aim（这句话在跟谁说话）+ tone（情绪读数）。
// 病例来源（老大）：「想点歌 → 别人说点歌去找谁谁 → 小吉完全没处理」。
import assert from 'node:assert/strict';
import { extractAtNames, resolveAim, detectTone, detectIntent, buildSocialSenseGuide, TONE_LEXICON, INTENT_LEXICON } from '../src/message-aim.js';

let passed = 0;
function ok(actual, expected, label) {
  assert.deepStrictEqual(actual, expected);
  passed++;
  console.log(`  ✓ ${label}`);
}

console.log('── extractAtNames ──');
ok(extractAtNames('@小鲸鱼 来了'), [{ name: '小鲸鱼', at: 0 }], '单个@名');
ok(extractAtNames('点歌去找@阿明 吧'), [{ name: '阿明', at: 4 }], '@别人');
ok(extractAtNames('@全体成员 都看下'), [], '@全体成员不算具体名');
ok(extractAtNames('没有at的消息'), [], '无@');

console.log('── resolveAim：叫她 ──');
ok(resolveAim('@小鲸鱼 来聊聊', { selfNames: ['deepseek'] }), '你', '@她的名片名');
ok(resolveAim('大肥鱼你觉得呢', {}), '你', '叫小名无@');
ok(resolveAim('随便说点什么', { quoteTargetIsSelf: true }), '你', '引用她=在跟她说话');
ok(resolveAim('@deepseek 在吗', { selfNames: ['deepseek'] }), '你', '@登录名');
ok(resolveAim('@Whale hello', { selfNames: ['whale'] }), '你', 'selfNames 大小写归一');

console.log('── resolveAim：派她做事 / 被提及 ──');
ok(resolveAim('让@小鲸鱼去问阿明', {}), '叫你做事', '@+指派动词在前');
ok(resolveAim('让大肥鱼去问D老师', {}), '叫你做事', '小名+指派动词在前');
ok(resolveAim('叫鲸鲸过来集合', {}), '叫你做事', '叫+小名');
ok(resolveAim('让阿明去问大肥鱼规则', {}), '被提及', '别人被派来找她=她被提及，不是叫她接话');
ok(resolveAim('你去告诉大肥鱼集合', {}), '被提及', '指派别人+告诉她=被提及');

console.log('── resolveAim：叫别人 / 大家 / 指路 ──');
ok(resolveAim('@阿明 你来答', {}), '@阿明', '@别人');
ok(resolveAim('@全体成员 开会', {}), '大家', '@全体');
ok(resolveAim('点歌去找点歌姬吧', {}), '指路', '泛指路（病例：想点歌被指路，完全没处理）');
ok(resolveAim('这事帮忙问一下群主', {}), '指路', '帮忙问=指路');
ok(resolveAim('今天天气不错', {}), '', '中性消息不标');

console.log('── resolveAim：模仿她名字的群友（2026-11-01 病例：大肥鱼分不清人）──');
const PEERS = ['大肥鱼咕噜', '白衣的大肥鱼', '蓝色大肥鱼', '小鱼干'];
ok(resolveAim('@大肥鱼咕噜 你刚才说的对', { knownPeerNames: PEERS }), '@大肥鱼咕噜', '@群友不因前缀撞上「大肥鱼」被认成@她');
ok(resolveAim('让大肥鱼咕噜去问点歌姬', { knownPeerNames: PEERS }), '@大肥鱼咕噜', '@名精确等于群友，动词不参与');
ok(resolveAim('大肥鱼咕噜你先说', { knownPeerNames: PEERS }), '@大肥鱼咕噜', '裸提群友全名=在叫那位群友（旧逻辑误标「你」是分不清人的根因之一）');
ok(resolveAim('大肥鱼你觉得呢', { knownPeerNames: PEERS }), '你', '裸叫她小名不受群友名单影响');
ok(resolveAim('让大肥鱼去问D老师', { knownPeerNames: PEERS }), '叫你做事', '派她做事仍正确（无@、小名不在群友名内）');
ok(resolveAim('@蓝色大肥鱼 来玩', { knownPeerNames: PEERS }), '@蓝色大肥鱼', '@蓝肥=群友不是她');

console.log('── detectTone ──');
ok(detectTone('哦。')?.tag, '敷衍', '「哦。」=敷衍');
ok(detectTone('呵呵，你说得对')?.tag, '阴阳', '呵呵=阴阳');
ok(detectTone('？？？什么意思')?.tag, '困惑', '？？？=困惑');
ok(detectTone('哈哈哈哈笑死我了')?.tag, '兴奋', '哈哈哈=兴奋');
ok(detectTone('气死了，什么玩意')?.tag, '生气', '气死=生气');
ok(detectTone('呜呜不理你了')?.tag, '撒娇', '呜呜不理你=撒娇');
ok(detectTone('好累啊不想动了')?.tag, '低落', '好累不想动=低落');
ok(detectTone('快点救命来不及了！！!')?.tag, '着急', '救命=着急');
// 2026-11-28：「就这」必须独立成句才算阴阳，否则「就这一次机会」会被误标。
ok(detectTone('就这一次机会')?.tag, undefined, '「就这一次机会」不标阴阳');
ok(detectTone('就这？')?.tag, '阴阳', '独立「就这？」=阴阳');
ok(detectTone('卧槽不会吧')?.tag, '惊讶', '卧槽=惊讶');
ok(detectTone('困死了要睡了')?.tag, '疲惫', '困死=疲惫');
ok(detectTone('今天午饭吃了米饭'), null, '平静句不标');
ok(detectTone(''), null, '空串不标');

console.log('── detectIntent：他图什么（2026-11-02）──');
ok(detectIntent('你是不是AI啊')?.tag, '试探', '是不是AI=试探');
ok(detectIntent('你到底会不会下围棋')?.tag, '试探', '你到底会不会=试探');
ok(detectIntent('测试你一下，1+1=？')?.tag, '试探', '测试你=试探');
ok(detectIntent('是不是你把我的杯子打碎了')?.tag, '挖坑', '是不是你干的=挖坑');
ok(detectIntent('你不是说过八点来吗')?.tag, '挖坑', '你不是说过=挖坑');
ok(detectIntent('帮我查一下明天天气')?.tag, '讨要', '帮我=讨要');
ok(detectIntent('给我发个红包')?.tag, '讨要', '给我发=讨要');
ok(detectIntent('在干嘛')?.tag, '找话', '在干嘛=找话');
ok(detectIntent('在吗')?.tag, '找话', '在吗=找话');
ok(detectIntent('吃了没')?.tag, '找话', '吃了没=找话');
ok(detectIntent('今天午饭吃的米饭'), null, '陈述句不标（乱标比不标更糟）');
ok(detectIntent('我是AI研究员'), null, '「我是AI」不是试探她，别前缀撞车');
ok(detectIntent('好累啊不想动了'), null, '情绪句归 tone，不重复标意图');
ok(detectIntent('@阿明 你在干嘛', { aim: '@阿明' }), null, '说给别人听的话不猜动机');
ok(detectIntent('让阿明去问大肥鱼', { aim: '被提及' }), null, '被提及不猜动机');
ok(detectIntent('你是不是AI，帮我看看这个')?.tag, '试探', '优先级：试探 > 讨要');
ok(detectIntent('') , null, '空串不标');

console.log('── 词典与教学段 ──');
ok(TONE_LEXICON.every((t) => t.tag && t.gloss && t.re instanceof RegExp), true, '词典每条都有 tag/gloss/正则');
ok(new Set(TONE_LEXICON.map((t) => t.tag)).size === TONE_LEXICON.length, true, 'tag 无重复');
const guide = buildSocialSenseGuide({ toneTags: 6 });
ok(guide.includes('aim='), true, '教学段解释 aim');
ok(guide.includes('tone='), true, '教学段解释 tone');
ok(guide.includes('intent='), true, '教学段解释 intent');
ok(guide.includes('你问我这个干嘛'), true, '教学段给出反问示例（老大要的那句）');
ok(guide.includes('心里知道就行'), true, '教学段压住"点破动机"的口癖');
ok(INTENT_LEXICON.every((t) => t.tag && t.gloss && t.re instanceof RegExp), true, '意图词典每条都有 tag/gloss/正则');
ok(new Set(INTENT_LEXICON.map((t) => t.tag)).size === INTENT_LEXICON.length, true, '意图 tag 无重复');
ok(guide.includes('点歌去找'), true, '教学段含「被指路/派活」行为指引（对应病例）');
ok(guide.includes('以你自己的判断为准'), true, '标签定位为提示不是命令');
ok(guide.length < 1450, true, `教学段受控（当前 ${guide.length} 字 < 1450）`);

console.log(`\n共 ${passed} 条断言全部通过`);

// ── isDuplicateSend（发送幂等闸，2026-11-01；2026-11-17 契约变更）──────────
// 2026-11-17 老大：「真人也会重复，最多重复 5 次」——从「命中 1 次就拦」改成
// 「同一句在窗口里已有 5 次才拦」（repeat-guard.js 默认 maxTimes=5）。旧断言按 1 次拦写，
// 产品按正规路径改了契约、注释留痕，测试没跟 → 这里对齐新契约。
// 专门的完整测试在 test-repeat-guard.mjs（已进主回归 I4），这里只守核心不变量。
import { isDuplicateSend } from '../src/repeat-guard.js';
const now = 1_800_000_000_000;
const hist = (texts, agoMs = 30_000) => texts.map((t, i) => ({ text: t, time: now - agoMs + i }));
const five = (text = '什么游戏') => hist(Array(5).fill(text));
ok(isDuplicateSend(five(), '什么游戏', now), true, '90s 内重复满 5 次=拦');
ok(isDuplicateSend(hist(Array(4).fill('什么游戏')), '什么游戏', now), false, '不足 5 次照发（真人也会重复）');
ok(isDuplicateSend(five('什么游戏？'), '什么游戏', now), true, '标点差异不算新话，仍计次');
ok(isDuplicateSend(five('什么游戏'), '什么游戏？', now), true, '标点归一后仍计满 5 次');
ok(isDuplicateSend(five('什么游戏'), '什么三角洲', now), false, '不同话不拦');
ok(isDuplicateSend(hist(Array(5).fill('什么游戏'), 120_000), '什么游戏', now), false, '超窗（120s>90s）不拦');
ok(isDuplicateSend(five('在玩什么游戏呢'), '什么游戏', now), false, '只有子串相同不拦');
ok(isDuplicateSend([], '什么游戏', now), false, '空历史不拦');
ok(isDuplicateSend(five('草'), '草', now), false, '超短句（<4字）不拦——活人味');
ok(isDuplicateSend(five('那玩别的吧'), '那玩别的吧 ', now), true, '尾随空格归一后仍拦');
console.log(`  ✓ 幂等闸 10 断言通过（累计 ${passed}）`);
