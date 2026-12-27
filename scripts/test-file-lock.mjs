#!/usr/bin/env node
// file-lock 的行为断言（2026-12-12）
//
// 守的是三件事，都是真撞过或必然撞的：
//   1. 同一个人拿第二次拿不到（互斥本身）。
//   2. 锁的持有者进程还在，就不许抢（哪怕年龄超过 TTL）——TTL 只是"人没了"的兜底，不是"时间到就破门"。
//   3. 进程已经不在（本机 pid 是假的）就允许立刻接管（不等 TTL），并且旧锁改名留证据，不是删掉；
//      跨机或老格式锁没有 pid 可查，才退回按 TTL 判。
//
// 只用临时目录，不动真实镜像。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLock, withLock } from '../scripts/lib/file-lock.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-lock-'));
const file = path.join(dir, 'x.lock');
const T0 = Date.parse('2026-12-12T00:00:00.000Z');

console.log('【file-lock】');

// 1. 互斥
const a = acquireLock({ file, owner: 'A', now: T0 });
ok('第一次拿到锁', !!a);
const b = acquireLock({ file, owner: 'B', now: T0 + 1000 });
ok('第二个进程拿不到', b === null);
ok('锁文件里写了持有者', JSON.parse(fs.readFileSync(file, 'utf8')).owner === 'A');

// 1b. withLock 在锁被占时抛 ELOCKED，且带上持有者信息
let err = null;
try {
  withLock({ file, owner: 'C', now: T0 + 2000 }, () => { throw new Error('不该执行到里面'); });
} catch (e) { err = e; }
ok('withLock 抛 ELOCKED', err?.code === 'ELOCKED', JSON.stringify(err?.message));
ok('ELOCKED 里说得清是谁拿着', /A/.test(err?.message || ''));
ok('锁被占时里面的活没执行', !/不该执行/.test(err?.message || ''));

// 2. 放锁之后别人能拿
a.release();
ok('A 放锁后文件消失', !fs.existsSync(file));
const c = acquireLock({ file, owner: 'C', now: T0 + 3000 });
ok('C 拿到锁', !!c);

// 2b. 自己的锁被换掉后，release 不去删别人的锁
const cPayload = JSON.parse(fs.readFileSync(file, 'utf8'));
fs.writeFileSync(file, JSON.stringify({ ...cPayload, pid: 999999, startedAt: '2026-12-12T00:00:05.000Z' }), 'utf8');
c.release();
ok('release 只删自己的锁（别人接手后不误删）', fs.existsSync(file));

// 3. 持有者进程还活着 + 超过 TTL → 仍然不许抢
fs.writeFileSync(file, JSON.stringify({
  owner: 'alive', pid: process.pid, host: process.env.COMPUTERNAME || '', startedAt: new Date(T0).toISOString(),
}), 'utf8');
const d = acquireLock({ file, owner: 'D', now: T0 + 60 * 60 * 1000 });
ok('持有者进程活着，超 TTL 也不抢', d === null);

// 4. 进程已死 + 超 TTL → 可以接管，且旧锁改名留证据
fs.writeFileSync(file, JSON.stringify({
  owner: 'dead', pid: 999999, host: process.env.COMPUTERNAME || '', startedAt: new Date(T0).toISOString(),
}), 'utf8');
const e1 = acquireLock({ file, owner: 'E', now: T0 + 60 * 60 * 1000 });
ok('死锁超时后被接管', !!e1);
ok('接管后当前持有者是 E', JSON.parse(fs.readFileSync(file, 'utf8')).owner === 'E');
ok('旧锁改名留证据而不是删除', fs.readdirSync(dir).some((n) => n.includes('.stale-')));
e1?.release();

// 5. 进程已死但没到 TTL → 立刻接管（2026-12-19 改判据）
//    旧断言是「进程死了也要等满 TTL 才抢」，理由是"怕把刚崩、正在重启当成死透"。
//    现场否掉了这条：post-commit 起的 mirror-push 被上层超时杀掉，锁留在盘上要压满 10 分钟，
//    之后每一笔提交都撞 ELOCKED、每次重试 7×30s，十几笔提交全卡在「等它放锁」。
//    死进程已经不在做任何动作，它手里的锁不保护任何人；rename 会留下证据，抢错了能查。
fs.writeFileSync(file, JSON.stringify({
  owner: 'dying', pid: 999999, host: process.env.COMPUTERNAME || '', startedAt: new Date(T0).toISOString(),
}), 'utf8');
const f = acquireLock({ file, owner: 'F', now: T0 + 1000 });
ok('本机 pid 已死：TTL 内就接管', !!f);
ok('接管后当前持有者是 F', JSON.parse(fs.readFileSync(file, 'utf8')).owner === 'F');
ok('死锁接管同样改名留证据', fs.readdirSync(dir).filter((n) => n.includes('.stale-')).length >= 2);
f?.release();

// 5b. 跨机 / 锁里没有 pid（老格式）→ 只能按 TTL，不能一口咬定死
//     注意：这条不能写成「host 填个别的名字」——本机如查不到 COMPUTERNAME/HOSTNAME，
//     同机判定会退化成"一律当同机"，CI（Linux runner）里就因此红过一次。
//     跨机与老格式走的是同一条 else 分支，用老格式就能覆盖，且不依赖任何环境变量。
fs.writeFileSync(file, JSON.stringify({ owner: 'legacy', startedAt: new Date(T0).toISOString() }), 'utf8');
ok('老格式（没 pid/host）TTL 内不抢', acquireLock({ file, owner: 'F3', now: T0 + 1000 }) === null);
const g2 = acquireLock({ file, owner: 'F3b', now: T0 + 60 * 60 * 1000 });
ok('老格式超 TTL 才接管', !!g2);
g2?.release();

// 5c. 本机 pid 活着 → 一直不抢（哪怕远超 TTL）：两个进程同时动镜像树比死锁更坏，
//     卡死的锁留给人删（锁里写着 pid 和启动时刻，一眼能查）。
fs.writeFileSync(file, JSON.stringify({
  owner: 'alive', pid: process.pid, host: process.env.COMPUTERNAME || '', startedAt: new Date(T0).toISOString(),
}), 'utf8');
ok('活着且在 TTL 内不抢', acquireLock({ file, owner: 'F4', now: T0 + 20 * 60 * 1000 }) === null);
ok('活着超过 TTL 也不抢', acquireLock({ file, owner: 'F5', now: T0 + 31 * 60 * 1000 }) === null);

// 上一步故意留了一把「刚崩的锁」在盘上，后面几条要干净的目录
fs.rmSync(file, { force: true });

// 6. withLock 同步回调：返回值原样带出、结束后放锁
//    （2026-12-19 补：这块原来没人测，给 withLock 加 async 支持时覆盖率当场跌了，
//      CI 的覆盖率棘轮点到 file-lock.mjs 90.7%→86.76%，所以把每条分支都钉住。）
const g = withLock({ file, owner: 'G', now: T0 + 7000 }, () => 'ok');
ok('withLock 同步回调返回原值', g === 'ok');
ok('同步回调结束后锁已释放', !fs.existsSync(file));

// 7. 同步回调抛错也要放锁，异常要透出去
let err7 = null;
try { withLock({ file, owner: 'H', now: T0 + 8000 }, () => { throw new Error('boom'); }); } catch (e) { err7 = e; }
ok('同步回调抛错会透出', /boom/.test(err7?.message || ''));
ok('抛错后锁也放掉了', !fs.existsSync(file));

// 8. async 回调：Promise 没结束之前锁必须还在手上（这条就是 async 支持本身的判据）
let innerAcquired = 'not-run';
const p = withLock({ file, owner: 'I', now: T0 + 9000 }, async () => {
  await new Promise((r) => { setTimeout(r, 30); });
  innerAcquired = acquireLock({ file, owner: 'I2', now: T0 + 9100 });
  return 'async-ok';
});
const early = acquireLock({ file, owner: 'J', now: T0 + 9200 });
ok('async 等 Promise 期间别人抢不到锁', early === null);
const ret8 = await p;
ok('async 回调返回值原样带出', ret8 === 'async-ok');
ok('async 回调内部也拿不到自己的锁', innerAcquired === null);
ok('async 完成后锁释放', !fs.existsSync(file));

// 9. async 回调 reject：锁要放，异常要透出
let err9 = null;
try {
  await withLock({ file, owner: 'K', now: T0 + 10000 }, async () => {
    await new Promise((r) => { setTimeout(r, 5); });
    throw new Error('async-boom');
  });
} catch (e) { err9 = e; }
ok('async 回调 reject 会透出', /async-boom/.test(err9?.message || ''));
ok('async reject 后锁也放掉了', !fs.existsSync(file));

// 10. 活着但挂死的持有者：alive 且超 hardCapMs → 按过期处理（2026-12-21 mirror-push 卡死现场）
//     这里用"自己再抢自己的锁"造一个 alive 的持有者，省掉起子进程。
const file10 = path.join(dir, 'push.lock');
const mine10 = acquireLock({ file: file10, owner: 'hung-ish', now: T0 + 20000 });
ok('10 先用同一进程拿锁（模拟持有者活着）', Boolean(mine10));
const noCap = acquireLock({ file: file10, owner: 'next', now: T0 + 20000 + 60 * 60 * 1000 });
ok('10 不给硬顶时，持有者活着一律不抢（默认行为不变）', noCap === null);
const withCap = acquireLock({ file: file10, owner: 'next', ttlMs: 60000, hardCapMs: 30 * 60 * 1000, now: T0 + 20000 + 31 * 60 * 1000 });
ok('10 给硬顶且超时 → 抢到卡死的锁', Boolean(withCap));
if (withCap) withCap.release();
mine10?.release();

// 11 改名留证据不能变成永久垃圾：抢锁时顺手清「同目录同锁名、超过 24 小时」的 .stale-*
//    现场：镜像目录里积了 34 个 .stale-*，全是一次性证据。
{
  const file11 = path.join(dir, 'eleven.lock');
  const T11 = T0 + 40 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  // 造两个旧证据（25 小时前 / 3 小时前）+ 一个真锁（持有者已死）
  fs.writeFileSync(`${file11}.stale-${T11 - DAY - 60 * 60 * 1000}`, '{"old":1}');
  fs.writeFileSync(`${file11}.stale-${T11 - 3 * 60 * 60 * 1000}`, '{"recent":1}');
  fs.writeFileSync(file11, JSON.stringify({ owner: 'dead', pid: 999999, host: os.hostname(), startedAt: new Date(T11 - 60 * 60 * 1000).toISOString() }));
  const l11 = acquireLock({ file: file11, owner: 'next', ttlMs: 60000, now: T11 });
  ok('11 抢到过期锁', Boolean(l11));
  const leftovers = fs.readdirSync(dir).filter((n) => n.startsWith('eleven.lock.stale-'));
  ok('11 超 24 小时的旧证据被清掉', !leftovers.some((n) => n.includes(String(T11 - DAY - 60 * 60 * 1000))));
  ok('11 24 小时内的证据保留（刚出问题还要查）', leftovers.some((n) => n.includes(String(T11 - 3 * 60 * 60 * 1000))));
  l11?.release();
}

fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);