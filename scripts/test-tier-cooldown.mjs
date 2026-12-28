#!/usr/bin/env node
// 档位冷却自检（2026-12-20 补）：301a065 给 bridge-islands-peel-1.js 加了
// markTierBlocked / isTierCoolingDown 这一对，用来防「零发送降级的坏档被升档又请回来」。
// 之前没有任何测试碰过它们 —— CI 覆盖率棘轮当场报 bridge-islands-peel-1.js 函数 6/42 → 6/43、行 15.37%。
import { markTierBlocked, isTierCoolingDown } from '../src/bridge-islands-peel-1.js';

let pass = 0, fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log(`✓ ${n}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`✗ ${n}${extra ? ' — ' + extra : ''}`); } };

// 每条用不同的档名，避免同一进程里共享 Map 互相污染
{
  ok('没标记过的档不在冷却', isTierCoolingDown('t/a-never') === false);
  ok('空档名当没冷却', isTierCoolingDown('') === false);
}

{
  const until = markTierBlocked('t/b-blocked', 10 * 60_000, '零发送');
  ok('标记后返回未来的时间戳', Number.isFinite(until) && until > Date.now(), String(until));
  ok('标记后立刻在冷却', isTierCoolingDown('t/b-blocked') === true);
}

{
  // 再标一次更短的：不能把冷却改短（取较大值）
  const first = markTierBlocked('t/c-longer', 10 * 60_000);
  const second = markTierBlocked('t/c-longer', 60_000);
  ok('重复标记不会缩短冷却（后标 60s 不覆盖先标 10min）', second === first, `${first} → ${second}`);
}

{
  // ms 传 1 会被抬到 30s 下限；传 0 / 非数字同样走下限
  markTierBlocked('t/d-min', 1);
  ok('ms 太小抬到 30s 下限（1ms 也算冷却）', isTierCoolingDown('t/d-min') === true);
  markTierBlocked('t/e-nan', 'abc');
  ok('ms 非数字也走下限，不抛', isTierCoolingDown('t/e-nan') === true);
}

{
  ok('空档名标记返回 0', markTierBlocked('') === 0);
}

{
  // 到期自动清：把 Date.now 往后拨 31s，验证到期分支（会删键、返回 false）
  markTierBlocked('t/f-expire', 1);           // 走 30s 下限
  ok('刚标记时在冷却', isTierCoolingDown('t/f-expire') === true);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31_000;
    ok('过了 30s 自动解冻', isTierCoolingDown('t/f-expire') === false);
  } finally {
    Date.now = realNow;
  }
  ok('解冻后再判仍是 false（键已删）', isTierCoolingDown('t/f-expire') === false);
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);