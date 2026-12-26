/**
 * 待执行单：QQ 拍板 → 落成一张单 → AI（小码酱）开工时读单执行 → 回执。
 *
 * 为什么要有这层：桥接的 /定 只能记账（markDone），它没有手改代码/重启服务。
 * 真正执行的是住在电脑里的 AI 会话，但它不是常驻进程——靠「开工先读单」这个
 * 事件接住拍板，而不是定时器（老大 PC 不常开，定时器空过）。
 * persistence 与 delivery 分离（beatrax C8）：拍板即写单成功，执行是下一步的事，
 * 没执行不会丢单，执行完显式销账。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXEC_FILE = process.env.OWNER_EXEC_DIR
  ? path.join(process.env.OWNER_EXEC_DIR, 'pending-exec.json')
  : path.join(ROOT, 'state', 'pending-exec.json');

function empty() { return { version: 1, items: [] }; }

export function readPending() {
  try {
    const j = JSON.parse(fs.readFileSync(EXEC_FILE, 'utf8'));
    return j && Array.isArray(j.items) ? j : empty();
  } catch { return empty(); }
}

function writeAll(j) {
  fs.mkdirSync(path.dirname(EXEC_FILE), { recursive: true });
  const tmp = `${EXEC_FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, EXEC_FILE);
}

/**
 * 积分快照：执行前判断「现在有没有得烧」。读已落盘的 loomy-balances.json，
 * 容忍陈旧（探针隔天才更新），任一 key 可用余额 > 0 就算有积分。
 * 判断失败一律当「有」——宁可尝试后失败，也不因误判把老大的单子卡死。
 */
export function creditSnapshot() {
  try {
    const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'loomy-balances.json'), 'utf8'));
    const bal = j.balances || {};
    const vals = Object.values(bal).map((v) => Number(v)).filter((v) => Number.isFinite(v));
    const available = vals.reduce((a, b) => a + b, 0);
    return { ok: true, available, asOf: j.date || j.at || null, hasCredit: available > 0 };
  } catch {
    return { ok: false, available: null, asOf: null, hasCredit: true }; // 读不到=当作有，不卡单
  }
}

/** 拍板即落单。todoId 复用决断 id，避免同一条被重复下单。 */
export function enqueueExec({ todoId, title, decision, source = 'QQ', credit = null }) {
  const j = readPending();
  const exist = j.items.find((x) => x.todoId === todoId && x.status === 'pending');
  if (exist) { exist.decision = decision; exist.decidedAt = Date.now(); writeAll(j); return exist; }
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    todoId: String(todoId || ''),
    title: String(title || '').slice(0, 120),
    decision: String(decision || '').slice(0, 500),
    source: String(source || 'QQ'),
    creditAtDecision: credit && typeof credit === 'object' ? { hasCredit: credit.hasCredit, available: credit.available, asOf: credit.asOf } : null,
    status: 'pending',
    decidedAt: Date.now(),
    executedAt: null,
    note: '',
  };
  j.items.push(item);
  writeAll(j);
  return item;
}

export function pendingList() {
  return readPending().items.filter((x) => x.status === 'pending');
}

/** 执行完销账（软删，留 recent 可查）。 */
export function markExecuted(idOrTodoId, note = '') {
  const j = readPending();
  const it = j.items.find((x) => x.status === 'pending' && (x.id === idOrTodoId || x.todoId === idOrTodoId || x.id.startsWith(String(idOrTodoId)) || x.title.includes(String(idOrTodoId))));
  if (!it) return null;
  it.status = 'done';
  it.executedAt = Date.now();
  it.note = String(note || '').slice(0, 500);
  writeAll(j);
  return it;
}

export function pendingCount() { return pendingList().length; }
