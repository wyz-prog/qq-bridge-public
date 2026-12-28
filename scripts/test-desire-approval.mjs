// 欲望申请审批回归（2026-12-06）：自由文本 → pending → 同意/拒绝 → 租约。
//
// 守四件事：
//   ① 她说什么就记什么，不要求填 want/why/cost；why/cost 只是顺手摘取；
//   ② 老大在同一个会话回「行/可以/不行」才消费；歧义保持 pending；换话题作废；
//   ③ 批准落 desires + requests + leases，拒绝落 desires + requests，不落租约；
//   ④ 30 分钟 TTL 到了自动 expired，不通知、不继续等。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDesire, askDesire, availableDesires, readDesires } from '../src/desire-lib.js';
import {
  parseDesireText, recordRequest, applyDesireVerdict, latestPendingRequest,
  readRequests, readLeases, findLeaseByDesire, classifyDesireReply
} from '../src/permission-lib.js';

function mkState() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desire-approval-'));
  return { root, stateDir: path.join(root, 'state') };
}

function ask(root, { key = 'private:10001', want = '我想看那个鉴宝的，你帮我开一下呗', at = Date.now() } = {}) {
  const stateDir = path.join(root, 'state');
  const created = createDesire(stateDir, { want, source: 'self', at }, {});
  assert.equal(created.ok, true);
  askDesire(stateDir, created.desire.id, { at }, {});
  const req = recordRequest(stateDir, {
    desireId: created.desire.id, key, want: created.desire.want, at
  }, {});
  assert.equal(req.ok, true);
  return { stateDir, desire: created.desire, request: req.request };
}

let pass = 0;
let fail = 0;
function test(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`✔ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✘ ${name}\n  ${String(e?.message ?? e)}`);
  }
}

console.log('[欲望申请审批]');

test('自由文本：原话进 want，why/cost 只做轻量摘取', () => {
  const a = parseDesireText('我想看那个鉴宝的，你帮我开一下呗');
  assert.equal(a.want, '我想看那个鉴宝的，你帮我开一下呗');
  const b = parseDesireText('那个号我登不上去，你把密码给我一下');
  assert.equal(b.want, '那个号我登不上去，你把密码给我一下');
  const c = parseDesireText('我想开个会员，因为看剧要会员，大概要花25块');
  assert.match(c.why, /因为看剧要会员/);
  assert.match(c.cost, /要花25块/);
});

test('同意：requests approved、desires granted、leases 有租约', () => {
  const { root, stateDir } = mkState();
  const { desire, request } = ask(root);
  const at = Date.now();
  assert.ok(Number(request.expiresAt) - Number(request.createdAt) === 30 * 60 * 1000);

  const r = applyDesireVerdict(stateDir, { text: '行', key: 'private:10001', isOwner: true, at }, {});
  assert.equal(r.consumed, true);
  assert.equal(r.outcome, 'granted');

  const d = readDesires(stateDir).find((x) => x.id === desire.id);
  assert.equal(d.status, 'granted');
  assert.equal(d.decidedBy, 'owner');

  const req = readRequests(stateDir).find((x) => x.id === request.id);
  assert.equal(req.status, 'approved');

  const leases = readLeases(stateDir, { at });
  assert.equal(leases.length, 1);
  assert.equal(leases[0].desireId, desire.id);
  assert.equal(leases[0].quota, 1);
  assert.ok(leases[0].targets.includes(desire.want));
  assert.equal(findLeaseByDesire(stateDir, desire.id, { at }).id, leases[0].id);
  assert.ok(availableDesires(stateDir).available.some((x) => x.id === desire.id));
  assert.equal(latestPendingRequest(stateDir, { key: 'private:10001', at }), null);

  assert.ok(fs.existsSync(path.join(stateDir, 'desire', 'desires.jsonl')));
  assert.ok(fs.existsSync(path.join(stateDir, 'permissions', 'requests.jsonl')));
  assert.ok(fs.existsSync(path.join(stateDir, 'permissions', 'leases.json')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('拒绝：requests denied、desires denied、不落租约', () => {
  const { root, stateDir } = mkState();
  const { desire, request } = ask(root);
  const at = Date.now();
  const r = applyDesireVerdict(stateDir, { text: '不行', key: 'private:10001', isOwner: true, at }, {});
  assert.equal(r.consumed, true);
  assert.equal(r.outcome, 'denied');

  const d = readDesires(stateDir).find((x) => x.id === desire.id);
  assert.equal(d.status, 'denied');
  assert.equal(d.remembered, true);
  assert.equal(d.deniedCount, 1);

  const req = readRequests(stateDir).find((x) => x.id === request.id);
  assert.equal(req.status, 'denied');
  assert.equal(readLeases(stateDir, { at }).length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('歧义：保持 pending，消息不消费；再说「可以」仍能批', () => {
  const { root, stateDir } = mkState();
  const { desire, request } = ask(root);
  const at = Date.now();
  const r1 = applyDesireVerdict(stateDir, { text: '嗯？', key: 'private:10001', isOwner: true, at }, {});
  assert.equal(r1.consumed, false);
  assert.equal(r1.outcome, 'ambiguous');
  assert.equal(readDesires(stateDir).find((x) => x.id === desire.id).status, 'pending');
  assert.equal(readRequests(stateDir).find((x) => x.id === request.id).status, 'pending');

  const r2 = applyDesireVerdict(stateDir, { text: '可以', key: 'private:10001', isOwner: true, at: at + 1000 }, {});
  assert.equal(r2.consumed, true);
  assert.equal(r2.outcome, 'granted');
  fs.rmSync(root, { recursive: true, force: true });
});

test('换话题：申请 cancelled，欲望仍 pending；再回「可以」不再误批', () => {
  const { root, stateDir } = mkState();
  const { desire, request } = ask(root);
  const at = Date.now();
  const r1 = applyDesireVerdict(stateDir, { text: '今天天气不错', key: 'private:10001', isOwner: true, at }, {});
  assert.equal(r1.consumed, false);
  assert.equal(r1.outcome, 'topic-changed');
  assert.equal(readRequests(stateDir).find((x) => x.id === request.id).status, 'cancelled');
  assert.equal(readDesires(stateDir).find((x) => x.id === desire.id).status, 'pending');
  assert.equal(latestPendingRequest(stateDir, { key: 'private:10001', at }), null);

  const r2 = applyDesireVerdict(stateDir, { text: '可以', key: 'private:10001', isOwner: true, at: at + 1000 }, {});
  assert.equal(r2.consumed, false);
  assert.equal(r2.outcome, 'no-pending');
  fs.rmSync(root, { recursive: true, force: true });
});

test('TTL 30 分钟：过期后不再批，requests 标 expired', () => {
  const { root, stateDir } = mkState();
  const old = Date.now() - 31 * 60 * 1000;
  const { request } = ask(root, { at: old });
  const r = applyDesireVerdict(stateDir, { text: '可以', key: 'private:10001', isOwner: true, at: Date.now() }, {});
  assert.equal(r.consumed, false);
  assert.equal(r.outcome, 'no-pending');
  assert.equal(readRequests(stateDir).find((x) => x.id === request.id).status, 'expired');
  assert.equal(readLeases(stateDir, { at: Date.now() }).length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('非老大：不消费、不批、申请仍 pending', () => {
  const { root, stateDir } = mkState();
  const { request } = ask(root);
  const at = Date.now();
  const r = applyDesireVerdict(stateDir, { text: '可以', key: 'private:10001', isOwner: false, at }, {});
  assert.equal(r.consumed, false);
  assert.equal(r.outcome, 'not-owner');
  assert.equal(readRequests(stateDir).find((x) => x.id === request.id).status, 'pending');
  fs.rmSync(root, { recursive: true, force: true });
});

test('同一会话再提一次：旧 pending 被 superseded，askCount 增加', () => {
  const { root, stateDir } = mkState();
  const first = ask(root);
  const at = Date.now() + 1000;
  const again = createDesire(stateDir, { want: first.desire.want, source: 'self', at }, {});
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  askDesire(stateDir, again.desire.id, { at }, {});
  const second = recordRequest(stateDir, {
    desireId: again.desire.id, key: 'private:10001', want: again.desire.want, at
  }, {});
  assert.equal(second.ok, true);

  const rows = readRequests(stateDir);
  assert.equal(rows.find((x) => x.id === first.request.id).status, 'superseded');
  assert.equal(rows.find((x) => x.id === second.request.id).status, 'pending');
  const latest = latestPendingRequest(stateDir, { key: 'private:10001', at });
  assert.equal(latest.id, second.request.id);
  fs.rmSync(root, { recursive: true, force: true });
});

test('回复分类：行/可以/同意批，不行/算了拒，嗯？/再说吧歧义，其他算换话题', () => {
  for (const t of ['行', '可以', '同意', '好', 'OK']) assert.equal(classifyDesireReply(t), 'approve', t);
  for (const t of ['不行', '算了', '不要']) assert.equal(classifyDesireReply(t), 'reject', t);
  for (const t of ['嗯？', '再说吧', '看看吧']) assert.equal(classifyDesireReply(t), 'ambiguous', t);
  assert.equal(classifyDesireReply('今天天气不错'), 'topic-change');
});

console.log(`\n欲望申请审批：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
