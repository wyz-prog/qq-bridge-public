/**
 * 待推队列：persistence 与 delivery 分离（beatrax C8）。
 * 事件发生时先把「该推什么」写进队列（持久化，成功即算数），
 * 真正送达（Bark / QQ 私聊）由桥的事件循环消费——送达失败不改队列语义，可补推。
 * 去重靠 owner-reminder-lib 的 fingerprint 账本，不靠队列本身。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const QUEUE_FILE = process.env.OWNER_REMIND_QUEUE_DIR
  ? path.join(process.env.OWNER_REMIND_QUEUE_DIR, 'owner-remind-queue.json')
  : path.join(ROOT, 'state', 'owner-remind-queue.json');

function empty() { return { version: 1, items: [] }; }

export function readQueue() {
  try {
    const j = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
    return j && Array.isArray(j.items) ? j : empty();
  } catch { return empty(); }
}

/** 原子追加。上限 200 条防无限增长（满了丢最旧）。 */
export function enqueue(msg) {
  const q = readQueue();
  q.items.push({ ...msg, queuedAt: Date.now(), id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
  if (q.items.length > 200) q.items = q.items.slice(-200);
  fs.mkdirSync(path.dirname(QUEUE_FILE), { recursive: true });
  const tmp = `${QUEUE_FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(q, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, QUEUE_FILE);
  return q.items.length;
}

/** 取出全部待推并清空（消费）；返回取出的数组。空队列返回 []。 */
export function drainQueue() {
  const q = readQueue();
  if (!q.items.length) return [];
  fs.mkdirSync(path.dirname(QUEUE_FILE), { recursive: true });
  const tmp = `${QUEUE_FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(empty(), null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, QUEUE_FILE);
  return q.items;
}

export function queueSize() { return readQueue().items.length; }
