// 弹窗修复判据：周期性脚本启动子进程必须带 windowsHide / -WindowStyle Hidden
// 目标：autonomous-resource.mjs 的 execFileSync(powershell) 曾无隐藏 → 事件驱动唤醒时闪窗。
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const src = readFileSync(join(root, 'scripts', 'autonomous-resource.mjs'), 'utf8');
const lines = src.split('\n');

console.log('--- autonomous-resource.mjs 隐藏参数 ---');
ok('C1 所有 powershell execFileSync 调用带 windowsHide', () => {
  const bad = [];
  lines.forEach((ln, i) => {
    if (!/execFileSync\(['"]powershell/.test(ln)) return;
    const ctx = lines.slice(i, i + 5).join('\n');
    if (!/windowsHide\s*:\s*true|-WindowStyle\s*,\s*'Hidden'/.test(ctx)) bad.push(i + 1);
  });
  assert.deepEqual(bad, [], `未隐藏的调用行: ${bad.join(',')}`);
});
ok('C2 电池采样调用确实存在（判据不是空跑）', () => {
  assert.ok(lines.some((ln) => /Get-CimInstance Win32_Battery/.test(ln)), '应有电池采样命令');
});

console.log('--- 周期性调度链 ---');
const sched = readFileSync(join(root, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
ok('C3 scheduler 常驻心跳会周期性调用该脚本', () => {
  assert.match(sched, /--write/);
  assert.match(sched, /autonomous-resource\.mjs/);
});

// 2026-12-22：从「只查那一个脚本」扩成全树棘轮。
// 现场：用户反复报「命令窗口一跳一跳抢主窗口」，可 30/60 秒实时采样却抓不到任何可见窗口 ——
// 因为闪的是 detached 起的控制台子进程（python/node），它有自己的 conhost，窗口一出现就被它自己关掉。
// 判据只有一条、客观可判：写了 detached: true 的地方，±6 行内必须出现 windowsHide: true。
// 唯一放行的例外在 ALLOW 里，且必须写理由；不许拿它当橡皮章。
console.log('--- 全树：detached 必须隐藏 ---');
const ALLOW = [
  // 以下四处都是 GUI 程序，windowsHide:true 会让它们起不来，必须显式 false；
  // 它们起的是自己的应用窗口，不是黑控制台，不属于「闪窗」。
  { file: 'scripts/dsh-guard.mjs', why: '拉 DSH Electron 主进程，隐藏会起不来（L421 有原注释）' },
  { file: 'scripts/doubao-multi.mjs', why: '拉豆包客户端做多开，窗口必须可见' },
  { file: 'scripts/ms-cdp.mjs', why: '拉 Edge 做 CDP，Edge 是 GUI 进程' },
  { file: 'scripts/lib/proxy-autostart.mjs', why: '拉代理客户端（GUI），隐藏会没有托盘/界面' },
];
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      walk(p, out);
    } else if (/\.(mjs|js)$/.test(e.name) && e.name !== 'test-no-console-flash.mjs') out.push(p);
  }
  return out;
}
ok('C4 scripts/ 与 src/ 里所有 detached spawn 都带 windowsHide', () => {
  const bad = [];
  for (const dir of ['scripts', 'src']) {
    for (const file of walk(join(root, dir))) {
      const rel = file.slice(root.length + 1).replace(/\\/g, '/');
      if (ALLOW.some((a) => a.file === rel)) continue;
      const ls = readFileSync(file, 'utf8').split('\n');
      ls.forEach((ln, i) => {
        if (!/detached\s*:\s*true/.test(ln)) return;
        if (/^\s*\/\//.test(ln)) return;              // 注释里的说明不算调用
        const blk = ls.slice(Math.max(0, i - 6), Math.min(ls.length, i + 9)).join('\n');
        if (!/windowsHide\s*:\s*true/.test(blk)) bad.push(`${rel}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(bad, [], `这些 detached 没隐藏：${bad.join(', ')}`);
});

// 2026-12-22 第二轮：真实采样（3 分钟 169 个新进程）里抓到的是「短命控制台工具」——
// netstat 8 次、tasklist、powershell -Command 若干次。它们不是 detached，但只要父进程没有控制台，
// 每次 spawn 都会新建一个黑窗、几十毫秒后随子进程关掉，这正是「一跳一跳」。
// 判据同 C4 一样客观：调这些控制台工具的那一行，±8 行内必须有 windowsHide: true。
console.log('--- 全树：控制台工具必须隐藏 ---');
const CONSOLE_TOOLS = /(netstat|tasklist|wmic|powershell|pwsh|cmd\.exe)/i;
const CALL = /(spawnSync|spawn|execFileSync|execFile|execSync)\s*\(/;
ok('C5 scripts/ 与 src/ 里调用 netstat/tasklist/wmic/powershell 都带 windowsHide', () => {
  const bad = [];
  for (const dir of ['scripts', 'src']) {
    for (const file of walk(join(root, dir))) {
      const rel = file.slice(root.length + 1).replace(/\\/g, '/');
      if (ALLOW.some((a) => a.file === rel)) continue;
      const ls = readFileSync(file, 'utf8').split('\n');
      ls.forEach((ln, i) => {
        if (!CALL.test(ln) || !CONSOLE_TOOLS.test(ln)) return;
        if (/^\s*(\/\/|\*)/.test(ln)) return;
        const blk = ls.slice(Math.max(0, i - 8), Math.min(ls.length, i + 15)).join('\n');   // 选项常在多行参数数组之后
        if (!/windowsHide\s*:\s*true/.test(blk)) bad.push(`${rel}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(bad, [], `这些调控制台工具没隐藏：${bad.join(', ')}`);
});

// 2026-12-22 第三轮：窗口事件钩子（EVENT_OBJECT_SHOW）实测抓到 4 次控制台弹窗，
// 反查命令行落在「后台链」上：daemon-host 托管的脚本、spawn-hidden 起的常驻，都没有控制台，
// 它们起的任何控制台子进程都会新建可见窗口；C5 的白名单只覆盖 netstat/tasklist 那几样，
// 起 git、gh、gitleaks、python 的照样漏（mirror-push 的 git()、world-health 自调都是这么漏的）。
// 判据：后台链文件里**任何** spawn/exec 都必须带 windowsHide（要 GUI 的写 windowsHide:false 也算"带了"，
// 但必须在 ALLOW 里登记理由，否则同样判失败）。
console.log('--- 后台链（daemon 托管 + spawn-hidden 起的）任何 spawn 都要隐藏 ---');
// 三个来源，按「干净检出也必须有」排序：
//  ① scripts/daemon-scripts.json —— 入库的仓内托管控件清单（由 scripts/gen-daemon-manifest.mjs
//     从 daemons.json 生成）。CI 上只有它，没有它这条判据就会空跑成红（2026-12-22 现场）。
//  ② scripts/spawn-hidden.mjs 里显式起的脚本（入库）。
//  ③ daemons.json —— 本机私有运行态（含绝对路径与备注，不入库），有就并进来，覆盖仓外那几支。
const BACKGROUND = new Set();
try {
  const manifest = JSON.parse(readFileSync(join(root, 'scripts', 'daemon-scripts.json'), 'utf8'));
  for (const rel of manifest.scripts || []) BACKGROUND.add(join(root, rel));
} catch { /* 清单缺失就靠下面两条来源，守卫会判空跑 */ }
try {
  for (const d of JSON.parse(readFileSync(join(root, 'daemons.json'), 'utf8')).daemons || []) {
    if (d.script) BACKGROUND.add(d.script.replace(/\//g, '\\'));
  }
} catch { /* 干净检出没有 daemons.json，属正常 */ }
try {
  const sh = readFileSync(join(root, 'scripts', 'spawn-hidden.mjs'), 'utf8');
  for (const m of sh.matchAll(/['"]([^'"]*scripts[\/\\][A-Za-z0-9_.-]+\.mjs)['"]/g)) {
    BACKGROUND.add(join(root, 'scripts', m[1].split(/[\/\\]/).pop()));
  }
} catch { /* 同上 */ }
// ④ scripts/cron-*.mjs —— 从豆包定时任务迁到 Windows 计划任务的入口脚本（2026-12-22 起）。
//    它们和后台链一样没有控制台，起的子进程同样会弹可见窗口，所以按命名约定自动纳入。
try {
  for (const f of readdirSync(join(root, 'scripts'))) {
    if (/^cron-.+\.mjs$/.test(f)) BACKGROUND.add(join(root, 'scripts', f));
  }
} catch { /* 目录读不到就靠下面「识别到 ≥10 个」兜住 */ }
ok(`C6 后台链 ${BACKGROUND.size} 个脚本里所有 spawn/exec 都带 windowsHide`, () => {
  assert.ok(BACKGROUND.size >= 10, `后台链应识别到 ≥10 个脚本，实际 ${BACKGROUND.size}（判据不是空跑）`);
  const bad = [];
  for (const file of BACKGROUND) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const rel = file.slice(root.length + 1).replace(/\\/g, '/');
    const ls = text.split('\n');
    ls.forEach((ln, i) => {
      if (!CALL.test(ln)) return;
      if (/^\s*(\/\/|\*)/.test(ln)) return;
      if (/\.exec\(/.test(ln)) return;                 // 正则的 .exec，不是起进程
      const blk = ls.slice(Math.max(0, i - 3), Math.min(ls.length, i + 12)).join('\n');
      if (!/windowsHide/.test(blk)) bad.push(`${rel}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], `后台链里这些 spawn 没写 windowsHide（会弹黑窗）：${bad.join(', ')}`);
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);