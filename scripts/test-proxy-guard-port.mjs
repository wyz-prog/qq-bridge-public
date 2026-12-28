// portInUse 三态回归（审查建议 6042a52 的固化）。
// 坑：原来超时也 resolve(false)，把「不知道」当「端口空着」→ 去 startOne → 又多一份实例抢端口，
// 正是「19 个 workbuddy2api.exe 同时在跑」那个雪崩的入口。
// 判据：true=连上｜false=ECONNREFUSED（确定没人听）｜null=超时/其它错（不知道，调用方必须跳过而不是拉起）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { portInUse, portErrorState } from './workbuddy-proxy-guard.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'workbuddy-proxy-guard.mjs');

function listen() {
  return new Promise((resolve) => {
    const srv = net.createServer((s) => s.end());
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}
function close(srv) {
  return new Promise((r) => srv.close(() => r()));
}

test('P1 有人在听 → true', async () => {
  const { srv, port } = await listen();
  try {
    assert.equal(await portInUse(port, 2000), true);
  } finally { await close(srv); }
});

test('P2 端口没人听 → false（ECONNREFUSED，这是确定的「空着」）', async () => {
  const { srv, port } = await listen();
  await close(srv); // 先拿一个刚释放的端口号，再用它
  assert.equal(await portInUse(port, 2000), false);
});

test('P3 超时/未知 → null，不再当成 false（关键：调用方据此跳过，不拉起新实例）', () => {
  // 本地端口上「真超时」几乎复现不了（connect 要么秒连、要么秒拒），所以直接测判据函数：
  // 只有 ECONNREFUSED 是「确定空着」，其它一律「不知道」——这正是原 bug 的反面。
  assert.equal(portErrorState('ECONNREFUSED'), false);
  for (const code of ['ETIMEDOUT', 'EHOSTUNREACH', 'EACCES', 'EADDRNOTAVAIL', undefined, '']) {
    assert.equal(portErrorState(code), null, `${String(code)} 必须判成"不知道"，不能判成"空着"`);
  }
});

test('P4 源码里超时分支回 null（不是 false）——防有人改回去', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(
    /setTimeout\(timeoutMs, \(\) => done\(null\)\)/.test(src),
    '超时回调必须是 done(null)：回 false 会让调用方去拉新实例，这就是 19 份实例抢端口的入口',
  );
});
