/**
 * unified-watchdog-supervisor.mjs — 统一守护监护器 + 定时作业调度
 *
 * 第一部分：常驻守护（v1，2026-12-13）
 * 取代 4 个各自 :loop 的 bat：
 *   start-autonomous-watchdog.bat -> scripts/autonomous-watchdog.mjs
 *   start-config-guard.bat        -> scripts/config-guard.mjs
 *   start-gpt-sovits.bat          -> scripts/gptsovits-watchdog.mjs
 *   start-edge-watchdog.bat       -> ~/.workbuddy/browser-profiles/edge-watchdog.js
 * 等价语义（关键）：
 *   - 被监护脚本都是"常驻循环 + 锁单实例"，exit 9 = 已有实例在跑（锁冲突）
 *   - 因此 exit 9 不重拉（否则会每 5 秒重拉一个 node、闪黑窗、刷日志）
 *   - 其他退出（崩溃 / 非 9）按各自退避间隔重拉
 *   - 原 bat 的 ping -n 6≈5s / -n 30≈29s 退避 → 用 setTimeout 等价实现
 * 不并入 dsh-guard（它是唯一能把 DSH 拉回来的守护，且不能靠杀，独立保留）。
 *
 * 第二部分：定时作业（v2，2026-12-14）
 * 起因：2026-12-13 用户看着屏幕每 5/10 分钟闪一次黑窗。根因是 Windows 计划任务
 *   直接 Execute node.exe / powershell.exe，Task Scheduler 会给它建可见控制台。
 *   社区共识：只有 Session 0（需管理员/密码）能 100% 无窗；本机 S4U 被拒，
 *   wscript 包装在计划任务上下文里创建隐藏控制台要 40 秒以上（实测）。
 * 做法：把这 11 个作业从 Task Scheduler 撤到本进程内调度。
 *   - task-tick 走 inproc：直接 import src/task-tick-core.mjs，连进程都不新建
 *   - 其余走 child：本进程没有控制台，子进程继承不到控制台，spawn 时再加
 *     windowsHide，屏幕不会出现任何窗口（2026-12-14 实测）
 *
 * 用法：
 *   node scripts/unified-watchdog-supervisor.mjs              # 常驻（守护 + 定时）
 *   node scripts/unified-watchdog-supervisor.mjs --check      # 只读：报告 target 存活与锁
 *   node scripts/unified-watchdog-supervisor.mjs --selftest   # 自检判据
 *   node scripts/unified-watchdog-supervisor.mjs --jobs       # 只读：列出定时作业与下次时间
 *   node scripts/unified-watchdog-supervisor.mjs --runjob task-tick   # 前台跑一次（排查用）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXE, CHILD_ENV } from '../src/lib-exe.mjs';

/* 机器作业 / 常驻 daemon 共用的子进程环境：CHILD_ENV 补 System32 前缀（防 spawn ENOENT），
 * 并关掉 safe-delete 钩子——钩子会把每次 fs.unlink 改写成「移入回收站」，回收站曾因此堆到 111 GB
 * （见 runJob 里的完整事故注释）。两处 spawn 必须一致，所以收成一个常量。 */
const MACHINE_CHILD_ENV = { ...CHILD_ENV, CODEBUDDY_SAFE_DELETE_ENABLED: '0' };

const ROOT = path.resolve(process.argv[1], '..', '..'); // D:/qq-bridge
const LOG = path.join(ROOT, 'logs', 'unified-supervisor.log');
const STATUS = path.join(ROOT, 'state', 'unified-supervisor-status.json');
const LOCK = path.join(ROOT, 'state', 'unified-supervisor.lock');
const JOB_STATE = path.join(ROOT, 'state', 'supervisor-jobs.json');
// 2026-12-18：旧桥移植内部插件期间，bridge-parked.off 在位则退出，不拉自主链。
if (fs.existsSync(path.join(ROOT, 'state', 'bridge-parked.off'))) { console.log('[supervisor] bridge parked, exit'); process.exit(0); }

// 退出码 9 = 已有实例在跑（锁冲突），不重拉
const EXIT_ALREADY_RUNNING = 9;

// 2026-12-14：config-guard / gptsovits-watchdog / edge-watchdog 三个已迁入
// daemon-host.mjs（worker 形态，清单见 /srv/qq-bridge\daemons.json）。
// 本 supervisor 只保留 autonomous-watchdog —— 它是 AI 心跳，独立进程更稳。
const TARGETS = [
  {
    name: 'autonomous-watchdog',
    script: path.join(ROOT, 'scripts', 'autonomous-watchdog.mjs'),
    args: [],
    cwd: ROOT,
    backoffMs: 5000, // 原 ping -n 6
  },
  // 2026-12-15：魔搭三号轮转网关（127.0.0.1:17970）。
  // 为什么需要：DSH 的 modelscope provider 只能配一个 apiKeyEnv，全部会话流量压在号 1；
  // 号 1 撞 `429 insufficient balance` 时号 2 还有额度却没人用。网关按 ms-pool 的
  // 「最久没被用优先」选号，遇额度/限流自动换号并回写冷却，三个号各吃各的。
  // 端口被占时网关自己 exit 9，supervisor 不会重复拉起。
  {
    name: 'ms-rotate-gateway',
    script: path.join(ROOT, 'scripts', 'ms-rotate-gateway.mjs'),
    args: [],
    cwd: ROOT,
    backoffMs: 10000,
  },
];

// ── 定时作业：从 Windows 计划任务搬过来的那 11 条 ─────────────────────────
// 字段：name / everyMs（间隔）或 at:'HH:MM'（每天）+ weekday（0=周日，可选）
//       kind:'inproc' 直接调函数；kind:'child' 起子进程（无控制台）
const NODE = process.execPath;
const JOBS = [
  // 每 5 分钟：原来计划任务 qq-bridge-task-tick（窗口标题 /srv/360Downloads\node.exe）
  { name: 'task-tick', kind: 'inproc', everyMs: 5 * 60_000, timeoutMs: 240_000 },

  // 每 5 分钟：daemon-host 心跳体检（外部看门狗）。宿主卡死但不退出时，
  // 只有宿主之外的东西能发现——supervisor 是独立进程，正好干这个。
  { name: 'daemon-host-health', kind: 'child', everyMs: 5 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'check-daemon-host.mjs')], cwd: ROOT, timeoutMs: 90_000 },

  // 每 10 分钟：原 DSH-LedgerLockHeal / DSH-White-Screen-Watch
  { name: 'ledger-heal', kind: 'child', everyMs: 10 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'heal-ledger-lock.mjs'), '--apply'], cwd: ROOT, timeoutMs: 120_000 },

  // 每 2 分钟：credentials 写锁自愈（2026-12-16 晚增）。
  // 为什么非要常驻：这套自愈原来只挂在「DSH 掉线」这一个事件上（桥接日志里的
  // `[credentials-lock-heal] DSH 掉线`）。可现实是 DSH **活着**、锁被一个已死的写入进程占着，
  // 这种时候没人触发它。现场有一条 owner-dead 的锁滞留了 8.5 分钟才被清；
  // 这期间任何要写凭据的会话都等 2 秒超时 → connection(required) 激活失败 → 主窗口黑掉。
  // 2026-12-17 改档：这里跑**保守档**（不带 --startup）。原因见 heal-credentials-lock.mjs 顶部：
  // 这台机器曾经每 2 分钟把活着的 DSH 握了 68s/136s 的锁 rename 掉（12:48~13:18 共 5 次），
  // 结果就是凭据读失败 → cost-meter 余额查不到 → 侧栏那个消不掉的红「!」。
  // 保守档只清能证明已死的（owner-dead / pid 复用 / 不可读超 10s）；活进程持锁要连扫 3 次
  // （≈6 分钟）才认卡死。启动期另走 restart-dsh-when-idle.mjs 的 --startup 专道。
  // 2026-12-17 17:30 改：2 分钟 → 8 秒（保守档本体不再变，只调扫描频率）。
  // 现场：DSH 启动时 remote-connection 只等 ~32s 就判 FileLockError（boot-timeline 实测），
  // 而卡死锁的特征（pid 活着、锁 mtime 不再刷新、credentials.yaml mtime 早于锁）在 25s 就该成立；
  // 2 分钟一跑等于每次都错过那个 32s 窗口 → 事件流永远 0 帧。heal 脚本自己的
  // STALE_CANDIDATE_MS=25s / STALE_CONFIRM_SCANS=2 才是判据来源，本处只负责「别扫太慢」。
  // 误伤防护仍在脚本内：真写入时 yaml mtime 紧跟锁 mtime，不会被 stale-candidate 命中。
  { name: 'credentials-lock-heal', kind: 'child', everyMs: 8_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'heal-credentials-lock.mjs'), '--apply'], cwd: ROOT, timeoutMs: 60_000 },

  // 每 30 分钟：正式桥接日志的污染巡检（2026-12-17 增，只读）。
  // 为什么需要：12-17 有个没退出的测试 harness 连续 8 分钟把挂载日志刷进真日志，
  // 而且它夹带的沙箱 node 报错会被误读成「生产备份坏了」。落点已按入口分流，
  // 这个作业是最后一道：分流漏了缝、或又有孤儿 harness，就记进 lastStatus + 报告文件。
  { name: 'log-pollution-guard', kind: 'child', everyMs: 30 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'check-bridge-log-pollution.mjs')], cwd: ROOT, timeoutMs: 90_000 },

  // 每 10 分钟：租约台账 GC（2026-12-21 增）。
  // 为什么需要：租约 TTL 只是「互斥行为」的边界，过期后 coord 已不拿它挡人（status 会显示
  // 「文件租约（0），另有 N 项过期租约待 sweep」），但台账记录没人删。一次批量入库 106 个文件
  // 会留 56 条，会话结束又不 release，实测堆到 71 条、最老的躺了 17 小时。
  // 判死口径沿用 lease-prune.mjs：锚点进程死亡的照常清；这里额外开 --older-than 120 操作员通道
  // （心跳 ≥120 分钟 = 2 倍最大 TTL 60），按 id 精确剔除，同 sid 的新租约保留。
  // 为什么不再短：社区口径（CVE-2026-112935 / filelock SoftFileLease）是「只凭超时不回收，
  // 误杀比晚清贵」；休眠会话的锚点进程还活着，120 分钟宽限足以熬过合盖/挂起。
  { name: 'lease-gc', kind: 'child', everyMs: 10 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'lease-prune.mjs'), '--older-than', '120', '--max-age', '90'],
    cwd: ROOT, timeoutMs: 60_000 },

  { name: 'white-screen-watch', kind: 'child', everyMs: 10 * 60_000, exe: EXE('powershell.exe'),
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'dsh-white-screen-watch.ps1'), '-Restart'],
    cwd: ROOT, timeoutMs: 300_000 },

  // 每 5 分钟：原 GameModeWatchdogKeepAlive（原来就带 -WindowStyle Hidden，仍会闪，一并收走）
  { name: 'game-mode-kad', kind: 'child', everyMs: 5 * 60_000, exe: EXE('powershell.exe'),
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '/srv/\Apps\\game-mode\\bootstrap-check.ps1'],
    cwd: '/srv/\Apps\\game-mode', timeoutMs: 120_000 },

  // 每 30 分钟：原 DSH-Home-Pointer-Guard
  { name: 'home-pointer-guard', kind: 'child', everyMs: 30 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'dsh-home-pointer-guard.mjs'), '--fix'], cwd: ROOT, timeoutMs: 120_000 },

  // 2026-12-22：所有垃圾清理统一收口到 janitor.mjs + janitor-manifest.json。
  // 它替代了三个旧作业：recycle-clean（回收站专项，曾因 'set VAR=0 &&' 多一个空格
  // 每轮 0 秒 exit 2、断了十天）、session-auto-clean（会话语料归档）、
  // weekly-temp-cleanup（%TEMP% 周清，脚本在 WorkBuddy 目录里）。清什么写清单，代码不再各自为政。
  // safe 档：每 6 小时扫一遍可再生垃圾（临时文件/浏览器缓存/WER/日志），预算 240s + 重活 120s。
  { name: 'janitor-safe', kind: 'child', everyMs: 6 * 60 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'janitor.mjs'), '--mode=safe', '--budget=240', '--heavy-budget=120'],
    cwd: ROOT, timeoutMs: 900_000 },

  // careful 档：每天 20:30，加缩略图/CBS 日志/回收站机器缓存专项/会话语料归档；
  // 预算 600s + 重活 900s，跑不完留游标，下一轮从断点接着排（不再留孤儿进程）。
  { name: 'janitor-daily', kind: 'child', at: '20:30', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'janitor.mjs'), '--mode=careful', '--budget=600', '--heavy-budget=900'],
    cwd: ROOT, timeoutMs: 1_800_000 },

  // 每 30 分钟：盯回收站排水（真删由提权任务 QQBridge-Janitor-RecycleDrain 干）。
  // 回收站里的删除要管理员令牌，janitor 碰不了；但"提权任务静默停了"必须有人发现。
  // 判据：两盘 $I 总数 > 0 且进度文件 90 分钟没更新 → 重新拉起任务并记台账。
  { name: 'recycle-drain-watch', kind: 'child', everyMs: 30 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'recycle-drain-watch.mjs')],
    cwd: ROOT, timeoutMs: 120_000 },

  // 每天 08:30：校友邦签到提醒。平台只能手机签到，本地只负责到点弹个桌面气泡。
  { name: 'xiaoyoubang-remind', kind: 'child', at: '08:30', exe: EXE('powershell.exe'),
    args: ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'remind-toast.ps1'),
      '-Title', '校友邦签到', '-Body', '只能用手机签到，现在去手机上完成今天的实习签到'],
    cwd: ROOT, timeoutMs: 60_000 },

  // 每 5 分钟：压缩事件监视。判据是 world 台账 compactions.jsonl 行数增长（压缩是 shadow 式，
  // 会话文件体积不掉，旧的体积判据抓不到），命中就弹桌面气泡并写 logs/compaction-events.log。
  { name: 'compaction-events', kind: 'child', everyMs: 5 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'watch-compaction-events.mjs')], cwd: ROOT, timeoutMs: 90_000 },

  // 每 6 小时：模型链死档巡检（2026-12-26 增，只报告不自动改）。
  // 为什么：链是手写字面量，厂商下架 / 改名 / 通道停用时链不会自己变——loomy-direct 通道
  // 早就停了，档还躺在私聊链上；zhipu 只注册到 4.5，链上却写着 4.7。audit 以前只在手工跑，
  // 死档能潜伏几个月、每轮先撞一次失败才降级。判据只有一条：真调一次 session/selectModel，
  // 回 ok 才算活档。明细落 state/models-audit.json，有死档退出码 1（看 supervisor 状态即可）。
  { name: 'model-dead-tier-audit', kind: 'child', everyMs: 6 * 60 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'audit-models-live.mjs'), '--state', path.join(ROOT, 'state', 'models-audit.json')],
    cwd: ROOT, timeoutMs: 180_000 },

  // 每小时：主动落当天的余额快照（2026-12-26 增）。
  // 为什么：credit-snapshots.json 的**唯一**写入点是控制台路由 GET /api/daily-brief
  // （console-routes-library.js H7「当天首次读到就落一份」）——也就是说必须有人打开控制台点每日简报，
  // 当天才有一条快照。没人看控制台的日子就没快照，而 chain-rotation.mjs 的 preflight 判据是
  // 「今天没有快照就整批拒写」，于是模型链轮换从 12-25 起连续 12 次被同一句话挡回
  // （「余额快照不新鲜（每日检测没跑）」）——「每日检测」根本没有定时触发点，只有人肉开网页。
  // 这里给触发器补上定时；解析/落盘仍走生产代码同一段，不另立口径。当天已有快照则早退。
  { name: 'daily-brief-snapshot', kind: 'child', everyMs: 60 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'daily-brief-snapshot.mjs')], cwd: ROOT, timeoutMs: 120_000 },

  // 每天 23:50：图书馆复用率/Revise 环落一行日快照。
  // 为什么：成熟度「绩效评估」停在 0.5 的唯一理由是没有跨周趋势；
  // 现成的 library-adopt-daily.jsonl 只在人主动跑 kb-closeout 时才落（至今 1 行）。
  // 这个 job 不自己算统计，只调 adopt-report 读它印出的数字，口径唯一；同日重复跑自动跳过。
  { name: 'kb-reuse-snapshot', kind: 'child', at: '23:50', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'kb-reuse-snapshot.mjs')], cwd: ROOT, timeoutMs: 180_000 },

  // 每天 08:35：启动项 VBS 编码只读巡检；发现风险写 supervisor 日志，不在后台静默 --fix。
  { name: 'startup-vbs-encoding', kind: 'child', at: '08:35', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'startup-vbs-encoding-check.mjs')], cwd: ROOT, timeoutMs: 60_000 },

  // 每天定点：原 DSH-Persona-Daily-Snapshot 08:45 / DSH-Session-Size-Guard 09:00 / DSH-Session-Auto-Move 09:10
  { name: 'persona-snapshot', kind: 'child', at: '08:45', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'persona-daily-snapshot.mjs')], cwd: ROOT, timeoutMs: 600_000 },
  { name: 'session-size-guard', kind: 'child', at: '09:00', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'dsh-session-size-guard.mjs'), '--quiet'], cwd: ROOT, timeoutMs: 600_000 },
  { name: 'session-auto-move', kind: 'child', at: '09:10', exe: EXE('cmd.exe'),
    args: ['/c', path.join(ROOT, 'scripts', 'dsh-white-screen-daily.cmd')], cwd: ROOT, timeoutMs: 900_000 },

  // 每 6 小时：只落一个体积快照就退，不判断、不搬（2026-12-16 增）。
  // 为什么：一天 1 个点算不出「突发暴涨」还是「持续增长」，4 次/天才能算中位日增；
  // 脚本内部有最小间隔去重，重复触发不会灌满历史。
  { name: 'session-size-snapshot', kind: 'child', everyMs: 6 * 60 * 60_000, exe: NODE,
    args: [path.join(ROOT, 'scripts', 'dsh-session-auto-move.mjs'), '--snapshot-only'], cwd: ROOT, timeoutMs: 300_000 },

  // 每天 20:30 的会话语料归档（原 session-auto-clean）已并入 janitor-daily：
  // 清单里的 agent-sessions 条目跑的就是 auto-clean-sessions.mjs --exec，只 rename 不删。

  // 每天 08:20：把 daily-selfcheck 的体检结果落一行台账，只有 ⚠ 才弹气泡。
  // 为什么：那份体检单以前没有任何调用方（grep 只匹配到自己），等于没人看。
  { name: 'daily-selfcheck', kind: 'child', at: '08:20', exe: NODE,
    args: [path.join(ROOT, 'scripts', 'daily-selfcheck-run.mjs')], cwd: ROOT, timeoutMs: 180_000 },

  // 每小时：把各 her-* 插件自报的本事汇总进她自认页（room/认识/我会的本事.md）。
// 为什么：工具挂在手上不等于她认识自己会这个，页子以前只有个空标题，只能靠外部提醒。
// 成本：一次目录扫描，内容没变就不落盘（幂等）。
{ name: 'her-abilities-sync', kind: 'child', everyMs: 60 * 60_000, exe: NODE,
args: [path.join(ROOT, 'scripts', 'her-abilities-sync.mjs')], cwd: ROOT, timeoutMs: 90_000 },

// arch-gate 不再由本表跑（2026-12-27）：Windows 计划任务 qq-bridge-arch-gate 在同一时刻（21:40）
// 也点 scripts\arch-gate-daily.cmd，两边都跑 → .task-state\arch-gate.jsonl 每天两条、间隔 3~13 秒。
// 留计划任务那一个 owner（它的批处理头注释就是这么写的），这里删掉；--record 另有 5 分钟去重兜底。

  // 每周日 03:00 的 %TEMP% 清理（原 weekly-temp-cleanup，脚本在 WorkBuddy 目录里、只按 7 天删）
  // 已并入 janitor：清单里的 temp-user / temp-windows 条目每 6 小时按 2 天龄清，覆盖面更大。
];

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, line, 'utf8');
  } catch {}
  process.stdout.write(line);
}

function writeStatus(state) {
  try {
    fs.mkdirSync(path.dirname(STATUS), { recursive: true });
    fs.writeFileSync(STATUS, JSON.stringify({ updatedAt: Date.now(), ...state }, null, 2), 'utf8');
  } catch {}
}

// 只读检查：报告 target 脚本存在性 + 当前锁/进程状态（不拉起任何东西）
function check() {
  const out = TARGETS.map((t) => {
    const exists = fs.existsSync(t.script);
    return {
      name: t.name,
      script: t.script,
      exists,
      backoffSec: t.backoffMs / 1000,
      note: exists ? '脚本就位' : '脚本缺失',
    };
  });
  console.log(JSON.stringify({ mode: 'check', supervisorPid: process.pid, targets: out }, null, 2));
  return out.every((o) => o.exists) ? 0 : 2;
}

// 自检判据：验证"exit 9 不重拉 / 非 9 重拉"的决策逻辑（纯函数级，不碰生产进程）
function selftest() {
  const dec = (code) => (code === EXIT_ALREADY_RUNNING ? 'skip' : 'restart');
  const cases = [
    { code: 9, expect: 'skip', label: '锁冲突 exit 9 → 不重拉' },
    { code: 0, expect: 'restart', label: '正常退出 exit 0 → 重拉' },
    { code: 1, expect: 'restart', label: '崩溃 exit 1 → 重拉' },
    { code: null, expect: 'restart', label: '信号退出 → 重拉' },
  ];
  let pass = 0;
  for (const c of cases) {
    const got = dec(c.code);
    const ok = got === c.expect;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.label} (got=${got})`);
    if (ok) pass++;
  }
  console.log(`selftest ${pass}/${cases.length}`);
  return pass === cases.length ? 0 : 1;
}

// ── 定时作业：状态与判定 ───────────────────────────────────────────────

function readJobState() {
  try { return JSON.parse(fs.readFileSync(JOB_STATE, 'utf8')) || {}; } catch { return {}; }
}
function writeJobState(s) {
  try {
    // 2026-12-22：删掉的作业会永远留在状态文件里，界面上看着像还在跑（实测 recycle-clean /
    // session-auto-clean / weekly-temp-cleanup 三个早已删除，state 里仍列着）。写盘前按当前
    // JOBS/TARGETS 名单剪一遍，账面和实物一致。
    const known = new Set([...JOBS.map((j) => j.name), ...TARGETS.map((t) => t.name)]);
    const pruned = {};
    for (const [k, v] of Object.entries(s || {})) if (known.has(k)) pruned[k] = v;
    fs.mkdirSync(path.dirname(JOB_STATE), { recursive: true });
    fs.writeFileSync(JOB_STATE, JSON.stringify(pruned, null, 2), 'utf8');
  } catch {}
}

/** 这个作业现在到点了吗？（纯函数，便于自检） */
function isDue(job, now, rec) {
  const last = rec && rec.lastRunAt ? new Date(rec.lastRunAt) : null;
  if (job.everyMs) {
    if (!last) return true;                    // 首次（含 supervisor 重启）立刻补跑一次
    return now - last >= job.everyMs;
  }
  const [hh, mm] = String(job.at || '00:00').split(':').map(Number);
  const todayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  if (typeof job.weekday === 'number' && now.getDay() !== job.weekday) return false;
  if (now < todayAt) return false;
  if (last && last >= todayAt) return false;   // 今天这档已经跑过
  return true;
}

/** 下一次预计时间（只读展示用） */
function nextRun(job, now, rec) {
  const last = rec && rec.lastRunAt ? new Date(rec.lastRunAt) : null;
  if (job.everyMs) return new Date((last ? last.getTime() : now.getTime()) + job.everyMs);
  const [hh, mm] = String(job.at || '00:00').split(':').map(Number);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  if (typeof job.weekday === 'number') {
    while (t.getDay() !== job.weekday) t.setDate(t.getDate() + 1);
  }
  return t;
}

const running = new Map(); // name -> { startedAt }

async function runJob(job, state) {
  if (running.has(job.name)) {
    log(`[job:${job.name}] 上一轮还在跑（${Math.round((Date.now() - running.get(job.name).startedAt) / 1000)}s），跳过本轮`);
    return;
  }
  running.set(job.name, { startedAt: Date.now() });
  const t0 = Date.now();
  let status = 'ok';
  let code = 0;

  try {
    if (job.kind === 'inproc') {
      const { runTick } = await import(pathToFileURL(path.join(ROOT, 'src', 'task/task-tick-core.mjs')).href);
      const r = await runTick({ allowRun: false, log: (m) => log(`[job:${job.name}] ${m}`) });
      status = `ok tasks=${r.tasks} picked=${r.picked}`;
    } else {
      code = await new Promise((resolve) => {
        const child = spawn(job.exe, job.args || [], {
          cwd: job.cwd || ROOT,
          // 2026-12-22：机器作业一律关掉 safe-delete 钩子。钩子会把每次 fs.unlink 改写成
          // 「移入回收站」，于是桥接/镜像/日志轮转的每一次删除都在回收站里留一份——
          // 实测每天新增近百万条、堆积 111 GB，而回收站里的东西普通权限根本删不掉。
          // 机器作业删的都是缓存/日志/临时件，直接删才是它们原本的语义。
          // CHILD_ENV 把 System32 补回 PATH 前缀：守护链派生的进程可能继承残缺 PATH，
          // 裸系统命令会 spawn ENOENT（见 src/lib-exe.mjs 2026-12-15 事故记录）。
          env: MACHINE_CHILD_ENV,
          stdio: 'ignore',
          windowsHide: true,
        });
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          try { child.kill(); } catch {}
          resolve(-2); // 超时
        }, job.timeoutMs || 300_000);
        child.on('exit', (c, sig) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(c === null ? -1 : c);
        });
        child.on('error', (e) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          log(`[job:${job.name}] spawn 失败 ${e.message}`);
          resolve(-3);
        });
      });
      status = code === 0 ? 'ok' : code === -2 ? 'timeout' : `exit ${code}`;
    }
  } catch (e) {
    status = 'error: ' + e.message;
    code = -4;
    log(`[job:${job.name}] 异常 ${e.message}`);
  } finally {
    running.delete(job.name);
  }

  const dur = Math.round((Date.now() - t0) / 1000);
  state[job.name] = { lastRunAt: new Date().toISOString(), status, code, durationSec: dur };
  writeJobState(state);
  log(`[job:${job.name}] 完成 status=${status} 用时=${dur}s`);
  writeStatus({ jobs: Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v.status])) });
}

function startScheduler() {
  const state = readJobState();
  const tick = async () => {
    const now = new Date();
    for (const job of JOBS) {
      if (running.has(job.name)) continue;
      if (!isDue(job, now, state[job.name])) continue;
      runJob(job, state); // 不 await：不阻塞其它作业
    }
  };
  // 启动即评估一次（间隔类作业会立刻补跑，相当于重启后的 catch-up）
  tick();
  const timer = setInterval(tick, 20_000);
  timer.unref?.();
  log(`定时作业已装载 ${JOBS.length} 个：${JOBS.map((j) => j.name).join(', ')}`);
  return timer;
}

function jobsReport() {
  const state = readJobState();
  const now = new Date();
  const rows = JOBS.map((j) => ({
    name: j.name,
    schedule: j.everyMs ? `每 ${j.everyMs / 60000} 分钟` : `每天 ${j.at}${typeof j.weekday === 'number' ? `（周${'日一二三四五六'[j.weekday]}）` : ''}`,
    nextAt: nextRun(j, now, state[j.name]).toLocaleString('zh-CN', { hour12: false }),
    lastStatus: state[j.name] ? state[j.name].status : '未跑过',
    lastRunAt: state[j.name] ? state[j.name].lastRunAt : '',
  }));
  console.log(JSON.stringify({ mode: 'jobs', supervisorPid: process.pid, jobs: rows }, null, 2));
  return 0;
}

function pidAlive(pid) {
  if (!pid || !/^\d+$/.test(String(pid))) return false;
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function acquireLock() {
  // 单实例锁：4 个启动项 VBS 可能同时拉 supervisor，只允许一个跑。
  // 锁文件记 pid；若锁在但 pid 已死（硬杀残留），清掉陈旧锁再抢，避免永久卡死。
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx', mode: 0o644 });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = '';
      try { owner = fs.readFileSync(LOCK, 'utf8').trim(); } catch {}
      if (pidAlive(owner)) {
        log(`已有 supervisor 实例在跑（pid=${owner || '?'}），本实例退出`);
        return false;
      }
      log(`陈旧锁（pid=${owner || '?'} 已死），清理后重抢`);
      try { fs.unlinkSync(LOCK); } catch {}
    }
  }
  return false;
}
function releaseLock() {
  try {
    if (String(fs.readFileSync(LOCK, 'utf8')).trim() === String(process.pid)) fs.unlinkSync(LOCK);
  } catch {}
}

function supervise() {
  if (!acquireLock()) { process.exit(9); return; }
  log(`unified supervisor 启动 pid=${process.pid}，监护 ${TARGETS.length} 个 target，定时作业 ${JOBS.length} 个`);
  const children = new Map();

  function start(t) {
    if (!fs.existsSync(t.script)) {
      log(`[${t.name}] 脚本缺失，跳过：${t.script}`);
      return;
    }
    const child = spawn(process.execPath, [t.script, ...t.args], {
      cwd: t.cwd,
      // 2026-12-22：常驻 daemon 同样关掉 safe-delete 钩子（理由见 runJob 里的注释：
      // 钩子让每次删除都在回收站留一份，是回收站堆到 111 GB 的源头）。
      env: MACHINE_CHILD_ENV,
      stdio: 'ignore',
      windowsHide: true,
    });
    children.set(t.name, child.pid);
    log(`[${t.name}] 拉起 pid=${child.pid}`);
    writeStatus({ running: Object.fromEntries(children) });

    let settled = false;
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      children.delete(t.name);
      writeStatus({ running: Object.fromEntries(children) });
      if (code === EXIT_ALREADY_RUNNING) {
        log(`[${t.name}] exit 9 = 已有实例在跑，不重拉（锁单实例语义）`);
        return;
      }
      log(`[${t.name}] 退出 code=${code} signal=${signal}，${t.backoffMs / 1000}s 后重拉`);
      setTimeout(() => start(t), t.backoffMs);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      children.delete(t.name);
      log(`[${t.name}] spawn 失败 ${e.message}，${t.backoffMs / 1000}s 后重试`);
      setTimeout(() => start(t), t.backoffMs);
    });
  }

  for (const t of TARGETS) start(t);

  const scheduler = startScheduler();

  // 常驻心跳：保持 event loop 存活。否则若子进程全部 exit 9（已有实例在跑），
  // supervisor 会因无定时器/无活跃子进程而自然退出，触发 bat :loop 每 5s 空转重拉。
  const heartbeat = setInterval(() => {
    writeStatus({ running: Object.fromEntries(children), heartbeat: Date.now() });
  }, 30000);

  function shutdown() {
    clearInterval(heartbeat);
    clearInterval(scheduler);
    log('收到退出信号，停止监护（子进程由自身锁/信号清理）');
    releaseLock();
    process.exit(0);
  }
  process.on('exit', releaseLock);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const argv = process.argv.slice(2);
if (argv.includes('--check')) process.exit(check());
else if (argv.includes('--selftest')) process.exit(selftest());
else if (argv.includes('--jobs')) process.exit(jobsReport());
else if (argv.includes('--runjob')) {
  const name = argv[argv.indexOf('--runjob') + 1];
  const job = JOBS.find((j) => j.name === name);
  if (!job) { console.error(`未知作业：${name}；可选：${JOBS.map((j) => j.name).join(', ')}`); process.exit(2); }
  const state = readJobState();
  runJob(job, state).then(() => process.exit(0));
} else supervise();
