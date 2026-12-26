// TDD 判据：有价值决断的主动提醒（事件驱动 + 分级 + 去重 + 失败不外溢）
// 社区依据：DuDuClaw 四级阶梯、beatrax 确定性去重/persistence-delivery 分离、
//           incident-management fingerprint+escalation、FSOA 冷静期去重。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const M = await import('../src/owner/owner-reminder-lib.js');
const {
  decideReminder, fingerprintOf, buildBarkPayload, sendBark,
  readLedger, applyLedger, DEFAULT_ESCALATE_DAYS, LEVEL_L2, LEVEL_L3,
} = M;

const NOW = Date.UTC(2026, 11, 8, 14, 0, 0);
const daysAgo = (n) => NOW - n * 86400000;

let pass = 0, fail = 0;
function check(cond, name) {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name); }
}
function eq(a, b, name) { check(JSON.stringify(a) === JSON.stringify(b), `${name} (得到 ${JSON.stringify(a)})`); }

console.log('== 1. 准入：只有过门闸的决断才推 ==');
{
  const decisive = { id: 'a1', title: '要不要收窄安全面', why: '不可逆', priority: 'high', options: ['A', 'B'], irreversible: true, status: 'open', createdAt: NOW };
  const r = decideReminder(decisive, { nowMs: NOW, ledger: {} });
  check(r.shouldPush, '高风险决断 → 推');
  eq(r.level, LEVEL_L2, '新决断级别 = L2');

  const trivial = { id: 'a2', title: '随手记一句', why: '', status: 'open', createdAt: NOW };
  const r2 = decideReminder(trivial, { nowMs: NOW, ledger: {} });
  check(!r2.shouldPush, '低收益琐事 → 不推（门闸挡出）');
  check(/低收益|无不可逆/.test(r2.reason || ''), '给出挡出理由');
}

console.log('== 2. 状态：done / 过期 不推 ==');
{
  const done = { id: 'b1', title: '要不要收窄', priority: 'high', status: 'done', createdAt: NOW };
  check(!decideReminder(done, { nowMs: NOW, ledger: {} }).shouldPush, '已 done → 不推');
  const stale = { id: 'b2', title: '要不要收窄', priority: 'high', status: 'open', createdAt: daysAgo(20) };
  check(!decideReminder(stale, { nowMs: NOW, ledger: {} }).shouldPush, '超 14 天未决（门闸过期）→ 不推');
}

console.log('== 3. 分级：挂了 N 天没决 → L3 催办 ==');
{
  const fresh = { id: 'c1', title: '要不要收窄', priority: 'high', status: 'open', createdAt: daysAgo(1) };
  eq(decideReminder(fresh, { nowMs: NOW, ledger: {} }).level, LEVEL_L2, '1 天 → L2');
  const old = { id: 'c1', title: '要不要收窄', priority: 'high', status: 'open', createdAt: daysAgo(DEFAULT_ESCALATE_DAYS + 1) };
  const r = decideReminder(old, { nowMs: NOW, ledger: {} });
  eq(r.level, LEVEL_L3, '超过升级阈值 → L3');
  check(r.shouldPush, 'L3 首推也推');
  check(/天/.test(r.reason || ''), '催办理由带天数');
}

console.log('== 4. 去重：同一级别只推一次，升级才再推 ==');
{
  const item = { id: 'd1', title: '要不要收窄', priority: 'high', status: 'open', createdAt: NOW };
  const fp = fingerprintOf(item, { nowMs: NOW });
  const ledger = {};
  applyLedger(ledger, fp, LEVEL_L2, NOW);
  check(!decideReminder(item, { nowMs: NOW, ledger }).shouldPush, 'L2 推过 → 不再推 L2');

  const old = { ...item, createdAt: daysAgo(DEFAULT_ESCALATE_DAYS + 1) };
  const fp3 = fingerprintOf(old, { nowMs: NOW });
  check(fp3 !== fp, '升级后 fingerprint 变化（新事件）');
  check(decideReminder(old, { nowMs: NOW, ledger }).shouldPush, 'L3 未推过 → 推');
}

console.log('== 5. 反向：时间倒回不该升级 ==');
{
  const item = { id: 'e1', title: '要不要收窄', priority: 'high', status: 'open', createdAt: daysAgo(DEFAULT_ESCALATE_DAYS + 1) };
  const fpFuture = fingerprintOf(item, { nowMs: NOW });
  const itemFresh = { ...item, createdAt: NOW };
  const fpNow = fingerprintOf(itemFresh, { nowMs: NOW });
  check(fpFuture !== fpNow, '老项与刚建项 fingerprint 不同');
  eq(decideReminder(itemFresh, { nowMs: NOW, ledger: {} }).level, LEVEL_L2, '刚建项不升级');
}

console.log('== 6. Bark payload 编码正确 ==');
{
  const p = buildBarkPayload({ title: '要不要收窄安全面 / A?', body: '不可逆，已挂 4 天' }, 'https://api.day.app/KEY');
  check(p.url.includes(encodeURIComponent('要不要收窄安全面 / A?')), '标题 URL 编码');
  check(p.url.startsWith('https://api.day.app/KEY/'), 'URL 前缀正确');
  check(p.title && p.body, '返回 title/body 供日志');
}

console.log('== 7. 失败不外溢：推送失败不抛、未配置跳过 ==');
{
  let thrown = false;
  const badFetch = async () => { throw new Error('network down'); };
  try {
    const r = await sendBark({ title: 'x', body: 'y' }, { barkUrl: 'https://api.day.app/K', fetchImpl: badFetch });
    check(r.ok === false && !!r.reason, '网络失败 → 返回 ok:false 不抛');
  } catch { thrown = true; }
  check(!thrown, '推送失败绝不抛给主流程');

  let called = false;
  const r2 = await sendBark({ title: 'x', body: 'y' }, { barkUrl: '', fetchImpl: async () => { called = true; } });
  check(!called && r2.skipped, '未配置 barkUrl → 跳过不发');
}

console.log('== 8. 队列消费：QQ 私聊兜底 ==');
{
  const qm = await import('../scripts/lib-owner-remind-queue.mjs');
  // 隔离到临时文件，不碰真实队列
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-remind-test-'));
  process.env.OWNER_REMINDER_DIR = tmpDir; // ledger 隔离
  process.env.OWNER_REMIND_QUEUE_DIR = tmpDir; // queue 隔离（需在 import 后改模块级常量无效——用动态 import 重取）
  const qm2 = await import('../scripts/lib-owner-remind-queue.mjs?fresh=' + Date.now());
  qm2.enqueue({ title: 't1', body: 'b1', itemId: 'x1' });
  qm2.enqueue({ title: 't2', body: 'b2', itemId: 'x2' });
  check(qm2.queueSize() === 2, '队列可读（2 条）');
  const drained = qm2.drainQueue();
  check(drained.length === 2, 'drain 返回 2 条');
  check(qm2.queueSize() === 0, 'drain 后队列清空');
  delete process.env.OWNER_REMINDER_DIR;
  delete process.env.OWNER_REMIND_QUEUE_DIR;
}

console.log('== 9. 积分兜底：没积分也落单，不静默卡住 ==');
{
  const ex = await import('../scripts/lib-pending-exec.mjs?ex=' + Date.now());
  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-exec-test-'));
  process.env.OWNER_EXEC_DIR = tmpDir2;
  const ex2 = await import('../scripts/lib-pending-exec.mjs?ex2=' + Date.now());
  // 无积分仍落单（persistence 优先）
  const it = ex2.enqueueExec({ todoId: 'n1', title: '测试', decision: '选A', credit: { hasCredit: false, available: 0, asOf: '2026-12-08' } });
  check(!!it && it.status === 'pending', '积分不足仍落单');
  check(it.creditAtDecision?.hasCredit === false, '记下当时无积分');
  // 余额文件读不到 → hasCredit 默认 true（不卡单）
  const snap = ex2.creditSnapshot();
  check(typeof snap.hasCredit === 'boolean', '积分快照返回布尔');
  delete process.env.OWNER_EXEC_DIR;
}

console.log('== 10. QQ 推送总闸：enabled=false 时不入队、残留也不发（老大 12-11 要求别推 QQ）==');
{
  const D = await import('../scripts/owner-remind-dispatch.mjs?gate=' + Date.now());
  // 纯函数门禁：enabled=false → 不允许投递
  check(D.reminderEnabled({ ownerReminder: { enabled: false } }) === false, '显式关闭 → 门禁关');
  check(D.reminderEnabled({ ownerReminder: { enabled: true } }) === true, '显式开启 → 门禁开');
  check(D.reminderEnabled({}) === true, '未配置 → 默认开（兼容旧行为）');
  // 集成：门禁关时 flushQueue 一个字都不发（不调 fetch）
  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; throw new Error('不该发'); };
  const r = await D.flushQueue({
    cfg: { ownerQQ: <qq-id>, ownerReminder: { enabled: false }, snowluma: {} },
    fetchImpl: fakeFetch
  });
  check(!fetchCalled, 'enabled=false → 不调 send_private_msg');
  check(r.skipped === true && r.sent === 0, '返回 skipped，未发送');
}

// ── 待执行单（scripts/lib-pending-exec.mjs）────────────────────────────
// 2026-12-19：CI 上这个文件的函数覆盖率只有 50%（本地 66.67%），覆盖率棘轮在 CI 上必跌。
// 原因是只测了「入队」那一段，读取容错 / 更新去重 / 销账 / 计数 / 积分快照都没覆盖。这里补齐。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pend-exec-'));
  process.env.OWNER_EXEC_DIR = dir;
  const ex = await import('../scripts/lib-pending-exec.mjs?pending=' + Date.now());
  fs.writeFileSync(path.join(dir, 'pending-exec.json'), '{坏 json');
  check(ex.readPending().items.length === 0, 'pending-exec 坏 JSON → 当空单，不抛');
  const a = ex.enqueueExec({ todoId: 'p-t1', title: '第一张', decision: '做' });
  check(a.status === 'pending' && ex.pendingCount() === 1, 'pending-exec 入队一张 pending，计数 1');
  const b = ex.enqueueExec({ todoId: 'p-t1', title: '第一张', decision: '不做了' });
  check(b.id === a.id && b.decision === '不做了' && ex.pendingCount() === 1, 'pending-exec 同 todoId 再来一次是更新，不重复下单');
  check(ex.pendingList().length === 1, 'pending-exec pendingList 只列 pending');
  const done = ex.markExecuted('p-t1', '已改');
  check(done.status === 'done' && ex.pendingCount() === 0, 'pending-exec 按 todoId 销账');
  check(ex.markExecuted('p-t1') === null, 'pending-exec 再销账找不到返回 null');
  check(typeof ex.creditSnapshot().hasCredit === 'boolean', 'pending-exec 积分快照：读不到也不能卡单（hasCredit 恒为布尔）');
  delete process.env.OWNER_EXEC_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
