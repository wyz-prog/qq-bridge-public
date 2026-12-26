// 从 src/bridge.js 第 12957-13106 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例 sendJson 从 deps 注入。
//
// 2026-12-13 第二遍：整段搬出来的 handler 是 140 行，撞函数体量棘轮（≥100 行 +1）。
// 按数据来源拆成顶层收集器：describeTone / buildRow / readExternalRows / summarizeRows，
// handler 只剩「读文件 → 逐行建行 → 拼摘要」。口径（五态、补跑策略）一字未改。

import fs from 'node:fs';
import path from 'node:path';

// 「哪来的」：平台 + 账号（2026-12-10 用户要求「标清楚哪个平台哪个账号」）
const PLAT = {
  'trae-cloud': 'TRAE 云端', trae: 'TRAE', doubao: '豆包', workbuddy: 'WorkBuddy',
  dsh: 'DSH', minimax: 'MiniMax', qoder: 'Qoder', local: '本机',
};

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// "2026-12-10 10:00" 手动解析：不依赖 V8 对非 ISO 串的宽松解析，换时区行为也稳。
export function parseAfter(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(s || '').trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0) : null;
}

// 执行记录（runs.jsonl）：让状态从"算出来的"变成"执行留下的"（2026-12-10）。
// 以前只有 .task-state/<id>.last 一个布尔完成戳 —— 跑失败过几次、跑了多久、
// 补跑了几次，全看不见。保留最近 500 条够看板用。
export function loadRuns(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean).slice(-500);
  } catch { return []; }
}

export function readDoneAt(stateDir, id) {
  try { return fs.readFileSync(path.join(stateDir, id + '.last'), 'utf8').trim(); } catch { return ''; }
}

export function describeWhen(trig) {
  const ttype = String(trig.type || '');
  if (ttype === 'date_after') {
    return `${trig.after || '?'} 起一次` + (trig.expires ? `（${trig.expires} 前有效）` : '');
  }
  if (ttype === 'date_gate') return trig.once_per === 'day' ? '每天一次' : `每${trig.once_per || '天'}一次`;
  if (ttype === 'always') return '每次开机';
  return ttype || '未配置';
}

// 五态：ok 绿（做过）/ due 橙（该做没做）/ wait 蓝（没到点）/ expired 暗红（漏了就不补）/
// off 灰（停了）。口径与 task-trigger.py 的 should_run 一致，别另发明一套。
export function describeTone({ enabled, ttype, trig, doneAt, today, now, runs, id }) {
  if (!enabled) return { tone: 'off', status: '已停用，不会跑' };
  if (ttype !== 'date_after') {
    if (ttype === 'date_gate') {
      return doneAt === today
        ? { tone: 'ok', status: '今天已做' }
        : { tone: 'due', status: '今天该做还没做' };
    }
    return doneAt
      ? { tone: 'ok', status: `最近做过 · ${doneAt}` }
      : { tone: 'due', status: '该做还没做' };
  }

  const after = parseAfter(trig.after);
  if (doneAt) return { tone: 'ok', status: `已完成 · ${doneAt}` };
  if (after && now < after) return { tone: 'wait', status: `等 ${trig.after || '?'} 到点` };

  // 过了有效期就别再补跑：社区口径（K8s startingDeadlineSeconds / Quartz）是
  // 补跑必须有上限，否则几个月后开机补跑一条早没意义的任务，只是打扰。
  const exp = trig.expires ? parseAfter(trig.expires) : null;
  const graceMin = Number.isFinite(Number(trig.catch_up_minutes)) ? Number(trig.catch_up_minutes) : 60;
  const isSend = String(trig.side_effect || '').toLowerCase() === 'send';
  if (exp && now > exp) return { tone: 'expired', status: `已过期，不会补跑（原定 ${trig.after || '?'}）` };
  // 发送类永不补跑：漏了 09:00 那条，补发比不发更糟。
  if (isSend && after && (now - after) / 60000 > graceMin) {
    return { tone: 'expired', status: `错过发送窗口，不补发（原定 ${trig.after || '?'}）` };
  }

  // 2026-12-10：错过策略（学 Quartz misfire policy + K8s startingDeadlineSeconds）。
  // 原来这里一律标「已到点，还没跑」= 橙色，于是"该不该补跑"没人拍板，
  // 一条早没意义的任务能橙一整天。现在按台账声明走：
  //   on_miss=skip（默认）→ 暗红"漏了不补"，不再亮橙灯
  //   on_miss=fire_once   → 橙，但受补跑窗口 + 补跑次数两道闸
  const onMiss = String(trig.on_miss || 'skip').toLowerCase();
  const attempts = runs.filter((r) => r && r.id === id && r.event === 'run').length;
  const attemptsMax = Number(trig.attempts_max) > 0 ? Number(trig.attempts_max) : 2;
  const lateMin = after ? Math.round((now - after) / 60000) : 0;
  if (onMiss !== 'fire_once') return { tone: 'expired', status: `按策略跳过：漏了不补（原定 ${trig.after || '?'}）` };
  if (lateMin > graceMin) return { tone: 'expired', status: `超出补跑窗口 ${graceMin} 分，不补（已晚 ${lateMin} 分）` };
  if (attempts >= attemptsMax) return { tone: 'expired', status: `已补跑 ${attempts} 次仍未完成，不再补` };
  return { tone: 'due', status: `已到点，还没跑（晚 ${lateMin} 分，可补一次）` };
}

export function findLastRun(runs, id) {
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i] && runs[i].id === id) return runs[i];
  return null;
}

export function platformOf(t, srcKey) {
  return PLAT[srcKey] || (srcKey ? srcKey : (t.origin?.account ? '未标平台' : '本机'));
}

// 把一行 trae-tasks.jsonl 变成看板一行。纯读：不写文件、不改 enabled、不触发任何任务。
export function buildRow(t, { today, now, runs, stateDir }) {
  const id = String(t.id || '');
  const trig = t.trigger || {};
  const ttype = String(trig.type || '');
  const doneAt = readDoneAt(stateDir, id);
  const enabled = t.enabled !== false;
  const when = describeWhen(trig);
  const { tone, status } = describeTone({ enabled, ttype, trig, doneAt, today, now, runs, id });
  const last = findLastRun(runs, id);
  const srcKey = String(t.origin?.source || '').toLowerCase();
  return {
    id, title: t.title || id, when, status, tone, doneAt, enabled,
    origin: t.origin?.account || '',
    platform: platformOf(t, srcKey),
    account: t.origin?.account || '',
    policy: {
      onMiss: String(trig.on_miss || 'skip'),
      catchUpMinutes: Number(trig.catch_up_minutes) || 60,
      autoRun: trig.auto_run === true,
    },
    lastRun: last ? { at: last.at, event: last.event, state: last.state || '', exit: last.exit ?? null } : null,
  };
}

// 外部平台的定时任务（豆包等）：调度在云端，本地没有库可读。
// 由 agent 在创建/变更时落一份只读镜像，这里只做展示——不触发、不参与 task-trigger.py 判定。
// 起因：控制台自称「唯一总入口」，但只读 trae-tasks.jsonl，豆包侧两条任务根本看不见。
export function readExternalRows(file, now) {
  let ext;
  try { ext = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const staleDays = ext.updatedAt ? (now - new Date(ext.updatedAt)) / 86400000 : 999;
  const out = [];
  for (const it of (ext.items || [])) {
    const at = it.at ? new Date(String(it.at).replace(' ', 'T')) : null;
    let tone = 'wait';
    let status = `等 ${it.at || '?'} 到点`;
    if (it.lastRun) { tone = 'ok'; status = `已跑过 · ${it.lastRun}`; }
    else if (at && now > at) { tone = 'due'; status = `已到点，还没跑（晚了 ${Math.round((now - at) / 60000)} 分钟）`; }
    if (it.status && !/active|运行中|enabled/i.test(String(it.status))) { tone = 'off'; status = `已停用（${it.status}）`; }
    if (staleDays > 7) status += `（镜像是 ${Math.round(staleDays)} 天前的，可能已变）`;
    out.push({
      id: String(it.id), title: it.title || it.id,
      when: String(it.schedule || it.at || ''), status, tone,
      doneAt: it.lastRun || '', enabled: true,
      origin: it.account || '', platform: it.platform || '豆包', account: it.account || '',
      policy: null, lastRun: null, external: true,
    });
  }
  return out;
}

export function summarizeRows(rows) {
  if (!rows.length) return '清单是空的';
  const count = (k) => rows.filter((r) => r.tone === k).length;
  const bits = [];
  if (count('due')) bits.push(`${count('due')} 条现在该做`);
  if (count('wait')) bits.push(`${count('wait')} 条等时间到`);
  if (count('ok')) bits.push(`${count('ok')} 条已完成`);
  if (count('expired')) bits.push(`${count('expired')} 条漏了不补`);
  if (count('off')) bits.push(`${count('off')} 条已停用`);
  return `共 ${rows.length} 条：${bits.join('，') || '都正常'}`;
}

export function createTraeTasksRoute(deps) {
  const { sendJson } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'GET' && url.pathname === '/api/trae-tasks')) return false;
    const TASKS_FILE = process.env.TRAE_TASKS_FILE || 'D:/agent-data/WorkBuddy/2026-12-09-12-35-51/trae-tasks.jsonl';
    const STATE_DIR = process.env.TRAE_STATE_DIR || 'D:/agent-data/WorkBuddy/2026-12-09-12-35-51/.task-state';
    const RUNS_FILE = process.env.TRAE_RUNS_FILE || 'D:/agent-data/WorkBuddy/2026-12-09-12-35-51/.task-state/runs.jsonl';
    const EXT_FILE = process.env.TRAE_EXTERNAL_FILE || 'D:/agent-data/WorkBuddy/2026-12-09-12-35-51/.task-state/external-crons.json';
    const now = new Date();
    const today = ymd(now);
    const runs = loadRuns(RUNS_FILE);

    let raw = '';
    try { raw = fs.readFileSync(TASKS_FILE, 'utf8'); } catch { raw = ''; }
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      let t;
      try { t = JSON.parse(s); } catch { continue; }
      if (!String(t.id || '')) continue;
      rows.push(buildRow(t, { today, now, runs, stateDir: STATE_DIR }));
    }
    rows.push(...readExternalRows(EXT_FILE, now));

    sendJson({
      ok: true,
      total: rows.length,
      dueCount: rows.filter((r) => r.tone === 'due').length,
      summary: summarizeRows(rows),
      rows,
      dataFile: TASKS_FILE,
      readAt: now.toISOString(),
    });
    return true;
  };
}