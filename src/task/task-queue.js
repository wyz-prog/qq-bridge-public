// 定时任务台账：策略判定 + 执行记录（2026-12-10）
//
// 背景：控制台「管理 → 定时任务」原来只有五态（ok/due/wait/expired/off），判据是
// 「完成戳在不在」——一个布尔。于是"错过了"只能变成橙色，谁也说不清该不该补跑，
// 于是那条空壳任务橙了 12 小时，变成无关紧要的警报。
//
// 社区早就给了三样东西，我们只差字段：
//   · Quartz misfire policy：错过是常态，必须每个任务显式声明「补一次 / 跳过」
//     （默认 SmartPolicy：Cron 补跑一次再回正轨）
//   · K8s startingDeadlineSeconds：补跑要有窗口上限，过点就当失败，别硬补
//     （"每天两次备份最多迟 8 小时，再晚就没意义"）
//   · K8s TooManyMissedTimes：漏太多次只补最近一次，不补一串
//
// 本模块只做纯逻辑（零 IO），IO 留给调用方，这样判据能离线跑。

/** 台账里的策略字段，缺省即安全默认 */
export const TASK_DEFAULTS = Object.freeze({
  on_miss: 'skip',          // 'skip' 漏了不补 | 'fire_once' 补跑一次（对应 Quartz FireNow）
  catch_up_minutes: 60,     // 补跑窗口上限（对应 K8s startingDeadlineSeconds）
  attempts_max: 2           // 同一次机会最多补几次（对应 TooManyMissedTimes 只补最近一次）
});

export function normalizeTask(t) {
  const trig = (t && t.trigger) || {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    id: String((t && t.id) || ''),
    title: String((t && t.title) || (t && t.id) || ''),
    enabled: !(t && t.enabled === false),
    type: String(trig.type || ''),
    after: trig.after ? String(trig.after) : '',
    expires: trig.expires ? String(trig.expires) : '',
    sideEffect: String(trig.side_effect || '').toLowerCase() === 'send',
    onMiss: String(trig.on_miss || TASK_DEFAULTS.on_miss).toLowerCase() === 'fire_once' ? 'fire_once' : 'skip',
    catchUpMinutes: num(trig.catch_up_minutes, TASK_DEFAULTS.catch_up_minutes),
    attemptsMax: Math.max(1, num(trig.attempts_max, TASK_DEFAULTS.attempts_max)),
    autoRun: trig.auto_run === true,
    origin: String((t && t.origin && t.origin.account) || '')
  };
}

export const parseLocal = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(s || '').trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0) : null;
};

/**
 * 判一条任务现在的状态。口径与 bridge.js /api/trae-tasks、task-trigger.py 保持一致。
 * @returns {{tone:'ok'|'due'|'wait'|'expired'|'off', status:string, lateMin:number, runnable:boolean}}
 */
export function judgeTask(task, { now = new Date(), today = '', doneAt = '', runs = [] } = {}) {
  const t = normalizeTask(task);
  if (!t.enabled) return { tone: 'off', status: '已停用，不会跑', lateMin: 0, runnable: false };

  const attempts = runs.filter((r) => r && r.id === t.id && r.event === 'run').length;

  if (t.type === 'date_gate') {
    if (doneAt === today) return { tone: 'ok', status: '今天已做', lateMin: 0, runnable: false };
    return { tone: 'due', status: '今天该做还没做', lateMin: 0, runnable: true };
  }

  if (doneAt) return { tone: 'ok', status: `已完成 · ${doneAt}`, lateMin: 0, runnable: false };

  if (t.type === 'date_after') {
    const after = parseLocal(t.after);
    if (after && now < after) return { tone: 'wait', status: `等 ${t.after} 到点`, lateMin: 0, runnable: false };
    const lateMin = after ? Math.round((now - after) / 60000) : 0;
    // ① 过期：过了有效期就不补（K8s：错过 deadline 当失败，等下一次）
    const exp = t.expires ? parseLocal(t.expires) : null;
    if (exp && now > exp) return { tone: 'expired', status: `已过期，不补跑（原定 ${t.after}）`, lateMin, runnable: false };
    // ② 发送类永不补跑：漏了 09:00 那条，补发比不发更糟
    if (t.sideEffect && lateMin > t.catchUpMinutes) {
      return { tone: 'expired', status: `错过发送窗口，不补发（原定 ${t.after}）`, lateMin, runnable: false };
    }
    // ③ 策略：skip = 漏了不补（暗红），fire_once = 橙，可补一次
    if (t.onMiss === 'skip') {
      return { tone: 'expired', status: `按策略跳过：漏了不补（原定 ${t.after}，已晚 ${lateMin} 分）`, lateMin, runnable: false };
    }
    // ④ 补跑窗口上限 + 次数上限（K8s startingDeadlineSeconds / TooManyMissedTimes）
    if (lateMin > t.catchUpMinutes) {
      return { tone: 'expired', status: `超出补跑窗口 ${t.catchUpMinutes} 分，不补（已晚 ${lateMin} 分）`, lateMin, runnable: false };
    }
    if (attempts >= t.attemptsMax) {
      return { tone: 'expired', status: `已补跑 ${attempts} 次仍未完成，不再补`, lateMin, runnable: false };
    }
    return { tone: 'due', status: `已到点，还没跑（晚 ${lateMin} 分，可补一次）`, lateMin, runnable: true };
  }

  return { tone: 'due', status: '该做还没做', lateMin: 0, runnable: true };
}

/** 从 runs.jsonl 里取某任务最近一条执行记录 */
export function lastRunOf(runs, id) {
  let hit = null;
  for (const r of runs) if (r && r.id === id) hit = r;
  return hit;
}

/**
 * tick 时挑出"现在真的该跑、且允许自动跑"的任务。
 * 三重闸：策略 runnable → 台账 auto_run 白名单 → 当日次数上限。
 */
export function pickRunnable(tasks, { runs = [], now = new Date(), today = '', doneMap = {}, dailyMax = 3, allowRun = false } = {}) {
  const out = [];
  for (const raw of tasks) {
    const t = normalizeTask(raw);
    const j = judgeTask(raw, { now, today, doneAt: doneMap[t.id] || '', runs });
    if (!j.runnable) continue;
    if (!allowRun) { out.push({ ...t, decision: j, state: 'queued' }); continue; }
    if (!t.autoRun) continue;                                   // 没声明 auto_run 的一律不自动跑
    const ranToday = runs.filter((r) => r && r.id === t.id && r.event === 'run' && r.day === today).length;
    if (ranToday >= dailyMax) continue;                          // 当日上限，防一夜烧光
    out.push({ ...t, decision: j, state: 'run' });
  }
  return out;
}