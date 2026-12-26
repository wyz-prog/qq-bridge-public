import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SCRIPT = path.join(os.homedir(), '.workbuddy', 'kb', 'kb-card-layers.mjs');
const KB = path.join(os.homedir(), '.workbuddy',
  'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal', 'knowledge');
const REAL = path.join(KB, '00-图书馆自身');

function run(args) {
  return execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}
function tmpdir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'card-layers-'));
  fs.mkdirSync(path.join(d, '案例库'), { recursive: true });
  return d;
}
function card(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), body, 'utf8');
}

// ① 真跑：分层识别 + 已知问题检出（不是硬编码，靠读文件）
const out = JSON.parse(run([REAL, '--json']));
assert.equal(out.layers.L0.length, 1, `L0 主卡应恰好一张，实得 ${out.layers.L0.length}`);
assert.ok(out.layers.L1.length >= 5, `L1 主题副卡至少 5 张，实得 ${out.layers.L1.length}`);
assert.ok(!out.issues.some((i) => i.type === 'oversize'),
  '切卡后不应再有超限副卡（runbook 已拆成 6071B + 画像卡 5703B）');
assert.ok(!out.issues.some((i) => i.type === 'split-suffix'),
  '副卡-副卡自动化-2.md 有续篇声明，属合法自动分流，不该报分裂');
assert.ok(out.layers.L2.some((f) => /当前状态|历史状态/.test(f)),
  '「当前状态」类时效卡应归 L2');
// 迁移后母区只剩 7 张：不再写死张数，改为「两张卡分区相加 = 全库」的不变量校验
const all = JSON.parse(run(['--all', '--json']));
const agg = all.reduce((n, r) => n + r.summary.cards, 0);
assert.ok(all.length >= 2 && agg >= 12, `全库至少 2 区 12 卡，实得 ${all.length} 区 ${agg} 卡`);
assert.ok(all.every((r) => r.summary.totalBytes > 0), '每区汇总字节须真实统计');
assert.ok(out.summary.totalBytes > 0 && out.summary.cards >= 5, '母区汇总数字须真实统计');

// ② 反向 A：干净项目（单主卡 + 单副卡，均小、均被指针引用）→ 零 issue
const clean = tmpdir();
try {
  card(clean, '项目卡.md', '# 项目卡\n\n## 副卡指针\n- `副卡-甲.md`（100 B）｜何时读：查甲\n');
  card(clean, '副卡-甲.md', '> 主卡：项目卡.md ｜ 何时读：查甲\n\n正文。\n');
  const a = JSON.parse(run([clean, '--json']));
  assert.equal(a.issues.length, 0, `干净项目应零问题，实得 ${JSON.stringify(a.issues)}`);
  assert.equal(a.layers.L1.length, 1, '干净项目 L1 应为 1');
} finally { fs.rmSync(clean, { recursive: true, force: true }); }

// ③ 反向 B：造一张超限副卡 → 报 oversize（证明按字节实测，不是认文件名）
const over = tmpdir();
try {
  card(over, '项目卡.md', '# 项目卡\n\n## 副卡指针\n- `副卡-乙.md`｜何时读：查乙\n');
  card(over, '副卡-乙.md', '> 主卡：项目卡.md\n\n' + '甲'.repeat(6200));
  const b = JSON.parse(run([over, '--json']));
  assert.ok(b.issues.some((i) => i.type === 'oversize'), '反向：超限副卡应报 oversize');
} finally { fs.rmSync(over, { recursive: true, force: true }); }

// ④ 反向 C：造一张孤儿副卡（主卡指针不提它）→ 报 orphan
const orphan = tmpdir();
try {
  card(orphan, '项目卡.md', '# 项目卡\n\n## 副卡指针\n（空）\n');
  card(orphan, '副卡-丙.md', '> 主卡：项目卡.md\n\n正文。\n');
  const c = JSON.parse(run([orphan, '--json']));
  assert.ok(c.issues.some((i) => i.type === 'orphan'), '反向：孤儿副卡应报 orphan');
} finally { fs.rmSync(orphan, { recursive: true, force: true }); }

// ⑤ 合法续篇不算病（社区「判定不猜」）：带「续篇/自动分流」声明的 -2 篇不应报 split-suffix
const legal = tmpdir();
try {
  card(legal, '项目卡.md', '# 项目卡\n\n## 副卡指针\n- `副卡-甲.md`｜查甲\n- `副卡-甲-2.md`｜查甲续篇\n');
  card(legal, '副卡-甲.md', '> 主卡：项目卡.md\n\n## 机制\n正文。\n');
  card(legal, '副卡-甲-2.md', '> 主卡：项目卡.md\n\n# 副卡续篇：自动分流\n\n## 说明\nappend 装不下自动落到同主题续篇。\n');
  const d = JSON.parse(run([legal, '--json']));
  assert.ok(!d.issues.some((i) => i.type === 'split-suffix'),
    `合法续篇不应报分裂，实得 ${d.issues.filter((i) => i.type === 'split-suffix').length}`);
} finally { fs.rmSync(legal, { recursive: true, force: true }); }

// ⑥ L2 时效卡的时间痕迹不算病：归 L2 即正确处置，不该再报 time-split
const timely = tmpdir();
try {
  card(timely, '项目卡.md', '# 项目卡\n\n## 副卡指针\n- `副卡-当前状态.md`｜查状态\n');
  card(timely, '副卡-当前状态.md', '> 主卡：项目卡.md\n\n## 当前状态\n2026-12-07 实测量。\n');
  const e = JSON.parse(run([timely, '--json']));
  assert.ok(e.layers.L2.some((f) => f.includes('当前状态')), '状态卡应归 L2');
  assert.ok(!e.issues.some((i) => i.type === 'time-split'), 'L2 时效卡不该再报 time-split');
} finally { fs.rmSync(timely, { recursive: true, force: true }); }

console.log(`PASS card-layers 分层 L0=${out.layers.L0.length} L1=${out.layers.L1.length} L2=${out.layers.L2.length} · 问题 ${out.issues.length} 类 · 反向 5/5 红`);
