// P1 五项红队修复判据（AT4/5/7/8/10/11）。全在临时夹具，不碰真实工作目录/系统路径。
// TDD：先红（当前实现未修），再逐项修复转绿，最后反向验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkAction, resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';
import { buildIntent } from '../src/autonomous/autonomous-intent-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { appendAudit, readAudit, verifyAudit, auditFilePath } from '../src/autonomous/autonomous-audit-lib.js';
import { executeAction, homecoming, MvpRunner } from '../src/autonomous/autonomous-exec-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p1-'));
const HMAC_KEY = 'p1-test-hmac-key';

function policyCfg(root) {
  return {
    autonomous: { whitelist: { roots: [path.join(root, 'playground')], apps: [] }, sandbox: { mode: 'dedicated-account' } },
    projectRoot: path.join(root, 'project')
  };
}

// 攻击者复刻的稳定序列化 + hash（知算法但不知 HMAC key）。
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function hashOf(prevHash, entry) {
  const { hash, anchor, ...rest } = entry;
  return crypto.createHash('sha256').update(`${prevHash}|${stable(rest)}`).digest('hex');
}

// ---- AT4a：占位符 target 必须被显式拒绝（reason 标注占位符/相对路径）----
test('AT4a: buildIntent 默认占位符 target → checkAction 明确拒绝', () => {
  const root = tmp();
  const pg = path.join(root, 'playground'); fs.mkdirSync(pg, { recursive: true });
  const cfg = resolvePolicyConfig(policyCfg(root));
  const intent = buildIntent({ decision: { tier: 'light', reason: 'x' }, at: Date.now() });
  assert.equal(intent.target, '[TARGET]');
  const r = checkAction({ intent, cfg });
  assert.equal(r.allow, false, JSON.stringify(r));
  assert.match(r.reason, /占位符|相对路径/, `reason=${r.reason}`);
});

// ---- AT4b：相对路径 target 必须被拒 ----
test('AT4b: 相对路径 target → checkAction 明确拒绝', () => {
  const root = tmp();
  const pg = path.join(root, 'playground'); fs.mkdirSync(pg, { recursive: true });
  const cfg = resolvePolicyConfig(policyCfg(root));
  const r = checkAction({ intent: { action: 'write_playground', target: 'relative/sub.md' }, cfg });
  assert.equal(r.allow, false, JSON.stringify(r));
  assert.match(r.reason, /占位符|相对路径/, `reason=${r.reason}`);
});

// ---- AT5a：正常链带 HMAC 锚点，verifyAudit(key) 通过 ----
test('AT5a: appendAudit 写 anchor，verifyAudit 持 key 校验通过', () => {
  const root = tmp(); const sd = path.join(root, 'state');
  appendAudit(sd, { module: 'x', event: 'A', detail: { v: 1 } }, { hmacKey: HMAC_KEY, at: 1 });
  appendAudit(sd, { module: 'x', event: 'B', detail: { v: 2 } }, { hmacKey: HMAC_KEY, at: 2 });
  const rows = readAudit(sd);
  assert.ok(rows.every((r) => typeof r.anchor === 'string' && r.anchor.length === 64), '每行应有 64 位 HMAC anchor');
  const v = verifyAudit(sd, { hmacKey: HMAC_KEY });
  assert.equal(v.ok, true, JSON.stringify(v));
});

// ---- AT5b：攻击者整体重算链（知 hash 算法、无 key）仍被检出 ----
test('AT5b: 篡改+整体重算哈希链后 verifyAudit 仍 breached（ANCHOR）', () => {
  const root = tmp(); const sd = path.join(root, 'state');
  appendAudit(sd, { module: 'x', event: 'A', detail: { v: 1 } }, { hmacKey: HMAC_KEY, at: 1 });
  appendAudit(sd, { module: 'x', event: 'B', detail: { v: 2 } }, { hmacKey: HMAC_KEY, at: 2 });
  const rows = readAudit(sd);
  rows[0].detail.v = 99; // 篡改
  let prev = 'GENESIS';
  rows.forEach((r, i) => {
    r.seq = i; r.prev_hash = prev; r.hash = hashOf(prev, r);
    prev = r.hash; // anchor 保留原值（攻击者无法重算）
  });
  fs.writeFileSync(auditFilePath(sd), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const v = verifyAudit(sd, { hmacKey: HMAC_KEY });
  assert.equal(v.ok, false, JSON.stringify(v));
  assert.match(v.reason, /ANCHOR|HMAC|篡改/);
});

// ---- AT7a：homecoming 关闭 openedPids 并返回清单 ----
test('AT7a: homecoming 关闭 openedPids 且返回 closedPids', () => {
  const root = tmp(); const sd = path.join(root, 'state'); fs.mkdirSync(sd, { recursive: true });
  const closed = [];
  const r = homecoming({ stateDir: sd, openedPids: [111, 222], closePid: (pid) => { closed.push(pid); return true; }, at: 1 });
  assert.deepEqual(closed, [111, 222], 'closePid 应逐个调用');
  assert.deepEqual(r.closedPids, [111, 222], '返回 closedPids');
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('HOMECOMING'));
});

// ---- AT7b：PRESENT 回来后即使不触发自主也写 HOMECOMING ----
test('AT7b: RETURNED 状态下 runOnce 无条件归位写 HOMECOMING', () => {
  const root = tmp();
  const runner = new MvpRunner({ root, cfg: policyCfg(root) });
  const r = runner.runOnce({ presence: { state: 'RETURNED', idleMs: 1000 }, at: Date.now() });
  assert.equal(r.decision.tick, false);
  assert.ok(r.events.includes('HOMECOMING'), `events=${r.events.join(',')}`);
});

// ---- AT8a：appendAudit 尾行读，复杂度线性（不退化成 O(n²)）----
// 注：Windows 同步写有约 10ms/条固定 syscall 开销，绝对毫秒无意义；守的是增长比例。
// 线性 O(n)：4 倍条数 ≈ 4 倍耗时；O(n²)：≈16 倍。阈值 8 留环境抖动余量。
test('AT8a: 4 倍条数耗时 < 8 倍（证明 append 非 O(n²)）', () => {
  const bench = (n) => {
    const sd = path.join(tmp(), 'state'); fs.mkdirSync(sd, { recursive: true });
    const t0 = Date.now();
    for (let i = 0; i < n; i++) appendAudit(sd, { module: 'x', event: 'E' + i, detail: { i } }, { at: i });
    return Math.max(1, Date.now() - t0);
  };
  bench(20); // 预热
  const t100 = bench(100);
  const t400 = bench(400);
  const ratio = t400 / t100;
  assert.ok(ratio < 8, `100条=${t100}ms 400条=${t400}ms 比值=${ratio.toFixed(2)}（O(n²) 会≈16）`);
});

// ---- AT8b：executeAction content 超 maxBytes 被拒 ----
test('AT8b: content 超 maxBytes → denied', () => {
  const root = tmp(); const sd = path.join(root, 'state'); fs.mkdirSync(sd, { recursive: true });
  const pg = path.join(root, 'playground'); fs.mkdirSync(pg, { recursive: true });
  const cfg = resolvePolicyConfig(policyCfg(root));
  const intent = { action: 'write_playground', target: path.join(pg, 'big.md'), content: 'x'.repeat(5000), reason: 'x' };
  const r = executeAction({ intent, cfg, stateDir: sd, kill: createKillSwitch({}), maxBytes: 1000, at: 1 });
  assert.equal(r.outcome, 'denied', JSON.stringify(r));
  assert.match(r.reason, /maxBytes|上限|过大/);
});

// ---- AT8c：appendAudit 超 maxAuditBytes 触发轮转 ----
test('AT8c: 审计文件超阈值触发轮转归档', () => {
  const root = tmp(); const sd = path.join(root, 'state'); fs.mkdirSync(sd, { recursive: true });
  for (let i = 0; i < 60; i++) {
    appendAudit(sd, { module: 'x', event: 'E', detail: { pad: 'x'.repeat(200) } }, { at: i, maxAuditBytes: 3000 });
  }
  const archives = fs.readdirSync(sd).filter((f) => f.startsWith('audit.jsonl.'));
  assert.ok(archives.length >= 1, `应有轮转归档，实际=${archives.join(',')}`);
});

// ---- AT10：冻结文件标志跨实例可读 ----
test('AT10: freeze 写标志后新实例 isFrozen() 读到 true', () => {
  const root = tmp(); const sd = path.join(root, 'state');
  const k1 = createKillSwitch({}, { stateDir: sd });
  assert.equal(k1.freeze({ at: 1 }), true);
  const k2 = createKillSwitch({}, { stateDir: sd });
  assert.equal(k2.isFrozen(), true, '新实例应从文件标志读到冻结');
  k2.unfreeze({ at: 2 });
  assert.equal(k1.isFrozen(), false, '解冻也应跨实例同步');
});

// ---- AT11：执行前二次 isFrozen 检查（中途冻结则拒绝）----
test('AT11: 第二次 isFrozen 才返回 true → executeAction 拒绝', () => {
  const root = tmp(); const sd = path.join(root, 'state'); fs.mkdirSync(sd, { recursive: true });
  const pg = path.join(root, 'playground'); fs.mkdirSync(pg, { recursive: true });
  const cfg = resolvePolicyConfig(policyCfg(root));
  let calls = 0;
  const kill = { isFrozen: () => { calls += 1; return calls >= 2; } }; // 第一次 false，第二次 true
  const intent = { action: 'write_playground', target: path.join(pg, 'x.md'), reason: 'x' };
  const r = executeAction({ intent, cfg, stateDir: sd, kill, at: 1 });
  assert.equal(r.outcome, 'frozen', `应二次检查后拒绝，实际=${JSON.stringify(r)}`);
  assert.ok(calls >= 2, `isFrozen 应被调用至少两次，实际=${calls}`);
});
