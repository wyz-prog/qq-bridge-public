#!/usr/bin/env node
/**
 * R3 代次判据的单测（2026-12-26）。
 *
 * 钉住的是「方向」这件事：漏写缓存只会让缓存落后，所以
 *   落后 → behind（闸要红）
 *   超前且 venue 相同 → baseline（历史代次，闸不能红）
 *   超前但 venue 不同 → behind（缓存是另一条路的旧状态，仍按故障处理）
 * 之前在闸里只写等值比较，现网缓存因阶段3旁路前多出 1 代，导致所有提交被假红拦住。
 */
import { verdictGeneration as v } from './lib/runtime-gen-verdict.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' —— ' + detail : '')); }
}

ok('相等判一致', v(30352, 'qq', 30352, 'qq') === 'equal');
ok('缓存落后 1 代判 behind（真故障方向）', v(30351, 'qq', 30352, 'qq') === 'behind');
ok('缓存超前 1 代且同 venue 判 baseline（历史代次）', v(30352, 'qq', 30351, 'qq') === 'baseline');
ok('缓存超前很多且同 venue 仍算 baseline', v(30400, 'qq', 30351, 'qq') === 'baseline');
ok('缓存超前但 venue 不同不算 baseline', v(30352, 'pc', 30351, 'qq') === 'behind');
ok('代次不是数字判 unknown，不冒充一致', v('abc', 'qq', 30351, 'qq') === 'unknown');
ok('缓存缺 venue 不算 baseline（不放过来源不明）', v(30352, undefined, 30351, 'qq') === 'behind');
ok('两侧都缺 venue 不算 baseline（来源不明旧状态）', v(30352, undefined, 30351, undefined) === 'behind');
ok('两侧都空串 venue 不算 baseline', v(30352, '', 30351, '') === 'behind');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
