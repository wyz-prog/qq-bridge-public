// P2 跨源事实冲突消解判据（2026-12-08）
// 借鉴 agent-memory-systems（衰减与冲突消解规则）、Identity-drift-detection 的 role mismatch 评分。
// 问题：真相源里同时有多条 venue 事实时（observed qq / confirmed home / inferred playground），
//       谁胜出此前是隐式循环覆盖——规则没成文、不可测、换个人改就走样。
// 目标：resolveConflict(candidates) 显式规则：
//   1) status：confirmed > observed > inferred（可信度）
//   2) 同 status：时间戳新 > 旧
//   3) 同 status 同时间：真相源（有 source_ref）> 手改/缓存
//   4) 纯函数：不修改输入数组
// 被测模块可用 IDENTITY_FACTS_MODULE 覆盖（仅供反向验证）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const factsModPath = process.env.IDENTITY_FACTS_MODULE
  ? (/^file:/.test(process.env.IDENTITY_FACTS_MODULE)
      ? fileURLToPath(process.env.IDENTITY_FACTS_MODULE)
      : path.resolve(process.env.IDENTITY_FACTS_MODULE))
  : path.join(ROOT, 'src', 'identity/identity-facts.mjs');
const facts = await import(pathToFileURL(factsModPath).href).catch(() => null);

const F = (o) => ({ subject: '我', predicate: '此刻在', object: 'QQ', at: 1000, source_ref: 'qq-message', status: 'observed', kind: 'venue', ...o });

test('E1 status 优先级：confirmed 胜过 observed，observed 胜过 inferred', () => {
  assert.ok(facts && typeof facts.resolveConflict === 'function', '必须导出 resolveConflict');
  const c = [
    F({ object: '家', status: 'inferred', at: 3000 }),
    F({ object: 'QQ', status: 'observed', at: 1000 }),
    F({ object: '游乐场', status: 'confirmed', at: 500 })
  ];
  const win = facts.resolveConflict(c);
  assert.equal(win.object, '游乐场', 'confirmed 可信度最高，即使时间最旧也应胜出');
  const c2 = [F({ object: '家', status: 'inferred', at: 9000 }), F({ object: 'QQ', status: 'observed', at: 1000 })];
  assert.equal(facts.resolveConflict(c2).object, 'QQ', 'observed 胜过 inferred，不管时间');
});

test('E2 同 status 时时间戳新 > 旧', () => {
  const c = [
    F({ object: 'QQ', status: 'observed', at: 1000 }),
    F({ object: '家', status: 'observed', at: 5000 })
  ];
  assert.equal(facts.resolveConflict(c).object, '家', '同为 observed，新的胜出');
});

test('E3 同 status 同时间：事件真相源（有 source_ref）胜过手改缓存', () => {
  const c = [
    F({ object: '家', status: 'observed', at: 1000, source_ref: '' }),
    F({ object: 'QQ', status: 'observed', at: 1000, source_ref: 'qq-message' })
  ];
  assert.equal(facts.resolveConflict(c).object, 'QQ', '同分同时间，真相源胜出手改缓存');
});

test('E4 纯函数：不改输入数组、不改候选对象', () => {
  const c = [F({ object: '家', at: 5000 }), F({ object: 'QQ', at: 1000 })];
  const snapshot = JSON.stringify(c);
  facts.resolveConflict(c);
  assert.equal(JSON.stringify(c), snapshot, 'resolveConflict 不许排序/改写原数组');
});

test('E5 空/单元素降级', () => {
  assert.equal(facts.resolveConflict([]), null, '空数组返回 null');
  const one = [F({ object: 'QQ' })];
  assert.equal(facts.resolveConflict(one).object, 'QQ', '单元素直接返回');
});

test('E6 接入真相源：buildIdentityFacts 多场馆冲突时走 resolveConflict 规则（confirmed 可顶掉更新的 observed）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-conflict-'));
  const file = path.join(dir, 'runtime-events.jsonl');
  const ev = (venue, at, status) => JSON.stringify({ type: 'venue-enter', venue, at, status, source_ref: 'qq-message' });
  fs.writeFileSync(file, [
    ev('playground', 500, 'confirmed'), // 最旧但 confirmed——放最前，逼"最后一条胜出"的假实现选错
    ev('qq', 1000, 'observed'),
    ev('home', 5000, 'observed')        // 最后一条是 observed home，假实现会选它
  ].join('\n') + '\n', 'utf8');
  try {
    const v = facts.buildIdentityFacts(file).find((f) => f.predicate === '此刻在');
    assert.ok(v, '必须产出 venue 事实');
    // 若 buildIdentityFacts 仍是"最后一条胜出"，这里会是家；走 resolveConflict 则 confirmed 的游乐场胜出。
    assert.equal(v.object, '电脑里（游乐场）', 'confirmed 事实必须能顶掉更新的 observed（证明接入了 resolveConflict）');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
