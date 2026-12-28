#!/usr/bin/env node
/**
 * 日志污染巡检（2026-12-17）
 *
 * 现场：一个没退出的测试 harness（`scripts/test-v2-initial-prompt.mjs`，pid 17216）跑了 8 分钟，
 * 每 20 秒把整段「已挂载/已启动」写进**正式** `state/bridge.log`，还夹着沙箱 node v22.23.2 的
 * `Cannot find module`，把真日志挤掉、把「备份 full 失败」刷成常驻噪音。
 * 根因是日志落点从模块目录推（已改成按入口分流，见 src/bridge-log.js），
 * 这个脚本负责**事后发现** —— 分流漏了哪条缝，这里要喊出来。
 *
 * 判据（命中任意一条即污染）：
 *   1. 出现 `Node.js v22.23.2` / `requireStack: []`：沙箱 runtime 的报错，生产是 v22.23.5
 *   2. 出现 `fixture-` / `private:123`：测试夹具的会话 id
 *   3. 同一模板（数字归一后）在同一分钟内重复 ≥5 次：挂载阶段被反复重跑
 *   4. 存在跑超过 15 分钟的 `scripts/test-*.mjs` 进程：孤儿 harness，直接点名
 *   5. 动作账（state/runtime-events.jsonl）里**最近 WINDOW 分钟内**还有测试夹具场所
 *      （group:1 / group:456 / private:2）：测试正在往生产账本里写
 *      —— 2026-12-24 改：原来按「末尾 2000 行」判，事件量大时 2000 行能盖住两天，
 *      于是 12-21、12-23 早已停止的历史残留天天报红，真信号被淹没（狼来了）。
 *      改成时间窗（默认 90 分钟，`--window=<分钟>` 可调）；
 *   6. 进程树上挂着测试进程当祖先的子进程：`scripts/test-*.mjs` 退出后遗留的
 *      workbuddy-checkin / modelscope --warm / web_checkin / msedge 之类
 *      —— 2026-12-24 现场：一次 harness 测试在台上留了 ≈770MB 子进程，
 *      测试进程自己退了，子进程继续跑（本项就是那 770MB 的常驻发现器）。
 *
 * 用法：node scripts/check-bridge-log-pollution.mjs [--lines=400] [--window=90] [--json]
 * 退出码：0 = 干净；1 = 命中（supervisor 的 lastStatus 会显示 ok/失败）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXE } from '../src/lib-exe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = process.env.BRIDGE_LOG_FILE || path.join(ROOT, 'state', 'bridge.log');
const REPORT = process.env.POLLUTION_REPORT || 'D:/agent-data/.dsh/logs/bridge-log-pollution.log';
const argv = process.argv.slice(2);
const LINES = Number((argv.find((a) => a.startsWith('--lines=')) || '').split('=')[1] || 400);
const WINDOW_MIN = Number((argv.find((a) => a.startsWith('--window=')) || '').split('=')[1] || 90);
const JSON_ONLY = argv.includes('--json');

const exists = fs.existsSync(LOG_FILE);
const findings = [];

if (exists) {
  const raw = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
  const tail = raw.slice(-LINES);
  for (const line of tail) {
    if (line.includes('Node.js v22.23.2') || line.includes('requireStack: []')) {
      findings.push({ kind: 'sandbox-node', sample: line.slice(0, 160) });
      break;
    }
  }
  for (const line of tail) {
    if (/fixture-|private:123\b/.test(line)) {
      findings.push({ kind: 'test-fixture', sample: line.slice(0, 160) });
      break;
    }
  }
  // 启动/挂载类模板在窗口里重复 ≥5 次：挂载阶段被反复重跑（真日志按分钟算不算问题，
  // 「[性情] 沉淀 N 处」这类同轮批量行是正常的，只盯启动期白名单）。
  const BOOT_SIGNS = /已挂载|已启用|接线就绪|索引就绪|兜底已挂载|看门狗|监测已启动|热重载监听|影子接线/;
  const buckets = new Map();
  for (const line of tail) {
    const m = line.match(/^(\d{2}:\d{2}):\d{2}\s+(.*)$/);
    if (!m) continue;
    if (!BOOT_SIGNS.test(m[2])) continue;
    const key = m[2].replace(/\d+/g, 'N').replace(/\s+/g, ' ').slice(0, 80);
    const hit = buckets.get(key) || { count: 0, sample: line };
    hit.count += 1;
    buckets.set(key, hit);
  }
  const worst = [...buckets.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  if (worst && worst[1].count >= 5) {
    findings.push({ kind: 'boot-repeat-burst', count: worst[1].count, sample: worst[1].sample.slice(0, 160) });
  }
}

// 2026-12-23 新增两类：不只 bridge.log，会被夹具写脏的**状态文件**也要盯。
// 现场：model-applied.json 里躺着 private:123 / group:456（provider=fixture、sid=fixture-1），
// runtime-events.jsonl 里 396 条动作账有 380 条记在 group:1/group:456/private:2。
// 前者会让复盘以为她去过那些地方，后者会变成她嘴里的「第 101 次没发出去」。
const REAL_PLACE_RE = /^(group|private):\d{5,}$/;

// ① 模型分配表里的夹具条目
try {
  const p = path.join(ROOT, 'state', 'model-applied.json');
  const all = JSON.parse(fs.readFileSync(p, 'utf8'));
  const bad = Object.entries(all).filter(([k, v]) => (
    String(v?.provider ?? '') === 'fixture'
    || /^fixture/i.test(String(v?.sid ?? ''))
    || (/^(group|private):/.test(k) && !REAL_PLACE_RE.test(k))
  )).map(([k]) => k);
  if (bad.length) findings.push({ kind: 'state-fixture-applied', count: bad.length, sample: bad.slice(0, 8).join('、') });
} catch { /* 没这个文件就跳过 */ }

// ② 动作账里的假场所（时间窗 WINDOW_MIN 分钟内；历史存量不判红）
try {
  const p = path.join(ROOT, 'state', 'runtime-events.jsonl');
  const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-2000);
  const cutoff = Date.now() - WINDOW_MIN * 60_000;
  let fake = 0; const sampleKeys = new Set();
  for (const line of lines) {
    let e = null; try { e = JSON.parse(line); } catch { continue; }
    if (!e || (e.type !== 'action-failed' && e.type !== 'action-succeeded')) continue;
    if (!e.channel || REAL_PLACE_RE.test(String(e.channel))) continue;
    // 判「最近还在写」用事件自己的时刻（at 毫秒 / observed_at ISO），不用行号位置：
    // 行号不是时间，2000 行可能横跨两天，会把已停止的残留一直当现行问题报。
    // 2026-12-24 改（审查建议 3eb9d43，收中）：原写法 `Number(e.at) || Date.parse(e.observed_at)`
    // 对「e.at 是 ISO 字符串」的情况直接跳过它、只认 observed_at（Number('2026-12-24T…') 是 NaN）。
    // 改成按类型分开：number 直接用；字符串先按日期解析，再退回 Number；最后才用 observed_at 兜底。
    const t = typeof e.at === 'number' && Number.isFinite(e.at)
      ? e.at
      : (Date.parse(String(e.at || '')) || Number(e.at) || Date.parse(String(e.observed_at || '')) || 0);
    if (!t || t < cutoff) continue;
    fake += 1;
    if (sampleKeys.size < 5) sampleKeys.add(String(e.channel));
  }
  if (fake > 0) findings.push({ kind: 'action-log-fake-place', count: fake, sample: [...sampleKeys].join('、'), windowMin: WINDOW_MIN });
} catch { /* 没这个文件就跳过 */ }
// 孤儿 harness：跑超过 15 分钟的 scripts/test-*.mjs
// 以及「测试遗留子进程」：祖先链里有 scripts/test-*.mjs 的活进程（2026-12-24 那 ≈770MB 就是从这漏的）
let orphans = [];
if (process.platform === 'win32') {
  try {
    const out = execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | '
      + 'Select-Object ProcessId,ParentProcessId,Name,CreationDate,@{n=\'Cmd\';e={$_.CommandLine}} | ConvertTo-Json -Compress',
    ], { encoding: 'utf8', timeout: 25000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    const parsed = JSON.parse(String(out || 'null').trim() || 'null');
    const parsedAt = (v) => {
      if (!v) return null;
      const d = new Date(String(v));
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const all = (Array.isArray(parsed) ? parsed : (parsed ? [parsed] : [])).map((p) => ({
      pid: Number(p.ProcessId),
      ppid: Number(p.ParentProcessId),
      name: String(p.Name || ''),
      startedAt: parsedAt(p.CreationDate),
      cmd: String(p.Cmd || ''),
    }));
    // 「是不是测试进程」按**入口脚本**判，不按命令行里有没有 test-*.mjs 字样：
    // commit-own.mjs 的 -m/-- 后面常带 `scripts/test-x.mjs` 当改动清单，按字样判会把它
    // 误当测试祖先，把它正在跑的 git commit 报成「测试遗留子进程」（实测踩过）。
    const entryOf = (cmd) => {
      for (const tok of String(cmd).split(/\s+/)) {
        if (!tok || tok.startsWith('-')) continue;
        const bare = tok.replace(/^"+|"+$/g, '');
        if (/\.(mjs|cjs|js)$/i.test(bare)) return bare;
      }
      return '';
    };
    const isTestProc = (p) => /[\\/]test-[^\\/]+\.(mjs|cjs)$/i.test(entryOf(p.cmd));
    const byPid = new Map(all.map((p) => [p.pid, p]));
    const testPids = new Set(all.filter(isTestProc).map((p) => p.pid));
    const cutoff = Date.now() - 15 * 60_000;
    orphans = all
      .filter((p) => testPids.has(p.pid) && p.startedAt && p.startedAt.getTime() < cutoff)
      .map((p) => ({ pid: p.pid, startedAt: p.startedAt, cmd: p.cmd }));
    for (const o of orphans) {
      findings.push({ kind: 'orphan-harness', pid: o.pid, startedAt: o.startedAt.toISOString(), sample: o.cmd.slice(0, 160) });
    }
    // 祖先链判定：不用 ParentProcessId 直接命中（测试常隔着 node -e / pwsh 起子进程），
    // 一直往上爬到「找不到父进程」或爬到测试进程为止；深度上限防环。
    // 判据收紧两档，避免把「测试正在跑的 git commit」这种秒级子进程当泄漏：
    //   a) 子进程是签到/浏览器那几类常驻重型件 → 见到就报（那正是 ≈770MB 的来源）；
    //   b) 其它子进程 → 只有活过 10 分钟才报（测试里正常子进程活不了这么久）。
    const HEAVY_RE = /checkin|web_checkin|msedge|chrome|crashpad/i;
    // 签到类只认这两个词：msedge/chrome 的进程树天然会有「父已退出」的常态（Edge 自管渲染进程），
    // 用它们判孤儿会天天报假警。
    const CHECKIN_RE = /checkin/i;
    // 自动化浏览器活多久算没人收：库默认 15 分钟；验证/临时用时 IDLE_EDGE_MIN=0 立刻判。
    const IDLE_EDGE_MIN = Number(process.env.IDLE_EDGE_MIN ?? 15);
    const rootOf = (p) => {
      let cur = p;
      for (let i = 0; i < 12 && cur; i += 1) {
        if (testPids.has(cur.ppid)) return cur.ppid;
        cur = byPid.get(cur.ppid);
      }
      return 0;
    };
    for (const p of all) {
      if (testPids.has(p.pid)) continue; // 测试自己不算（孤儿有单独的判据）
      if (!p.cmd && !p.name) continue;   // 拿不到命令行就无法归因，不猜
      const heavy = HEAVY_RE.test(p.cmd) || HEAVY_RE.test(p.name);
      const ageMs = p.startedAt ? Date.now() - p.startedAt.getTime() : 0;
      const root = rootOf(p);
      if (root) {
        // a) 祖先链里有测试进程：签到/浏览器类见到就报，其它活过 10 分钟才报
        if (heavy || ageMs >= 10 * 60_000) {
          findings.push({ kind: 'test-child-leak', pid: p.pid, parent: root, ageMin: p.startedAt ? Math.round(ageMs / 60000) : null, sample: `${p.name} ${p.cmd}`.slice(0, 200) });
        }
        continue;
      }
      // b) 父进程已经不在（测试退出后留下的那种）：签到类子进程没人收 → 点名
      //    （测试进程一退出 ppid 就指向一个不存在的 pid，靠祖先链永远查不出来，只能按"孤儿"判）
      if (CHECKIN_RE.test(p.cmd) && p.ppid && !byPid.has(p.ppid)) {
        findings.push({ kind: 'orphan-checkin-child', pid: p.pid, deadParent: p.ppid, ageMin: p.startedAt ? Math.round(ageMs / 60000) : null, sample: `${p.name} ${p.cmd}`.slice(0, 200) });
      }
      // c) 自动化浏览器没人收（2026-12-24 实测：D:/edge-ms1 那个 headless Edge 从 01:33 挂到 03:1x，
      //    9225 调试端口一直占着、页面 about:blank、零外部连接，7 个进程 ≈250MB 可用内存）
      //    判据：headless + 独立 user-data-dir 才是自动化；用户的正常 Edge 从来不是 headless，
      //    所以「headless」本身就够区分，不按盘符/目录名猜。只报不杀，阈值可用 IDLE_EDGE_MIN 调。
      const headlessEdge = /msedge/i.test(p.name || '') && /--headless/i.test(p.cmd) && /--user-data-dir=/.test(p.cmd);
      if (headlessEdge && ageMs >= IDLE_EDGE_MIN * 60_000) {
        const prof = (p.cmd.match(/--user-data-dir=("?)([^"\s]+)\1/) || [])[2] || '';
        findings.push({ kind: 'idle-headless-edge', pid: p.pid, ageMin: Math.round(ageMs / 60000), profile: prof, sample: `${p.name} ${p.cmd}`.slice(0, 200) });
      }
    }
  } catch { /* 拿不到进程表就只做日志判据 */ }
}

const report = {
  ok: findings.length === 0,
  log: LOG_FILE,
  scannedLines: LINES,
  findings,
  at: new Date().toISOString(),
};

const line = `${report.at} ${JSON.stringify(report)}\n`;
try {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.appendFileSync(REPORT, line);
} catch { /* 报告写不了不影响判定 */ }

if (JSON_ONLY) console.log(JSON.stringify(report));
else if (report.ok) console.log(`[pollution] 干净：${LOG_FILE} 末 ${LINES} 行无污染指纹，无孤儿 harness`);
else {
  console.log(`[pollution] ⚠️ 命中 ${findings.length} 条：`);
  for (const f of findings) console.log(`  - ${f.kind}${f.pid ? ` pid=${f.pid}` : ''}${f.count ? ` ×${f.count}` : ''}  ${f.sample}`);
  console.log(`[pollution] 报告已追加：${REPORT}`);
}

process.exit(report.ok ? 0 : 1);
