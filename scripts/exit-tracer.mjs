// 桥接退出原因追踪器 —— 以 `node --import ./scripts/exit-tracer.mjs src/bridge.js` 预加载。
//
// 为什么要用「外部注入」而不是直接改 bridge.js（2026-10-28 00:05）：
//   bridge.js 当时正被另一个工作区持有租约（2026-10-27-23-01-34），按协作纪律不能硬改。
//   而崩溃还在继续（exit code=1 每 1~2 分钟一次），缺的就是「到底哪一行调了 exit」。
//   `--import` 在主模块加载**之前**执行，正好能在不动源码的前提下装完探针。
//   这比等租约、比事后翻日志都快，而且改动可逆（去掉启动参数即失效）。
//
// 探针覆盖五种退出途径：
//   1. 显式 process.exit(code)          → 打印调用栈，直接指到行
//   2. process.exitCode = n 的自然退出   → 打印赋值处的栈
//   3. uncaughtException / unhandledRejection → 打印原始堆栈
//   4. 事件循环跑空的自然退出            → 标注「未显式调用」
//   5. 终止信号（SIGINT / SIGTERM）      → 记信号名 + 当时栈（2026-11-15 新增）
//
// 关于「终止信号来源」（2026-11-15 新增）：
//   Windows 上能拿到的「来源」只有三层，拿不到的必须说清拿不到：
//   a. **启动者**：启动时快照 ppid + 父进程名 + 父进程命令行（tasklist / wmic，best-effort）。
//      这条最能说明「是谁把它拉起来的」——重启脚本、守护 cmd、任务计划程序各不相同。
//   b. **信号名**：Ctrl+C / Ctrl+Break 会真的投递 SIGINT/SIGBREAK，我们能收到并记栈。
//   c. **强杀**：`taskkill /F`、任务管理器「结束任务」、`TerminateProcess`、关机 —— 进程**无法感知**，
//      不会执行任何 JS。这类只能靠「有 [boot] 却没有对应退出行」推出来，所以下面每条 boot 都会
//      回看上一条 boot 是否留了退出记录，把它变成一句显式结论。
//
// ⚠️ 铁律：**探针自身绝不能成为故障源**。
//   由于 --import 的模块顶层抛错会让主进程启动即崩，这里任何一步都必须软失败：
//   装得上就装，装不上静默降级，保证被观测对象的行为不被观测行为改变。
//   2026-10-28 00:13 就是这条没守住：`Object.defineProperty(process,'exitCode')`
//   在 Node 22 抛 "Cannot redefine property"，直接让 bridge 连续四次起步失败。
//
// ⚠️ 本文件由 bridge-daemon.mjs 常驻挂载（USE_TRACER = fs.existsSync(本文件)），
//    restart-bridge-safe.mjs 也带上了同样的 --import。定位完毕后想彻底关掉探针，
//    设 `BRIDGE_NO_TRACER=1` 再启守护即可（下面第一行就是开关），无需改任何文件。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import { execFileSync } from 'node:child_process';
import { rotateLogIfLarge } from '../src/log-rotate.js';

const CRASH_LOG = 'D:/qq-bridge/state/bridge-crash.log';
// 启动时轮转（2026-11-27）：crash log 只追加不裁剪，实测 460KB。探针随 bridge 启动加载，
// 此刻还没人持有 crash log 句柄，是唯一能安全 rename 的时机。
rotateLogIfLarge(CRASH_LOG, 4 * 1024 * 1024);
const START_AT = Date.now();
const START_PPID = process.ppid;

function append(text) {
  try {
    fs.appendFileSync(CRASH_LOG, text, 'utf8');
  } catch {}
}

function mark(kind, detail) {
  const uptime = Math.round((Date.now() - START_AT) / 1000);
  append(`${new Date().toISOString()} [${kind}] pid=${process.pid} ppid=${START_PPID} uptime=${uptime}s\n${detail ?? ''}\n\n`);
}

function stackOf(skip) {
  return new Error('trace').stack.split('\n').slice(skip, skip + 8).join('\n');
}

// 只读日志尾部，避免启动时把几十 MB 的 crash log 整个读进内存
function tailLog(bytes = 8192) {
  try {
    const stat = fs.statSync(CRASH_LOG);
    const len = Math.min(bytes, stat.size);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(CRASH_LOG, 'r');
    try {
      fs.readSync(fd, buf, 0, len, stat.size - len);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8');
  } catch {
    return '';
  }
}

// 父进程是谁（决定「谁把它拉起来的」）。tasklist 快；命令行只有 wmic 给，缺了也不影响判断。
function parentInfo(ppid) {
  if (!ppid) return 'unknown';
  const parts = [`ppid=${ppid}`];
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', `PID eq ${ppid}`, '/NH', '/FO', 'CSV'], {
      encoding: 'utf8', timeout: 3000, windowsHide: true,
    });
    const first = out.split(/\r?\n/).find((line) => line.trim());
    if (first) parts.push(`name=${(first.match(/^"([^"]+)"/) || [])[1] || first.trim()}`);
  } catch {}
  try {
    const out = execFileSync(EXE('wmic'), ['process', 'where', `processid=${ppid}`, 'get', 'commandline', '/format:list'], {
      encoding: 'utf8', timeout: 2000, windowsHide: true,
    });
    const line = out.split(/\r?\n/).find((l) => /^CommandLine=/i.test(l));
    if (line) {
      const cmd = line.slice('CommandLine='.length).trim();
      if (cmd) parts.push(`cmd=${cmd.length > 220 ? `${cmd.slice(0, 220)}…` : cmd}`);
    }
  } catch {}
  return parts.join(' ');
}

// 回看上一条 [boot]：它有没有留下任何退出记录？
// 没有 = 被强杀（Windows 上强杀不投递信号，JS 层完全无感），这是唯一能抓到「谁弄死它」的线索。
function prevBootSummary() {
  const text = tailLog(16384);
  const idx = text.lastIndexOf('[boot] pid=');
  if (idx < 0) return '上一次启动：日志里没有记录';
  const segment = text.slice(idx);
  const head = segment.match(/^\[boot\] pid=(\d+) ppid=(\d+)/);
  if (!head) return '上一次启动：记录格式无法解析';
  // 判定「上一条 boot 有没有留退出记录」：只看形如 `[...] [clean-exit] pid=<该 pid> ` 的标记行。
  // 2026-11-15 实测踩到两次：先按「片段里出现过 [exit 字样」判定，被上一轮 summary 里引用的
  // "[exit…] / [signal-…]" 文字本身命中，把「被强杀」误判成「正常退出」；
  // 改成「行首必须是标记」又漏判，因为真日志每行前面还有 ISO 时间戳。所以按整行正则匹配。
  const markRe = new RegExp(`\\[(?!boot\\])[a-zA-Z-]+[^\\]]*\\] pid=${head[1]} `);
  const ended = segment.split(/\r?\n/).some((line) => markRe.test(line));
  if (ended) return `上一次启动：pid=${head[1]}（有退出记录，可对照上面的 [exit…] / [signal-…] 行）`;
  if (head[1] === String(process.pid)) return `上一次启动：pid=${head[1]}（与本进程同 pid，疑似 pid 复用，忽略）`;
  return `上一次启动：pid=${head[1]} 没有任何退出记录 → 被强制终止（taskkill /F、任务管理器、关机），或崩溃时来不及写盘`;
}

// 顶层整体兜底：下面任何一步出意外都不能拖垮 bridge。
// 顺带做成可远程失活的开关：BRIDGE_NO_TRACER=1 时一行探针都不装（见文件头）。
if (process.env.BRIDGE_NO_TRACER !== '1') try {
  // ⓪ 启动快照：这是「来源」的一半 —— 谁拉起的、从哪拉起的。
  try {
    mark('boot', [
      `node=${process.version}`,
      `argv=${process.execArgv.concat(process.argv.slice(1)).join(' ')}`,
      `cwd=${process.cwd()}`,
      `启动者：${parentInfo(START_PPID)}`,
      prevBootSummary(),
    ].join('\n'));
  } catch {}

  // ① 显式 process.exit
  let explicitExit = false;
  const nativeExit = process.exit.bind(process);
  process.exit = function tracedExit(code) {
    if (!explicitExit) {
      explicitExit = true;
      mark(`exit(${code})`, stackOf(2));
    }
    return nativeExit(code);
  };

  // ② process.exitCode 赋值追踪
  //    Node 22 的 process.exitCode 不可重定义，直接 defineProperty 会抛 TypeError。
  //    装不上就降级 —— 仍有兜底：下面的 exit 钩子拿到的 code 就是最终退出码，
  //    配合「是否显式调用过 exit」照样能区分自然退出与非自然退出。
  const traceable = (() => {
    try {
      let realExitCode = process.exitCode ?? 0;
      Object.defineProperty(process, 'exitCode', {
        configurable: true,
        get: () => realExitCode,
        set: (value) => {
          realExitCode = value;
          if (value) mark(`exitCode=${value}`, stackOf(2));
        },
      });
      return true;
    } catch {
      return false;
    }
  })();

  // ③ 未处理的异常与拒绝：只留痕，不接管（bridge.js 自己有 handler，多个监听器互不影响）
  process.on('uncaughtException', (error) => mark('uncaughtException', error?.stack ?? String(error)));
  process.on('unhandledRejection', (reason) => mark('unhandledRejection', reason?.stack ?? String(reason)));

  // ③.5 终止信号（2026-11-15）。只挂 bridge.js 自己已经处理的那两个：
  //      bridge.js:27818/27824 有 SIGINT / SIGTERM handler，加监听器只是"旁听"，语义不变。
  //      **故意不挂 SIGHUP / SIGBREAK**：bridge 没处理它们，一旦我们挂了监听器，
  //      Node 就不再执行默认终止 —— 控制台一关进程反而赖着不死，等于把探针变成故障源。
  //      另外给自己上保险：10 秒后若某信号只有我们这一个监听器（说明没人接手），
  //      就把自己的监听器摘掉，把默认行为还给系统。
  const signalsSeen = [];
  const signalHandlers = new Map();
  for (const sig of ['SIGINT', 'SIGTERM']) {
    const handler = () => {
      signalsSeen.push(sig);
      mark(`signal-${sig}`, `收到 ${sig}（外部请求终止）\n${stackOf(2)}`);
    };
    try {
      process.on(sig, handler);
      signalHandlers.set(sig, handler);
    } catch {}
  }
  setTimeout(() => {
    for (const [sig, handler] of signalHandlers) {
      try {
        if (process.listenerCount(sig) <= 1) process.removeListener(sig, handler);
      } catch {}
    }
  }, 10_000).unref?.();

  // ④ 真正退出。若此前既没有显式 exit（② 未装时也无法感知赋值）也没有码 <= 0，
  //    说明是事件循环跑空的自然退出 —— 这正是「异常被 try 吞掉」的典型征兆。
  process.on('exit', (code) => {
    const via = signalsSeen.length
      ? `signal(${signalsSeen.join(',')})`
      : (explicitExit ? 'process.exit' : 'natural(事件循环跑空)');
    if (!explicitExit && !code && !signalsSeen.length) return; // 干净的正常退出，不记
    const hint = (!signalsSeen.length && code !== 0)
      ? '\n提示：整份日志里没有任何 [signal-…] 记录 → 不是被信号终止。要么是代码自己 exit/抛异常（看上面的栈），要么是被 taskkill /F 之类的强杀（进程无法感知，只会有这一行）。'
      : '';
    mark(code === 0 ? 'clean-exit' : 'abnormal-exit', `code=${code} via=${via} exitCodeTraced=${traceable}${hint}`);
  });
} catch (error) {
  try {
    fs.appendFileSync(
      CRASH_LOG,
      `${new Date().toISOString()} [tracer-install-failed] ${error?.stack ?? String(error)}\n\n`,
      'utf8',
    );
  } catch {}
}
