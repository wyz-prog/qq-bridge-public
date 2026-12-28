// 好感度逐步升温/降温回归（2026-11-17）：目标值即时记账、display 限速收敛、两类流水。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAffinityStore, resolveAffinityConfig } from '../src/affinity/affinity-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const acfg = resolveAffinityConfig({ socialV2: { affinity: {} } });
const H = 3600_000;
const KEY = 'private:<qq-id>';
const WHO = '梧桐片月';

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
}
function fresh() {
  const p = path.join(os.tmpdir(), `aff-settle-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  try { fs.unlinkSync(p); } catch {}
  const events = [];
  const store = createAffinityStore(p, { onChange: (e) => events.push(e) });
  return { p, store, events };
}

console.log('== 目标值即时记账，display 不跟着瞬间跳 ==');
{
  const { store } = fresh();
  const t0 = Date.now();
  store.recordKindness(KEY, WHO, acfg, t0);
  check('夸后 target=62', store.scoreOf(KEY, WHO, acfg, t0), 62);
  check('夸后 display 仍=60', store.displayOf(KEY, WHO, acfg, t0), 60);
}

console.log('== 升温：每小时最多 warmPerHour(=6) ==');
{
  const { store } = fresh();
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) store.recordKindness(KEY, WHO, acfg, t0);
  check('3 次夸后 target=66', store.scoreOf(KEY, WHO, acfg, t0), 66);
  check('半小时只涨 3 分 → 63', store.displayOf(KEY, WHO, acfg, t0 + 0.5 * H), 63);
  check('再过半小时到目标 66（不越界）', store.displayOf(KEY, WHO, acfg, t0 + 1 * H), 66);
}

console.log('== 降温：每小时最多 coolPerHour(=4)，比升温慢 ==');
{
  const { store } = fresh();
  const t0 = Date.now();
  store.recordAttack(KEY, WHO, { dirty: true }, acfg, t0); // -26 → 34
  check('脏骂后 target=34', store.scoreOf(KEY, WHO, acfg, t0), 34);
  check('一小时只跌 4 分 → 56', store.displayOf(KEY, WHO, acfg, t0 + 1 * H), 56);
  check('再一小时 → 52', store.displayOf(KEY, WHO, acfg, t0 + 2 * H), 52);
}

console.log('== 两类流水 ==');
{
  const { store, events } = fresh();
  const t0 = Date.now();
  store.recordKindness(KEY, WHO, acfg, t0);
  store.recordAttack(KEY, WHO, { dirty: true }, acfg, t0);
  const targets = events.filter((e) => e.type === 'target');
  check('target 流水 2 条', targets.length, 2);
  check('target 起因 kind / attack-dirty', targets.map((e) => e.cause), ['kind', 'attack-dirty']);
  check('target 值链 60→62→36', [targets[0].from, targets[0].to, targets[1].to], [60, 62, 36]);
  const settles = events.filter((e) => e.type === 'display');
  check('未推进前无 display 流水', settles.length, 0);
  store.displayOf(KEY, WHO, acfg, t0 + 0.5 * H);
  check('推进后有 1 条 display 流水', events.filter((e) => e.type === 'display').length, 1);
  check('display 流水降幅 2（36-60=-24，0.5h×4=-2）', events.filter((e) => e.type === 'display')[0].to, 58);
}

console.log('== 老账本兼容（无 display 字段）==');
{
  const { p, store, events } = fresh();
  const t0 = Date.now();
  fs.writeFileSync(p, JSON.stringify({ version: 1, people: {
    [`${KEY}::${WHO}`]: { score: 45, lastTouch: t0, lastAttack: 0, lastKind: 0, attackTotal: 3, kindTotal: 1, dayGain: { date: '2026-11-17', gain: 2 } }
  } }), 'utf8');
  // force reload
  const { store: reloaded } = (() => {
    const ev = [];
    return { store: createAffinityStore(p, { onChange: (e) => ev.push(e) }) };
  })();
  check('老账本 target=45', reloaded.scoreOf(KEY, WHO, acfg, t0), 45);
  check('首次读取 display 直接对齐 target', reloaded.displayOf(KEY, WHO, acfg, t0), 45);
  check('升级那刻不刷流水', events.length, 0);
}

console.log('== settleAll 批量推进 ==');
{
  const { store, events } = fresh();
  const t0 = Date.now();
  store.recordKindness(KEY, WHO, acfg, t0);
  store.recordKindness('private:<qq-id>', '路人甲', acfg, t0);
  const changed = store.settleAll(acfg, t0 + 0.5 * H);
  check('批量推进 2 人', changed.length, 2);
  check('批量流水 2 条 display', events.filter((e) => e.type === 'display').length, 2);
  check('重复 settle 无新增（时间没走）', store.settleAll(acfg, t0 + 0.5 * H).length, 0);
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
