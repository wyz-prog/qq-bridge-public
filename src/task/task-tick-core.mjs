/**
 * 定时任务 tick 内核（2026-12-15 重建）
 *
 * 为什么有这个文件：2026-12-14 把 11 个 Windows 计划任务搬进 unified-watchdog-supervisor 时，
 * scripts/task-tick.mjs 只留了 CLI 入口（`import { runTick } from '../src/task/task-tick-core.mjs'`），
 * 但内核文件从未落盘 —— supervisor 的 task-tick inproc job 每 5 分钟报
 * Cannot find module，等于定时任务这半年一直是哑的。
 *
 * 口径（与 task-trigger.py 的 should_run() 一致，改这里必须同步那份 Python）：
 *   date_gate  今天没跑过 → 到点（一天最多一次）
 *   date_after now >= after 且从没跑过 → 到点（跑过永久不再跑）
 *   always     调试用，永远到点
 *   expires    过了这个点判过期，不补跑
 *   side_effect=send  只给 catch_up_minutes 窗口，过窗判漏
 *
 * 本文件**不执行 AI 任务**，只做三件事：读台账 → 判谁到点 → 记进 .task-state/runs.jsonl。
 * 真跑 agent 回合必须由会花 token 的一方显式接管（--allow-run 也只是「放行」，不写完成戳）。
 *
 * 契约：runTick({ allowRun, log }) => { tasks, picked }
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_ROOT = 'D:/agent-data/WorkBuddy';
// 单任务当日最多放行几次（对齐 TASKS-README：TRAE_DAILY_MAX 默认 3）
const DAILY_MAX = Number(process.env.TRAE_DAILY_MAX) > 0 ? Number(process.env.TRAE_DAILY_MAX) : 3;

/** 找活跃台账目录：env 优先，其次扫 WorkBuddy/*\/trae-tasks.jsonl 取 mtime 最新那个。 */
export function resolveTasksDir(env = process.env) {
  if (env.TRAE_TASKS_DIR && fs.existsSync(path.join(env.TRAE_TASKS_DIR, 'trae-tasks.jsonl'))) {
    return env.TRAE_TASKS_DIR;
  }
  let best = '';
  let bestMtime = -1;
  try {
    for (const name of fs.readdirSync(DEFAULT_ROOT)) {
      const dir = path.join(DEFAULT_ROOT, name);
      const file = path.join(dir, 'trae-tasks.jsonl');
      try {
        const st = fs.statSync(file);
        if (st.isFile() && st.mtimeMs > bestMtime) { best = dir; bestMtime = st.mtimeMs; }
      } catch { /* 没有这份台账就跳过 */ }
    }
  } catch { /* WorkBuddy 根目录不存在 */ }
  return best;
}

/** 读台账：一行一任务；坏行只记日志不抛，别让一行残数据打死整个 tick。 */
export function loadTasks(dir, log = () => {}) {
  const file = path.join(dir, 'trae-tasks.jsonl');
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    log(`台账读不到：${file}（${e.code || e.message}）`);
    return [];
  }
  const out = [];
  raw.split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s) return;
    try {
      const t = JSON.parse(s);
      if (t && typeof t === 'object' && t.id) out.push(t);
      else log(`第 ${i + 1} 行缺 id，跳过`);
    } catch {
      log(`第 ${i + 1} 行不是合法 JSON，跳过`);
    }
  });
  return out;
}

function stateDir(dir) { return path.join(dir, '.task-state'); }

/** 完成戳：.task-state/<id>.last（date_gate 写日期，date_after 写日期时间）。 */
export function readStamp(dir, id) {
  try { return fs.readFileSync(path.join(stateDir(dir), `${id}.last`), 'utf8').trim(); } catch { return ''; }
}

function parseDt(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh = '0', mm = '0', ss = '0'] = m;
  const dt = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 判该不该跑，返回 [bool, reason]——逐条对齐 task-trigger.py 的 should_run()。 */
export function shouldRun(task, dir, now = new Date()) {
  if (!task.enabled && task.enabled !== undefined) return [false, 'disabled'];
  const trig = task.trigger || {};
  const type = String(trig.type || '');
  const stamp = readStamp(dir, String(task.id));

  if (type === 'date_gate') {
    const today = dayKey(now);
    if (stamp === today) return [false, `already_done_today(${stamp})`];
    return [true, 'date_gate_open'];
  }

  if (type === 'date_after') {
    if (stamp) return [false, `already_done(${stamp})`];
    const afterRaw = String(trig.after || '').trim();
    const after = parseDt(afterRaw);
    if (!after) return [false, `bad_after(${afterRaw})`];
    if (now < after) return [false, `not_yet(${afterRaw})`];

    const expRaw = String(trig.expires || '').trim();
    if (expRaw) {
      const exp = parseDt(expRaw);
      if (exp && now > exp) return [false, `expired(${expRaw})`];
    }

    if (String(trig.side_effect || '').toLowerCase() === 'send') {
      const grace = Number(trig.catch_up_minutes) > 0 ? Number(trig.catch_up_minutes) : 60;
      if ((now - after) / 60000 > grace) return [false, `missed_send_window(${afterRaw} +${grace}m)`];
    }
    return [true, `due_since(${afterRaw})`];
  }

  if (type === 'always') return [true, 'always'];
  return [false, `unknown_trigger(${type})`];
}

function readRuns(dir) {
  try {
    return fs.readFileSync(path.join(stateDir(dir), 'runs.jsonl'), 'utf8')
      .split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function appendRuns(dir, rows) {
  if (!rows.length) return;
  fs.mkdirSync(stateDir(dir), { recursive: true });
  fs.appendFileSync(path.join(stateDir(dir), 'runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/**
 * 跑一次 tick。
 * @param {{allowRun?: boolean, log?: (m:string)=>void, now?: Date}} opts
 * @returns {Promise<{tasks:number, picked:number, dir:string, items:Array}>}
 */
export async function runTick(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const allowRun = !!opts.allowRun;
  const now = opts.now instanceof Date ? opts.now : new Date();

  const dir = resolveTasksDir();
  if (!dir) {
    log('找不到台账目录（D:/agent-data/WorkBuddy/*/trae-tasks.jsonl 都不存在）');
    return { tasks: 0, picked: 0, dir: '', items: [] };
  }

  const tasks = loadTasks(dir, log);
  const runs = readRuns(dir);
  const today = dayKey(now);
  const dayCount = new Map();      // id -> 当日已放行次数
  const queuedToday = new Set();   // 当日已排过队的 id（去重，别每 5 分钟刷一条）
  for (const r of runs) {
    if (r.day !== today) continue;
    if (r.event === 'queued' || r.state === 'run') {
      dayCount.set(r.id, (dayCount.get(r.id) || 0) + 1);
    }
    if (r.event === 'queued') queuedToday.add(r.id);
  }

  const rows = [];
  const items = [];
  for (const t of tasks) {
    const [due, reason] = shouldRun(t, dir, now);
    if (!due) continue;

    const trig = t.trigger || {};
    const times = dayCount.get(String(t.id)) || 0;
    let state = 'queued';
    if (!allowRun) state = 'queued';
    else if (!trig.auto_run) state = 'queued';        // 没写 auto_run 只排队
    else if (times >= DAILY_MAX) state = 'skipped';   // 当日超上限
    else state = 'run';

    // 去重：同一任务同一天已经排过队、且这次也没放行成 run，就不重复写。
    if (state === 'queued' && queuedToday.has(String(t.id))) {
      items.push({ id: t.id, state: 'dedup', reason });
      continue;
    }
    if (state === 'skipped') {
      items.push({ id: t.id, state, reason: `daily_max(${DAILY_MAX})` });
      continue;
    }

    rows.push({
      id: t.id,
      at: now.toISOString(),
      day: today,
      event: 'queued',
      state,
      exit: null,
      by: 'task-tick',
      reason,
    });
    items.push({ id: t.id, state, reason });
  }

  appendRuns(dir, rows);
  for (const it of items) {
    if (it.state !== 'dedup') log(`${it.id} → ${it.state}（${it.reason}）`);
  }
  if (!tasks.length) log('台账是空的');
  return { tasks: tasks.length, picked: rows.length, dir, items };
}

export default { runTick, shouldRun, loadTasks, resolveTasksDir, readStamp };
