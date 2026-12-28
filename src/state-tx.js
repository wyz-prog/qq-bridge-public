// SQLite 事务化状态中枢（照 dsh-world lib/store.js 的 createArchiveStore）
// 关键语义：WAL + synchronous=FULL + busy_timeout=10000 + BEGIN IMMEDIATE。
// 解决的是"跨 key 的全成或全不成"——单文件原子写（atomic-write-sync）只保证一个文件不半写，
// 但当一次逻辑操作要改多个 key 时，中途崩溃会留下一半状态；事务把多步写入绑成一个提交点。
// 用 Node 内置 node:sqlite（v22.23.4 可用），不引入第三方依赖。

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

let db = null;
let currentFile = null;
const PRAGMA_OK = new Set(['journal_mode', 'synchronous', 'busy_timeout', 'wal_autocheckpoint', 'locking_mode']);

/** 打开（或复用）事务化状态库。幂等：同路径重复调用不重建。 */
export function openStateTx(file) {
  if (db && currentFile === file) return db;
  if (db) closeStateTx();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec('PRAGMA journal_mode=WAL;');
  database.exec('PRAGMA synchronous=FULL;');
  database.exec('PRAGMA busy_timeout=10000;');
  database.exec('CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);');
  db = database;
  currentFile = file;
  return db;
}

function need() {
  if (!db) throw new Error('state-tx 未打开，先调 openStateTx(file)');
  return db;
}

/** 读 PRAGMA 实际生效值（白名单，避免拼接注入）。 */
export function pragma(name) {
  if (!PRAGMA_OK.has(name)) throw new Error(`不支持的 pragma: ${name}`);
  const row = need().prepare(`PRAGMA ${name}`).get();
  return row ? Object.values(row)[0] : undefined;
}

export function get(key) {
  const row = need().prepare('SELECT value FROM state WHERE key = ?').get(String(key));
  return row ? row.value : undefined;
}

export function set(key, value) {
  need().prepare(
    'INSERT INTO state (key, value, updated) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated'
  ).run(String(key), String(value), Date.now());
}

export function del(key) {
  need().prepare('DELETE FROM state WHERE key = ?').run(String(key));
}

/**
 * 显式事务：BEGIN IMMEDIATE → 回调 → COMMIT；任何异常 ROLLBACK。
 * 回调拿到 { get, set, del }，全部走同一连接，因此要么全落，要么全不落。
 */
export function transaction(fn) {
  const database = need();
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = fn({ get, set, del });
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

/** checkpoint + 关闭。退出路径同步调用，不丢 WAL。 */
export function closeStateTx() {
  if (!db) return;
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
  try { db.close(); } catch {}
  db = null;
  currentFile = null;
}
