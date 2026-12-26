#!/usr/bin/env node
// CI 出入口：把「提交 → 推镜像 → 等 CI → 红了弹窗」这一整条串起来，不靠人记。
//
// 为什么要有：远端 CI 存在了很久，但触发它只有一条路——有人手动跑
// `node scripts/mirror-push.mjs`。当时既没有 pre-push 钩子、也没有定时推送、AGENTS.md 里也没有
// 「提交后要推镜像」的规矩，结果就是 CI 大部分时间在睡觉：本地 verify 全绿，镜像停在几天前，
// 真正跑在干净检出上的判据（跨平台、运行态缺失）一条都没被验证过。2026-12-19 修 CI 那 12 轮红，
// 本质上都是「本地绿、干净检出红」这一类。
// （2026-12-26 补：`.githooks/pre-push` 现在有了，只拦**手动** git push；本脚本和 mirror-push
//   内部推送时带 SKIP_PREPUSH=1 跳过它，因为这里的 verify-head 比它更严，不必跑两遍。）
//
// 三种模式：
//   node scripts/ci-sync.mjs              手动同步（推镜像 + 后台开监视）
//   node scripts/ci-sync.mjs --auto       post-commit 调：带去重与 debounce，失败只出声不阻断提交
//   node scripts/ci-sync.mjs --watch <sha> 内部用：轮询 gh，结局落 state/ci-last.json，红了弹窗
//
// 去重与 debounce 的理由：每笔提交都推会把 Actions 分钟烧光，且 CI 会排队。
// 同一个 sha 推过就不再推；--auto 模式下距上次推送不到 DEBOUNCE_MS 就跳过（等攒几笔一起推）。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
import { judgeNoRunner, parseRunLine, runIsNoRunnerCandidate, workflowHasPushTrigger } from './lib/ci-run-judge.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXE } from '../src/lib-exe.mjs';
import * as queueLib from './lib/ci-watch-queue.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const SYNC_FILE = path.join(STATE_DIR, 'ci-sync.json');
// 闹钟标记单独存一个文件：它和 at/sha 写在同一个 json 里时，两次 --auto 交叠会互相覆盖
// （2026-12-19 实测：061f266 明明推上去了，state 里却被后一次 debounce 写回上一个 sha）。
const ALARM_FILE = path.join(STATE_DIR, 'ci-sync-alarm.json');
const FAILED_FILE = path.join(STATE_DIR, 'ci-sync-fail.json');
const LAST_FILE = path.join(STATE_DIR, 'ci-last.json');
const FAIL_FILE = path.join(STATE_DIR, 'ci-fail.md');
const REPO = '<owner>/private-mirror';
const DEBOUNCE_MS = 120_000;
// 每条监视的截止时间 25 分钟：Actions 排队时一次运行可能超过 10 分钟，压短等于让守卫提前放弃、
// CI 红了没人知道。队列里每一条都带自己的 deadline，到点落 timeout（不会静默丢）。
const WATCH_TIMEOUT_MS = 25 * 60_000;
const POLL_MS = 20_000;

const argv = process.argv.slice(2);
const AUTO = argv.includes('--auto');
const DRY = argv.includes('--dry-run');
const watchIdx = argv.indexOf('--watch');
const WATCH_SHA = watchIdx >= 0 ? (argv[watchIdx + 1] || '') : '';

const readJson = (p) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
};
const writeJson = (p, obj) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
};
const say = (m) => console.log(`[ci-sync] ${m}`);

// gh 的路径：本机装在 ~/.workbuddy/binaries/gh/bin，不在 PATH 里。
const GH = (() => {
  const local = path.join(process.env.USERPROFILE || '', '.workbuddy', 'binaries', 'gh', 'bin',
    process.platform === 'win32' ? 'gh.exe' : 'gh');
  return fs.existsSync(local) ? local : 'gh';
})();

// git 同理：不在默认 PATH，靠常见安装位置兜底。
const GIT_ENV = (() => {
  const env = { ...process.env };
  const candidates = ['D:/Tools/Git2/cmd', 'C:/Program Files/Git/cmd'];
  for (const c of candidates) {
    if (fs.existsSync(c) && !String(env.PATH || '').includes(c)) env.PATH = `${env.PATH};${c}`;
  }
  // gh 必须直连：本机 https_proxy 指向 FastSurf，gh 走它反而 reset（2026-12-19 实测）
  delete env.https_proxy;
  delete env.HTTPS_PROXY;
  return env;
})();

function headSha() {
  const r = spawnSync(GIT_BIN, ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
  return (r.stdout || '').trim();
}

function notify(title, body) {
  // 用户明确要求：P0 级别的提醒走电脑弹窗，不要发 QQ。
  // 弹窗失败不算错——已经有 state/ci-last.json 与 state/ci-fail.md 兜底。
  if (process.platform !== 'win32') return;
  const ps = [
    'Add-Type -AssemblyName PresentationFramework;',
    `[System.Windows.MessageBox]::Show(${JSON.stringify(body)}, ${JSON.stringify(title)}, 'OK', 'Warning') | Out-Null`,
  ].join(' ');
  try {
    spawn(EXE('powershell'), ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* 弹不出来就只留文件 */ }
}

// 2026-12-24：不再「每笔提交起一个 --watch 子进程」。提交只往队列塞一条（scripts/lib/ci-watch-queue.mjs），
// 由单个守卫进程（--watch-queue）统一轮询——一次 `gh run list` 同时匹配所有在等的 sha。
// 进程数从 N（实测峰值 9 个 / 435MB）降到 1；每个条目仍保留自己的 25 分钟截止，照样会落 timeout。
function ensureWatchDaemon() {
  const { daemonLockPath } = queueLib;
  const lock = daemonLockPath(WATCH_DIR);
  let stale = false;
  try {
    if (fs.existsSync(lock)) {
      const pid = Number(String(fs.readFileSync(lock, 'utf8')).trim());
      if (Number.isFinite(pid) && pid > 0) {
        try { process.kill(pid, 0); return true; } catch { stale = true; /* 守卫已退出，锁是残留 */ }
      } else { stale = true; }
    }
  } catch { stale = true; /* 读不到锁内容也当残留 */ }
  // 2026-12-24 审查 3f44ca62 挑出的真缺陷：判死之后没删残留锁，新拉起的守卫在 wx 占位处 EEXIST 立刻退出，
  // 于是每笔提交都「入队成功但没人管」。这里必须先把死了的锁清掉再拉起。
  if (stale) { try { fs.rmSync(lock, { force: true }); } catch { /* 删不掉就让守卫自己自愈 */ } }
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'ci-sync.mjs'), '--watch-queue'], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    env: GIT_ENV,
    windowsHide: true,
  });
  child.unref();
  return false;
}

function startWatch(sha) {
  try {
    // 2026-12-25：verify.yml 已去掉 push 触发（只留 pull_request / workflow_dispatch，省私有仓
    // Actions 额度）。推上去根本不会有 run，再入队就是白等 25 分钟。判据读本地 yml（镜像仓内容
    // 就是本仓同步过去的），纯函数见 lib/ci-run-judge.mjs 的 workflowHasPushTrigger。
    const wfPath = path.join(ROOT, '.github', 'workflows', 'verify.yml');
    let wfYaml = '';
    try { wfYaml = fs.readFileSync(wfPath, 'utf8'); } catch { /* 读不到就按老逻辑走 */ }
    if (wfYaml && workflowHasPushTrigger(wfYaml) === false) {
      recordResult(sha, 'no-push-trigger', '');
      say(`verify.yml 不监听 push，${String(sha).slice(0, 7)} 不会产生 run，不入队（镜像已推，CI 只在 PR/dispatch 跑）`);
      return;
    }
    // 已知远端 workflow 被禁用时直接结账，不再入队、也不拉守卫（否则每笔提交白起一个进程等 25 分钟）。
    const known = cachedWorkflowState();
    if (known && known !== 'active') {
      recordResult(sha, 'timeout', '');
      say(`远端 verify=${known}，${String(sha).slice(0, 7)} 不入队（按 timeout 记账，恢复后自动照常排队）`);
      return;
    }
    const r = queueLib.enqueue(WATCH_DIR, sha);
    const started = ensureWatchDaemon();
    say(r.added
      ? `已排入 CI 监视队列（${String(sha).slice(0, 7)}），守卫进程${started ? '已在跑' : '已拉起'}`
      : `CI 监视队列里已有 ${String(sha).slice(0, 7)}，不重复排队`);
  } catch (e) {
    say(`排监视队列失败：${e?.message ?? e}`);
  }
}

// 2026-12-24：远端 verify 若被人为禁用（state≠active），队列里每条都会空等 25 分钟才落 timeout，
// 白烧一整轮守卫进程，还把「CI 根本没跑」伪装成「CI 很慢」。开跑先探一次 workflow 状态并缓存 30 分钟。
const WF_STATE_FILE = path.join(STATE_DIR, 'ci-workflow-state.json');
const WF_STATE_TTL_MS = 30 * 60_000;

// 2026-12-25：workflow 是 active 也可能「根本跑不起来」。gh 实查 run 51636345010（workflow_dispatch）
// 与 51614908499（push）：job verify 的 steps=0、runner_name 空、7~9 秒就 failure —— 是 GitHub 侧没分到
// 托管机器（私有仓额度/账单受限的典型形态），而仓级 actions/permissions 仍是 enabled=true/all。
// 这种失败**不改变 workflow 的 state**，所以只看 state 会漏：照常入队，然后每笔白等 25 分钟落 timeout。
// 判据：最近一次 run 是 failure，且它的 job 全是 steps=0 且没有 runner 绑定、整轮 <60 秒 → 记为 no-runner。
function lastRunGotNoRunner() {
  // 必须查 verify.yml 自己的 runs（`workflows/verify.yml/runs`），不能用仓库级 `runs?per_page=1`：
  // 后者返回的是**全仓**最新一次 run，仓里只要还有别的 workflow（或哪天新加一个），就会拿别人的
  // 成功/失败来判 verify 的死活——2026-12-25 审查 7b2626a 指出的正是这一处语义错位。
  const r = spawnSync(GH, ['api', `repos/${REPO}/actions/workflows/verify.yml/runs?per_page=1`, '--jq',
    '.workflow_runs[0] | "\(.id)\t\(.conclusion)\t\(.run_started_at)\t\(.updated_at)"'],
    { encoding: 'utf8', env: GIT_ENV, windowsHide: true, timeout: 30_000 });
  if (r.status !== 0 || r.error) return false;
  const run = parseRunLine(r.stdout);
  if (!run) return false;
  // 先过 run 侧判据（不需要 jobs）：不是 failure、或不是 <60 秒的秒失败，直接返回，
  // 省掉下面那次 `/jobs` 请求（审查 c5c8b40 指出的顺序问题）。
  if (!runIsNoRunnerCandidate(run)) return false;
  const j = spawnSync(GH, ['api', `repos/${REPO}/actions/runs/${run.id}/jobs`, '--jq',
    '[.jobs[] | {s:(.steps|length), r:(.runner_name // "")}] | @json'],
    { encoding: 'utf8', env: GIT_ENV, windowsHide: true, timeout: 30_000 });
  if (j.status !== 0 || j.error) return false;
  let jobs = null;
  try { jobs = JSON.parse(j.stdout || '[]'); } catch { return false; }
  // 判据本体在 lib/ci-run-judge.mjs（纯函数，单测直接覆盖；这里只负责取数据）。
  return judgeNoRunner(run, jobs);
}

function workflowState() {
  // 路径必须带 .yml：`.../workflows/verify` 会 404（GitHub 只接受数字 id 或「文件名」）。
  const r = spawnSync(GH, ['api', `repos/${REPO}/actions/workflows/verify.yml`, '--jq', '.state'],
    { encoding: 'utf8', env: GIT_ENV, windowsHide: true, timeout: 30_000 });
  if (r.status !== 0 || r.error) return '';
  const st = String(r.stdout || '').trim();
  // active 不等于「跑得起来」：再确认一下最近一次 run 有没有拿到机器（见上函数注释）。
  if (st === 'active' && lastRunGotNoRunner()) return 'no-runner';
  return st;
}

function cachedWorkflowState() {
  try {
    const c = readJson(WF_STATE_FILE);
    if (!c || !c.state || !c.at) return '';
    if (Date.now() - Date.parse(c.at) > WF_STATE_TTL_MS) return '';
    return String(c.state);
  } catch { return ''; }
}

function rememberWorkflowState(state) {
  if (!state) return null;
  let old = {};
  try { old = readJson(WF_STATE_FILE) || {}; } catch { old = {}; }
  const now = new Date();
  // 连续禁用要能自己数天数：起点优先沿用上次记的 disabledSince；老缓存没有这个字段时，
  // 退一步用它的探测时间 at（至少不是「从今天重新数」），都没有就取现在。
  let disabledSince = null;
  if (state !== 'active') {
    disabledSince = [old.disabledSince, old.at]
      .find((v) => typeof v === 'string' && Number.isFinite(Date.parse(v))) || now.toISOString();
  }
  const disabledDays = disabledSince ? Math.floor((now.getTime() - Date.parse(disabledSince)) / 86_400_000) : 0;
  const rec = {
    at: now.toISOString(),
    state,
    disabledSince,
    disabledDays,
    hintedOn: state === 'active' ? null : (old.hintedOn || null),
  };
  try { writeJson(WF_STATE_FILE, rec); } catch { /* 缓存写不了只影响省一次探测 */ }
  return rec;
}

// 连续禁用够久就替用户喊一句（同一自然日只喊一次，免得每笔提交都刷屏）。
// 为什么要有：verify.yml 被手动 disable 之后，队列只是安静地全落 timeout，看上去像「CI 有点慢」，
// 实际是云端根本没跑——这种「名存实亡」得有人明确说出来，否则永远没人去修。
const WF_DISABLED_HINT_DAYS = 3;
// 提示同时落一行日志：守卫进程是 detached 起的，屏幕上那句看不到也留不下证据，留档才能事后核对。
const WF_HINT_LOG = path.join(STATE_DIR, 'ci-workflow-hint.log');

function hintIfLongDisabled(rec) {
  if (!rec || !rec.disabledSince || rec.disabledDays < WF_DISABLED_HINT_DAYS) return;
  const today = new Date().toISOString().slice(0, 10);
  if (rec.hintedOn === today) return;
  const line = `⚠ 远端 verify 已连续 ${rec.disabledDays} 天是 ${rec.state}（${REPO}），云端 CI 实际没在跑，` +
    '本地 verify-head 预检是唯一关口。要么修好它，要么明确弃用并把这条监视队列停掉。' +
    (rec.state === 'no-runner' ? '（no-runner = workflow 是 active，但每次 run 都拿不到托管机器：steps=0、7~9 秒就 failure，多半是私有仓 Actions 额度/账单受限）' : '');
  say(line);
  try { fs.appendFileSync(WF_HINT_LOG, `${new Date().toISOString()} ${line}\n`); } catch { /* 留档写不了不影响提示 */ }
  try { writeJson(WF_STATE_FILE, { ...rec, hintedOn: today }); } catch { /* 提示重复一次不算错 */ }
}

// 把一条监视结果落账：per-sha 结果文件（多笔并行也不互相覆盖）+ ci-last.json（面板/钩子读它）
function recordResult(sha, conclusion, runId) {
  const short = String(sha).slice(0, 7);
  const rec = {
    at: new Date().toISOString(),
    sha,
    runId,
    conclusion,
    ...(conclusion === 'timeout' || !runId ? {} : { url: `https://github.com/${REPO}/actions/runs/${runId}` }),
  };
  try { writeJson(queueLib.resultPath(WATCH_DIR, sha), rec); } catch { /* 结果文件写不了不影响主账 */ }
  writeJson(LAST_FILE, rec);
  if (conclusion === 'success') {
    say(`✓ CI 绿：${short}（run ${runId}）`);
    try { fs.rmSync(FAIL_FILE, { force: true }); } catch {}
    return;
  }
  if (conclusion === 'timeout') {
    say(`CI 监视超时（${Math.round(WATCH_TIMEOUT_MS / 60000)} 分钟）：${short}`);
    return;
  }
  if (conclusion === 'no-push-trigger') {
    // 没有 run 可查，别往下走 `gh run view ''` 那套失败日志抓取
    return;
  }
  // 失败细节：只取失败的步骤名与 FAIL 行，整份日志太大也不该进仓库
  const log = spawnSync(GH, ['run', 'view', runId, '-R', REPO, '--log-failed'], { encoding: 'utf8', env: GIT_ENV, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const lines = String(log.stdout || '').split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''))
    .filter((l) => /FAIL|✗|##\[error\]/.test(l))
    .slice(0, 40);
  fs.writeFileSync(FAIL_FILE, `# CI 红：${short}（run ${runId}）\n\n${lines.join('\n')}\n`, 'utf8');
  say(`✗ CI 红：${short}（run ${runId}），明细见 state/ci-fail.md`);
  notify('qq-bridge CI 红了', `${short} / run ${runId}\n${lines[0] || '（没有 FAIL 行，见 state/ci-fail.md）'}`);
}

// 守卫进程：一个进程盯队列里的所有 sha，每轮只发一次 gh。
async function watchQueue() {
  fs.mkdirSync(WATCH_DIR, { recursive: true });
  const lock = queueLib.daemonLockPath(WATCH_DIR);
  if (!takeDaemonLock(lock)) {
    say('已有 CI 守卫进程在跑，本次退出');
    return;
  }
  let idle = 0;
  let ghFailSaid = false;
  // 一次性探测（不放进循环，免得每 20 秒多打一次 API）：workflow 被禁用就别让队列白等。
  // 只有实时探测成功才刷新缓存；回退到缓存时不回写，否则 API 一直失败会把旧结论的「到期时间」无限续命，
  // workflow 恢复 active 后也永远重探不到。
  const liveState = workflowState();
  if (liveState) hintIfLongDisabled(rememberWorkflowState(liveState));
  const wfState = liveState || cachedWorkflowState();
  const wfOff = wfState && wfState !== 'active';
  try {
    for (;;) {
      // 每轮确认锁还是自己的：锁被外部删掉/覆盖时（人为清理、别的会话误清），
      // 另一个守卫可能已经起来，这里主动让位，避免两个守卫同时轮询同一份队列。
      let owner = '';
      try { owner = String(fs.readFileSync(lock, 'utf8')).trim(); } catch { owner = ''; }
      if (owner !== String(process.pid)) { say('CI 守卫锁已易主，本进程退出'); return; }
      const queue = queueLib.readQueue(WATCH_DIR);
      if (!queue.length) {
        idle += 1;
        if (queueLib.shouldExit(queue, idle)) { say('队列空，CI 守卫退出（下次提交按需拉起）'); return; }
        await new Promise((res) => setTimeout(res, POLL_MS));
        continue;
      }
      idle = 0;
      if (wfOff) {
        for (const entry of queue) recordResult(entry.sha, 'timeout', '');
        queueLib.writeQueue(WATCH_DIR, queueLib.dropEntries(queue, queue.map((e) => e.sha)));
        say(`远端 verify=${wfState}（workflow 没在跑），队列 ${queue.length} 条已直接按 timeout 落账，不再空等；下次提交仍会重新探测`);
        return;
      }
      const r = spawnSync(GH, ['run', 'list', '-R', REPO, '-L', '30', '--json', 'databaseId,headSha,status,conclusion,createdAt,displayTitle'],
        { encoding: 'utf8', env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      let list = [];
      try { list = JSON.parse(r.stdout || '[]'); } catch { list = []; }
      if (!Array.isArray(list)) list = [];
      // gh 失败（断网/限流/未登录）不该让守卫空转到地老天荒：这里只喊一次，然后照常走分类，
      // 让到点的条目依然能落 timeout —— 否则「gh 一直失败」会把队列冻住、永远不摘除。
      // 2026-12-24 审查 3120581 指出 idle 被兼用作「已喊过」哨兵：那样一旦 gh 失败过，
      // 空闲轮数就从 -1 起算，退出判据要晚一轮才成立。两个含义拆成两个变量，idle 只数空闲轮数。
      if (r.status !== 0 || r.error) {
        if (!ghFailSaid) { say(`gh run list 失败（status=${r.status ?? 'n/a'}），继续按截止时间兜底`); ghFailSaid = true; }
      } else { ghFailSaid = false; }
      const { done, expired } = queueLib.classify(queue, list);
      for (const { entry, run } of done) recordResult(entry.sha, run.conclusion, String(run.databaseId));
      for (const { entry, run } of expired) recordResult(entry.sha, 'timeout', run ? String(run.databaseId) : '');
      if (done.length || expired.length) {
        // 摘掉做完的（按 sha 过滤当前队列：这 20 秒里新入队的条目不会被顺手抹掉）
        const gone = [...done.map((d) => d.entry.sha), ...expired.map((x) => x.entry.sha)];
        queueLib.writeQueue(WATCH_DIR, queueLib.dropEntries(queueLib.readQueue(WATCH_DIR), gone));
      }
      await new Promise((res) => setTimeout(res, POLL_MS));
    }
  } finally {
    // 2026-12-24 审查 3f44ca6 的建议：删锁前先确认锁里还是自己。
    // 锁已易主（人为清理后另一个守卫起来了）时无条件删，会把活着的守卫的锁删掉，
    // 于是两个守卫同时轮询同一份队列、同一笔 CI 被记两次。这里只在锁内 pid 是自己时才删。
    // 2026-12-25 建议 dbb2395：读锁与删锁合成一个 try——「读不到」和「删不掉」都等价于
    // 「不是我的 / 删了也没用」，分两段写只是多一层嵌套。
    try {
      if (String(fs.readFileSync(lock, 'utf8')).trim() === String(process.pid)) fs.rmSync(lock, { force: true });
    } catch { /* 残留锁下次会被 ensureWatchDaemon 判死，这里不报 */ }
  }
}

// 守卫自愈：占位撞 EEXIST 但锁里那个 pid 已经不在（上次异常退出留下的），清掉重试一次。
// 父进程 ensureWatchDaemon 也会清残留锁；这里是「不靠父进程也能活」的第二道。
function takeDaemonLock(lock) {
  try {
    fs.writeFileSync(lock, String(process.pid), { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (e) {
    if (!e || e.code !== 'EEXIST') return false;
    let pid = 0;
    try { pid = Number(String(fs.readFileSync(lock, 'utf8')).trim()); } catch { pid = 0; }
    let alive = false;
    if (Number.isFinite(pid) && pid > 0) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
    if (alive) return false;
    try { fs.rmSync(lock, { force: true }); } catch { return false; }
    try { fs.writeFileSync(lock, String(process.pid), { encoding: 'utf8', flag: 'wx' }); return true; } catch { return false; }
  }
}

async function sync() {
  const sha = headSha();
  if (!sha) { say('拿不到 HEAD sha，跳过'); return 1; }
  const prev = readJson(SYNC_FILE) || {};
  if (prev.sha === sha) { say(`HEAD ${sha.slice(0, 7)} 已推过，跳过`); return 0; }
  if (AUTO && prev.at && Date.now() - Date.parse(prev.at) < DEBOUNCE_MS) {
    say(`距上次推送不到 ${DEBOUNCE_MS / 1000}s，这笔记在账上，${Math.round(DEBOUNCE_MS / 1000) + 15}s 后补推`);
    // 补推闹钟：debounce 跳过之后如果没人再提交，这一笔就永远躺在本地。
    // 起一个 detached 进程睡到 debounce 过再回来自动跑一次（--delayed 里会清标记，不会循环）。
    const alarm = readJson(ALARM_FILE) || {};
    if (!DRY && (!alarm.at || Date.now() - Date.parse(alarm.at) > DEBOUNCE_MS)) {
      writeJson(ALARM_FILE, { at: new Date().toISOString() });
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'ci-sync.mjs'), '--delayed', String(Math.round(DEBOUNCE_MS / 1000) + 15)], {
        cwd: ROOT, detached: true, stdio: 'ignore', env: GIT_ENV, windowsHide: true,
      });
      child.unref();
    }
    return 0;
  }
  if (DRY) { say(`[dry-run] 会推 ${sha.slice(0, 7)}`); return 0; }
  // mirror-push 有一把仓库级锁，两个提交挨着来时会撞上（2026-12-19 实测一撞就静默失败，
  // post-commit 里又挂着 || true，等于「提交了但没推」）。撞锁是瞬时的，等一等再试。
  // 注意持锁时间可能很长：网络走代理时一次推送 100s+，所以重试窗口要够（6 轮 × 30s）。
  let r = null;
  let out = '';
  for (let attempt = 0; attempt < 7; attempt += 1) {
    r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mirror-push.mjs')], {
      cwd: ROOT, encoding: 'utf8', env: GIT_ENV, maxBuffer: 16 * 1024 * 1024,
      // 2026-12-21：漏了这个标志，ci-sync（本身无 console）起 mirror-push 时会新建一个
      // 黑窗口抢到前台 —— 现场抓到 PID 32880（node mirror-push.mjs）MainWindowHandle 非 0。
      windowsHide: true,
    });
    out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (r.status === 0) break;
    if (!/push\.lock/.test(out)) break;
    say(`镜像推锁被占用（第 ${attempt + 1} 次），30s 后重试`);
    await new Promise((res) => setTimeout(res, 30_000));
  }
  if (r.status !== 0) {
    const reason = out.split(/\r?\n/).slice(-2).join(' / ').slice(0, 400);
    say(`推镜像失败：${reason}`);
    // 失败必须留痕：post-commit 里带 || true，输出一闪就没了；下一个人（或下一个会话）
    // 只有看到「上一笔没推上去」才会去管。成功时清掉。
    writeJson(FAILED_FILE, { at: new Date().toISOString(), sha, reason });
    return r.status || 1;
  }
  try { fs.rmSync(FAILED_FILE, { force: true }); } catch { /* 清不掉不影响结论 */ }
  const pushedSha = sha;
  writeJson(SYNC_FILE, { at: new Date().toISOString(), sha: pushedSha });
  say(`已推 ${pushedSha.slice(0, 7)}，后台开始监视 CI（约 4~7 分钟）`);
  startWatch(pushedSha);
  return 0;
}

// CI 监视线程的状态目录（队列、守卫锁、每条结果都放这里）
const WATCH_DIR = path.join(STATE_DIR, 'ci-watch');

// 旧的「每笔提交一个 --watch 子进程 + 每 sha 一把锁 + 并发上限」整套已删除（2026-12-24）：
// 队列 + 单守卫（queue.json / daemon.lock）接管了这两件事，且不再有「超过上限就不监视」的漏口。
// --watch <sha> 保留为兼容入口：它现在只负责入队并保证守卫活着，自己不再轮询。
if (argv.includes('--watch-queue')) {
  await watchQueue();
  process.exit(0);
}

if (WATCH_SHA) {
  startWatch(WATCH_SHA);
  process.exit(0);
}

const delayedIdx = argv.indexOf('--delayed');
if (delayedIdx >= 0) {
  const waitSec = Number(argv[delayedIdx + 1] || 0) || 135;
  await new Promise((res) => setTimeout(res, waitSec * 1000));
  // 清掉闹钟标记：下一次 --auto 若还要 debounce，可以再起一个新闹钟
  writeJson(ALARM_FILE, { at: null });
  const code = await sync();
  process.exit(code);
}

const code = await sync();
// --auto 挂在 post-commit 上：失败只出声，绝不阻断已完成的提交
process.exit(AUTO ? 0 : code);