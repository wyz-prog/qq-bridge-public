#!/usr/bin/env node
// test-lib-sink-unbound.mjs —— 「待绑清单 + 为什么没绑上」的护栏（2026-12-02）
//
// 守三件事：
//   ① 面板/干跑给的不只是「待绑 N 条」这个数，还有每条**为什么**没绑上；
//   ② 三种原因要分得开：缺回归提案 / 提案指向的脚本不存在 / 提案状态不对；
//   ③ bound + unbound = ready 不破（不漏不重）。
//
// 全程在临时目录里跑，不碰真库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSink } from './lib-sink-cases.mjs';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-sink-unbound-'));
const dir = path.join(TMP, 'proj');
fs.mkdirSync(path.join(dir, '案例库'), { recursive: true });
fs.writeFileSync(path.join(dir, '案例库', 'index.json'), JSON.stringify({ cases: [] }), 'utf8');

const entry = (title, sym) => [
  '## 2026-12-02 · ' + title,
  '',
  '- **症状**：' + sym,
  '- **根因**：口径漂移是静默故障，面板和库里跑的是两份不同版本的模块，数值会悄悄对不上',
  '- **解法**：同一份判据跑两遍自动对账，漂了就写 backlog 并在开工提示里点明哪个字段差多少',
  '- **复发条件**：任何把面板数与脚本数并排展示的地方，改了依赖层没做缓存失效就会复发',
'',
].join('\n');

fs.writeFileSync(path.join(dir, '经验.md'),
  entry('第一条够格但还没有回归提案的经验', '面板上的数跟库里对不上') +
  entry('第二条够格但还没有回归提案的经验', '控制台的闸门数看着不对劲'),
  'utf8');

const available = new Set(['test-fake.mjs']);

console.log('## 没提案时：理由要说清');
const a1 = await auditSink(dir, available);
ok(a1.ready === 2, '两条都过了闸', `ready=${a1.ready}`);
ok(a1.unbound === 2 && a1.bound === 0, '都没绑上', `unbound=${a1.unbound}`);
ok(Array.isArray(a1.unboundList) && a1.unboundList.length === 2, '待绑清单有全部条目', `实得 ${(a1.unboundList || []).length}`);
ok((a1.unboundList || []).every((u) => u.reason === 'no-proposal'), '理由都是「缺回归提案」');
ok((a1.unboundList || []).every((u) => u.title && u.id), '每条都有标题与提案 id');
ok(a1.unboundReasons && a1.unboundReasons['no-proposal'] === 2, '原因分布也统计了');

console.log('\n## 提案指向的脚本不存在');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-not-exist.mjs' },
]), 'utf8');
const a2 = await auditSink(dir, available);
const first = (a2.unboundList || []).find((u) => u.title.includes('第一条'));
ok(first && first.reason === 'script-missing', '理由变成「提案脚本不存在」', first ? first.reason : '没找到');
ok(first && /test-not-exist/.test(String(first.detail || '')), '详情里点名了那个脚本', first ? first.detail : '');
ok(a2.bound === 0 && a2.unbound === 2, '仍然一条没绑上');

console.log('\n## 提案指向真实存在的脚本');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-fake.mjs' },
]), 'utf8');
const a3 = await auditSink(dir, available);
ok(a3.bound === 1 && a3.unbound === 1, '绑上一条、剩一条待绑', `bound=${a3.bound} unbound=${a3.unbound}`);
ok(Array.isArray(a3.boundList) && a3.boundList[0] && /test-fake/.test(a3.boundList[0].script), '绑上的那条记了脚本名');
ok(a3.ready === a3.bound + a3.unbound, 'bound + unbound = ready（不漏不重）');

console.log('\n## 提案状态不对');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'drop', primary: 'test-fake.mjs' },
]), 'utf8');
const a4 = await auditSink(dir, available);
const bad = (a4.unboundList || []).find((u) => u.title.includes('第一条'));
ok(bad && bad.reason === 'bad-status', '理由是「提案状态不对」', bad ? bad.reason : '没找到');

console.log('\n## 跨根绑定：提案指向项目代码根里的脚本（2026-12-02 新机制）');
const BT = String.fromCharCode(96);
const codeRoot = path.join(TMP, 'coderoot');
fs.mkdirSync(codeRoot, { recursive: true });
fs.writeFileSync(path.join(codeRoot, 'test-cross.mjs'), 'x', 'utf8');
fs.writeFileSync(path.join(dir, '项目卡.md'), '- **代码**：' + BT + codeRoot + BT + '\n', 'utf8');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-cross.mjs' },
]), 'utf8');
const a5 = await auditSink(dir, new Set());
ok(a5.bound === 1 && a5.unbound === 1, '代码根里的脚本绑上了，另一条仍待绑', `bound=${a5.bound} unbound=${a5.unbound}`);
ok(a5.boundList[0] && /test-cross\.mjs$/.test(a5.boundList[0].script), '绑的正是代码根里那个脚本', a5.boundList[0] ? a5.boundList[0].script : '');
ok(/coderoot/.test(String((a5.boundList[0] || {}).script || '')), '绑的是绝对路径（跨根）', a5.boundList[0] ? a5.boundList[0].script : '');

console.log('\n## 跨根也找不到 → 仍报 script-missing');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-not-there.mjs' },
]), 'utf8');
const a6 = await auditSink(dir, new Set());
ok(a6.unbound === 2 && a6.bound === 0, '一条都没绑上', `unbound=${a6.unbound}`);
ok((a6.unboundList[0] || {}).reason === 'script-missing', '理由是 script-missing', (a6.unboundList[0] || {}).reason || '');

console.log('\n## 绝对路径也必须在代码根内（2026-12-02 修）');
const outside = path.join(TMP, 'outside-test.mjs');
fs.writeFileSync(outside, 'x', 'utf8');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: outside },
]), 'utf8');
const a7 = await auditSink(dir, new Set());
ok(a7.bound === 0 && a7.unbound === 2, '根外的绝对路径不认', `bound=${a7.bound}`);
ok((a7.unboundList[0] || {}).reason === 'script-missing', '理由还是 script-missing', (a7.unboundList[0] || {}).reason || '');

console.log('\n## 代码根内的绝对路径 → 绑上');
const inside = path.join(codeRoot, 'test-cross.mjs');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: inside },
]), 'utf8');
const a8 = await auditSink(dir, new Set());
ok(a8.bound === 1, '根内的绝对路径认', `bound=${a8.bound}`);

console.log('\n## 相对路径里带 .. 走出去 → 不认');
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: '../outside-test.mjs' },
]), 'utf8');
const a9 = await auditSink(dir, new Set());
ok(a9.bound === 0 && a9.unbound === 2, '走出去的相对路径不认', `bound=${a9.bound}`);

console.log('\n## 提案 id 的两种形状都能绑上（2026-12-02 修）');
// 形状一：日期去横线（提案机制产出的）
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '20261202-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-fake.mjs' },
]), 'utf8');
const a10 = await auditSink(dir, available);
ok(a10.bound === 1, '去横线的提案 id 绑得上', 'bound=' + a10.bound);
// 形状二：日期带横线（toCase 生成的案例 id 那套）—— 存量案例就用这个形状
fs.writeFileSync(path.join(dir, '案例库', '.regression-suggest.json'), JSON.stringify([
  { id: '2026-12-02-第一条够格但还没有回归提案的经验', status: 'propose', primary: 'test-fake.mjs' },
]), 'utf8');
const a11 = await auditSink(dir, available);
ok(a11.bound === 1, '带横线的提案 id 也绑得上（否则存量案例永远绑不上）', 'bound=' + a11.bound);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
fs.rmSync(TMP, { recursive: true, force: true });
if (fail > 0) process.exit(1);
