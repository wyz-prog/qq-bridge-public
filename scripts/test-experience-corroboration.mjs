#!/usr/bin/env node
// 多来源交叉验证（2026-12-13，ADR-0044）：离线纯函数验证，不碰 state、不打网络。
//
// 判的是五件事：
//   ① 来源身份认得对：URL 按 host 归一，unknown/空 不算证据；
//   ② "同一件事"判得对：同标题算，tags 重合够数算，只重合一个不算；
//   ③ 抬升保守：多一个来源 +0.1、单次封顶 +0.2、总信任封顶 0.85；
//   ④ 只升不降：自动流程不许把信任改低；
//   ⑤ 单来源高信任要能点出来，没身份的更要点出来。

import { identityOf, sameFact, corroborationOf, singleSourceHighTrust, scanCorroboration, bumpTrustOnCorroboration } from '../src/experience/experience-corroboration.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`); }
}

// ① 身份
ok(identityOf({ kind: 'web', ref: 'https://a.example.com/x?y=1' }) === 'web:a.example.com', 'URL 取 host（同站不同页算一个来源）');
ok(identityOf({ kind: 'chat', ref: 'https://b.example.com/p' }) === 'chat:b.example.com', 'kind 不同也算不同身份');
ok(identityOf({ kind: 'unknown' }) === '', 'unknown 且无 ref → 不算证据');
ok(identityOf({ kind: 'file', ref: 'docs/adr/0044.md' }) === 'file:docs/adr/0044.md', '非 URL 的 ref 取原文');

// ② 同一件事
const base = { title: '镜像推送要先拿动作锁', tags: ['镜像', '锁', '并发'] };
ok(sameFact(base, { title: '镜像推送要先拿动作锁' }) === true, '标题归一后相同 → 同一件事');
ok(sameFact(base, { title: '别的标题', tags: ['镜像', '锁'] }) === true, 'tags 重合 2 个 → 同一件事');
ok(sameFact(base, { title: '别的标题', tags: ['镜像'] }) === false, 'tags 只重合 1 个 → 不是同一件事');
ok(sameFact(base, { title: '', tags: [] }) === false, '两边都没标签也没标题 → 不认');

// ③ 抬升
const item = { id: 'x1', title: '镜像推送要先拿动作锁', tags: ['镜像', '锁'], source: { kind: 'web', ref: 'https://a.example.com/1', trust: 0.5 } };
const other = { id: 'x2', title: '镜像推送要先拿动作锁', source: { kind: 'chat', ref: 'https://b.example.org/2', trust: 0.5 } };
const c2 = corroborationOf(item, [item, other]);
ok(c2.n === 2 && Math.abs(c2.boost - 0.1) < 1e-9, '两个独立来源 → +0.1', JSON.stringify(c2));
ok(Math.abs(c2.nextTrust - 0.6) < 1e-9, '0.50 → 0.60');

const third = { id: 'x3', title: '镜像推送要先拿动作锁', source: { kind: 'doc', ref: 'https://c.example.net/3', trust: 0.5 } };
const c3 = corroborationOf(item, [item, other, third]);
ok(c3.n === 3 && Math.abs(c3.boost - 0.2) < 1e-9, '三个独立来源 → +0.2（封顶）', JSON.stringify(c3));

const high = { ...item, source: { ...item.source, trust: 0.8 } };
const cHigh = corroborationOf(high, [high, other, third]);
ok(cHigh.nextTrust <= 0.85 + 1e-9, '信任封顶 0.85', String(cHigh.nextTrust));

const sameHost = { id: 'x4', title: '镜像推送要先拿动作锁', source: { kind: 'web', ref: 'https://a.example.com/other-page', trust: 0.5 } };
const cSame = corroborationOf(item, [item, sameHost]);
ok(cSame.n === 1 && cSame.boost === 0, '同 host 的另一个页面不算第二个来源', JSON.stringify(cSame));

// ④ 只升不降
ok(c2.nextTrust >= c2.baseTrust, '抬升后不低于原信任');
const lowTrust = { ...item, source: { ...item.source, trust: 0.2 } };
const cLow = corroborationOf(lowTrust, [lowTrust, other]);
ok(cLow.nextTrust >= 0.2, '低信任也不会被自动改低');

// ⑤ 风险清单
const riskyList = singleSourceHighTrust([
  { id: 'r1', title: '单来源却很可信', source: { kind: 'web', ref: 'https://solo.example.com/x', trust: 0.8 } },
  { id: 'r2', title: '两个来源', source: { kind: 'web', ref: 'https://a.example.com/x', trust: 0.8 } },
  { id: 'r3', title: '两个来源', source: { kind: 'chat', ref: 'https://b.example.com/y', trust: 0.8 } }
]);
ok(riskyList.length === 1 && riskyList[0].id === 'r1', '单来源高信任被点出来，双来源不误报', JSON.stringify(riskyList));

const noId = singleSourceHighTrust([{ id: 'n1', title: '无来源', source: { kind: 'unknown', trust: 0.9 } }]);
ok(noId.length === 1, '连来源身份都没有的，也算风险');

const scan = scanCorroboration([item, other, third]);
const x1 = scan.candidates.find((c) => c.id === 'x1');
ok(scan.candidates.length === 3 && x1 && Math.abs(x1.boost - 0.2) < 1e-9, '全库扫描：三条互为印证，x1 拿到 +0.2（自己共 3 个来源）', JSON.stringify({ n: scan.candidates.length }));

// 写入热路径：另一个来源再印证一次才抬信任
const b1 = bumpTrustOnCorroboration({ source: { kind: 'web', ref: 'https://a.example.com/1', trust: 0.6 } }, { kind: 'chat', ref: 'https://b.example.com/2' });
ok(b1.boosted && b1.after === 0.7, '跨来源印证：0.60 → 0.70', JSON.stringify(b1));
const b2 = bumpTrustOnCorroboration({ source: { kind: 'web', ref: 'https://a.example.com/1', trust: 0.6 } }, { kind: 'web', ref: 'https://a.example.com/2' });
ok(!b2.boosted, '同 host 不同页面：不抬信任', JSON.stringify(b2));
const b3 = bumpTrustOnCorroboration({ source: { kind: 'web', ref: 'https://a.example.com/1', trust: 0.8 } }, { kind: 'chat', ref: 'https://b.example.com/2' });
ok(b3.boosted && b3.after === 0.85, '抬升封顶 0.85', JSON.stringify(b3));
const b4 = bumpTrustOnCorroboration({ source: { kind: 'unknown', trust: 0.5 } }, { kind: 'chat', ref: '' });
ok(!b4.boosted, '来源身份不足不抬', JSON.stringify(b4));

console.log(`\n${fail ? '✗' : '✓'} 交叉验证 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);