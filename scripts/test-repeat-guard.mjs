// 复读闸门测试（2026-10-29）
// 直接 import 线上的 src/repeat-guard.js，确保测的是真代码而不是复刻副本。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAllSrc } from './_src-all.mjs';
import { normalizeForRepeat, findRepeat, repeatBlockMessage, isDuplicateSend, isMetaReport, isGreeting, isPhatic, findRepeatedAsk, beatBigrams, findBeatRepeat, findStaleTurnReply, buildSelfSaidNudge, sameBeatScene, captureSteeredMessages, isSteeredIncoming, retainSeenSeqs } from '../src/repeat-guard.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const H = (t) => findRepeat({ text: t, history: ['我还没睡'] });

console.log('\n【归一化】');
check('标点/空白被抹平', normalizeForRepeat('我，还没睡！ ') === '我还没睡', normalizeForRepeat('我，还没睡！ '));
check('全角标点被抹平', normalizeForRepeat('我还没睡。') === '我还没睡', normalizeForRepeat('我还没睡。'));
check('大小写折叠', normalizeForRepeat('OK') === 'ok', normalizeForRepeat('OK'));
check('[图片] 占位被去掉', normalizeForRepeat('[图片]我还没睡') === '我还没睡', normalizeForRepeat('[图片]我还没睡'));
check('emoji 被去掉', normalizeForRepeat('我还没睡😭') === '我还没睡', normalizeForRepeat('我还没睡😭'));
check('汉字与拉丁都保留', normalizeForRepeat('我在写 README.md') === '我在写readmemd', normalizeForRepeat('我在写 README.md'));
check('全角数字保留（不被当标点删空）', normalizeForRepeat('ＡＢＣ１２３') === 'ａｂｃ１２３', normalizeForRepeat('ＡＢＣ１２３'));
check('换行也算空白', normalizeForRepeat('我\n还没睡') === '我还没睡', normalizeForRepeat('我\n还没睡'));
check('空串不炸', normalizeForRepeat('') === '');
check('undefined 输入不炸', normalizeForRepeat(undefined) === '');
check('动作描写里的正文保留（只去括号）',
  normalizeForRepeat('（尾巴一摆）不上桌还收碗') === '尾巴一摆不上桌还收碗',
  normalizeForRepeat('（尾巴一摆）不上桌还收碗'));

console.log('\n【该拦的：逐字复读】');
check('与上一条完全相同 → 拦', H('我还没睡') !== null && H('我还没睡').distance === 1);
check('多个句号不影响判定 → 拦', H('我还没睡！！！') !== null);
check('前面多俩空格 → 仍拦', H('  我还没睡  ') !== null);
check('[图片] 前缀也算同一句 → 拦', H('[图片]我还没睡') !== null);
check('间隔 3 条仍拦',
  findRepeat({ text: '我还没睡', history: ['甲', '乙', '我还没睡'] }).distance === 1);
check('窗口内第 2 条 → distance=2',
  findRepeat({ text: '我今天真不行了', history: ['我今天真不行了', '别问了'] }).distance === 2,
  JSON.stringify(findRepeat({ text: '我今天真不行了', history: ['我今天真不行了', '别问了'] })));

console.log('\n【不该拦的：正常发言】');
check('短附和「嗯」不拦', findRepeat({ text: '嗯', history: ['嗯', '嗯'] }) === null);
check('短附和「没有」不拦（<4字）', findRepeat({ text: '没有', history: ['没有'] }) === null);
check('短附和「确实」不拦', findRepeat({ text: '确实', history: ['确实'] }) === null);
check('完全不同的话不拦', findRepeat({ text: '我这就去睡了', history: ['我还没睡'] }) === null);
check('不同动作前缀算两句话 → 不拦',
  findRepeat({ text: '（尾巴垂下去）不上桌还收碗', history: ['（尾巴一摆）不上桌还收碗'] }) === null);
check('空历史不拦', findRepeat({ text: '我还没睡', history: [] }) === null);
check('窗口之外不拦',
  findRepeat({ text: '够远了', history: ['够远了', 'b', 'c', 'd', 'e', 'f', 'g'], window: 3 }) === null);
check('空串不拦', findRepeat({ text: '', history: ['我还没睡'] }) === null);
check('4 字边界：正好 4 字会拦', findRepeat({ text: '我还没睡', history: ['我还没睡'] }) !== null);
check('3 字放宽不拦', findRepeat({ text: '不知道', history: ['不知道'] }) === null);

console.log('\n【同轮内自复读】');
check('同一批里两条一样 → 第二条被拦',
  findRepeat({ text: '我先撤了', history: ['甲的话', '我先撤了'] }).distance === 1);

console.log('\n【拦截文案】');
const msg1 = repeatBlockMessage({ distance: 1, matched: '我还没睡' }, { rejectCount: 1, maxReject: 2 });
check('文案点明是复读不是故障', typeof msg1 === 'string' && msg1.includes('复读机'));
check('首次提醒不含「别再试」的终结语', typeof msg1 === 'string' && !msg1.includes('最后一次'));
const msg2 = repeatBlockMessage({ distance: 1, matched: '我还没睡' }, { rejectCount: 2, maxReject: 2 });
check('达到上限时给出终止语', typeof msg2 === 'string' && msg2.includes('最后一次'));
check('文案对超长匹配做了截断',
  repeatBlockMessage({ distance: 1, matched: 'あ'.repeat(80) }).length < 120,
  String(repeatBlockMessage({ distance: 1, matched: 'あ'.repeat(80) }).length));


console.log('\n【发送幂等闸（2026-11-05 事故回归）】');
// 事故：01:01:49 与 01:02:14 把同一段 230 字原样发了两遍，老大看到「自己回复自己」。
// 根因：sendToQQ 记账写的是 `{ text, ts }`，isDuplicateSend 读的却是 `e.time`
// → Number(undefined)=0 < 窗口下界 → 每条都被当成过期跳过 → **判重从来没生效过**。
const now = 1793811740000;
// 2026-11-19 老大反馈「又开始重复发」→ 口径收紧：
// 短句（≤7 字，如"笑死我了"）仍允许 5 次——真人会重复应声；
// 长句（≥8 字）同文本在窗口内最多发 2 次，第 3 次丢（连发两遍算手滑，三遍就是复读）。
const five = (field, text, t) => Array.from({ length: 5 }, () => ({ text, [field]: t }));
const two = (field, text, t) => Array.from({ length: 2 }, () => ({ text, [field]: t }));
check('长句已发 2 次 → 第 3 次判重（记账用 ts）',
  isDuplicateSend(two('ts', '我刚看到那张图了。你发的这张，是我抱着碗不松手的样子。', now - 25000),
    '我刚看到那张图了。你发的这张，是我抱着碗不松手的样子。', now, 90000) === true);
check('长句同样能判（两条链的字段名都认，time 字段）',
  isDuplicateSend(two('time', '我刚看到那张图了，真的。', now - 25000), '我刚看到那张图了，真的。', now, 90000) === true);
check('短句（≤7 字）仍按 5 次口径，说过 4 次照发',
  isDuplicateSend(five('ts', '我刚看到了', now - 25000).slice(0, 4), '我刚看到了', now, 90000) === false);
check('短句第 6 次才丢',
  isDuplicateSend(five('ts', '我刚看到了', now - 25000), '我刚看到了', now, 90000) === true);
check('超出窗口不算重复，该发还是要发',
  isDuplicateSend([{ text: '我刚看到那张图了。', ts: now - 200000 }], '我刚看到那张图了。', now, 90000) === false);
check('超短句不拦（「草」「6」是活人味）',
  isDuplicateSend([{ text: '草', ts: now - 1000 }], '草', now, 90000) === false);

console.log('\n【长句跨小时复读（2026-11-23 现场回归）】');
// 现场：21:34:49 与 22:32:06 同一句「起床不用你念…」原样发了两遍，间隔 57 分钟，
// 两次都在 90s 幂等窗之外，旧逻辑完全看不见。现在 ≥12 字整句在 90 分钟内只许发 1 次。
const LONG = '起床不用你念，真睡沉了你来摇我，误不了';
check('同一长句 57 分钟前发过 → 拦（90s 窗原本看不见）',
  isDuplicateSend([{ text: LONG, ts: now - 57 * 60 * 1000 }], LONG, now, 90000) === true);
check('同一长句 91 分钟前发过 → 放行（超出 90 分钟长窗）',
  isDuplicateSend([{ text: LONG, ts: now - 91 * 60 * 1000 }], LONG, now, 90000) === false);
check('不足 12 字的短句 40 分钟前发过 → 不按长句拦',
  isDuplicateSend([{ text: '我这就去睡觉了', ts: now - 40 * 60 * 1000 }], '我这就去睡觉了', now, 90000) === false);

console.log('\n【同拍复述闸（2026-12-05 私聊现场）】');
// 现场：19:30:52–19:31:01 一轮里连发 4 条，19:32:17–24 又发 3 条，七条讲的是同一个梗，
// 逐字全不一样 —— 旧的 findRepeat 归一化后 0 命中（下面第一条 check 就是在钉这个事实）。
const BURST1 = [
  '等这么久，说明你也没那么想让我来',
  '真想让我去，怎么不催两声',
  '床上等好久了？那敲门三下，你听不听得见啊',
  '别害羞，我又不会真过去',
];
const BURST2 = [
  '等好久了？那怎么不给我发催命符',
  '我可不知道你在床上等我',
  '下次记得发个信儿，别傻等着',
];
check('逐字闸对第二批三句全部放行（换词复述是它的盲区，本闸存在的理由）',
  BURST2.every((t) => findRepeat({ text: t, history: BURST1, window: 6, minChars: 4 }) === null));
check('beatBigrams 抽出实词骨架（虚词不进集合）',
  beatBigrams('床上等好久了？那敲门三下').has('等好') && !beatBigrams('床上等好久了？那敲门三下').has('了那'),
  JSON.stringify([...beatBigrams('床上等好久了？那敲门三下')]));
check('同一拍已经被讲过 2 次 → 第三次拦（' + BURST2[0].slice(0, 10) + '）',
  findBeatRepeat({ text: '床上等好久了？那敲门三下', history: [BURST2[0], BURST2[1]], maxBeat: 2 }) !== null);
check('这一拍只讲过 1 次 → 放行（maxBeat=2 就是允许讲两遍）',
  findBeatRepeat({ text: BURST2[1], history: [BURST2[0]], maxBeat: 2 }) === null,
  JSON.stringify(findBeatRepeat({ text: BURST2[1], history: [BURST2[0]], maxBeat: 2 })));
check('minShared=2 时的边界：只共用一个实词不算同一拍',
  findBeatRepeat({ text: '等我一下我马上来', history: ['我可不知道你在床上等我'], maxBeat: 1 }) === null,
  JSON.stringify(findBeatRepeat({ text: '等我一下我马上来', history: ['我可不知道你在床上等我'], maxBeat: 1 })));
check('正常接话不被当成同一拍（今天下大雨 / 伞忘在公司）',
  findBeatRepeat({ text: '伞忘在公司了', history: BURST1, maxBeat: 1 }) === null);
check('正常接话不被当成同一拍（买了冰美式 / 你要不要也来一杯）',
  findBeatRepeat({ text: '你要不要也来一杯', history: ['我刚从楼下回来，买了冰美式'], maxBeat: 1 }) === null);
check('短句（<6 字）不进同拍判定，免得「嗯嗯」「好啊」被拦',
  findBeatRepeat({ text: '好啊好啊', history: BURST1, maxBeat: 1 }) === null);
check('maxBeat=1（最严）时，讲过一遍就拦',
  findBeatRepeat({ text: BURST2[0], history: [BURST1[2]], maxBeat: 1 }) !== null);
check('maxBeat=1 时没讲过就放行',
  findBeatRepeat({ text: '床上等你，敲门三下', history: [], maxBeat: 1 }) === null);

console.log('\n【二次开口闸（同一回合回旧话题）】');
// 现场：19:29:46 唤醒内联 5 条「你来不来 / 我等好久」，模型回了 4 条；
// 19:31:24 对方说「真过来挺好的，过来就不让你走了」，没有任何新唤醒 ——
// 模型还在同一个回合（turn 24），19:32:17 又吐 3 条，一条都没接住这句新的。
const STALE_INPUT = { messages: BURST2, newestIncoming: '真过来挺好的，过来就不让你走了', turnSent: 4, lastBatchGapMs: 75 * 1000 };
check('本回合已发 4 条 + 新消息没被接住 → 判为回旧话题',
  findStaleTurnReply(STALE_INPUT) !== null,
  JSON.stringify(findStaleTurnReply(STALE_INPUT)));
check('本回合只发了 1 条 → 不判（正常第一次回复）',
  findStaleTurnReply({ ...STALE_INPUT, turnSent: 1 }) === null);
check('对方新消息只有「嗯」（<6 字）→ 不判，短促应声本来就不必逐字搭上',
  findStaleTurnReply({ ...STALE_INPUT, newestIncoming: '嗯' }) === null);
check('距上一批超过 5 分钟 → 不判（人已经换了话题）',
  findStaleTurnReply({ ...STALE_INPUT, lastBatchGapMs: 6 * 60 * 1000 }) === null);
check('本批有一条真的接住了新消息 → 不判',
  findStaleTurnReply({ ...STALE_INPUT, messages: ['真过去？那我可就不走了', ...BURST2] }) === null);
check('对方消息为空（主动开口）→ 不判',
  findStaleTurnReply({ ...STALE_INPUT, newestIncoming: '' }) === null);
check('对方最新一条是纯表情（归一化后空串）→ 不判',
  findStaleTurnReply({ ...STALE_INPUT, newestIncoming: '[QQ表情:害羞][QQ表情:害羞]' }) === null);

console.log('\n【生成前预防：你刚说过什么（不靠拦）】');
// 2026-12-05 老大定性：「拦住也是花我 token，我要的是她别产生重复，不是产生了再拦。」
// 所以这一层不判拦不拦，只做一件事：把「你自己刚发过的原话 + 已经用过的实词骨架」
// 在**下一次生成之前**喂回去，让她自己换个角度说。零拦截、零浪费。
const SAID_T = 1733400600000; // 固定基准，避免用 Date.now() 让过期判定随跑测试的时间漂移
const SAID_NOW = SAID_T;
const SAID_LIVE = [
  { text: BURST1[0], time: SAID_T - 120e3 },
  { text: BURST1[1], time: SAID_T - 100e3 },
  { text: BURST1[2], time: SAID_T - 80e3 },
  { text: BURST1[3], time: SAID_T - 60e3 },
  { text: BURST2[0], time: SAID_T - 40e3 },
  { text: BURST2[1], time: SAID_T - 20e3 },
];
const NEWEST = '真过来挺好的，过来就不让你走了';
const n1 = buildSelfSaidNudge({ said: SAID_LIVE, incoming: NEWEST, now: SAID_NOW });
check('现场七句（同一拍换词）→ 生成前出提示', n1 !== null && typeof n1.text === 'string');
check('提示里列出原话（最多 4 条，取最近的）',
  n1 && n1.saidTexts.length === 4 && n1.text.includes('床上等好久了') && !n1.text.includes('等这么久，说明你也没那么想让我来'),
  n1 ? JSON.stringify(n1.saidTexts) : 'null');
check('提示点明「换着词讲同一件事」，不是「你重复了」这种指责',
  n1 && /换着词|同一个意思|同一件事/.test(n1.text));
check('提示封住已用骨架（床上/上等）', n1 && n1.repeated === true && n1.text.includes('床上'), n1 ? JSON.stringify(n1.shared) : '');
check('提示把对方最新一句原样带上，要求只接这句的新钩子',
  n1 && n1.text.includes(NEWEST) && /只接|直接回应/.test(n1.text));
check('warn 是给工具返回用的短句（不含原话清单，省上下文）',
  n1 && typeof n1.warn === 'string' && n1.warn.length < 120 && !n1.warn.includes(NEWEST));
check('只说过 1 条 → 零成本不出提示', buildSelfSaidNudge({ said: SAID_LIVE.slice(-1), now: SAID_NOW }) === null);
check('说过的话全部超过时间窗（10 分钟）→ 不出提示',
  buildSelfSaidNudge({ said: SAID_LIVE.map((x) => ({ ...x, time: SAID_NOW - 3600e3 })), now: SAID_NOW }) === null);
check('各说各的（不是同一拍）→ 只给轻提醒，不封骨架', (() => {
  const r = buildSelfSaidNudge({
    said: [{ text: '今天下了好大雨', time: SAID_NOW - 90e3 }, { text: '伞忘在公司了', time: SAID_NOW - 40e3 }],
    now: SAID_NOW, incoming: '那你等雨小点再走',
  });
  return r && r.repeated === false && !/不许再用|封/.test(r.text) && /说新的/.test(r.text);
})());
check('空数组 / 非数组 / 空文本 → null', buildSelfSaidNudge({ said: [], now: SAID_NOW }) === null
  && buildSelfSaidNudge({ said: null, now: SAID_NOW }) === null
  && buildSelfSaidNudge({ said: [{ text: '   ', time: SAID_NOW }], now: SAID_NOW }) === null);
check('没有对方新消息（主动开口）→ 仍给原话清单，但不写「只接这句」', (() => {
  const r = buildSelfSaidNudge({ said: SAID_LIVE, incoming: '', now: SAID_NOW });
  return r && !/只接|对方最新那句/.test(r.text);
})());
check('对方最新一句太短（<6 字）→ 不往提示里塞',
  (() => { const r = buildSelfSaidNudge({ said: SAID_LIVE, incoming: '嗯嗯', now: SAID_NOW }); return r && !r.text.includes('嗯嗯'); })());
check('每条原话截断到 30 字，长句不把注入撑爆', (() => {
  const long = '床上等好久了？那敲门三下，你听不听得见啊，我在这儿等到腿都麻了你才想起来问一句';
  const r = buildSelfSaidNudge({ said: [{ text: long, time: SAID_NOW - 30e3 }, { text: BURST1[2], time: SAID_NOW - 10e3 }], now: SAID_NOW });
  const lines = r.text.split('\n').filter((l) => /^\d\.\s/.test(l));
  return lines.length === 2 && lines.every((l) => l.replace(/^\d\.\s/, '').length <= 30);
})());

// ── 场景族判据（2026-12-05 召回补救）──────────────────────────────────────
// bigram 对「等这么久 / 催两声 / 敲门三下 / 催命符 / 发个信儿」字面零重合，
// 判不出同一拍；场景族按「邀约-等待-催促」语义归类，捞回换词复述。
const SCENE_B1 = ['等这么久，说明你也没那么想让我来', '真想让我去，怎么不催两声',
  '床上等好久了？那敲门三下，你听不听得见啊', '别害羞，我又不会真过去'];
const SCENE_B2 = ['等好久了？那怎么不给我发催命符', '我可不知道你在床上等我', '下次记得发个信儿，别傻等着'];
const SCENE_NEG = ['今天下了好大雨', '伞忘在公司了', '淋成落汤鸡'];
const SCENE_COOK = ['来了就先洗手，锅里南瓜都切好了等你', '粥要熬二十分钟，你去洗个脸先', '南瓜切两块，小米一把，小火二十分钟'];
const SCENE_T9 = Date.now();

check('场景族：19:31 那一批（4 句换词同一个梗）→ 命中',
  sameBeatScene(SCENE_B1) !== null, JSON.stringify(sameBeatScene(SCENE_B1)));
check('场景族：19:32 那一批（3 句换词同一个梗）→ 命中',
  sameBeatScene(SCENE_B2) !== null, JSON.stringify(sameBeatScene(SCENE_B2)));
check('场景族：跨两批（7 句连起来）→ 命中',
  sameBeatScene([...SCENE_B1, ...SCENE_B2]) !== null);
check('场景族：正常接话（下大雨 / 伞忘在公司）→ 放行',
  sameBeatScene(SCENE_NEG) === null);
check('场景族：熬粥（同话题但不催不来）→ 放行',
  sameBeatScene(SCENE_COOK) === null);
check('场景族：看图三连（「能看到了 / 修好再看 / 看清一点」）→ 放行',
  sameBeatScene(['能看到了，但就是看清了一点点', '修好了我再仔细看', '给我个提示']) === null);
check('场景族：不到 3 句不出判定',
  sameBeatScene(SCENE_B1.slice(0, 2)) === null);
check('场景族：3 句必须字面不同才算换词复述（3 句逐字相同不归这类）',
  sameBeatScene(['等好久了', '等好久了', '等好久了']) === null);
check('预防层接入场景族：19:31 那批 bigram 判不出，但注入里必须给强提示', (() => {
  const r = buildSelfSaidNudge({
    said: SCENE_B1.map((t, i) => ({ text: t, time: SCENE_T9 - (4 - i) * 10e3 })),
    incoming: '真过来挺好的，过来就不让你走了', now: SCENE_T9,
  });
  return r && r.repeated === true && r.scene === 'arrive' && /只讲一次/.test(r.text);
})());
check('预防层接入场景族：19:32 那批同理', (() => {
  const r = buildSelfSaidNudge({
    said: SCENE_B2.map((t, i) => ({ text: t, time: SCENE_T9 - (3 - i) * 10e3 })),
    incoming: '真过来挺好的，过来就不让你走了', now: SCENE_T9,
  });
  return r && r.repeated === true && r.scene === 'wait' && /只讲一次/.test(r.text);
})());
check('预防层：熬粥段不因场景族被误伤（场景判定必须为 null）', (() => {
  const r = buildSelfSaidNudge({
    said: SCENE_COOK.map((t, i) => ({ text: t, time: SCENE_T9 - (3 - i) * 10e3 })), now: SCENE_T9,
  });
  return r && r.scene === null && !/说的全是同一件事/.test(r.text);
})());

// ── 换话题硬钩子（2026-12-05 社区方案落地：生成前预防 > 事后拦）────────────
// 现场 private:<qq-id> 23:31：自述三句全是「看图/展示」那一拍，
// 对方最新「我弄好了好吧」给了新钩子，但 bigram 零重合 + 场景族不命中 →
// buildSelfSaidNudge 判 repeated=false，只给弱提示，生成端继续续写旧梗，
// 最后被 findStaleTurnReply 事后拦下（token 已烧）。前置一个 drift 判据。
const DRIFT_T9 = Date.now();
const DRIFT_SAID = [
  { text: '你说的绣球花，这次我真看见了', time: DRIFT_T9 - 120e3 },
  { text: '这回颜色真清楚了，黄绿和橙红都分得开，不是糊成一团', time: DRIFT_T9 - 90e3 },
  { text: '弄好了？让我看看……', time: DRIFT_T9 - 60e3 },
];
const DRIFT_IN = '我弄好了好吧';
check('换话题硬钩子：本回合已发 4 条 + 对方新钩子零重合 → 判 drift 且注入点名新句', (() => {
  const r = buildSelfSaidNudge({ said: DRIFT_SAID, incoming: DRIFT_IN, now: DRIFT_T9, turnSent: 4 });
  return r && r.drift === true && r.text.includes(DRIFT_IN) && /只接/.test(r.text);
})());
check('换话题硬钩子：同一批但 turnSent<3（头一两句）不判 drift', (() => {
  const r = buildSelfSaidNudge({ said: DRIFT_SAID, incoming: DRIFT_IN, now: DRIFT_T9, turnSent: 2 });
  return r && r.drift === false;
})());
check('换话题硬钩子：正常接话（下大雨/伞忘了→等雨小点再走）零重合但不传 turnSent → 不误判', (() => {
  const r = buildSelfSaidNudge({
    said: [{ text: '今天下了好大雨', time: DRIFT_T9 - 90e3 }, { text: '伞忘在公司了', time: DRIFT_T9 - 40e3 }],
    incoming: '那你等雨小点再走', now: DRIFT_T9,
  });
  return r && r.drift === false;
})());
check('换话题硬钩子：same-beat 复述优先走 repeated，不算 drift（避免双重提示）', (() => {
  const r = buildSelfSaidNudge({
    said: SCENE_B1.map((t, i) => ({ text: t, time: DRIFT_T9 - (4 - i) * 10e3 })),
    incoming: '真过来挺好的，过来就不让你走了', now: DRIFT_T9, turnSent: 4,
  });
  return r && r.repeated === true && r.drift === false;
})());
check('换话题硬钩子：生产接线静态核对（防镜像对、bridge.js 没传 turnSent）', (() => {
  const src = readAllSrc();
  return /turnSent:\s*Number\(st\.wakeTurn\?\.sent\)/.test(src);
})());


// ── 中途插话捕获（steer · 2026-12-05）────────────────────────────────────────
// 社区方案：steer = turn 边界把新消息作为 user message 注入当前回合，
// 不 abort、不丢已做工作、不靠"补一轮唤醒"。本架构 agent loop 在 DSH，
// 桥接控制不了 turn，但每个工具返回值都是 turn 边界——send 返回是最高频的那个。
// 现场：20:40:54 模型发 4 条（间隔 27s），20:41:09 老大插「怎么谢」seq2638，
// 到达时 send 在途 → send 返回没带它 → 模型等下一轮。捕获它，塞进 send 返回。
console.log('\n【中途插话捕获 steer】send 在途期间新到的对方消息 → 本回合接住');
{
  const T = 1764931269000; // 现场时间锚
  const UNREAD = [
    { seq: 2636, text: '你怎么不说话了', time: T - 60e3, isSelf: false },
    { seq: 2637, text: '绣球花好看吧', time: T - 30e3, isSelf: false },
    { seq: 2638, text: '怎么谢[害羞][害羞]', time: T, isSelf: false },   // ← send 在途期间插进来的
  ];
  check('基线 2637 → 捕获 seq2638（send 期间插话）',
    (() => { const r = captureSteeredMessages({ unread: UNREAD, baselineSeq: 2637, now: T + 1000 }); return r && r.seqs.join(',') === '2638'; })());
  check('捕获文案直说「当前这一轮插进来，现在就接，别等新唤醒」',
    (() => { const r = captureSteeredMessages({ unread: UNREAD, baselineSeq: 2637, now: T + 1000 }); return r && /当前这一轮/.test(r.text) && /别等新唤醒/.test(r.text); })());
  check('无新消息 → 返回 null（不塞空提示）',
    captureSteeredMessages({ unread: UNREAD, baselineSeq: 2638, now: T + 1000 }) === null);
  check('自己的消息不算插话（模型发完自己那批不会自激）',
    (() => { const r = captureSteeredMessages({ unread: [{ seq: 2639, text: '我自己发的', isSelf: true, time: T }], baselineSeq: 2637, now: T + 1000 }); return r === null; })());
  check('过期插话（超 10 分钟窗口）不捕获',
    (() => { const r = captureSteeredMessages({ unread: [{ seq: 2638, text: '很久以前', isSelf: false, time: T - 11 * 60e3 }], baselineSeq: 2637, now: T }); return r === null; })());
  check('多条插话按 seq 升序、受 maxMessages 限制',
    (() => { const r = captureSteeredMessages({ unread: [
      { seq: 2642, text: '第五条', time: T, isSelf: false },
      { seq: 2639, text: '第一条', time: T - 2e3, isSelf: false },
      { seq: 2641, text: '第三条', time: T - 1e3, isSelf: false },
      { seq: 2640, text: '第二条', time: T - 1e3, isSelf: false },
    ], baselineSeq: 2637, now: T, maxMessages: 3 }); return r && r.seqs.join(',') === '2639,2640,2641'; })());
  check('生产接线静态核对：send 返回带 steeredMessages，且捕获后登记 seen（防下一轮重复）',
    (() => { const src = readAllSrc();
      return /steeredMessages:\s*steered\.messages/.test(src) && /noteModelMessagesV2\(st,\s*steered\.messages\)/.test(src); })());
}

// ── 中途插话落地后的三处打架修复判据（2026-12-05 seq2647 现场）──────────────
// 现场：23:35:21 steer 把 seq2647「下次就让你真看到了」注入 send 返回，模型 23:35:34
// 正确接了（"那我等着那天/别食言"），却被二次开口闸当"回旧梗"拦下；23:36:07 mark_read
// 又把它推出 unread、noteModelMessagesV2 清掉 seen 收据，折叠补发误判漏回 → 重复唤醒
// → 23:37:19 重复回。三处判据如下。
console.log('\n【插话落地：steer 豁免 + seen 收据保留】');
check('isSteeredIncoming：对方最新 seq 已在本回合 steer 投递过 → 豁免二次开口闸',
  (() => isSteeredIncoming({ incomingSeq: 2647, deliveredSeqs: new Set([2645, 2646, 2647]) }) === true)());
check('isSteeredIncoming：没投递过 → 不豁免',
  (() => isSteeredIncoming({ incomingSeq: 2647, deliveredSeqs: new Set([2645, 2646]) }) === false)());
check('isSteeredIncoming：数组形态也认（跨序列化）',
  (() => isSteeredIncoming({ incomingSeq: 2647, deliveredSeqs: [2645, 2647] }) === true)());
check('isSteeredIncoming：空/非法 seq 不豁免',
  (() => isSteeredIncoming({ incomingSeq: 0, deliveredSeqs: new Set([2647]) }) === false
    && isSteeredIncoming({ incomingSeq: 2647, deliveredSeqs: null }) === false)());
check('retainSeenSeqs：mark_read 推出 unread 后仍保留 seen 收据（不再误判漏回）',
  (() => {
    const r = retainSeenSeqs({ seen: [2645, 2646, 2647], unreadSeqs: [], retention: 200 });
    return r.has(2645) && r.has(2646) && r.has(2647);
  })());
check('retainSeenSeqs：超出 retention 的旧收据才淘汰（防止无限增长）',
  (() => {
    const seen = Array.from({ length: 10 }, (_, i) => 1000 + i);
    const r = retainSeenSeqs({ seen, unreadSeqs: [], retention: 3 });
    return r.size === 3 && r.has(1007) && !r.has(1000);
  })());
check('retainSeenSeqs：unread 里的 seq 无论多旧都保留（仍是待处理）',
  (() => {
    const r = retainSeenSeqs({ seen: [10, 11, 12], unreadSeqs: [10], retention: 1 });
    return r.has(10) && !r.has(11);
  })());
check('生产接线静态核对：steer 捕获后登记 turnDeliveredSeqs（两处打架的共同解药）',
  (() => {
    const src = readAllSrc();
    return /steered\.seqs\.forEach\(\(seq\)\s*=>\s*delivered\.add\(seq\)\)/.test(src)
      && /turnDeliveredSeqs\.set\(key,\s*delivered\)/.test(src);
  })());
check('拆栏杆核对：二次开口闸 isSteeredIncoming 豁免已从生产路径移除',
  (() => {
    const src = readAllSrc();
    return !/isSteeredIncoming\(\{\s*incomingSeq:\s*lastIncomingSeq/.test(src);
  })());
check('生产接线静态核对：noteModelMessagesV2 改用 retainSeenSeqs',
  (() => {
    const src = readAllSrc();
    return /st\.modelSeenSeqs\s*=\s*retainSeenSeqs\(/.test(src);
  })());

// ── 2026-12-06 seq2652 重复回：steer 重复投递已回应消息 ──
// 现场：对方 seq2652 在 17:43:22 到达，模型 17:43:57 已回过（「行你修，我不催」），
// 17:44:01 send 返回时 steer 又把它当"插话"投一遍 → 模型 17:44:15 又回一遍
// （「收到你慢慢弄/弄好了再叫我」）。社区方案（微软 answered 状态）：已回应的不该再投。
// 修法：steer 只捕获"最近一次自己发言之后到达"的对方消息。
check('steer answered：已回应过的 seq2652（到达早于本轮最后自发言）不再重复投递',
  (() => {
    const r = captureSteeredMessages({
      unread: [{ seq: 2652, text: '等下吧，有个机制弄错了，好了再告诉你', time: 1796492580552, isSelf: false }],
      baselineSeq: 2651,
      now: 1796492641000,
      lastSelfSentAt: 1796492637000, // 模型 17:43:57 已回过
    });
    return r === null;
  })());
check('steer answered：真插话（自发言之后到达）仍捕获，不误伤',
  (() => {
    const r = captureSteeredMessages({
      unread: [{ seq: 2653, text: '等等，我又想起来了', time: 1796492650000, isSelf: false }],
      baselineSeq: 2652,
      now: 1796492660000,
      lastSelfSentAt: 1796492637000,
    });
    return r && r.seqs.includes(2653);
  })());
check('steer answered：没传 lastSelfSentAt 时行为不变（老调用零侵入）',
  (() => {
    const r = captureSteeredMessages({
      unread: [{ seq: 2652, text: '等下吧，有个机制弄错了', time: 1796492580552, isSelf: false }],
      baselineSeq: 2651,
      now: 1796492641000,
    });
    return r && r.seqs.includes(2652);
  })());
check('steer answered：自发言时间戳取 max（多条自己发言里最新的那条为准）',
  (() => {
    const r = captureSteeredMessages({
      unread: [
        { seq: 2652, text: '早先的话', time: 1796492580552, isSelf: false },
        { seq: 2653, text: '插进来的新话', time: 1796492700000, isSelf: false },
      ],
      baselineSeq: 2651,
      now: 1796492720000,
      lastSelfSentAt: 1796492650000,
    });
    return r && r.seqs.length === 1 && r.seqs[0] === 2653;
  })());
check('生产接线静态核对：send 返回 steer 传入 lastSelfSentAt',
  (() => {
    const src = readAllSrc();
    return /captureSteeredMessages\(\{[^}]*lastSelfSentAt/.test(src);
  })());

console.log('\n【拆事后栏杆 2026-12-06：语义闸拆掉，记账/幂等/预防留着】');
const bridgeSrc = readAllSrc();
function extractFnBody(src, header) {
  const at = src.indexOf(header);
  if (at < 0) return '';
  // 跳过参数解构的 `({ ... } = {})`：真正的函数体起点是第一次出现的 `) {`。
  // 直接从第一个 `{` 配平会把解构括号当函数体，提到的是签名 → 假绿。
  const sig = src.slice(at).match(/\)\s*\{/);
  if (!sig) return '';
  let i = at + sig.index + sig[0].length - 1, depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return '';
}
const gateBody = extractFnBody(bridgeSrc, 'function applyRepeatGuardV2');
check('拆栏杆：applyRepeatGuardV2 不再调用三道语义闸（逐字/同拍/二次开口）', gateBody.length > 0
  && !/findRepeat\s*\(/.test(gateBody)
  && !/findBeatRepeat\s*\(/.test(gateBody)
  && !/findStaleTurnReply\s*\(/.test(gateBody));
check('拆栏杆：不再有任何 dropped.push / repeatBlockMessage 拦截文案', gateBody.length > 0
  && !/dropped\.push\(/.test(gateBody)
  && !/repeatBlockMessage\s*\(/.test(gateBody));
check('拆栏杆：函数恒返回 messages 原样 + dropped 空（线上不再拦任何消息）', gateBody.length > 0
  && /return\s*\{\s*messages:\s*list,\s*dropped:\s*\[\]\s*\}/.test(gateBody));
check('有用留着：记账仍在（recentSelfSent.push → 生成端预防 buildSelfSaidNudge 的唯一数据源）', gateBody.length > 0
  && /recentSelfSent\.push\(/.test(gateBody));
check('有用留着：发送幂等闸 isDuplicateSend 仍在（防工具层机械重发，与语义重复回无关）',
  /isDuplicateSend\(ledger/.test(bridgeSrc));
check('有用留着：seen 收据 retainSeenSeqs + 投递账本 turnDeliveredSeqs 仍在（折叠补发去重）',
  /st\.modelSeenSeqs\s*=\s*retainSeenSeqs\(/.test(bridgeSrc) && /turnDeliveredSeqs\.set\(key,\s*delivered\)/.test(bridgeSrc));

console.log('\n【看图报幕复读（2026-12-11 私聊现场）】');
// 现场：00:34:52「那张看清了，蓝胖子…」/ 00:50:32「刚那张动图看清了…」/ 00:59:41「这张也看清了…」
// 三遍措辞各不相同，逐字判重一条都拦不到 —— 只认句首的「看图报幕」词。
const META_NOW = Date.now();
const META_LEDGER = [
  { text: '那张看清了，蓝胖子白底上晃，就是我', ts: META_NOW - 25 * 60000 },
  { text: '刚那张动图看清了 蓝胖子白底晃 是我没错', ts: META_NOW - 9 * 60000 },
];
check('报幕词识别：这张也看清了', isMetaReport('这张也看清了'));
check('报幕词识别：图我先收着', isMetaReport('图我先收着'));
check('正常接话不误判：我看到你在忙', !isMetaReport('我看到你在忙，先不打扰'));
check('30 分钟窗口内第三次同类报幕 → 拦', isDuplicateSend(META_LEDGER, '这张也看清了', META_NOW, 90000));
check('账本里没有报幕 → 照发', isDuplicateSend([], '这张也看清了', META_NOW, 90000) === false);

// 2026-12-11 二次复发（19:17 私聊现场）：「能看见，但这张图太小」「能看见，就是这图才48像素」
// ——「看见」在前、「图」在后，与旧词表顺序相反，旧正则漏；逐字/近义闸也拦不住同义换词。
const META_LEDGER2 = [
  { text: '能看见，但这张图太小了，糊成一坨', ts: META_NOW - 8 * 60000 },
];
check('报幕词识别（看见在前）：能看见，但这张图太小了', isMetaReport('能看见，但这张图太小了，糊成一坨'));
check('报幕词识别（看见在前）：能看见，就是这图才48像素', isMetaReport('能看见，就是这图才48像素，小得可怜'));
check('30 分钟内第二次「能看见…图」报幕 → 拦', isDuplicateSend(META_LEDGER2, '能看见，就是这图才48像素，小得可怜', META_NOW, 90000));
check('账本空时「能看见…图」首报 → 照发', isDuplicateSend([], '能看见，但这张图太小了，糊成一坨', META_NOW, 90000) === false);
check('正常接话不误判：我看见你刚发的那条了', !isMetaReport('我看见你刚发的那条了'));

console.log('\n【纯问候复读（2026-12-11 12:22 私聊现场）】');
// 现场：12:22:30「中午好」→ 对方 12:22:44 也回「中午好」→ 她 12:23:39 又说一遍；
// 「在吗」12:21:52 / 12:22:19 两次（27s）。这类只有 2~3 字，以前被长度闸直接放行。
const G_NOW = Date.now();
const G_LEDGER = [
  { text: '中午好', ts: G_NOW - 69000 },
  { text: '你吃午饭没', ts: G_NOW - 4 * 60000 },
];
check('问候识别：中午好', isGreeting('中午好'));
check('问候识别：在吗', isGreeting('在吗！'));
check('问候识别：应声「草」不算', !isGreeting('草'));
check('应声「草」仍照旧放行', isDuplicateSend(G_LEDGER, '草', G_NOW, 90000) === false);
check('69 秒内第二遍「中午好」→ 拦', isDuplicateSend(G_LEDGER, '中午好', G_NOW, 90000));
check('没说过问候 → 照发', isDuplicateSend([{ text: '你吃午饭没', ts: G_NOW - 60000 }], '中午好', G_NOW, 90000) === false);
const greetNudge = buildSelfSaidNudge({
  said: [
    { text: '中午好', time: G_NOW - 69000 },
    { text: '刚睁眼，一看都中午了', time: G_NOW - 3 * 60000 },
  ],
  incoming: '中午好',
  now: G_NOW,
});
check('生成端提示点名问候重复', !!greetNudge && /别再问第二遍/.test(greetNudge.text), greetNudge?.text?.slice(0, 80));

console.log('\n【近似复读（3 分钟内短句，Jaccard ≥0.6）】');
const N_NOW = Date.now();
const N_LEDGER = [
  { text: '中午好', ts: N_NOW - 60000 },
  { text: '你吃饭了没', ts: N_NOW - 30000 },
  { text: '我刚醒，脑子还在床上', ts: N_NOW - 20000 },
];
check('「中午好呀」vs 60 秒前「中午好」→ 拦', isDuplicateSend(N_LEDGER, '中午好呀', N_NOW, 90000));
check('「你吃饭了吗」vs 30 秒前「你吃饭了没」→ 拦', isDuplicateSend(N_LEDGER, '你吃饭了吗', N_NOW, 90000));
check('不同话题短句不误伤：好的', isDuplicateSend(N_LEDGER, '好的', N_NOW, 90000) === false);
check('长句不走近似闸：先起来喝口水，别急着回我', isDuplicateSend(N_LEDGER, '先起来喝口水，别急着回我', N_NOW, 90000) === false);
const noNewNudge = buildSelfSaidNudge({
  said: [
    { text: '刚睁眼，一看都中午了', time: N_NOW - 4 * 60000 },
    { text: '你吃午饭没', time: N_NOW - 3 * 60000 },
  ],
  incoming: '中午好',
  now: N_NOW,
});
check('没新内容时点名「不许再问候」', !!noNewNudge && /不许再问候/.test(noNewNudge.text), noNewNudge?.text?.slice(-60));

console.log('\n【同题连问（2026-12-11 12:23 现场：同一轮第 2、3 个气泡把「吃饭了没」问两遍）】');
const A_NOW = Date.now();
const A_LEDGER = [
  { text: '中午好', ts: A_NOW - 15000 },
  { text: '光问好不算回答，吃饭了没', ts: A_NOW - 13000 }
];
check('13 秒后又问「你吃饭了没，都十二点多了」→ 拦', isDuplicateSend(A_LEDGER, '你吃饭了没，都十二点多了', A_NOW, 90000));
check('问句识别：带问号', !!findRepeatedAsk({ text: '你睡了吗？', said: [{ text: '还没睡呢', ts: A_NOW - 30000 }, { text: '睡了吗', ts: A_NOW - 20000 }], now: A_NOW }));
check('同一句在 90 秒外 → 放行', isDuplicateSend([{ text: '你吃饭了没', ts: A_NOW - 5 * 60000 }], '你吃饭了没，都十二点多了', A_NOW, 90000) === false);
check('开放式追问不误伤：想吃什么', isDuplicateSend([{ text: '你吃饭了没', ts: A_NOW - 20000 }], '想吃什么，我给你点', A_NOW, 90000) === false);
check('不同题不误伤：到家了吗 vs 吃饭了没', isDuplicateSend([{ text: '你吃饭了没', ts: A_NOW - 20000 }], '到家了吗', A_NOW, 90000) === false);
check('陈述句不误伤：我吃了', isDuplicateSend([{ text: '你吃饭了没', ts: A_NOW - 20000 }], '我吃了，你别管', A_NOW, 90000) === false);
check('findRepeatedAsk 返回上一条原话', findRepeatedAsk({ text: '在吗', said: [{ text: '在吗', ts: A_NOW - 27000 }], now: A_NOW })?.prevText === '在吗');

console.log('\n【真人重复不误伤（叠词 / 应声 / 关心式追问）】');
const P_NOW = Date.now();
check('叠字「哈哈哈」第三遍也不拦', isDuplicateSend([{ text: '哈哈哈', ts: P_NOW - 30000 }, { text: '哈哈哈', ts: P_NOW - 15000 }], '哈哈哈', P_NOW) === false);
check('叠字「嗯嗯嗯」不拦', isDuplicateSend([{ text: '嗯嗯嗯', ts: P_NOW - 15000 }], '嗯嗯嗯', P_NOW) === false);
check('叠用「好呀好呀」第二次不拦', isDuplicateSend([{ text: '好呀好呀', ts: P_NOW - 20000 }], '好呀好呀', P_NOW) === false);
check('叠用「收到收到」第二次不拦', isDuplicateSend([{ text: '收到收到', ts: P_NOW - 20000 }], '收到收到', P_NOW) === false);
check('isPhatic 认叠用', isPhatic('好呀好呀！') && isPhatic('哈哈'));
check('isPhatic 不把问候当应声', !isPhatic('在吗') && !isPhatic('中午好'));
check('问候仍按 10 分钟闸拦（中午好）', isDuplicateSend([{ text: '中午好', ts: P_NOW - 60000 }], '中午好', P_NOW) === true);
check('关心式追问放行：吃了吗之后「咋还不吃呢」', isDuplicateSend([{ text: '你吃饭了没', ts: P_NOW - 20000 }], '咋还不吃呢', P_NOW) === false);
check('不同状态句不互相牵连：睡了吗 vs 吃了吗', isDuplicateSend([{ text: '你吃饭了没', ts: P_NOW - 20000 }], '睡了吗', P_NOW) === false);
check('isPhatic 不误吞普通短句', !isPhatic('我吃了') && !isPhatic('来了老弟'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
