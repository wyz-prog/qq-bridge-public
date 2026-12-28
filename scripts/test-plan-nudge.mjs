// 判据：提前停下 nudge（src/plan/plan-nudge.js）
// 口径：只在"她自己醒来 + 没人找她 + 真超时"时注入一句，同一个动作只提醒一次，异常不挂唤醒。
//   N1 没有动作 → 不注入
//   N2 有动作没 declared 时长 → 不注入（不知道打算做到几点，无从判超时）
//   N3 还在预计终点内 → 不注入
//   N4 超时 20 分（<30）→ 不注入
//   N5 超点 6 分（5~10 窗口内）→ 注入，文案里有标题和计划终点
//   N6 超时 270 分但 focusAge 300（>240）→ 不注入（陈账，不是真拖）
//   N7 同一个动作第二次 → 不注入（去重戳）
//   N8 换了动作（新 startedAt）→ 再注入
//   N9 动作已结束 → 不注入
//   N10 开关关掉 → 不注入
//   N11 去重戳落盘可读
//   N12 maxChars 收紧时按整行收，不切半句
//   N13 目录不存在/非法入参不抛
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { judgeNudge, buildPlanNudgeBlock, resolveNudgeConfig } from '../src/plan/plan-nudge.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const now = Date.parse('2026-12-13T21:00:00+08:00');
const MIN = 60000;
const mk = (overrunMin, ageMin, extra = {}) => {
  const startedAt = now - ageMin * MIN;
  const expectedMs = (ageMin - overrunMin) * MIN;
  return { title: '写点东西', activity: 'write_playground', startedAt, expectedMs, expectedEndAt: startedAt + expectedMs, endedAt: 0, ...extra };
};

ok('N1 没有动作', judgeNudge({ focus: null, now }).fire === false);
ok('N2 没计划时长', judgeNudge({ focus: mk(0, 60, { expectedEndAt: 0, expectedMs: 0 }), now }).fire === false);
ok('N3 还在预计终点内', judgeNudge({ focus: mk(-10, 50), now }).fire === false);
ok('N4 只超 3 分（未到 5 分门槛）', judgeNudge({ focus: mk(3, 40), now }).fire === false);

const n5 = judgeNudge({ focus: mk(6, 40), now });
ok('N5 超 6 分（5~10 窗口内）→ 提醒', n5.fire === true && n5.overrunMin === 6 && n5.focusAgeMin === 40, JSON.stringify(n5));
ok('N6 陈账不提醒', judgeNudge({ focus: mk(270, 300), now }).fire === false);
ok('N9 已结束不提醒', judgeNudge({ focus: mk(60, 120, { endedAt: now - MIN }), now }).fire === false);
ok('N10 关掉开关', judgeNudge({ focus: mk(60, 120), now, cfg: { socialV2: { planNudge: { enabled: false } } } }).fire === false);
ok('N11 阈值可配（afterMin=8 时超 6 分不提醒）', judgeNudge({ focus: mk(6, 40), now, cfg: { socialV2: { planNudge: { afterMin: 8 } } } }).fire === false);
ok('N11c 失效线上限可配（maxOverrunMin=3 时超 6 分不提醒）', judgeNudge({ focus: mk(6, 40), now, cfg: { socialV2: { planNudge: { maxOverrunMin: 3 } } } }).fire === false);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-'));
const focus = mk(6, 40);
const t1 = buildPlanNudgeBlock({ stateDir: tmp, focus, now, clockText: (ts) => new Date(ts).toTimeString().slice(0, 5) });
ok('N5b 注入文本带标题与超时分钟', t1.includes('写点东西') && t1.includes('6 分钟') && t1.includes('【你手上这件事超时了】'), JSON.stringify(t1.slice(0, 60)));
const t2 = buildPlanNudgeBlock({ stateDir: tmp, focus, now: now + MIN, clockText: (ts) => new Date(ts).toTimeString().slice(0, 5) });
ok('N7 同一动作只提醒一次', t2 === '', JSON.stringify(t2));
const t3 = buildPlanNudgeBlock({ stateDir: tmp, focus: { ...mk(6, 40), startedAt: now - 200 * MIN, expectedMs: 194 * MIN, expectedEndAt: now - 6 * MIN }, now, clockText: () => '21:00' });
ok('N8 换了动作再提醒', t3.length > 0);

const stamp = JSON.parse(fs.readFileSync(path.join(tmp, 'autonomous', 'plan-nudge.json'), 'utf8'));
ok('N11b 去重戳落盘', Number(stamp.startedAt) > 0 && Number(stamp.nudgedAt) === now, JSON.stringify(stamp));

const t4 = buildPlanNudgeBlock({ stateDir: tmp, focus: mk(7, 41), now, cfg: { socialV2: { planNudge: { maxChars: 70 } } }, clockText: () => '21:00' });
ok('N12 按整行收', t4.length > 0 && t4.trim().split('\n').length === 1 && t4.length <= 70, JSON.stringify(t4));

const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-empty-'));
ok('N13 无 focus.json 不抛且不注入', buildPlanNudgeBlock({ stateDir: empty, now }) === '');
ok('N13b 非法入参不抛', (() => { try { buildPlanNudgeBlock({ stateDir: null, focus: 'x', now: 'abc' }); return true; } catch { return false; } })());
ok('N13c 配置归一化兜底', resolveNudgeConfig({ socialV2: { planNudge: { afterMin: -5, maxFocusAgeMin: 10 } } }).afterMin === 5 && resolveNudgeConfig({ socialV2: { planNudge: { maxOverrunMin: -1 } } }).maxOverrunMin === 10);

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join('、') : ''}`);
process.exit(fails.length ? 1 : 0);
