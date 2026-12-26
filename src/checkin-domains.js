// 精简批次 A-2b（2026-12-10）：剩余 5 个签到域编排壳外移。
// 绞杀者模式 Asset Capture——实现搬到这里，bridge.js 只留同名薄包装（调用点零改动）。
// 依赖全部显式注入：readJsonSafe / log / logThrottled / execFile + 两个外部 schedule 模块的辅助函数。
// 实现逐字节搬迁，仅把闭包引用改为 deps 注入；状态（timer/running）收进工厂闭包。
import fs from 'node:fs';
import path from 'node:path';
import { execFile as realExecFile } from 'node:child_process';

export function createCheckinDomains(deps) {
  const {
    readJsonSafe, log, logThrottled, execFile = realExecFile,
    decide, stampSaysDone, utc8DayKey, notaskBeforeWindow,
    msUntilNextDailyWindow, BOOT_DELAY_MS, CHECKIN_TICK_MS,
    doubaoDecide, doubaoClassifyFailure, doubaoStampSaysDone, doubaoUtc8DayKey,
    doubaoIsVisitBlocked, doubaoMsUntilNextDailyWindow, DOUBAO_BOOT_DELAY_MS, DOUBAO_PATROL_MS,
    teleagentBanned,
  } = deps;

  // ══ 测试模式闸（2026-12-24）：测试脚手架一律不许拉起真实签到子进程 ══════
  // 背景：scripts/audit-bridge-harness.mjs 会把真实 bridge 起起来，bridge-stage-02b 紧接着
  // 调 scheduleWorkbuddyAutoCheckin() 等 5 个调度，于是**每个 harness 实例**在 boot 延迟后都会
  // 拉起真实签到子进程。实测：跑完一次 scripts/test-tool-surface.mjs，后台留着 7 个
  // workbuddy-checkin（≈48MB/个）+ 2 个 modelscope --warm + 5 个 web_checkin（≈60MB/个）≈ 770MB，
  // 而这些进程的父进程只是一个跑测试的 node，测试退出后它们还继续活着（父 pid 会被复用，没人清）。
  // 判据：环境变量 QQ_BRIDGE_NO_CHECKIN_SPAWN=1 时只读戳、不 spawn。生产不设该变量 → 行为一字不变。
  const spawnDisabled = () => String(process.env.QQ_BRIDGE_NO_CHECKIN_SPAWN || '') === '1';
  let spawnDisabledSaid = false;
  function skipSpawn(tag, prev) {
    if (!spawnDisabledSaid) {
      spawnDisabledSaid = true;
      log(`[checkin] QQ_BRIDGE_NO_CHECKIN_SPAWN=1：${tag} 等真实签到子进程一律不 spawn（测试模式，只读戳）`);
    }
    return prev;
  }

  // ══ 天翼 AI 星辰（TeleAgent）自动签到 · 闸门版（2026-12-02）════════════════
  const TELEAGENT_STAMP_FILE = '/home/user/.workbuddy/kb/.state/teleagent-checkin.json';
  const TELEAGENT_GATE_FILE = 'D:/qq-bridge/state/teleagent-checkin-gate.json';
  let teleagentTimer = null;
  let teleagentDailyTimer = null;
  let teleagentRunning = false;
  async function runTeleagent(why = '定时') {
    if (teleagentRunning) return null;
    if (spawnDisabled()) return skipSpawn('teleagent', readJsonSafe(TELEAGENT_STAMP_FILE, {}) || {});
    // 2026-12-21：账号封禁登记（modelChainPolicy.bannedTiers）期内不打上游——
    // 与已 Disable 的 Windows 签到计划任务对齐；解封后从名单删掉即自动恢复。
    if (typeof teleagentBanned === 'function' ? teleagentBanned() : teleagentBanned) {
      logThrottled('teleagent-banned-skip', 3600_000,
        '[teleagent] 账号在封禁登记中，跳过自动签到，不向上游发请求');
      return readJsonSafe(TELEAGENT_STAMP_FILE, {}) || {};
    }
    teleagentRunning = true;
    try {
      const prev = readJsonSafe(TELEAGENT_STAMP_FILE, {}) || {};
      const gate = readJsonSafe(TELEAGENT_GATE_FILE, {}) || {};
      const d = decide({
        day: gate.day, fails: gate.fails, done: gate.done,
        stamp: prev, now: Date.now(), why,
      });
      const writeGate = (patch) => {
        try {
          fs.mkdirSync(path.dirname(TELEAGENT_GATE_FILE), { recursive: true });
          fs.writeFileSync(TELEAGENT_GATE_FILE, JSON.stringify({
            ...d.gate, ...patch, at: new Date().toISOString(), why,
          }, null, 2), 'utf8');
        } catch (e) { logThrottled('teleagent-gate-write', 3600_000, `[teleagent] 闸门写入失败：${e?.message ?? e}`); }
      };
      if (!d.run) {
        if (d.reason === '当天失败 3 次封顶') logThrottled('teleagent-gate-cap', 3600_000,
          `[teleagent] 今日签到失败已达 3 次，闸门封顶不再重试（${gate.day}）`);
        return prev;
      }
      const r = await new Promise((resolve) => {
        execFile(process.execPath, ['D:/agent-data/.dsh/tools/teleagent-checkin.mjs'], {
          timeout: 180_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
        }, (err, stdout) => resolve({
          err: err ? String(err?.message || err).slice(0, 160) : null,
          out: String(stdout || ''),
        }));
      });
      const st = readJsonSafe(TELEAGENT_STAMP_FILE, {}) || {};
      const accs = Array.isArray(st.accounts) ? st.accounts : [];
      const bad = accs.filter((a) => a.result === 'FAIL' || a.result === 'UNVERIFIED' || a.result === 'NOTASK');
      const okNow = !r.err && stampSaysDone(st, utc8DayKey());
      if (okNow) {
        writeGate({ done: true, fails: 0 });
        log(`[teleagent] 自动签到（${why}）：${accs.map((a) => `${a.name} ${String(a.text || '')}`.trim()).join('；')}`);
      } else {
        const preWindowNoTask = !r.err && notaskBeforeWindow(accs);
        writeGate({ fails: Number(d.gate.fails || 0) + (preWindowNoTask ? 0 : 1) });
        logThrottled('teleagent-auto-fail', 3600_000,
          `[teleagent] 自动签到（${why}）未办完（闸门失败 ${Number(d.gate.fails || 0) + (preWindowNoTask ? 0 : 1)}/3）：${bad.map((a) => `${a.name}：${String(a.text || '')}`).join('；') || r.err || '无结果'}`);
      }
      return st;
    } catch (e) {
      logThrottled('teleagent-auto-err', 3600_000, `[teleagent] 自动签到异常：${e?.message ?? e}`);
      return null;
    } finally {
      teleagentRunning = false;
    }
  }
  function scheduleTeleagent() {
    if (teleagentTimer) { clearInterval(teleagentTimer); teleagentTimer = null; }
    if (teleagentDailyTimer) { clearTimeout(teleagentDailyTimer); teleagentDailyTimer = null; }
    const boot = setTimeout(() => { void runTeleagent('启动'); }, BOOT_DELAY_MS);
    boot.unref?.();
    const armDaily = () => {
      const ms = msUntilNextDailyWindow();
      teleagentDailyTimer = setTimeout(() => {
        void runTeleagent('09:00').finally(armDaily);
      }, ms);
      teleagentDailyTimer.unref?.();
    };
    armDaily();
    teleagentTimer = setInterval(() => { void runTeleagent('巡检'); }, CHECKIN_TICK_MS);
    teleagentTimer.unref?.();
  }

  // ══ WorkBuddy 自动签到（2026-11-29，2026-12-02 多账号）════════════════
  const WORKBUDDY_STAMP_FILE = 'D:/qq-bridge/state/workbuddy-checkin.json';
  let workbuddyTimer = null;
  async function runWorkbuddy(why = '定时') {
    if (spawnDisabled()) return skipSpawn('workbuddy', readJsonSafe(WORKBUDDY_STAMP_FILE, {}) || {});
    try {
      const prev = readJsonSafe(WORKBUDDY_STAMP_FILE, {}) || {};
      const today = new Date().toLocaleDateString('sv-SE');
      const done = prev.date === today && Array.isArray(prev.accounts) && prev.accounts.length >= 2
        && prev.accounts.every((a) => a.ok === true);
      if (done) return prev;
      const need = Array.isArray(prev.accounts) && prev.date === today
        ? prev.accounts.filter((a) => a.ok !== true).map((a) => String(a.key || '').replace(/^workbuddy:/, ''))
        : [];
      const args = ['D:/qq-bridge/scripts/workbuddy-checkin.mjs'];
      if (need.length === 1) args.push('--account', need[0]);
      const r = await new Promise((resolve) => {
        execFile(process.execPath, args, {
          timeout: 600_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, cwd: 'D:/qq-bridge',
        }, (err, stdout) => resolve({
          err: err ? String(err?.message || err).slice(0, 160) : null,
          out: String(stdout || ''),
        }));
      });
      const st = readJsonSafe(WORKBUDDY_STAMP_FILE, {}) || {};
      const accs = Array.isArray(st.accounts) ? st.accounts : [];
      if (!r.err && accs.length && accs.every((a) => a.ok === true)) {
        log(`[workbuddy] 自动签到（${why}）：${accs.map((a) => `${a.label} ${String(a.detail || a.text || '完成')}`).join('；')}`);
      } else {
        logThrottled('workbuddy-auto-fail', 3600_000,
          `[workbuddy] 自动签到（${why}）失败：${accs.map((a) => `${a.label} ${String(a.message || a.text || '无结果')}`).join('；') || r.err || '无结果'}`);
      }
      return st;
    } catch (e) {
      logThrottled('workbuddy-auto-err', 3600_000, `[workbuddy] 自动签到异常：${e?.message ?? e}`);
      return null;
    }
  }
  function scheduleWorkbuddy() {
    if (workbuddyTimer) { clearInterval(workbuddyTimer); workbuddyTimer = null; }
    const boot = setTimeout(() => { void runWorkbuddy('启动'); }, 120_000);
    boot.unref?.();
    workbuddyTimer = setInterval(() => { void runWorkbuddy('定时'); }, 6 * 3600_000);
    workbuddyTimer.unref?.();
  }

  // ══ 魔搭 ModelScope 每日领取（2026-11-24）══════════════════════════════
  let modelscopeTimer = null;
  function runModelscope(trigger) {
    return new Promise((resolve) => {
      if (spawnDisabled()) { skipSpawn('modelscope', null); resolve(); return; }
      execFile(process.execPath, ['D:/qq-bridge/scripts/modelscope-checkin.mjs', '--warm'], {
        timeout: 300_000, windowsHide: true, cwd: 'D:/qq-bridge', maxBuffer: 2 * 1024 * 1024,
      }, (err, stdout, stderr) => {
        const lines = String(stdout || '').trim().split('\n');
        const tail = lines.slice(-1)[0] || '';
        const code = err && typeof err.code === 'number' ? err.code : (err ? -1 : 0);
        if (code === 0) log(`[modelscope] ${trigger}巡检：${tail}`);
        else if (code === 2) log(`[modelscope] ${trigger}巡检：有账号登录态过期，需要重新登录（${tail}）`);
        else log(`[modelscope] ${trigger}巡检失败：${String(err?.message || err).slice(0, 120)} ${String(stderr || '').slice(0, 120)}`);
        resolve();
      });
    });
  }
  function scheduleModelscope() {
    if (modelscopeTimer) { clearInterval(modelscopeTimer); modelscopeTimer = null; }
    const boot = setTimeout(() => { void runModelscope('启动'); }, 120_000);
    boot.unref?.();
    modelscopeTimer = setInterval(() => { void runModelscope('定时'); }, 6 * 3600_000);
    modelscopeTimer.unref?.();
  }

  // ══ 百度搭子 DuMate 自动签到（2026-11-29）══════════════════════════════
  const DUMATE_STAMP_FILE = 'D:/qq-bridge/state/dumate-checkin.json';
  let dumateTimer = null;
  function runDumate(trigger) {
    return new Promise((resolve) => {
      const prev = readJsonSafe(DUMATE_STAMP_FILE, {}) || {};
      if (spawnDisabled()) { skipSpawn('dumate', prev); resolve(prev); return; }
      const today = new Date().toLocaleDateString('sv-SE');
      const done = prev.date === today && Array.isArray(prev.accounts) && prev.accounts.length
        && prev.accounts.every((a) => a.ok === true);
      if (done) { resolve(prev); return; }
      execFile(process.execPath, ['D:/qq-bridge/scripts/dumate-checkin.mjs'], {
        timeout: 300_000, windowsHide: true, cwd: 'D:/qq-bridge', maxBuffer: 2 * 1024 * 1024,
      }, (err) => {
        const st = readJsonSafe(DUMATE_STAMP_FILE, {}) || {};
        const accs = Array.isArray(st.accounts) ? st.accounts : [];
        const bad = accs.filter((a) => !a.ok);
        if (!err && !bad.length) {
          log(`[dumate] ${trigger}签到：${accs.map((a) => `${a.label} ${String(a.text || '')}`.trim()).join('；')}`);
        } else {
          logThrottled('dumate-auto-fail', 3600_000,
            `[dumate] ${trigger}签到失败：${bad.map((a) => `${a.label}：${String(a.message || a.text || '')}`).join('；') || String(err?.message || '无结果').slice(0, 120)}`);
        }
        resolve(st);
      });
    });
  }
  function scheduleDumate() {
    if (dumateTimer) { clearInterval(dumateTimer); dumateTimer = null; }
    const boot = setTimeout(() => { void runDumate('启动'); }, 90_000);
    boot.unref?.();
    dumateTimer = setInterval(() => { void runDumate('定时'); }, 6 * 3600_000);
    dumateTimer.unref?.();
  }

  // ══ 豆包工作自动签到 · 社区防封闸门版（2026-12-05）════════════════════
  const DOUBAO_RESULT_FILE = 'D:/qq-bridge/scripts/state/doubao-checkin.json';
  const DOUBAO_GATE_FILE = 'D:/qq-bridge/state/doubao-checkin-gate.json';
  let doubaoTimer = null;
  let doubaoDailyTimer = null;
  let doubaoRunning = false;
  async function runDoubao(why = '巡检') {
    if (doubaoRunning) return null;
    if (spawnDisabled()) return skipSpawn('doubao', readJsonSafe(DOUBAO_RESULT_FILE, {}) || {});
    doubaoRunning = true;
    try {
      const stamp = readJsonSafe(DOUBAO_RESULT_FILE, {}) || {};
      const gate = readJsonSafe(DOUBAO_GATE_FILE, {}) || {};
      const d = doubaoDecide({
        day: gate.day, fails: gate.fails, done: gate.done,
        cooldownUntil: gate.cooldownUntil, stamp, now: Date.now(), why,
      });
      const writeGate = (patch) => {
        try {
          fs.mkdirSync(path.dirname(DOUBAO_GATE_FILE), { recursive: true });
          fs.writeFileSync(DOUBAO_GATE_FILE, JSON.stringify({
            ...d.gate, ...patch, at: new Date().toISOString(), why,
          }, null, 2), 'utf8');
        } catch (e) { logThrottled('doubao-gate-write', 3600_000, `[doubao] 闸门写入失败：${e?.message ?? e}`); }
      };
      if (!d.run) {
        logThrottled('doubao-gate-skip', 3600_000, `[doubao] 自动签到（${why}）跳过：${d.reason}`);
        if (d.reason.includes('封顶')) logThrottled('doubao-gate-cap', 3600_000,
          `[doubao] 今日签到失败已达 3 次，闸门封顶不再重试（${gate.day}）`);
        return stamp;
      }
      const r = await new Promise((resolve) => {
        execFile(process.execPath, ['D:/qq-bridge/scripts/doubao-web-checkin.mjs', '--json'], {
          timeout: 600_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, cwd: 'D:/qq-bridge',
        }, (err, stdout) => resolve({
          err: err ? String(err?.message || err).slice(0, 160) : null,
          out: String(stdout || ''),
        }));
      });
      let st = null;
      try { st = JSON.parse(r.out.trim().split('\n').at(-1) || 'null'); } catch { /* 无结果 */ }
      if (doubaoIsVisitBlocked(st)) {
        logThrottled('doubao-auto-blocked', 3600_000,
          `[doubao] 自动签到（${why}）被控频/并发闸拦下：${st.result}——${String(st.error || '').slice(0, 80)}，不计入失败`);
        return st;
      }
      const rs = Array.isArray(st?.accounts) ? st.accounts : [];
      const fresh = readJsonSafe(DOUBAO_RESULT_FILE, {}) || {};
      const okNow = doubaoStampSaysDone(fresh, doubaoUtc8DayKey());
      if (okNow) {
        writeGate({ done: true, fails: 0, cooldownUntil: 0 });
        log(`[doubao] 自动签到（${why}）：${rs.map((a) => `${a.label} ${a.status}`).join('；')}`);
      } else {
        const f = doubaoClassifyFailure(rs.length ? rs : [{ status: 'error', reason: r.err || '无结果' }]);
        const nextFails = Number(d.gate.fails || 0) + (f.kind ? 1 : 0);
        writeGate({ fails: nextFails, cooldownUntil: f.cooldownMs ? Date.now() + f.cooldownMs : 0 });
        logThrottled('doubao-auto-fail', 3600_000,
          `[doubao] 自动签到（${why}）未办完（${f.kind || 'unknown'}，失败 ${nextFails}/3，冷却 ${Math.round(f.cooldownMs / 60000)}min）：${rs.map((a) => `${a.label} ${a.status} ${String(a.reason || '')}`).join('；') || r.err || '无结果'}`);
      }
      return st;
    } catch (e) {
      logThrottled('doubao-auto-err', 3600_000, `[doubao] 自动签到异常：${e?.message ?? e}`);
      return null;
    } finally {
      doubaoRunning = false;
    }
  }
  function scheduleDoubao() {
    if (doubaoTimer) { clearInterval(doubaoTimer); doubaoTimer = null; }
    if (doubaoDailyTimer) { clearTimeout(doubaoDailyTimer); doubaoDailyTimer = null; }
    const boot = setTimeout(() => { void runDoubao('启动'); }, DOUBAO_BOOT_DELAY_MS);
    boot.unref?.();
    const armDaily = () => {
      const ms = doubaoMsUntilNextDailyWindow();
      doubaoDailyTimer = setTimeout(() => {
        void runDoubao('09:30').finally(armDaily);
      }, ms);
      doubaoDailyTimer.unref?.();
    };
    armDaily();
    doubaoTimer = setInterval(() => { void runDoubao('巡检'); }, DOUBAO_PATROL_MS);
    doubaoTimer.unref?.();
  }

  return {
    teleagent: { run: runTeleagent, schedule: scheduleTeleagent },
    workbuddy: { run: runWorkbuddy, schedule: scheduleWorkbuddy },
    modelscope: { run: runModelscope, schedule: scheduleModelscope },
    dumate: { run: runDumate, schedule: scheduleDumate },
    doubao: { run: runDoubao, schedule: scheduleDoubao },
  };
}
