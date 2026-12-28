// 每日摘要落盘（2026-11-17，老大要求「花得少、记得多、记得久」）
//
// 背景：DSH 侧 ~/.dsh/worlds/default/memory-digest.jsonl 在 11-12 之后断更，
// 摘要只剩 10-28 一条；memory-tiers 已改成「按天合并」用归档摘录补缺，但摘录只有
// 首/中/尾三条，事件之间的因果和结论全丢。让 agent 在每天聊完后自己写 4-6 行，
// 复用已有上下文，成本≈0（不额外开模型调用，也不新增 DSH 会话）。
//
// 只做三件事：校验日期与长度、按天追加（同一天多条由读取侧取最新）、写前留一份当天备份。
// 不删任何历史行；不做「猜内容」，text 为空直接拒绝。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_WORLD_ID = 'default';
export const DIGEST_MAX_CHARS = 1200;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 摘要真源路径（与 DSH 共用，不要另起一份）。 */
export function digestFile(worldId = DEFAULT_WORLD_ID) {
  return path.join(os.homedir(), '.dsh', 'worlds', String(worldId || DEFAULT_WORLD_ID), 'memory-digest.jsonl');
}

/** 本地时区的 YYYY-MM-DD（Asia/Shanghai 由宿主时区保证）。 */
export function dayOf(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 合法日期返回规整值，非法返回 ''（含 2026-13-01 这种格式对但日历上不存在的）。 */
export function normalizeDay(input) {
  const s = String(input ?? '').trim();
  if (!DAY_RE.test(s)) return '';
  const ts = Date.parse(`${s}T00:00:00`);
  // 回读校验：2026-02-30 会被 Date 悄悄进位成 3-02，必须以回读结果为准
  return Number.isNaN(ts) || dayOf(ts) !== s ? '' : s;
}

/** 读出现有摘要覆盖的日期集合（脏行跳过）。 */
export function readDigestDays(file = digestFile()) {
  const days = new Set();
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return days; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const id = String(row?.turnId ?? '');
    const day = id.startsWith('day:') ? id.slice(4) : String(row?.day ?? '');
    if (DAY_RE.test(day) && String(row?.text ?? '').trim()) days.add(day);
  }
  return days;
}

/** 读最后一行的 at（没有就返回 0）；只给 appendDigest 保证 at 严格递增用。 */
function lastAtOf(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return 0; }
  const lines = raw.split('\n').filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const at = Number(JSON.parse(lines[i]).at);
      if (Number.isFinite(at)) return at;
    } catch { /* 脏行跳过 */ }
  }
  return 0;
}

/**
 * 追加一条当天摘要。同一天重复写不算错：读取侧按 at 取最新一条。
 * 返回 { ok, day, chars }；参数不合法抛错由调用方转 400。
 */
export function appendDigest({ text, day, file = digestFile(), src = 'agent', now = Date.now() } = {}) {
  const cleanDay = normalizeDay(day);
  const body = String(text ?? '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, DIGEST_MAX_CHARS);
  if (!cleanDay) throw new Error('摘要日期必须是 YYYY-MM-DD');
  if (!body) throw new Error('摘要内容不能为空');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 每天最多留一份备份：只防「写坏」，不做版本堆叠
  const bak = `${file}.bak-${cleanDay}`;
  if (fs.existsSync(file) && !fs.existsSync(bak)) {
    try { fs.copyFileSync(file, bak); } catch {}
  }
  // at 必须严格递增（2026-12-12 由 test-daily-digest 抓出）：同一毫秒内写两条时 at 并列，
  // "按 at 取最新"就退化成看排序是否稳定——实测读到的是**旧**那条。读取侧没有别的次序可依，
  // 所以唯一正确做法是让写入侧保证键唯一：取「当前时间」与「上一行 at + 1」的较大值。
  // 顺带也修了系统时钟回拨（NTP 校准）时"新写的反而更旧"的问题。
  const at = Math.max(Number(now) || 0, lastAtOf(file) + 1);
  const row = { turnId: `day:${cleanDay}`, text: body, src, at };
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
  return { ok: true, day: cleanDay, chars: body.length };
}
