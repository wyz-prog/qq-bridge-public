/**
 * test-who-writes.mjs —— 「谁在写」判定工具的自测（TDD）
 *
 * 覆盖：四档判定（clean/leased/recent/orphan）、边界（刚好 = 窗口）、路径归一（反斜杠/盘符大小写/相对路径）、
 *      git status 解析（M/??/D/重命名）、evaluate 端到端（真临时文件 mtime + 假租约台账 + 假会话登记）、
 *      CLI 退出码（量不到 → 2）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'who-writes.mjs');
const mod = await import('./who-writes.mjs');
const { classify, parsePorcelain, normKey, evaluate, TAGS } = mod;

const results = [];
function t(name, fn) { try { fn(); results.push([name, true]); } catch (e) { results.push([name, false, e?.message]); } }

// ── 四档判定 ──
t('clean：没改动就是干净（哪怕有租约也不进脏判定）', () => assert.equal(classify({ dirty: false, hasLease: true, ageMin: 1 }), 'clean'));
t('leased：有活跃租约压过「刚被写过」', () => assert.equal(classify({ dirty: true, hasLease: true, ageMin: 1 }), 'leased'));
t('recent：无租约 + 窗口内 → 疑似在写', () => assert.equal(classify({ dirty: true, hasLease: false, ageMin: 3, activeMin: 15 }), 'recent'));
t('orphan：无租约 + 窗口外 → 无主残留', () => assert.equal(classify({ dirty: true, hasLease: false, ageMin: 16, activeMin: 15 }), 'orphan'));
t('边界：刚好等于窗口算 recent', () => assert.equal(classify({ dirty: true, hasLease: false, ageMin: 15, activeMin: 15 }), 'recent'));
t('边界：窗口 +0.01 算 orphan', () => assert.equal(classify({ dirty: true, hasLease: false, ageMin: 15.01, activeMin: 15 }), 'orphan'));
t('mtime 取不到（null）算 orphan 不算 recent', () => assert.equal(classify({ dirty: true, hasLease: false, ageMin: null }), 'orphan'));
t('反向注入：有租约 → 不是 recent/orphan', () => {
  const v = classify({ dirty: true, hasLease: true, ageMin: 0 });
  assert.notEqual(v, 'recent'); assert.notEqual(v, 'orphan');
});
t('四档都有中文标签与建议', () => {
  for (const k of ['clean', 'leased', 'recent', 'orphan']) assert.ok(TAGS[k] && mod.ADVICE[k], `缺 ${k}`);
});

// ── 路径归一 ──
t('normKey：反斜杠与斜杠等价', () => assert.equal(normKey('src\\a.js'), normKey('src/a.js')));
t('normKey：盘符大小写等价', () => assert.equal(normKey('/srv/\qq-bridge\\src\\a.js'), normKey('d:/qq-bridge/src/a.js')));
t('normKey：相对路径按仓库根补全', () => assert.ok(normKey('src/a.js').endsWith('/qq-bridge/src/a.js')));

// ── git status 解析 ──
t('parsePorcelain：M / ?? / D / 重命名 都认得', () => {
  const out = ' M src/a.js\n?? scripts/new.mjs\n D old/file.txt\nR  src/new-name.js -> src/renamed.js\n';
  const m = parsePorcelain(out);
  assert.equal(m.get(normKey('src/a.js')), 'M');
  assert.equal(m.get(normKey('scripts/new.mjs')), '??');
  assert.equal(m.get(normKey('old/file.txt')), 'D');
  assert.equal(m.get(normKey('src/renamed.js')), 'R');
  assert.equal(m.size, 4);
});
t('parsePorcelain：空输出 → 空 Map', () => assert.equal(parsePorcelain('').size, 0));

// ── evaluate 端到端：真临时文件（控 mtime） + 假台账 ──
t('evaluate：四档端到端 + 最后登记触达能反查', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'who-writes-'));
  const fresh = path.join(tmp, 'fresh.js');
  const old = path.join(tmp, 'old.js');
  const leased = path.join(tmp, 'leased.js');
  const clean = path.join(tmp, 'clean.js');
  for (const f of [fresh, old, leased, clean]) fs.writeFileSync(f, 'x\n');
  const oldDate = new Date(Date.now() - 90 * 60000);
  fs.utimesSync(old, oldDate, oldDate);
  fs.utimesSync(leased, oldDate, oldDate);
  const env = {
    activeMin: 15,
    gitMap: new Map([[normKey(fresh), 'M'], [normKey(old), 'M'], [normKey(leased), 'M']]),
    coord: { leases: [{ sid: 's-busy', desc: '测试租约', files: [leased] }], sessions: [], staleLeases: 0 },
    touches: [{ sid: 's-past', updatedAt: '2026-12-17T07:52:00.000Z', files: new Set([normKey(old)]) }],
  };
  const got = Object.fromEntries(evaluate([fresh, old, leased, clean], env).map((it) => [it.rel.split('/').pop(), it]));
  assert.equal(got['fresh.js'].verdict, 'recent');
  assert.equal(got['old.js'].verdict, 'orphan');
  assert.equal(got['leased.js'].verdict, 'leased');
  assert.equal(got['clean.js'].verdict, 'clean');
  assert.equal(got['leased.js'].lease.sid, 's-busy');
  assert.equal(got['old.js'].lastTouch.sid, 's-past');
  assert.equal(got['fresh.js'].lastTouch, null);
  fs.rmSync(tmp, { recursive: true, force: true });
});
t('evaluate：反向注入（去掉租约 → leased 变 orphan）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'who-writes-'));
  const f = path.join(tmp, 'x.js'); fs.writeFileSync(f, 'x\n');
  const d = new Date(Date.now() - 60 * 60000); fs.utimesSync(f, d, d);
  const mk = (leases) => ({ activeMin: 15, gitMap: new Map([[normKey(f), 'M']]), coord: { leases, sessions: [], staleLeases: 0 }, touches: [] });
  assert.equal(evaluate([f], mk([{ sid: 'a', desc: 'd', files: [f] }]))[0].verdict, 'leased');
  assert.equal(evaluate([f], mk([]))[0].verdict, 'orphan');
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── CLI ──
t('CLI --json：退出 0 且输出可解析，counts 与 items 对得上', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--json', 'scripts/who-writes.mjs'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.ok(Array.isArray(j.items) && j.items.length === 1);
  assert.equal(j.counts[j.items[0].verdict], 1);
});
t('CLI 量不到（coord 不存在）→ exit 2，不报绿', () => {
  const r = spawnSync(process.execPath, [SCRIPT, 'scripts/who-writes.mjs'], { encoding: 'utf8', env: { ...process.env, COORD_BIN: path.join(os.tmpdir(), 'no-such-coord-xyz.js') } });
  assert.equal(r.status, 2, `实际 ${r.status}`);
  assert.match(r.stderr, /who-writes/);
});

let pass = 0;
for (const [name, ok, msg] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${msg ? ' :: ' + msg : ''}`);
  if (ok) pass++;
}
console.log(`test-who-writes ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);