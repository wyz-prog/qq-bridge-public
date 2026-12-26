// 好感度系统测试（2026-10-26）—— node scripts/test-affinity.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AFFINITY_DEFAULTS, resolveAffinityConfig, classifyMessage, detectKindness,
  applyAttack, applyKindness, tierFloorForAffinity, createAffinityStore, buildGrudgeNudge
} from '../src/affinity/affinity-lib.js';
import { buildRoastNudge } from '../src/roast-lib.js';

const acfg = resolveAffinityConfig(undefined);
assert.equal(acfg.base, 60);
assert.equal(acfg.kindDailyCap, 6);
// 覆盖生效 + 越界钳制
assert.equal(resolveAffinityConfig({ socialV2: { affinity: { base: 999 } } }).base, 100);
assert.equal(resolveAffinityConfig({ socialV2: { affinity: { attackPenalty: 0 } } }).attackPenalty, 1);
console.log('ok 1 配置解析与钳制');

// 定性：攻击优先于哄，阴阳怪气挡在哄前面
// 2026-12-01 分档后：账本只有「人身侮辱硬词 + 脏话」才自动扣分，其余弱词降成 softAttack
// （只留痕、不改分，见 affinity-lib.HARD_ATTACK_RE 上方的实证：鲸鱼群 53 条记账里 48 条
// 是斗嘴，硬扣把好人打到下限）。所以这里要按分档断，不能再用「命中骂词 = attack」：
//   · 硬攻击（会扣分）：脏话 / 人身侮辱（垃圾、废物…）/ 指名驱赶（滚）
//   · 软攻击（只留痕）：蠢、笨、阴阳、嫌、装、胖 这类
// 情绪层那一侧仍会因 softAttack 记一条「被说了，有点委屈」，不是完全没反应
// （见 src/emotion-lib.js 的 softAttack 分支与 test-semantic-target 第六节）。
const scold = classifyMessage('你个垃圾');
assert.equal(scold.attack, true);
assert.equal(scold.kind, false);
const softScold = classifyMessage('你又蠢又笨');
assert.equal(softScold.attack, false, '蠢/笨 属斗嘴弱词，不自动扣分');
assert.equal(softScold.softAttack, true, '但必须被认出来留痕，不能当成没骂');
assert.equal(softScold.kind, false, '骂人的话不能被当成哄');
const sarcasm = classifyMessage('呵呵，真是厉害呢');
assert.equal(sarcasm.softAttack, true, '阴阳怪气归软档（只留痕），不自动扣分');
assert.equal(sarcasm.attack, false);
assert.equal(sarcasm.kind, false, '同一句不能既挨骂又被哄');
const sorry = classifyMessage('对不起嘛，别生气了，是我的错');
assert.equal(sorry.attack, false);
assert.equal(sorry.kind, true);
assert.deepEqual(sorry.kindKinds, ['apology']);
const praise = classifyMessage('小鲸鱼真可爱');
assert.equal(praise.kind, true);
assert.deepEqual(praise.kindKinds, ['praise']);
assert.equal(detectKindness('今天天气不错').kinds.length, 0, '无关消息不入账');
console.log('ok 2 消息定性（攻击优先 / 阴阳怪气不误判成哄）');

// 攻击扣分：普通 vs 脏话
let rec = { score: 60, lastTouch: Date.now() };
applyAttack(rec, { dirty: false }, acfg);
assert.equal(rec.score, 60 - acfg.attackPenalty);
applyAttack(rec, { dirty: true }, acfg);
assert.equal(rec.score, 60 - acfg.attackPenalty - acfg.dirtyPenalty);
assert.equal(rec.score, 60 - 14 - 26, '默认参数下两刀 40 分');
console.log('ok 3 攻击扣分（脏话更重）');

// 哄回血：每日上限 + 隔日重置
const now = Date.now();
rec = { score: 32, lastTouch: now, dayGain: { date: '', gain: 0 } };
let gain = applyKindness(rec, acfg, now);
assert.equal(gain, 2);
assert.equal(rec.score, 34);
gain = applyKindness(rec, acfg, now + 60_000);
gain = applyKindness(rec, acfg, now + 120_000);
assert.equal(gain, 2, '第三条还有额度');
assert.equal(rec.dayGain.gain, 6, '当日累计封顶 6');
gain = applyKindness(rec, acfg, now + 180_000);
assert.equal(gain, 0, '当天哄不动了 —— 慢慢哄好');
const nextDay = now + 24 * 3600 * 1000 + 60_000;
gain = applyKindness(rec, acfg, nextDay);
assert.equal(gain, 2, '隔日额度重置');
console.log('ok 4 哄回血受每日上限约束');

// 自然回落：低于基线、隔了几天没动静
rec = { score: 8, lastTouch: now - 3 * 24 * 3600 * 1000 };
applyKindness(rec, acfg, now);
assert.equal(rec.score, 8 + 3 + 2, '3 天没动静先自然回 3 点，再叠加哄的 2 点');
rec = { score: 55, lastTouch: now - 30 * 24 * 3600 * 1000 };
applyAttack(rec, { dirty: false }, acfg, now);
assert.equal(rec.score, 60 - acfg.attackPenalty, '自然回落不越过基线 60');
console.log('ok 5 自然回落以天计、不越基线');

// 档位下限
assert.equal(tierFloorForAffinity(60, acfg), 0);
assert.equal(tierFloorForAffinity(41, acfg), 0);
assert.equal(tierFloorForAffinity(39, acfg), 1);
assert.equal(tierFloorForAffinity(19, acfg), 2);
assert.equal(tierFloorForAffinity(null, acfg), 0, '没打过交道的没有档位加成');
// 敌对的人一句攻击直接火力全开
const hostile = buildRoastNudge({ types: ['stupid'], attackCount: 1, tierFloor: 2 });
assert.match(hostile, /怼人模式开/, '好感 19 的人骂一句直接进档2');
assert.equal(buildRoastNudge({ types: ['stupid'], attackCount: 1, tierFloor: 0 }).includes('怼人模式开'), false);
// 老大不受档位下限影响
const ownerHit = buildRoastNudge({ types: ['stupid'], attackCount: 1, tierFloor: 2, isOwner: true });
assert.equal(ownerHit.includes('怼人模式开'), false, '老大是终身档0');
console.log('ok 6 档位下限与老大豁免');

// 记仇提示
assert.equal(buildGrudgeNudge({ sender: '路人', score: 60, acfg }), '');
const grudge = buildGrudgeNudge({ sender: '路人甲', score: 35, acfg });
assert.match(grudge, /印象不好/);
const hostile2 = buildGrudgeNudge({ sender: '路人乙', score: 15, acfg });
assert.match(hostile2, /直接怼/);
assert.equal(buildGrudgeNudge({ sender: 'x', score: 35, acfg: { ...acfg, enabled: false } }), '');
console.log('ok 7 记仇提示按需注入');

// 账本持久化（独立文件 + 原子写）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'affinity-test-'));
const file = path.join(dir, 'affinity.json');
const cfg = resolveAffinityConfig(undefined);
const store1 = createAffinityStore(file, {});
store1.recordAttack('group:1', '张三', { dirty: false }, cfg);
store1.recordKindness('group:1', '李四', cfg);
assert.equal(store1.scoreOf('group:1', '张三', cfg), 46);
assert.equal(store1.scoreOf('group:1', '李四', cfg), 62);
assert.equal(store1.scoreOf('group:1', '王五', cfg), null, '陌生人无分数');
const store2 = createAffinityStore(file, {}); // 重启后从盘上读回
assert.equal(store2.scoreOf('group:1', '张三', cfg), 46, '重启不丢账');
fs.rmSync(dir, { recursive: true, force: true });
console.log('ok 8 账本独立文件持久化');

// 9 负值域（2026-11-19）：好感能被骂到负数、下限可配、自然回落仍向 base 靠。
assert.equal(acfg.minScore, -60, '默认下限 -60');
assert.equal(resolveAffinityConfig({ socialV2: { affinity: { minScore: -30 } } }).minScore, -30, '下限可配');
assert.equal(resolveAffinityConfig({ socialV2: { affinity: { minScore: 5 } } }).minScore, 0, '下限不许为正');
const negRec = { score: 10, attackTotal: 0, lastAttack: 0, lastTouch: Date.now() };
const d1 = applyAttack(negRec, { dirty: true }, acfg);
assert.equal(negRec.score, -16, '10 分被脏骂 -26 → -16（负值域生效）');
assert.equal(d1, 26);
for (let i = 0; i < 10; i++) applyAttack(negRec, { dirty: true }, acfg);
assert.equal(negRec.score, -60, '骂到底封在 minScore -60，不再挤在 0');
assert.equal(tierFloorForAffinity(negRec.score, acfg), 2, '负值仍是敌对档（怼人 tier2）');
assert.ok(buildGrudgeNudge({ sender: '某人', score: negRec.score, acfg }).includes('记着'), '负值仍注入记仇提示');
// 自然回落：负值向 base 爬（恨意随时间淡）
const before2 = -50;
// applyDrift 未导出，借 store.scoreOf 验证（它会触发 drift）
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-neg-'));
const file2 = path.join(dir2, 'a.json');
fs.writeFileSync(file2, JSON.stringify({ version: 1, people: { 'k::谁': { score: -50, lastTouch: Date.now() - 3 * 86400_000 } } }));
const st2 = createAffinityStore(file2, {});
assert.ok(st2.scoreOf('k', '谁', acfg) > before2, '负值随时间向基线回升');
fs.rmSync(dir2, { recursive: true, force: true });
console.log('ok 9 负值域（骂到负数 / 下限 / 回落 / 敌对档仍生效）');

console.log('全部通过（9 组）。');
