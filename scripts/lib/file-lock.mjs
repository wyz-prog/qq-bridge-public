#!/usr/bin/env node
// 跨进程互斥锁（2026-12-12）
//
// 为什么要有：2026-12-12 凌晨，两个会话几乎同时跑 `scripts/mirror-push.mjs`，
// 第二个直接撞上镜像目录里 git 自己的 `.git/index.lock`：
//   fatal: Unable to create 'D:/agent-data/mirrors/private-mirror/.git/index.lock': File exists
// git 的 index.lock 只是"这一条 git 命令"的锁，退出就没了，它既不知道谁在跑，
// 也不会排队。而 mirror-push 是一串 git 命令（fetch → read-tree → rm → commit → push），
// 中间任何一刻被别人插进来，都会把镜像工作区搬到"一半是 A 的树、一半是 B 的树"的状态。
//
// 所以这里做的是**动作级**互斥，不是文件级：谁要动这个目录，先领锁。
//
// 设计取舍：
//   - 用"独占创建"（wx）而不是先读再写，避免两个进程同时判定"没有锁"。
//   - 锁里记 pid + 启动时刻 + 脚本名，被挡住的人一眼看得见是谁在干活。
//   - 有 TTL（默认 10 分钟）：进程被强杀、机器断电，锁不会永久占着。
//   - 判"过期"先看 pid 还活着没（同机），再看年龄；两条都不是才有资格抢。
//   - 抢锁用"改名"（rename 到 .stale）而不是删除：留证据，出问题时能查是谁的锁卡住了。
//
// 用法：
//   import { withLock } from './lib/file-lock.mjs';
//   withLock({ file: 'D:/x/.mirror.lock', owner: 'mirror-push' }, () => { ... });

import fs from 'node:fs';
import path from 'node:path';

const TTL_MS = 10 * 60 * 1000;
const payloadHost = process.env.COMPUTERNAME || process.env.HOSTNAME || '';

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM：进程在，但不是我们的，也算活着
    return e && e.code === 'EPERM';
  }
}

function readLock(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 尝试拿锁。拿到返回 { release }，拿不到返回 null。
 * 抛错只在"锁文件本身损坏到无法判断"时发生（此时宁可停下，也不要猜）。
 */
export function acquireLock({ file, owner = 'unknown', ttlMs = TTL_MS, now = Date.now(), hardCapMs = Infinity }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = JSON.stringify({
    owner,
    pid: process.pid,
    host: process.env.COMPUTERNAME || process.env.HOSTNAME || '',
    startedAt: new Date(now).toISOString(),
    ttlMs,
  });

  const write = () => fs.writeFileSync(file, payload, { flag: 'wx' });

  try {
    write();
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;

    const held = readLock(file);
    const ageMs = held?.startedAt ? now - Date.parse(held.startedAt) : Infinity;
    const sameHost = !held?.host || !payloadHost || held.host === payloadHost;
    const alive = sameHost && pidAlive(held?.pid);
    // 2026-12-19 修：原来写 `!alive && ageMs > ttlMs`，等于「进程被强杀也要等满 TTL 才回收」，
    // 与文件头第 17 行的设计意图（先看 pid 活着没，再看年龄）不一致。
    // 现场：post-commit 起的 mirror-push 被上层超时杀掉，锁留在盘上 10 分钟，
    // 之后每一笔提交都撞 ELOCKED、每次重试 7×30s，十几笔提交全卡在「等它放锁」。
    // 现在：本机 pid 已死 → 立刻算过期（rename 留证据，可查是谁的）；
    // 本机 pid 活着 → 一直不抢（哪怕超 TTL）——两个进程同时动镜像树比死锁更坏，
    //   卡死的锁留给人删，且锁里写着 pid 和启动时刻，一眼能查；
    // 跨机或锁里没 host/pid（老格式）→ 只能按 TTL 判。
    let expired;
    if (sameHost && held?.pid && !alive) expired = true;
    else if (sameHost && alive) {
      // 2026-12-21 补：pid 活着也可能是「挂死的活人」——那天的 mirror-push 进程卡在
      // 网络握手上，进程在、活没干，锁把之后每一笔提交都挡在门外（现场：等它放锁等到
      // 有人手动 kill）。所以给调用方一个可选硬顶：alive 但超过 hardCapMs 仍按过期处理。
      // 默认 Infinity（不启用），只有明确知道「这活正常几分钟必完」的调用方（mirror-push）才传。
      expired = Number.isFinite(hardCapMs) && ageMs > hardCapMs;
      if (expired) {
        console.log(`[file-lock] ${owner} 抢到卡死的锁：${path.basename(file)} 持有者 pid ${held?.pid} 还活着，但已 ${Math.round(ageMs / 60000)} 分钟没放（硬顶 ${Math.round(hardCapMs / 60000)} 分钟），按过期处理，原锁改名留证据`);
      }
    } else expired = ageMs > ttlMs;

    if (!expired) {
      return null; // 别人正拿着，且没到期
    }

    // 过期：改名留证据，再抢一次
    const stale = `${file}.stale-${now}`;
    try {
      fs.renameSync(file, stale);
    } catch {
      return null; // 有人比我们先抢到，认输
    }
    // 2026-12-23 加（净零）：改名留证据是对的，但只留不扫会一直堆——
    // 现场 /srv/agent-data\mirrors 里已经积了 34 个 .stale-*，全是废件。
    // 只清「同目录、同锁名、且超过 24 小时」的证据文件：刚留下的证据仍然查得到。
    try {
      const dir = path.dirname(file);
      const base = path.basename(file) + '.stale-';
      const cutoff = now - 24 * 60 * 60 * 1000;
      for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith(base)) continue;
        const ts = Number(name.slice(base.length));
        if (!Number.isFinite(ts) || ts > cutoff) continue;
        try { fs.unlinkSync(path.join(dir, name)); } catch { /* 别人正在看，留着也无害 */ }
      }
    } catch { /* 清扫失败不影响抢锁 */ }
    try {
      write();
    } catch (e2) {
      if (e2.code === 'EEXIST') return null;
      throw e2;
    }
  }

  let released = false;
  return {
    file,
    info: JSON.parse(payload),
    release() {
      if (released) return;
      released = true;
      const cur = readLock(file);
      // 只删自己的锁：避免"我超时后别人接过锁，我退出时把人家的锁删了"
      if (cur && cur.pid === process.pid && cur.startedAt === JSON.parse(payload).startedAt) {
        try {
          fs.unlinkSync(file);
        } catch { /* 已经没了 */ }
      }
    },
  };
}

/** 拿锁 → 执行 → 无论成败都放锁。拿不到锁时抛带说明的 Error（调用方决定是等还是退）。 */
export function withLock({ file, owner, ttlMs, now, hardCapMs }, fn) {
  const lock = acquireLock({ file, owner, ttlMs, now, hardCapMs });
  if (!lock) {
    const held = readLock(file);
    const who = held ? `${held.owner}（pid ${held.pid}，${held.startedAt} 起）` : '未知进程';
    const err = new Error(`${path.basename(file)} 被 ${who} 持有，等它放锁再试`);
    err.code = 'ELOCKED';
    err.holder = held;
    throw err;
  }
  // 2026-12-19：支持 async 回调。mirror-push 要在失败分支里等代理端口就绪再重推，
  // 回调变成 Promise；原来的 try/finally 会在 Promise 完成前就放锁，并发保护等于没有。
  let out;
  try {
    out = fn(lock);
  } catch (e) {
    lock.release();
    throw e;
  }
  if (out && typeof out.then === 'function') return out.finally(() => lock.release());
  lock.release();
  return out;
}