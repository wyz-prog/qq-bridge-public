// 有机感层专项测试：话题疲劳 / 迟到承认 / 每日心情底色（2026-11-20）
import {
  topicFatigueLine, lateReplyLine, dailyMoodLine, buildOrganicLines,
  ORGANIC_DEFAULTS
} from '../src/organic-lib.js';

let pass = 0, fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; }
  else { fail++; console.log(`FAIL ${name}${extra ? ' | ' + extra : ''}`); }
}

const TF = ORGANIC_DEFAULTS.topicFatigueTail;
const LR = ORGANIC_DEFAULTS.lateReplyTail;
const NOW = Date.parse('2026-11-20T14:00:00+08:00');
const msg = (plain, opts = {}) => ({ plain, sender: '老大', time: NOW, ...opts });

// ── ① 话题疲劳 ────────────────────────────────────────────────────────
ok(topicFatigueLine([]) === '', '空消息不触发');
ok(topicFatigueLine([msg('体检结果出来了', { time: NOW - 1e5 })]) === '', '单条不触发');
// 连续 4 条含公共 3 字串「体检报告」的子串
const fatigue = [
  msg('你看这个体检报告', { time: NOW - 4e5 }),
  msg('体检报告我看了', { time: NOW - 3e5 }),
  msg('那个体检报告咋样', { time: NOW - 2e5 }),
  msg('体检报告到底几点出', { time: NOW - 1e5 })
];
ok(topicFatigueLine(fatigue) === TF, '连续4条同话题触发', JSON.stringify(topicFatigueLine(fatigue).slice(0, 12)));
ok(topicFatigueLine(fatigue.slice(0, 3)) === '', '只有3条同话题不触发（默认阈值4）');
// 我方的话不算疲劳源
ok(topicFatigueLine(fatigue.map((m, i) => (i === 3 ? { ...m, isSelf: true } : m))) === '', '混一条自己说的就不算连续');
// 短消息不凑数
ok(topicFatigueLine([msg('嗯'), msg('哈'), msg('哦'), msg('对')]) === '', '纯短附和不触发');
// 关掉
ok(topicFatigueLine(fatigue, { topicFatigue: false }) === '', '单独关话题疲劳');
ok(topicFatigueLine(fatigue, { enabled: false }) === '', '总关');

// ── ② 迟到承认 ────────────────────────────────────────────────────────
const base = { now: NOW };
ok(lateReplyLine([msg('在吗', { time: NOW - 100 * 60000 })], base) === LR, '隔100分钟触发');
ok(lateReplyLine([msg('在吗', { time: NOW - 2 * 3600000 })], base) === LR, '隔2小时触发');
ok(lateReplyLine([msg('在吗', { time: NOW - 30 * 60000 })], base) === '', '隔30分钟不触发（未到90分钟下限）');
ok(lateReplyLine([msg('在吗', { time: NOW - 7 * 3600000 })], base) === '', '隔7小时不触发（超6小时归旧账档）');
ok(lateReplyLine([msg('在吗', { time: 0 })], base) === '', '无时间戳不触发');
ok(lateReplyLine([msg('在吗', { time: NOW - 100 * 60000, isSelf: true })], base) === '', '只有自己发的不触发');
ok(lateReplyLine([msg('在吗', { at: NOW - 100 * 60000 })], base) === LR, 'v2 的 at 字段也认');
ok(lateReplyLine([msg('在吗', { time: NOW - 100 * 60000 })], { ...base, lateReply: false }) === '', '单独关迟到承认');

// ── ③ 每日心情底色 ────────────────────────────────────────────────────
const mood1 = dailyMoodLine({ key: 'private:<qq-id>', now: NOW, effective: {} });
ok(mood1.includes('【今天的状态】'), '平坦情绪给底色', mood1.slice(0, 16));
const mood2 = dailyMoodLine({ key: 'private:<qq-id>', now: NOW + 60000, effective: {} });
ok(mood1 === mood2, '同一天同一会话底色稳定（不随轮次乱跳）');
const mood3 = dailyMoodLine({ key: 'private:999', now: NOW, effective: {} });
ok(typeof mood3 === 'string' && mood3.includes('【今天的状态】'), '不同会话也有底色');
const nextDay = dailyMoodLine({ key: 'private:<qq-id>', now: NOW + 86400000, effective: {} });
ok(typeof nextDay === 'string', '跨天能算（不抛错）');
ok(dailyMoodLine({ key: 'private:<qq-id>', now: NOW, effective: { sadness: 56 } }) === '', '情绪过线时底色让位');
ok(dailyMoodLine({ key: 'k', now: NOW, effective: { anger: 70 } }) === '', '愤怒过线时底色让位');
ok(dailyMoodLine({ key: 'k', now: NOW, effective: { sadness: 10 } }).includes('【今天的状态】'), '情绪未过线仍给底色');
ok(dailyMoodLine({ key: 'k', now: NOW }, { dailyMood: false }) === '', '单独关每日底色');

// ── ④ 组装 ────────────────────────────────────────────────────────────
// 组装：话题疲劳需要连续4条同话题，迟到需要最新一条隔100分钟——把最新那条时间戳改成100分钟前
const fatigueAndLate = fatigue.map((m, i) => (i === 3 ? { ...m, time: NOW - 100 * 60000 } : m));
const all = buildOrganicLines({ messages: fatigueAndLate, key: 'k', now: NOW, effective: {} });
ok(all.length === 3, '三项同时命中给3行', `实得 ${all.length}`);
ok(all[0] === TF && all[1] === LR && all[2].includes('【今天的状态】'), '注入顺序：疲劳→迟到→底色');
const calm = buildOrganicLines({ messages: [msg('哈', { time: NOW })], key: 'k', now: NOW, effective: { sadness: 60 } });
ok(calm.length === 0, '日常消息+有情绪 → 一行都不给（零token）');

console.log(`\n有机感层专项：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
