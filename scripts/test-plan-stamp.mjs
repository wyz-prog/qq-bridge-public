// 判据：plan 去重戳（src/plan/plan-stamp.js）
// 口径：plan-nudge 与 plan-recent 共用同一套戳读写，只差文件名与时间键名。
// 这条链错了的症状很具体：戳写不进去 → 同一个动作每轮都提醒一次；戳读错文件 → 两条提醒互相顶掉。
//   S1 路径落在 <stateDir>/autonomous/<file>
//   S2 读不存在的目录/文件 → 空对象，不抛
//   S3 写入后能读回，字段名与时间键名对得上
//   S4 两种键名（nudgedAt / at）互不干扰
//   S5 标题按 40 字截断
//   S6 stateDir 不存在时自动建目录（不抛）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planStampPath, readPlanStamp, writePlanStamp } from '../src/plan/plan-stamp.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-stamp-'));

ok('S1 路径口径', planStampPath('C:/s', 'plan-nudge.json') === path.join('C:/s', 'autonomous', 'plan-nudge.json'), planStampPath('C:/s', 'plan-nudge.json'));

const gone = path.join(tmp, 'nope');
const r0 = readPlanStamp(gone, 'plan-nudge.json');
ok('S2 不存在 → 空对象不抛', r0 && typeof r0 === 'object' && Object.keys(r0).length === 0);

const focus = { startedAt: 1700000000000, title: '写点东西' };
writePlanStamp(tmp, 'plan-nudge.json', focus, 'nudgedAt', 1800000000000);
const r1 = readPlanStamp(tmp, 'plan-nudge.json');
ok('S3 写读回一致', r1.startedAt === 1700000000000 && r1.title === '写点东西' && r1.nudgedAt === 1800000000000, JSON.stringify(r1));

writePlanStamp(tmp, 'plan-recent.json', focus, 'at', 1900000000000);
const r2 = readPlanStamp(tmp, 'plan-recent.json');
ok('S4 两份戳互不干扰', r2.at === 1900000000000 && r2.nudgedAt === undefined && readPlanStamp(tmp, 'plan-nudge.json').nudgedAt === 1800000000000, JSON.stringify(r2));

writePlanStamp(tmp, 'plan-nudge.json', { startedAt: 1, title: 'x'.repeat(80) }, 'nudgedAt', 2);
ok('S5 标题截 40 字', readPlanStamp(tmp, 'plan-nudge.json').title.length === 40);

const deep = path.join(tmp, 'a', 'b', 'c');
let threw = false;
try { writePlanStamp(deep, 'plan-recent.json', focus, 'at', 5); } catch { threw = true; }
ok('S6 目录不存在自动建', !threw && fs.existsSync(path.join(deep, 'autonomous', 'plan-recent.json')));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);