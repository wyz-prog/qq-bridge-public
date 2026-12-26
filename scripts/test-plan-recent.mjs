// 「刚才在做什么」判据（2026-12-14）：她回来时知道自己上一步在忙什么
//   R1 没有动作 → 不注入
//   R2 动作还在跑（没 endedAt）→ 不注入（那是 nudge 的活）
//   R3 刚收手 5 分钟 → 太近，不注入
//   R4 收手 45 分钟 → 注入，文案带标题和"45 分钟"
//   R5 收手 3 小时 → 注入，文案带"3 小时"
//   R6 收手 7 小时 → 太旧，不注入
//   R7 同一动作第二次 → 不注入（去重戳）
//   R8 换了动作 → 再注入
//   R9 开关关掉 → 不注入
//   R10 阈值可配
//   R11 maxChars 收紧时按整行收
//   R12 目录不存在/非法入参不抛
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { judgeRecent, buildPlanRecentBlock, resolveRecentConfig } from '../src/plan/plan-recent.js';

const MIN = 60000;
const now = Date.parse('2026-12-14T17:00:00+08:00');
let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

// mk(结束于多少分钟前, 动作时长分钟)
const mk = (endedAgoMin, durMin = 15, extra = {}) => {
  const endedAt = now - endedAgoMin * MIN;
  const startedAt = endedAt - durMin * MIN;
  return { title: '翻翻旧文档找灵感', activity: 'read-file', startedAt, expectedMs: durMin * MIN, expectedEndAt: startedAt + durMin * MIN, endedAt, ...extra };
};

ok('R1 没有动作', judgeRecent({ focus: null, now }).fire === false);
ok('R2 还在跑 → 不注入', judgeRecent({ focus: mk(0, 15, { endedAt: 0 }), now }).fire === false);
ok('R3 刚收手 5 分钟', judgeRecent({ focus: mk(5), now }).fire === false);

const r4 = judgeRecent({ focus: mk(45), now });
ok('R4 收手 45 分 → 注入，gap=45', r4.fire === true && r4.gapMin === 45, JSON.stringify(r4));

const r5 = judgeRecent({ focus: mk(180), now });
ok('R5 收手 3 小时 → 注入', r5.fire === true && r5.gapMin === 180, JSON.stringify(r5));

ok('R6 收手 7 小时 → 太旧', judgeRecent({ focus: mk(420), now }).fire === false);
ok('R9 关掉开关', judgeRecent({ focus: mk(45), now, cfg: { socialV2: { planRecent: { enabled: false } } } }).fire === false);
ok('R10 阈值可配（minGap=60 时 45 分不注入）', judgeRecent({ focus: mk(45), now, cfg: { socialV2: { planRecent: { minGapMin: 60 } } } }).fire === false);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'));
const focus = mk(45);
const clock = (ts) => new Date(ts).toTimeString().slice(0, 5);
const t1 = buildPlanRecentBlock({ stateDir: tmp, focus, now, clockText: clock });
ok('R4b 文案带标题与"45 分钟"', t1.includes('翻翻旧文档找灵感') && t1.includes('45 分钟') && t1.includes('【你刚才在做的事】'), JSON.stringify(t1.slice(0, 50)));
ok('R4c 文案不替她编理由', t1.includes('别编') || t1.includes('不用向谁交代'), JSON.stringify(t1.slice(0, 80)));

const t2 = buildPlanRecentBlock({ stateDir: tmp, focus, now: now + MIN, clockText: clock });
ok('R7 同一动作只提一次', t2 === '', JSON.stringify(t2));

const t3 = buildPlanRecentBlock({ stateDir: tmp, focus: mk(30, 15, { startedAt: now - 900 * MIN }), now, clockText: clock });
ok('R8 换了动作 → 再注入', t3.length > 0, JSON.stringify(t3.slice(0, 40)));

const t4 = buildPlanRecentBlock({ stateDir: tmp, focus: mk(200, 15, { startedAt: now - 1200 * MIN }), now, cfg: { socialV2: { planRecent: { maxChars: 40 } } }, clockText: clock });
ok('R11 按整行收，不切半句', t4.length === 0 || t4.trim().split('\n').length === 1, JSON.stringify(t4.slice(0, 40)));

// 不写 C:/no/such/dir：Windows 上 C 盘根首次 mkdir 会被拒，用例随机器状态时红时绿。
const NO_DIR = path.join(os.tmpdir(), 'qq-bridge-no-such-dir-' + process.pid);
ok('R12 目录不存在不抛', buildPlanRecentBlock({ stateDir: NO_DIR, focus: mk(45), now, clockText: clock }).length > 0);
ok('R12b 非法入参不抛', (() => { try { judgeRecent({ focus: undefined, now: NaN }); return true; } catch { return false; } })());

const c = resolveRecentConfig({ socialV2: { planRecent: { minGapMin: -5, maxGapMin: 10 } } });
ok('R13 配置归一化：负值回默认、max 不小于 min', c.minGapMin === 20 && c.maxGapMin === 20, JSON.stringify(c));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);
