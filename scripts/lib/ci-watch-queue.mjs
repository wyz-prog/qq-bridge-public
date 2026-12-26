// CI 监视线程的「按需队列」（2026-12-24）：把「每笔提交起一个 node 去盯 CI」改成
// 「提交只往队列里塞一条，由一个守卫进程统一轮询」。
//
// 为什么：本机物理内存 15.8GB、可用常年在 0~5GB；每个 --watch 子进程约 50MB，
// 并行会话连提时实测 25 分钟内堆到 9 个（435MB），而它们的结局全都写同一个 ci-last.json。
// 而且每个子进程各发一次 `gh run list`，9 个就是 9 次 API 调用——纯浪费。
// 改成一个守卫进程：一次 `gh run list -L 30` 同时匹配所有在等的 sha，进程数从 N 降到 1。
//
// 约束（不许拿功能换）：队列里每一条都保留自己的截止时间，到点照样落 timeout；
// 不设「超过 N 个就不再监视」这种会静默漏掉提交的上限。
import fs from 'node:fs';
import path from 'node:path';

export const QUEUE_TIMEOUT_MS = 25 * 60 * 1000;

export const queuePath = (dir) => path.join(dir, 'queue.json');
export const lockPath = (dir) => path.join(dir, 'queue.lock');
export const daemonLockPath = (dir) => path.join(dir, 'daemon.lock');
export const resultPath = (dir, sha) => path.join(dir, `${String(sha).slice(0, 7)}.result.json`);

export function readQueue(dir) {
  try {
    const arr = JSON.parse(fs.readFileSync(queuePath(dir), 'utf8'));
    return Array.isArray(arr) ? arr.filter((e) => e && typeof e.sha === 'string' && e.sha) : [];
  } catch { return []; }
}

export function writeQueue(dir, arr) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${queuePath(dir)}.${process.pid}.tmp`; // 进程号进临时名：并发写不会互相覆盖半截文件
  fs.writeFileSync(tmp, `${JSON.stringify(arr, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, queuePath(dir));
}

// 入队：同一 sha（或同一短 sha）只保留一条，避免同一笔被盯两遍。
// 返回 { added, queue }，让调用方能打印「已在队列里」。
export function enqueue(dir, sha, now = Date.now(), timeoutMs = QUEUE_TIMEOUT_MS) {
  const queue = readQueue(dir);
  const short = String(sha).slice(0, 7);
  if (queue.some((e) => e.sha === sha || String(e.sha).slice(0, 7) === short)) {
    return { added: false, queue };
  }
  queue.push({ sha, at: now, deadline: now + timeoutMs });
  writeQueue(dir, queue);
  return { added: true, queue };
}

// 匹配口径两条：镜像仓的 headSha，或者 run 标题里的本地短 sha。
// 镜像同步是「在镜像仓里重新 commit」，GitHub 上的 headSha 与本地 sha 不同——
// 只按 headSha 匹配会一直等到超时（2026-12-19 实测 d3c2093 在 CI 上是 4bb579f）。
export function matchRun(list, sha) {
  const short = String(sha).slice(0, 7);
  const rows = Array.isArray(list) ? list : [];
  return rows.find((x) => String(x.headSha || '').startsWith(short))
    || rows.find((x) => String(x.displayTitle || '').includes(short))
    || null;
}

// 把一次 gh 列表返回切分成三份：完成（拿到 conclusion）、在跑、已过期（到点没结果）。
// 纯函数，便于单测；不给 I/O 留余地。
export function classify(queue, list, now = Date.now(), polled = new Set()) {
  const done = [];
  const pending = [];
  const expired = [];
  for (const e of queue) {
    const hit = matchRun(list, e.sha);
    if (hit && hit.status === 'completed') { done.push({ entry: e, run: hit }); continue; }
    if (now >= Number(e.deadline || 0)) { expired.push({ entry: e, run: hit || null }); continue; }
    pending.push(hit ? { ...e, seenRunId: String(hit.databaseId), polled: polled.has(e.sha) } : e);
  }
  return { done, pending, expired };
}

// 守卫进程该不该退出：队列空了且连续空闲若干轮就退（下次提交再按需拉起）
export function shouldExit(queue, idleRounds, idleLimit = 3) {
  return queue.length === 0 && idleRounds >= idleLimit;
}

// 从队列里摘掉已完成/已过期的条目，其余（含这轮新入队的）原样保留。
// 2026-12-24 审查 3f44ca62 挑出的真缺陷：原来在 ci-sync 里做「把 pending 写回去」的合并，
// 结果把刚刚 done 的那条又加了回来——队列永远清不掉，守卫每 20s 对同一个 sha 再 recordResult 一次。
// 改成「按去除集合过滤当前队列」：只有明确完成的才消失，读-改-写之间新入队的一定留得住。
export function dropEntries(queue, shas) {
  const gone = shas instanceof Set ? shas : new Set(shas || []);
  const kill = new Set([...gone].map((s) => String(s).slice(0, 7)));
  return (Array.isArray(queue) ? queue : []).filter((e) => !kill.has(String(e.sha).slice(0, 7)));
}
