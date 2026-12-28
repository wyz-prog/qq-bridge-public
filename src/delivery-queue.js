// 投递状态机：照 dsh-world ecosystem/wechat/sending.js 的 jobs 表。
//   staged（生成即落）→ queued（可发）→ claimed（适配器占用）→ sent/failed/uncertain
//   CAS 更新防并发双发；无主 claimed 在 recover 时转 uncertain（"先别重发"）。
// 范围：只服务主动消息/Bark 推送，不迁主聊天回复链（那边有 dedup/answering 纪律）。

import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

let db = null;

export function openQueue(file) {
  if (db) return db;
  db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, body TEXT NOT NULL,
      target TEXT, confirmed INTEGER NOT NULL DEFAULT 0,
      error TEXT, adapterId TEXT, createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobsStatus ON jobs(status);`);
  return db;
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function stage({ body, target = '' } = {}) {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO jobs (id,status,body,target,createdAt) VALUES (?,?,?,?,?)')
    .run(id, 'staged', String(body ?? ''), String(target), Date.now());
  return id;
}

export function enqueue(id) {
  return tx(() => db.prepare("UPDATE jobs SET status='queued' WHERE id=? AND status='staged'").run(id).changes === 1);
}

/** CAS 占用：多个适配器并发 claim，只有一个成功。 */
export function claim(id, adapterId = null) {
  return tx(() => db.prepare("UPDATE jobs SET status='claimed',adapterId=? WHERE id=? AND status='queued'")
    .run(adapterId == null ? null : String(adapterId), id).changes === 1);
}

export function markSent(id, confirmed = false) {
  return tx(() => db.prepare('UPDATE jobs SET status=?,confirmed=? WHERE id=? AND status=?')
    .run('sent', confirmed ? 1 : 0, id, 'claimed').changes === 1);
}

export function markFailed(id, error = '') {
  return tx(() => db.prepare("UPDATE jobs SET status='failed',error=? WHERE id=? AND status='claimed'")
    .run(String(error), id).changes === 1);
}

/** 崩溃恢复：无主 claimed → uncertain；超时（>2h）claimed 也转 uncertain。 */
export function recover(timeoutMs = 2 * 60 * 60 * 1000) {
  return tx(() => {
    const r = db.prepare("UPDATE jobs SET status='uncertain' WHERE status='claimed' AND (adapterId IS NULL OR createdAt < ?)")
      .run(Date.now() - timeoutMs);
    return r.changes;
  });
}

export function statusOf(id) {
  const row = db.prepare('SELECT status FROM jobs WHERE id=? LIMIT 1').get(id);
  return row ? row.status : null;
}

export function listByStatus(status, limit = 100) {
  return db.prepare('SELECT id,status,body,target,confirmed,error FROM jobs WHERE status=? ORDER BY createdAt LIMIT ?')
    .all(status, limit);
}

export function closeQueue() {
  if (db) { db.close(); db = null; }
}
