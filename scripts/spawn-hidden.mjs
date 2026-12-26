// spawn-hidden.mjs - 以完全隐藏的方式（CREATE_NO_WINDOW）启动长期驻留进程
// 用法: node spawn-hidden.mjs <bridge|snowluma|bootall>
// 特性: 独立进程组(detached) + 隐藏窗口(windowsHide) + 不随父进程退出(detached.unref)
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rotateLogIfLarge } from '../src/log-rotate.js';
import { EXE } from '../src/lib-exe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] || '';

const jobs = {
  bridge:   { cmd: 'cmd', args: ['/c', 'start.bat'], cwd: ROOT },
  snowluma: { cmd: 'cmd', args: ['/c', 'launcher.bat'], cwd: '/srv/\SnowLuma\\snowluma' },
  bootall:  { cmd: 'cmd', args: ['/c', path.join(ROOT, 'boot-all.bat')], cwd: ROOT },
  // 2026-10-27：watchdog 也走 cmd /c 包装（start-watchdog.bat 内含 :loop 自愈），
  // 直接 spawn node 的实例会被工具会话当成子进程树回收（父进程变成 bash.exe），
  // 表现为「看门狗启动后几分钟就消失、桥接死了没人拉」。
  watchdog: { cmd: 'cmd', args: ['/c', 'start-watchdog.bat'], cwd: ROOT },
  // 2026-10-27：唤醒补偿守护。桥接的唤醒计划存在内存 setTimeout 里，进程一重启就丢，
  // 表现为「消息进了未读但永远没人回」。本守护在外部补投，不依赖桥接内部状态。
  wakeguard: { cmd: 'node', args: [path.join(ROOT, 'scripts', 'wake-guard.mjs')], cwd: ROOT },
  // 2026-10-25：真实花费记账器（余额差额法）。挂件账本只算界面里渲染过的会话，
  // 桥接/后台调用全漏账，故用余额差额独立记账，覆盖所有通道。
  accounting: { cmd: 'node', args: ['/home/user/.dsh/dsh-accounting/record-usage.mjs'], cwd: ROOT },
  // 2026-10-27：配置守卫。多个工作区会改同一份 config.json，本工作区的调优
  // （限流四项 + 私聊讨饭）被静默覆盖过 4 次，最狠的一次是刚改完 13 分钟就不见了。
  // 本守护按「字段所有权」只纠正属于自己的字段，另一侧的 preSleepWaitMs / proactive
  // 一个字不碰（详见 scripts/config-guard.mjs 文件头），并全程留痕。
  // 必须走 cmd /c 包一层（内含 :loop 自愈）：直接 spawn node 的实例会被工具会话
  // 当成子进程树回收，实测起了 30 秒就无声消失、锁文件还留着 —— 与 watchdog 踩过的是同一个坑。
  configguard: { cmd: 'cmd', args: ['/c', 'start-config-guard.bat'], cwd: ROOT },
  // 2026-10-31：Ollama 嵌入服务。DSH 记忆的语义检索依赖它 —— 缺了不会报错，
  // 但 mnemon 写出的每条记忆都拿不到向量，只能退化为关键词匹配，「按意思翻记忆」
  // 就永远用不上（这是「她翻记忆等于没翻」的根因，详见 cordis.patch.yml 的 embedding 段）。
  // 走 cmd /c 包一层：与 watchdog/configguard 同一个坑，直接 spawn 会被回收。
  // 不做 :loop 自愈（理由写在 start-ollama.bat 文件头）：端口被占时紧密重启会泄漏实例。
  ollama: { cmd: 'cmd', args: ['/c', path.join(ROOT, 'start-ollama.bat')], cwd: ROOT },
  // 2026-11-02：小吉声线引擎（GPT-SoVITS api_v2）的管家。只跑看门狗，不直接加载模型 ——
  // api_v2 一加载就吃 ~2.75GB 显存（这台机器 6GB），开机即常驻会挤掉游戏/剪辑。
  // 看门狗按心跳决定拉起或释放，详见 scripts/gptsovits-watchdog.mjs 文件头。
  // 与其它守护不同，这里**不包 cmd**：看门狗自身就是常驻循环（setInterval），
  // 不需要 bat 的 :loop 自愈；而中间那层 cmd 反而会把子进程一起带走（实测起了 18 秒就
  // 连 cmd 带 node 一起消失、日志 0 字节）。process.execPath 直接用当前这个 node 的绝对路径，
  // 免得 PATH 里找不到 node。
  gptsovits: { cmd: process.execPath, args: [path.join(ROOT, 'scripts', 'gptsovits-watchdog.mjs')], cwd: ROOT },
  // 2026-11-02：qq-pet-link 转发器（QQ 私聊 <-> 桌宠）。由 default-workspace 的小吉维护，
  // 源码在 shared/projects/qq-pet-link/。start-connector.bat 内含 :loop 自愈。
  qplink: { cmd: 'cmd', args: ['/c', '/home/user\\Documents\\deepseek-harness\\shared\\projects\\qq-pet-link\\start-connector.bat'], cwd: ROOT },
  // 2026-11-12：共享日记刷新器。只读 state/social-v2.json 与 archive.sqlite，
  // 把三个窗口的近况汇成摘要刷新进人设文件；不碰 bridge.js、不改 config.json、不重启 DSH。
  // 直接 spawn 的 detached node 实测被工具会话回收（PID 44108 消失），改走 cmd /c + :loop 自愈，
  // 与 watchdog/configguard 同源；单实例锁在 shared-journal.mjs 里（撞锁 exit 9）。
  journal: { cmd: 'cmd', args: ['/c', path.join(ROOT, 'start-shared-journal.bat')], cwd: ROOT },
  // 2026-11-19：DSH 进程守护。DSH 在内存压力下会静默退出（无 crash 日志、无 WER），
  // 一没桥接就只能干等「事件流已结束（0 帧）」，机器人变哑。此前 boot-all 根本没起它，
  // 只能人工双击。走 start-dsh-guard.bat 的 :loop 自愈；脚本里已修正 PATH。
  // 2026-11-19 二次修正：不能走 start-dsh-guard.bat —— 它的 :loop 在 Win11 默认终端
  // （Windows Terminal）里会显示成可见标签页，且每 5 秒重起一个被单实例锁踢出的 node，
  // 正是「窗口老是跳出来」的来源。这里直接隐藏起 node，单实例由 guard 自己的锁保证。
  dshguard: { cmd: process.execPath, args: [path.join(ROOT, 'scripts', 'dsh-guard.mjs')], cwd: ROOT },
};

const job = jobs[mode];
if (!job) {
  console.error('[spawn-hidden] 未知模式:', mode, '| 可用:', Object.keys(jobs).join('/'));
  process.exit(1);
}

// 2026-10-28 诊断增强：SnowLuma 原先 stdio:'ignore'，等于把它的 stdout/stderr 全丢掉。
// 它「静默死亡」时（无 WER 事件、无 OOM 事件、自身 logs/snowluma-*.log 戛然而止）
// 根本查不到原因 —— 而未捕获异常的堆栈恰恰打印在 stderr 上。
// 这里只对 snowluma 把输出追加落盘到 state/snowluma-child.log；
// 其它常驻进程（桥接自己写 state/bridge.log）保持 ignore，避免重复刷盘。
let stdioOption = 'ignore';
if (mode === 'snowluma') {
  // 2026-11-19：不再用 fs.openSync 句柄（父进程一退出句柄失效，子进程再写日志就 EPIPE 崩，
  // 实测表现为「起来 60~90 秒后无声消失」）。改由 cmd 自己 >> 重定向，句柄归 cmd 管。
  // 2026-11-27：启动前按大小轮转（此前只追加不裁剪，实测涨到 8.5MB）。运行中句柄归 cmd，
  // Windows 上不能安全 rename，所以只在拉起前做；与 bridge-daemon 轮转 bridge-stdout 同一思路。
  const snowLog = path.join(ROOT, 'state', 'snowluma-child.log');
  const rotated = rotateLogIfLarge(snowLog);
  if (rotated) console.log(`[spawn-hidden] snowluma-child.log 已轮转：${(rotated.bytes / 1048576).toFixed(1)}MB → .1`);
  job.args = [...job.args, '>>', snowLog, '2>&1'];
}
// 2026-11-02：声线引擎管家的日志**不在这里重定向**。
// 试过 fs.openSync + stdio:['ignore', fd, fd]，spawn 虽然成功，但子进程拿到的句柄无效，
// console.log 第一句就写失败抛错，看门狗还没监听单实例锁就退出了（表现为"起了又没了、
// 日志里一个字都没有"）。改为由 start-gpt-sovits.bat 自己 >> 落盘，句柄归 cmd 管，稳。

// 2026-11-19 二次改造：默认走 WScript(SW_HIDE)，彻底不建可见控制台。
// 背景：spawn(..., { detached: true, windowsHide: true }) 在 Win11 上仍会创建可见控制台
// （实测系统控制台窗口数 9 → 10），开机时表现为任务栏一排「快捷方式图标」的窗口。
// 逃生口：SPAWN_VISIBLE=1 时退回老方式（boot-all 在服务没起来时用它兜底）。
const HIDDEN_VBS = path.join(ROOT, 'scripts', 'hidden-run.vbs');
const visibleFallback = process.env.SPAWN_VISIBLE === '1';

const child = visibleFallback
  ? spawn(job.cmd, job.args, {
      cwd: job.cwd,
      detached: true,
      stdio: stdioOption,
      windowsHide: true,
    })
  : spawn(EXE('wscript.exe'), ['//B', '//NoLogo', HIDDEN_VBS, job.cmd, ...job.args], {
      cwd: job.cwd,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
child.unref();
console.log('[spawn-hidden]', mode, visibleFallback ? '（可见兜底）启动' : '已隐藏启动', 'PID', child.pid);
