#!/usr/bin/env node
// test-wake-score.mjs — 「该不该开口」评分器 + 待续话题表的回归测试（2026-11-20）
//
// 这一层是纯函数，所以测试直接 import，不用像 test-wake-gate 那样从源码抠函数。
// 断言重点不是"分数等于几"（那种断言一调权重就全红，等于没测），而是**行为契约**：
//   1. 有实质内容的问句必须过线，纯附和必须不过线 —— 这是改造的全部意义所在；
//   2. 有待续的事，主动开口才该发生；没有就不该随机冒泡；
//   3. 连续主动开口没人接，分数必须掉到线下（社区共识，也是我们最该学的自控）；
//   4. shadow 绝不改行为，gate 只会更省，replace 只看分数 —— 三种模式各自成立。
//
// 分数用「区间断言」（过线/不过线）而不是精确值，这样以后调权重不会假红。
import {
  SCENES, SCORE_DEFAULTS, scoreWake, decideWake, topicUrgency, topicRelevance, formatScoreLine,
  HARD_BLOCK_DEFAULT, HARD_SOFT_DEFAULT
} from '../src/wake/wake-score.js';
import {
  extractTopicCandidates, mergeTopics, pruneTopics, topicsForKey, markTopicMentioned, sameTopic, revalidateTopics, TOPIC_DEFAULTS
} from '../src/pending-topics.js';

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`); }
}

// 固定"抖动"：random 恒 0.5 → jitter 项为 0，分数可复现
const NO_JITTER = () => 0.5;
const DAY = new Date('2026-11-20T14:00:00+08:00').getTime();   // 白天
const NIGHT = new Date('2026-11-20T03:00:00+08:00').getTime(); // 深夜

const topicPending = (weight = 80) => [{
  id: 't1', key: 'private:1', topic: '明天体检', weight, createdAt: DAY - 86400000, status: 'open'
}];

console.log('\n[1] 普通消息：问句该接，附和不该接');
{
  const q = scoreWake({ scene: SCENES.IDLE_MESSAGE, now: DAY, text: '你们觉得这个方案还有哪里要改吗', random: NO_JITTER });
  check('有实质内容的问句过线', q.verdict === 'pass', `score=${q.score}`);

  const filler = scoreWake({ scene: SCENES.IDLE_MESSAGE, now: DAY, text: '哈哈哈哈', random: NO_JITTER });
  check('纯附和不过线', filler.verdict === 'hold', `score=${filler.score}`);

  const ok = scoreWake({ scene: SCENES.IDLE_MESSAGE, now: DAY, text: '好的', random: NO_JITTER });
  check('「好的」不过线', ok.verdict === 'hold', `score=${ok.score}`);

  const plain = scoreWake({ scene: SCENES.IDLE_MESSAGE, now: DAY, text: '今天外面下雨了', random: NO_JITTER });
  check('无问句的普通陈述不过线', plain.verdict === 'hold', `score=${plain.score}`);
}

console.log('\n[2] 普通消息：压掉"不该插嘴"的场景');
{
  const base = { scene: SCENES.IDLE_MESSAGE, now: DAY, text: '这个参数你们一般怎么配', random: NO_JITTER };
  const normal = scoreWake(base);
  const flood = scoreWake({ ...base, sameSenderRecent: 4 });
  check('同一人刷屏时分数下降', flood.score < normal.score, `${normal.score} → ${flood.score}`);
  check('刷屏时不再每条都接', flood.verdict === 'hold', `score=${flood.score}`);

  const night = scoreWake({ ...base, now: NIGHT });
  check('深夜普通消息分数下降', night.score < normal.score, `${normal.score} → ${night.score}`);

  const conflict = scoreWake({ ...base, text: '你别理他，这人就是有病吧' });
  check('吵架场景分数下降', conflict.score < normal.score, `${normal.score} → ${conflict.score}`);
}

console.log('\n[3] 待续话题是有效信号');
{
  const withTopic = scoreWake({
    scene: SCENES.IDLE_MESSAGE, now: DAY, text: '我明天要去医院体检，有点紧张', pendingTopics: topicPending(), random: NO_JITTER
  });
  const without = scoreWake({
    scene: SCENES.IDLE_MESSAGE, now: DAY, text: '我明天要去医院体检，有点紧张', pendingTopics: [], random: NO_JITTER
  });
  check('命中待续话题会加分', withTopic.score > without.score, `${without.score} → ${withTopic.score}`);
  check('命中待续话题后过线', withTopic.verdict === 'pass', `score=${withTopic.score}`);
  check('加分项写明了理由', withTopic.reasons.some((r) => r.k === 'topicMatch'));

  // 反过来：只说事、不带情绪也不长的那句，本来就只该记下来、不该硬接一句
  const bare = scoreWake({
    scene: SCENES.IDLE_MESSAGE, now: DAY, text: '我明天体检', pendingTopics: topicPending(), random: NO_JITTER
  });
  check('「我明天体检」只记不接（不硬凑话）', bare.verdict === 'hold', `score=${bare.score}`);

  check('话题相关度能连起口语改写', topicRelevance('明天体检', '我明天要去医院体检') === 1);
  check('无关的话不算命中', topicRelevance('明天体检', '今天好热') === 0);
}

console.log('\n[4] 主动开话题：没理由就别冒泡');
{
  const noReason = scoreWake({
    scene: SCENES.PROACTIVE, now: DAY, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 8 * 3600 * 1000, pendingTopics: [], random: NO_JITTER
  });
  check('没有待续话题时主动开口不过线', noReason.verdict === 'hold', `score=${noReason.score}`);

  const withReason = scoreWake({
    scene: SCENES.PROACTIVE, now: DAY, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 8 * 3600 * 1000, pendingTopics: topicPending(), random: NO_JITTER
  });
  check('有待续话题时主动开口过线', withReason.verdict === 'pass', `score=${withReason.score}`);

  const quietNight = scoreWake({
    scene: SCENES.PROACTIVE, now: NIGHT, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 8 * 3600 * 1000, pendingTopics: topicPending(), random: NO_JITTER
  });
  check('深夜即使有事也不主动开口', quietNight.verdict === 'hold', `score=${quietNight.score}`);

  const ignored = scoreWake({
    scene: SCENES.PROACTIVE, now: DAY, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 8 * 3600 * 1000, pendingTopics: topicPending(), proactiveUnanswered: 3, random: NO_JITTER
  });
  check('连续 3 次没人接就闭嘴', ignored.verdict === 'hold', `score=${ignored.score}`);

  const recent = scoreWake({
    scene: SCENES.PROACTIVE, now: DAY, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 3600 * 1000, pendingTopics: topicPending(), random: NO_JITTER
  });
  const far = scoreWake({
    scene: SCENES.PROACTIVE, now: DAY, quietMs: 3 * 3600 * 1000,
    msSinceLastProactive: 8 * 3600 * 1000, pendingTopics: topicPending(), random: NO_JITTER
  });
  check('刚开过口会扣分', recent.score < far.score, `${far.score} → ${recent.score}`);
}

console.log('\n[5] 冷场试探');
{
  const withTopic = scoreWake({
    scene: SCENES.IDLE_RETRY, now: DAY, pendingTopics: topicPending(), msSinceLastProactive: 2 * 3600 * 1000, random: NO_JITTER
  });
  check('有没聊完的事可以顺着说', withTopic.verdict === 'pass', `score=${withTopic.score}`);

  const justProbed = scoreWake({
    scene: SCENES.IDLE_RETRY, now: DAY, pendingTopics: topicPending(), msSinceLastProactive: 5 * 60 * 1000, random: NO_JITTER
  });
  check('刚试探过不连着来', justProbed.verdict === 'hold', `score=${justProbed.score}`);
}

console.log('\n[6] 三种模式的行为契约');
{
  // random 依次被消耗：第 1 次给 legacyTrigger，第 2 次给 jitter
  const seq = (vals) => { let i = 0; return () => vals[i++ % vals.length]; };

  const shadow = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { mode: 'shadow' },
    now: DAY, text: '哈哈哈哈', random: seq([0.1, 0.5])
  });
  check('shadow：骰子中了就照中，分数再低也不拦', shadow.trigger === true);
  check('shadow：同时记下"按评分会怎样"', shadow.scored.verdict === 'hold');

  const gatePass = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { mode: 'gate' },
    now: DAY, text: '这个方案还有哪里要改吗', random: seq([0.1, 0.5])
  });
  check('gate：骰子中 + 分数够 → 开口', gatePass.trigger === true);

  const gateBlock = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { mode: 'gate' },
    now: DAY, text: '哈哈哈哈', random: seq([0.1, 0.5])
  });
  check('gate：骰子中了但分数不够 → 不开口（只会更省）', gateBlock.trigger === false);

  const gateNoDice = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 0, config: { mode: 'gate' },
    now: DAY, text: '这个方案还有哪里要改吗', random: seq([0.9, 0.5])
  });
  check('gate：骰子没中，分数再高也不开口', gateNoDice.trigger === false);

  const replaceHigh = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 0, config: { mode: 'replace' },
    now: DAY, text: '这个方案还有哪里要改吗', random: seq([0.9, 0.5])
  });
  check('replace：只看分数，骰子不作数', replaceHigh.trigger === true);

  const off = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { enabled: false },
    now: DAY, text: '哈哈哈哈', random: seq([0.1, 0.5])
  });
  check('关闭时退回老逻辑', off.trigger === true && off.mode === 'off');
}

console.log('\n[7] 待续话题的抽取与去重');
{
  const a = extractTopicCandidates('我明天要去面试', { key: 'private:1', now: DAY });
  check('抽到「明天要去面试」', a.length === 1 && a[0].weight === 70, JSON.stringify(a));

  const b = extractTopicCandidates('体检结果出来了，一切正常', { key: 'private:1', now: DAY });
  check('已完成的事不抽', b.length === 0);

  const c = extractTopicCandidates('你明天面试吗', { key: 'private:1', now: DAY });
  check('问别人的事不抽', c.length === 0);

  const d = extractTopicCandidates('哈哈', { key: 'private:1', now: DAY });
  check('太短的不抽', d.length === 0);

  const e = extractTopicCandidates('我检查了一下配置', { key: 'private:1', now: DAY });
  check('无时间词无待续动作的不抽', e.length === 0);

  const f = extractTopicCandidates('下周要交材料了', { key: 'group:1', now: DAY });
  check('时间+待续动作抽得到', f.length === 1 && f[0].weight === 70);

  check('同一件事能认出是同一件', sameTopic('明天去医院复查', '明天去医院复查一下'));
  check('不同的事不会被合并', !sameTopic('明天体检查结果', '下周交材料'));

  const merged = mergeTopics(
    [{ id: 'x', key: 'private:1', topic: '明天去医院复查', weight: 55, status: 'open', createdAt: DAY }],
    [{ topic: '明天去医院复查一下', weight: 70, key: 'private:1', createdAt: DAY }],
    { now: DAY }
  );
  check('同一件事只留一条', merged.length === 1, `len=${merged.length}`);
  check('再提一次权重上调', merged[0].weight > 55, `w=${merged[0].weight}`);
}

console.log('\n[8] 待续话题的过期与冷却');
{
  const old = [{ id: 'o', key: 'private:1', topic: '很久以前的事', weight: 90, status: 'open', createdAt: DAY - 20 * 86400000 }];
  check('超过 TTL 的被清掉', pruneTopics(old, { now: DAY }).length === 0);

  const fresh = [{ id: 'f', key: 'private:1', topic: '下周答辩', weight: 70, status: 'open', createdAt: DAY - 86400000 }];
  check('一周内的留着', pruneTopics(fresh, { now: DAY }).length === 1);

  const mentioned = markTopicMentioned(fresh, 'f', DAY);
  check('刚提过的话题紧迫度归零', topicUrgency(mentioned[0], DAY + 3600 * 1000) === 0);
  check('冷却过后恢复权重', topicUrgency(mentioned[0], DAY + 12 * 3600 * 1000) > 0);

  const byKey = topicsForKey([
    { id: '1', key: 'private:1', topic: 'a', status: 'open' },
    { id: '2', key: 'group:9', topic: 'b', status: 'open' },
    { id: '3', key: 'private:1', topic: 'c', status: 'done' }
  ], 'private:1');
  check('只取本会话、未了结的', byKey.length === 1 && byKey[0].id === '1');
}

console.log('\n[9] 日志行可读');
{
  const r = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { mode: 'gate' },
    now: DAY, text: '哈哈哈哈', random: (() => { const v = [0.1, 0.5]; let i = 0; return () => v[i++ % 2]; })()
  });
  const line = formatScoreLine(SCENES.IDLE_MESSAGE, r);
  check('日志带场景/分数/新旧结论', /idleMessage/.test(line) && /分=/.test(line) && /旧=/.test(line) && /新=/.test(line), line);
}

// ── 2026-11-22 新增：抽取侧的「谁的事」「算什么待续」契约 ──────────────────
// 起因：80 条话题全是「明早揭盖」「今晚想好咸淡」这类群聊玩笑，把表灌满，
// 真正该回访的事一条都没进来。下面这组断言就是防止再长回垃圾场。
console.log('\n[10] 主体归属：只记「说话人自己的事」');
{
  // 「他明天要去面试」——第三人称主语在首位，不是说话人的事。旧逻辑靠「自己」二字误判成第一人称。
  const other = extractTopicCandidates('他明天要去面试', { key: 'group:1', now: DAY });
  check('第三人称开头的事不抽', other.length === 0, JSON.stringify(other));

  const otherShe = extractTopicCandidates('她说下周要去体检', { key: 'group:1', now: DAY });
  check('「她说…」不抽', otherShe.length === 0, JSON.stringify(otherShe));

  const mine = extractTopicCandidates('我明天要去面试', { key: 'group:1', now: DAY });
  check('自己的事照抽', mine.length === 1 && mine[0].weight === 70, JSON.stringify(mine));

  const noSelfButPersonal = extractTopicCandidates('明天早上八点体检，得空腹', { key: 'group:1', now: DAY });
  check('省略主语但说的是自己的事，照抽', noSelfButPersonal.length === 1, JSON.stringify(noSelfButPersonal));

  // 反例的反面：第三人称当宾语时，主语仍是我，这句是我自己的待续 → 必须照抽
  const selfWithOther = extractTopicCandidates('我跟他说明天面试的事', { key: 'private:1', now: DAY });
  check('「我跟他说明天…」是我自己的事，照抽', selfWithOther.length === 1, JSON.stringify(selfWithOther));
}

console.log('\n[11] 时间词的两种用法：指向未来 vs 随口一说');
{
  // 「明早揭盖」「今晚想好」都是"某时之前做完"，不是"某时之后有件事"。不该当待续。
  const withinDay = extractTopicCandidates('咸淡今晚想好，明早揭盖我第一个尝', { key: 'group:1', now: DAY });
  check('「今晚想好 / 明早揭盖」不抽', withinDay.length === 0, JSON.stringify(withinDay));

  const chit = extractTopicCandidates('我去眯一会儿', { key: 'group:1', now: DAY });
  check('「我去眯一会儿」不抽', chit.length === 0, JSON.stringify(chit));

  const joke = extractTopicCandidates('手搁桌面上就算报名了，八点我敲完你再动', { key: 'group:1', now: DAY });
  check('「就算报名了」的玩笑不抽', joke.length === 0, JSON.stringify(joke));

  const real = extractTopicCandidates('我明天面试', { key: 'group:1', now: DAY });
  check('「我明天面试」（5 字）也要抽得到', real.length === 1 && real[0].weight === 70, JSON.stringify(real));

  const result = extractTopicCandidates('等体检结果出来我再跟你讲', { key: 'group:1', now: DAY });
  check('「等…结果出来」抽得到', result.length === 1, JSON.stringify(result));
}

console.log('\n[12] 群聊门槛更高：玩笑不灌表、但真事照样进');
{
  const jokeInGroup = extractTopicCandidates('明早揭盖你们自己数，数少了算我的', { key: 'group:1', group: true, now: DAY });
  check('群聊里纯时间词不抽', jokeInGroup.length === 0, JSON.stringify(jokeInGroup));

  const realInGroup = extractTopicCandidates('我下周三要去医院复查', { key: 'group:1', group: true, now: DAY });
  check('群聊里自己的待续动作照抽', realInGroup.length === 1, JSON.stringify(realInGroup));

  const privateJoke = extractTopicCandidates('明早揭盖你们自己数，数少了算我的', { key: 'private:1', group: false, now: DAY });
  check('私聊同一句虽也偏弱，但不因此错误放行', privateJoke.length === 0, JSON.stringify(privateJoke));
}

console.log('\n[13] 启动体检：旧判据进来的条目要被扫掉');
{
  const old = [
    { id: 'a', key: 'group:1', topic: '我去眯一会儿', weight: 50, status: 'open', createdAt: DAY },
    { id: 'b', key: 'group:1', topic: '咸淡今晚想好，明早揭盖我第一个尝', weight: 45, status: 'open', createdAt: DAY },
    { id: 'c', key: 'private:1', topic: '我下周三要去医院复查', weight: 70, status: 'open', createdAt: DAY }
  ];
  const r = revalidateTopics(old, { now: DAY });
  check('玩笑被扫掉、真事留下', r.kept.length === 1 && r.kept[0].id === 'c', JSON.stringify(r.kept.map((x) => x.topic)));
  check('被扫掉的带原因，便于日志审计', r.dropped.length === 2 && r.dropped.every((d) => d.dropReason), JSON.stringify(r.dropped));
  check('空表不会崩', revalidateTopics(null, { now: DAY }).kept.length === 0);
  const mixed = revalidateTopics([
    { id: 'p', key: 'private:1', topic: '我下周三要去医院复查', weight: 70, status: 'open', createdAt: DAY },
    { id: 'z', key: 'weird:9', topic: '我下周三要去医院复查', weight: 70, status: 'open', createdAt: DAY }
  ], { now: DAY });
  check('未知场所键与私聊键走同一条 kept/dropped 路径', Array.isArray(mixed.kept) && Array.isArray(mixed.dropped) && mixed.kept.some((x) => x.id === 'p') === mixed.kept.some((x) => x.id === 'z') && mixed.dropped.some((x) => x.id === 'p') === mixed.dropped.some((x) => x.id === 'z'));
}

// ── block 模式（2026-11-22）：只否决、不放行 ────────────────────────────────
// 为什么单独测：gate 的问题是「分不够就闭嘴」，实测会把 90% 的开口砍掉；
// block 必须保证**只有**刷屏/吵架/深夜这三种情况能把开口压下去，别的一概不插手。
console.log('\n[14] block 模式：只否决、不放行（保住人味的那把闸）');
{
  const cfg = { ...SCORE_DEFAULTS, mode: 'block', nightFrom: 0, nightTo: 7, jitter: 0 };
  const diceOn = () => 0;   // 骰子必中
  const diceOff = () => 0.999;
  const noon = Date.parse('2026-11-22T14:00:00+08:00');
  const at2am = Date.parse('2026-11-22T02:00:00+08:00');

  // ① 骰子没中 → 一定不开口（block 不放行）
  const quiet = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 0, config: cfg, random: diceOff, now: noon, text: '我有件事想问你，你觉得这事怎么办才好？' });
  check('骰子没中就绝不开口（评分不能替骰子放行）', quiet.trigger === false, formatScoreLine('t', quiet));

  // ② 骰子中了 + 普通内容 → 照旧开口（这是"人味"的底线）
  const normal = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: noon, text: '今天下午这个会开得有点长' });
  check('骰子中了且没踩硬禁 → 照旧开口', normal.trigger === true, formatScoreLine('t', normal));

  // ③ 深夜：分再高也压住（问句 + 有内容 = 55 分，旧逻辑会开口）
  const night = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: at2am, text: '明天那个表的数字你核对完了吗？我这边看着不太对' });
  check('深夜分再高也不开口', night.trigger === false && night.blockedBy.includes('night'), formatScoreLine('t', night));

  // ④ 吵架：压住
  const fight = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: noon, text: '你有病吧天天在群里吵，能不能闭嘴' });
  check('吵架气味压住', fight.trigger === false && fight.blockedBy.includes('conflict'), formatScoreLine('t', fight));

  // ⑤ 刷屏 + 问句 + 有内容 + 接上待续话题：75 分够线就放（群里真在问事，不能不接）
  const askInFlood = decideWake({
    scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: noon,
    text: '那个退款流程到底怎么走啊？我点了好几次都没反应', sameSenderRecent: 5,
    pendingTopics: [{ id: 'x', topic: '退款流程还没走通', weight: 80, createdAt: noon - 3600000, status: 'open' }]
  });
  check('刷屏时真问句（≥60 分）仍放行', askInFlood.trigger === true, formatScoreLine('t', askInFlood));
  // ⑤b 门槛真的是 60：光问句+内容（35 分）要压住，不能因为"是个问句"就无条件放
  const askOnly = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: noon, text: '那个退款流程到底怎么走啊？我点了好几次都没反应', sameSenderRecent: 5 });
  check('刷屏时问句但只有 35 分 → 压住（门槛真在起作用）', askOnly.trigger === false && askOnly.blockedBy.includes('flood'), formatScoreLine('t', askOnly));

  // ⑥ 刷屏 + 只有内容没问句（30 分）：压住
  const chatInFlood = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfg, random: diceOn, now: noon, text: '我刚从食堂回来，人特别多排了二十分钟', sameSenderRecent: 5 });
  check('刷屏时闲聊（<60 分）压住', chatInFlood.trigger === false && chatInFlood.blockedBy.includes('flood'), formatScoreLine('t', chatInFlood));

  // ⑦ 否决项可配：拿掉 soft 列表就只认硬禁
  const cfgNoSoft = { ...cfg, blockSoft: [] };
  const noSoft = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: cfgNoSoft, random: diceOn, now: noon, text: '我刚从食堂回来，人特别多排了二十分钟', sameSenderRecent: 5 });
  check('blockSoft 清空后刷屏不再否决（配置真的接进去）', noSoft.trigger === true, formatScoreLine('t', noSoft));

  // ⑧ 默认否决项就是"吵架+深夜"硬禁、"刷屏"软禁，别被人悄悄改掉
  check('硬禁默认 = conflict+night', HARD_BLOCK_DEFAULT.join(',') === 'conflict,night', HARD_BLOCK_DEFAULT.join(','));
  check('软禁默认 = flood', HARD_SOFT_DEFAULT.join(',') === 'flood', HARD_SOFT_DEFAULT.join(','));

  // ⑨ 日志要能看出被谁压住，不然排查时只能靠猜
  check('压住原因写进日志行', /压住=night/.test(formatScoreLine(SCENES.IDLE_MESSAGE, night)), formatScoreLine('t', night));
  // ⑩ shadow 仍不改行为（别为了新模式把旧的影子语义搞坏）
  const shadow = decideWake({ scene: SCENES.IDLE_MESSAGE, legacyProbability: 1, config: { ...SCORE_DEFAULTS, mode: 'shadow' }, random: diceOn, now: at2am, text: '你有病吧' });
  check('shadow 模式不受 block 影响', shadow.trigger === true && shadow.mode === 'shadow');
}

// ── 2026-11-24 新增：可回访性闸（默认关，只加开关不改现网行为）──────────────
// 起因：存量 5 条话题全是「研究体检报告挺别致」「监工费不报销」「考试真累」这类吐槽，
// 带动作词但没有一件未来会发生的事——回访只会尬聊。开关打开后只收「未来才发生/在等结果」。
console.log('\n[15] 可回访性闸（revisitableOnly，默认关）');
{
  const ON = { ...TOPIC_DEFAULTS, revisitableOnly: true };
  const joke = '这学期第五次考试，真的很累';
  const off = extractTopicCandidates(joke, { key: 'group:1', now: DAY });
  check('默认关：吐槽照旧进表（行为不变）', off.length === 1, JSON.stringify(off));
  const on = extractTopicCandidates(joke, { key: 'group:1', now: DAY, config: ON });
  check('开关打开：无未来锚点的吐槽不进表', on.length === 0, JSON.stringify(on));

  const real = extractTopicCandidates('我明天要去面试', { key: 'group:1', now: DAY, config: ON });
  check('开关打开：未来时间+日程动作照收', real.length === 1, JSON.stringify(real));

  const result = extractTopicCandidates('等体检结果出来我再跟你讲', { key: 'group:1', now: DAY, config: ON });
  check('开关打开：还在等结果也算可回访', result.length === 1, JSON.stringify(result));

  const vent = extractTopicCandidates('我明天考试，真的很累', { key: 'group:1', now: DAY, config: ON });
  check('开关打开：有未来锚点但纯吐槽仍不进表', vent.length === 0, JSON.stringify(vent));

  const rv = revalidateTopics(
    [
      { id: 'j', key: 'group:1', topic: '硒鼓钱谁报销，这才是第二问', weight: 55, status: 'open', createdAt: DAY },
      { id: 'r', key: 'group:1', topic: '我下周三要去医院复查', weight: 70, status: 'open', createdAt: DAY }
    ],
    { now: DAY, config: ON }
  );
  check('启动体检用开关注入：旧吐槽被扫、真事留下', rv.kept.length === 1 && rv.kept[0].id === 'r', JSON.stringify(rv.kept.map((x) => x.topic)));
}

console.log(`\n${'─'.repeat(56)}`);
console.log(`${pass} PASS / ${fail} FAIL`);
if (fail) {
  console.log('失败项：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
