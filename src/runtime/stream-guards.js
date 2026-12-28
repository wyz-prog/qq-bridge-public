// stdout / stderr 的 EPIPE 兜底（2026-12-28 从 src/bridge.js 搬出）
//
// 为什么单独成文件：bridge.js 贴 732 行上限（只许减），这段自足逻辑只碰 process/fs/os，
// 不依赖闭包状态，整段搬走最干净；bridge.js 里只留一行 installStreamGuards() 调用。
//
// 为什么必须有（2026-10-27 崩溃循环事故）：
//   本进程由 start.bat 的重启循环拉起，stdout 借用的是**守护 cmd 窗口**（或宿主管道）。
//   这个读者随时可能消失 —— 窗口关闭、父进程被回收、宿主任务结束。
//   读者一消失，下次写 stdout 就会失败。关键是 Node **不是同步抛异常**，
//   而是给 process.stdout 异步 emit 一个 'error' 事件；没有监听器时它升级为
//   uncaughtException → 进程带着 code 1 退出。
//   所以 log() 里那句 `try { console.log(...) } catch {}` **抓不到它** ——
//   同步 try 只能捕获同步抛出的错误，而这个错误是事件循环下一圈才到的。
//
//   表现形式：start.bat 场景下每 2-5 分钟 "bridge exited (code 1)"，bridge.log
//   里却干干净净没有任何异常 —— 因为决定命运的那次落日志本身就没写进去。
//   而前台 `node src/bridge.js > 文件` 重定向时不崩（文件句柄不会掉）。
//
//   24/7 的守护进程不该因为"没人看它的 stdout"就死。装一个空监听器即可吞掉 EPIPE。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_LOG = () => path.join(os.homedir(), '.dsh', 'bridge-stream-error.log');

/**
 * 给 stdout/stderr 装「读者消失也不崩」的兜底。必须在进程尽早调用（bridge.js 在 import 之后立刻调）。
 * @param {object} [opts]
 * @param {Array} [opts.streams] 默认 [process.stdout, process.stderr]；测试可传假流
 * @param {string} [opts.logFile] 真实故障的留痕文件，默认 ~/.dsh/bridge-stream-error.log
 */
export function installStreamGuards({ streams = [process.stdout, process.stderr], logFile = DEFAULT_LOG() } = {}) {
  for (const stream of streams) {
    stream?.on?.('error', (error) => {
      const code = error?.code;
      // EPIPE / 流已销毁：读者没了，忽略。这是预期内的常态，不是故障。
      if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || code === 'ERR_STREAM_WRITE_AFTER_END') return;
      // 其余真实故障同样不杀进程，但要留痕，避免掩盖真问题。
      try {
        const which = stream === process.stdout ? 'stdout' : 'stderr';
        fs.appendFileSync(logFile, `${new Date().toISOString()} [${which}] ${error?.stack ?? String(error)}\n`, 'utf8');
      } catch {
        // 连留痕都失败（盘满 / 目录没权限）也只能放弃：这条兜底自身绝不能抛，否则又回到崩进程。
      }
    });
  }
}
