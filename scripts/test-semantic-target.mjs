// 2026-11-17 语义误判修复的回归测试
// 核心：裸评价词（无聊/胖/恶心/笑死/可以的）没有指向时不算攻击她；
// 有指向时必须照旧判攻击——不能为了止损把真骂也放过去。
import { detectRoast, stripLeadingQuote } from '../src/roast-lib.js';
import { detectEmotionEvents } from '../src/emotion/emotion-lib.js';
import { classifyMessage } from '../src/affinity/affinity-lib.js';

let pass = 0, fail = 0;
const bad = [];

function isAttack(text) {
  const r = detectRoast(text);
  return r.types.length > 0;
}

function expectNoAttack(text, why) {
  const r = detectRoast(text);
  if (r.types.length === 0) { pass++; return; }
  fail++;
  bad.push(`✗ 不该判攻击：「${text}」→ ${r.types.join('/')} (${r.hitWords.join(',')}) ${why || ''}`);
}

function expectAttack(text, why) {
  const r = detectRoast(text);
  if (r.types.length > 0) { pass++; return; }
  fail++;
  bad.push(`✗ 必须判攻击：「${text}」却放过了 ${why || ''}`);
}

console.log('═══ 一、用户真实投诉场景（说自己在闷/在状态，不是骂她）═══');
expectNoAttack('无聊', '← 用户原话，找她聊天');
expectNoAttack('好无聊啊');
expectNoAttack('太无聊了');
expectNoAttack('无聊死了');
expectNoAttack('没事干好无聊');
expectNoAttack('没意思');
expectNoAttack('真没劲');
expectNoAttack('我胖了');
expectNoAttack('我最近胖了好多');
expectNoAttack('我在减肥');
expectNoAttack('我有点恶心');
expectNoAttack('我想吐');
expectNoAttack('今天好累');
expectNoAttack('郁闷');
expectNoAttack('好烦');
expectNoAttack('困死了');
console.log('  ── v2 补漏：同类裸词 ──');
expectNoAttack('无聊死了');
expectNoAttack('我在减肥');
expectNoAttack('我要减肥了');
expectNoAttack('烦死了今天');
expectNoAttack('我太笨了');
expectNoAttack('我是不是很蠢');
expectNoAttack('我智商不够用');
expectNoAttack('我今天好傻');
expectNoAttack('我怕了');
expectNoAttack('我有点怂');
expectNoAttack('我不服气');
expectNoAttack('我试试看');
expectNoAttack('我想消失一阵子');
expectNoAttack('我真是服了我自己');
expectNoAttack('我装的软件');
expectNoAttack('我演的小品');

console.log('═══ 二、说别的东西（电影/歌/衣服/天气）═══');
expectNoAttack('这歌真难听');
expectNoAttack('这衣服好土');
expectNoAttack('冷死了这天气');
expectNoAttack('这电影真无聊');
expectNoAttack('好尴尬啊刚才');
expectNoAttack('这游戏没意思');
console.log('  ── v2 补漏：说别的东西 ──');
expectNoAttack('这什么玩意');
expectNoAttack('这秤不准');
expectNoAttack('这天气真讨厌');
expectNoAttack('这破网真是服了');
expectNoAttack('这软件真垃圾');
expectNoAttack('这鱼真肥');

console.log('═══ 三、单纯笑 / 正常口语（不该当阴阳怪气）═══');
expectNoAttack('笑死我了');
expectNoAttack('乐了');
expectNoAttack('绷不住了');
expectNoAttack('可以的');
expectNoAttack('好样的');
expectNoAttack('果然如此');
expectNoAttack('我无语了');
expectNoAttack('下头');

console.log('═══ 四、真攻击必须照旧拦住（有第二人称指向）═══');
expectAttack('你真无聊', '有指向');
expectAttack('你太胖了', '有指向');
expectAttack('你恶心', '有指向');
expectAttack('你真没意思');
expectAttack('你什么玩意', '有指向');
expectAttack('你真笨');
expectAttack('你有病吧');
expectAttack('笑死，你也太蠢了', '组合攻击');
expectAttack('你这垃圾东西还挺好用', '用户确认的人身侮辱');
expectAttack('你就是个废物');
expectAttack('垃圾东西');
expectAttack('傻逼');
expectAttack('你是猪');
expectAttack('无语了你');
expectAttack('小吉你好笨');
expectAttack('机器人就是蠢');

console.log('═══ 五、情绪事件链路（detectEmotionEvents 返回数组）═══');
const typesOf = (t, opts) => detectEmotionEvents(t, opts).map((e) => e.type);

const t1 = typesOf('无聊', { sender: '老大', isOwner: true });
console.log(`  「无聊」→ [${t1.join(',') || '无'}] 含攻击=${t1.some((x) => x.startsWith('attack') || x === 'hurt_owner')}`);
if (t1.some((x) => x.startsWith('attack') || x === 'hurt_owner')) { fail++; bad.push('✗ 「无聊」仍记成攻击她'); } else { pass++; }
if (t1.includes('missed')) { pass++; } else { fail++; bad.push('✗ 「无聊」没记成被惦记（他来找她说话）'); }

for (const t of ['好无聊啊', '太无聊了', '无聊死了']) {
  const tt = typesOf(t, { sender: '老大', isOwner: true });
  if (tt.includes('missed')) { pass++; } else { fail++; bad.push(`✗ 「${t}」没记成被惦记`); }
}
const tMovie = typesOf('这电影真无聊', { sender: '老大', isOwner: true });
console.log(`  「这电影真无聊」→ [${tMovie.join(',') || '无'}]`);
if (tMovie.includes('missed') || tMovie.some((x) => x.startsWith('attack'))) {
  fail++; bad.push('✗ 「这电影真无聊」被误记（既不该惦记也不该攻击）');
} else { pass++; }

const t2 = typesOf('你真无聊', { sender: '老大', isOwner: true });
console.log(`  「你真无聊」→ [${t2.join(',') || '无'}]`);
if (t2.includes('hurt_owner')) { pass++; } else { fail++; bad.push('✗ 「你真无聊」丢了 hurt_owner（老大骂她该委屈）'); }

const t3 = typesOf('郁闷', { sender: '老大', isOwner: true });
console.log(`  「郁闷」→ [${t3.join(',') || '无'}] 含dismissive=${t3.includes('dismissive')}`);
if (t3.includes('dismissive')) { fail++; bad.push('✗ 「郁闷」仍被判 dismissive 敷衍'); } else { pass++; }

const t4 = typesOf('嗯', { sender: '老大', isOwner: true });
console.log(`  「嗯」→ [${t4.join(',') || '无'}] 含dismissive=${t4.includes('dismissive')}`);
if (t4.includes('dismissive')) { pass++; } else { fail++; bad.push('✗ 「嗯」的 dismissive 被误伤丢了'); }

const t5 = typesOf('这软件真垃圾', { sender: '老大', isOwner: true });
console.log(`  「这软件真垃圾」→ [${t5.join(',') || '无'}]`);
if (t5.some((x) => x.startsWith('attack') || x === 'hurt_owner')) { fail++; bad.push('✗ 说软件垃圾仍被记成骂她'); } else { pass++; }

console.log('═══ 六、好感账本链路：classifyMessage 不再误记攻击 ═══');
for (const t of ['无聊', '我胖了', '笑死我了', '可以的']) {
  const v = classifyMessage(t);
  const kind = v.attack ? 'attack' : (v.kind || 'neutral');
  console.log(`  「${t}」→ ${kind}`);
  if (v.attack) { fail++; bad.push(`✗ 好感账本仍把「${t}」记成攻击`); } else { pass++; }
}
// 2026-12-01：好感账本分成三档后，这里要跟着分档断，不能再用「非 attack 就是漏记」。
//   账本口径（bridge.js updateAffinityForMessage）：
//     attack / attack_dirty → 扣好感；softAttack → 不扣、只留一行「弱信号不记账」日志；
//     其余 → 中性或正向。
//   所以「你真无聊」的期望是 **被认出来（softAttack 留痕）且不被升级成硬攻击**，
//   不是「必须扣分」——它属于斗嘴那一档（同一批还有 嫌/装/胖，见 affinity-lib 硬词表）。
//   「垃圾东西」仍是硬攻击，这一条不许松。
const WANT = { '你真无聊': 'soft', '垃圾东西': 'hard' };
for (const [t, want] of Object.entries(WANT)) {
  const v = classifyMessage(t);
  const got = v.attack ? 'hard' : (v.softAttack ? 'soft' : 'none');
  console.log(`  「${t}」→ ${got}${v.types?.length ? `（${v.types.join('/')}）` : ''}`);
  if (got === 'none') { fail++; bad.push(`✗ 好感账本漏记「${t}」（既不算攻击也不算弱信号）`); }
  else if (got !== want) { fail++; bad.push(`✗ 「${t}」档位错了：期望 ${want} 实际 ${got}`); }
  else { pass++; }
}

console.log('═══ 七、引用块污染回归（2026-11-18 白衣事件）═══');
// 原话：正文只是"不准"/"非法经营跟我走一趟"，攻击词"对线"全在 `[引用 小吉：…]` 里——
// 那是机器人自己说过的旧话，不是对方此刻的态度。修复前判 attack 扣了 anger+28/好感−6。
const quotedReal = [
  '[引用 小吉：你俩对线，我负责收瓜子钱。]@小吉 不准',
  '[引用 小吉：收瓜子钱怎么就不准了，你俩对线我收钱，天经地义。]@小吉 你这是非法经营 没有营业执照 跟我走一趟'
];
for (const t of quotedReal) {
  const r = detectRoast(t);
  const v = classifyMessage(t);
  const ev = detectEmotionEvents(t, { sender: '白衣', isGroup: true, directedAtSelf: true });
  const atk = ev.some((e) => e.type.startsWith('attack') || e.type === 'hurt_owner');
  console.log(`  「${t.slice(0, 36)}…」→ roast=${r.types.join('/') || '无'} attack=${v.attack} 情绪攻击事件=${atk}`);
  if (r.types.length || v.attack || atk) {
    fail++; bad.push(`✗ 引用块里的旧攻击词被算成对方挑衅：「${t.slice(0, 40)}」`);
  } else { pass++; }
}
// 剥引用函数本身：正文攻击词必须保留（不能连正文一起剥掉）。
const stripped = stripLeadingQuote('[引用 某人：闲聊两句] 你俩对线');
if (stripped.includes('对线')) { pass++; } else { fail++; bad.push('✗ stripLeadingQuote 把正文的攻击词也剥了'); }
// 引用原文里嵌 [sticker:xx]：方括号配平必须吃到正确的收尾，不然残留半截引用。
const stripped2 = stripLeadingQuote('[引用 某人：哈哈 [sticker:开心]] 你俩对线');
if (stripped2.trim().startsWith('你俩对线')) { pass++; } else { fail++; bad.push(`✗ 嵌 sticker 的引用块没剥干净：${JSON.stringify(stripped2)}`); }
// 不配平的畸形消息原样返回，不猜（宁可漏判不误判）。
const malformed = '[引用 某人：话没说完';
if (stripLeadingQuote(malformed) === malformed) { pass++; } else { fail++; bad.push('✗ 畸形引用块被错误裁剪'); }
// 正文里真有攻击词（不带引用）仍要照判，不能为了止损把真骂放过去。
for (const t of ['你俩对线', '你是不是有病']) {
  if (detectRoast(t).types.length) { pass++; } else { fail++; bad.push(`✗ 正文真攻击词被放过：「${t}」`); }
}

console.log('');
if (bad.length) { console.log(bad.join('\n')); }
console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
