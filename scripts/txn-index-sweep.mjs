// 事务临时索引孤儿清扫（2026-12-22）。
//
// commit-own.mjs 用 GIT_INDEX_FILE=.git/idx/txn-<pid>-<ts>.index 跑隔离提交事务，
// 正常收尾在 finally 里删掉自己的临时索引；但进程若被强杀/超时中断/未捕获异常，
// finally 没跑到，索引就成了留在目录里的孤儿，并发多会话时没有任何回收方。
// 本模块在每次 commit-own 启动期清扫「超过年龄阈值」的陈旧孤儿：只匹配 commit-own
// 自己的 txn- 临时索引与对应 .index.lock，不动其它脚本/手工产物（mine-*、manual.idx、kbprobe 等）。
import fs from 'node:fs';
import path from 'node:path';

export const STALE_TXN_TTL_MS = 10 * 60_000; // 正常事务秒级完成；超 10 分钟仍在目录里必是崩溃孤儿

// txn-<pid>-<epochMs>.index，或 git 遗留的同名 .index.lock
const TXN_FILE_RE = /^txn-\d+-\d+\.index(\.lock)?$/;

/**
 * 清扫目录里陈旧的事务临时索引。
 * @param {{dir:string, now?:number, ttlMs?:number, selfFile?:string|null,
 *   readdir?:Function, stat?:Function, rmSync?:Function}} o
 * @returns {{removed:number}} 被删除的孤儿文件数
 */
export function sweepStaleTxnIndexes({
  dir,
  now = Date.now(),
  ttlMs = STALE_TXN_TTL_MS,
  selfFile = null,
  readdir = fs.readdirSync,
  stat = fs.statSync,
  rmSync = fs.rmSync,
}) {
  let names;
  try { names = readdir(dir); } catch { return { removed: 0 }; }

  const selfName = selfFile ? path.basename(selfFile) : null;
  let removed = 0;
  for (const name of names) {
    if (!TXN_FILE_RE.test(name)) continue;
    if (selfName && name === selfName) continue; // 跳过本进程自己的索引（理论上启动期还没生成，保险）
    const full = path.join(dir, name);
    let st;
    try { st = stat(full); } catch { continue; }
    if (now - st.mtimeMs > ttlMs) {
      try { rmSync(full, { force: true }); removed++; } catch { /* 被占用或已删，跳过 */ }
    }
  }
  return { removed };
}
